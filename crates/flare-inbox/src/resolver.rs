use flare_core::dns::Dns;
use futures::future::join_all;
use mail_auth::{
    DnsCache, DnsError, DnssecStatus, Error, Mx, Negative, RecordSet, ResolverCache, TxtRecord,
    dkim::DomainKey, dmarc::DmarcRecord, dns::TxtRecordParser,
    hickory_resolver::proto::op::ResponseCode, spf::SpfRecord,
};
use std::{
    borrow::Borrow,
    collections::HashMap,
    hash::{Hash, Hasher},
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time,
};
use tokio::time::{Instant, timeout_at};

type Found<T> = Result<RecordSet<T>, Negative>;

const ABSENT: ResponseCode = ResponseCode::NoError;

#[derive(Default)]
struct Spelling(Vec<u8>);

impl Hasher for Spelling {
    fn write(&mut self, bytes: &[u8]) {
        self.0.extend_from_slice(bytes);
    }

    fn finish(&self) -> u64 {
        0
    }
}

fn spell<Q: Hash + ?Sized>(name: &Q) -> String {
    let mut spelling = Spelling::default();
    name.hash(&mut spelling);
    let bytes = spelling.0.strip_suffix(&[0xff]).unwrap_or(&spelling.0);
    String::from_utf8_lossy(bytes).into_owned()
}

enum Slot<V> {
    Wanted,
    Failed,
    Known(V),
}

pub struct Table<V>(Mutex<HashMap<String, Slot<V>>>);

impl<V> Default for Table<V> {
    fn default() -> Self {
        Self(Mutex::default())
    }
}

impl<V> Table<V> {
    fn slots(&self) -> MutexGuard<'_, HashMap<String, Slot<V>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn wanted(&self) -> Vec<String> {
        self.slots()
            .iter()
            .filter(|(_, slot)| matches!(slot, Slot::Wanted))
            .map(|(name, _)| name.clone())
            .collect()
    }

    async fn fetch<F>(&self, until: Instant, lookup: impl Fn(String) -> F) -> bool
    where
        F: Future<Output = anyhow::Result<V>>,
    {
        let names = self.wanted();
        let lookups = names
            .iter()
            .map(|name| timeout_at(until, lookup(name.clone())));
        let answers = join_all(lookups).await;
        let fetched = !names.is_empty();
        let mut slots = self.slots();
        for (name, answer) in names.into_iter().zip(answers) {
            let slot = match answer {
                Ok(Ok(value)) => Slot::Known(value),
                _ => Slot::Failed,
            };
            slots.insert(name, slot);
        }
        fetched
    }
}

impl<V: Clone> ResolverCache<Box<str>, V> for Table<V> {
    fn get<Q>(&self, name: &Q) -> Option<V>
    where
        Box<str>: Borrow<Q>,
        Q: Hash + Eq + ?Sized,
    {
        match self.slots().entry(spell(name)).or_insert(Slot::Wanted) {
            Slot::Known(value) => Some(value.clone()),
            Slot::Wanted | Slot::Failed => None,
        }
    }

    fn remove<Q>(&self, _: &Q) -> Option<V>
    where
        Box<str>: Borrow<Q>,
        Q: Hash + Eq + ?Sized,
    {
        None
    }

    fn insert(&self, _: Box<str>, _: V, _: time::Instant) {}
}

pub struct NoPointers;

impl ResolverCache<IpAddr, Found<Box<str>>> for NoPointers {
    fn get<Q>(&self, _: &Q) -> Option<Found<Box<str>>>
    where
        IpAddr: Borrow<Q>,
        Q: Hash + Eq + ?Sized,
    {
        Some(Err(Negative { code: ABSENT }))
    }

    fn remove<Q>(&self, _: &Q) -> Option<Found<Box<str>>>
    where
        IpAddr: Borrow<Q>,
        Q: Hash + Eq + ?Sized,
    {
        None
    }

    fn insert(&self, _: IpAddr, _: Found<Box<str>>, _: time::Instant) {}
}

pub struct Answers {
    txt: Table<TxtRecord>,
    mx: Table<Found<Mx>>,
    ipv4: Table<Found<Ipv4Addr>>,
    ipv6: Table<Found<Ipv6Addr>>,
    ptr: NoPointers,
}

impl Default for Answers {
    fn default() -> Self {
        Self {
            txt: Table::default(),
            mx: Table::default(),
            ipv4: Table::default(),
            ipv6: Table::default(),
            ptr: NoPointers,
        }
    }
}

impl DnsCache for Answers {
    type Txt = Table<TxtRecord>;
    type Mx = Table<Found<Mx>>;
    type Ipv4 = Table<Found<Ipv4Addr>>;
    type Ipv6 = Table<Found<Ipv6Addr>>;
    type Ptr = NoPointers;

    fn txt(&self) -> Option<&Self::Txt> {
        Some(&self.txt)
    }

    fn mx(&self) -> Option<&Self::Mx> {
        Some(&self.mx)
    }

    fn ipv4(&self) -> Option<&Self::Ipv4> {
        Some(&self.ipv4)
    }

    fn ipv6(&self) -> Option<&Self::Ipv6> {
        Some(&self.ipv6)
    }

    fn ptr(&self) -> Option<&Self::Ptr> {
        Some(&self.ptr)
    }
}

impl Answers {
    pub async fn fetch(&self, dns: &dyn Dns, until: Instant) -> bool {
        let (txt, mx, ipv4, ipv6) = tokio::join!(
            self.txt.fetch(until, |name| txt_record(dns, name)),
            self.mx.fetch(until, |name| exchanges(dns, name)),
            self.ipv4
                .fetch(until, |name| addresses(dns, name, |ip| match ip {
                    IpAddr::V4(ip) => Some(ip),
                    IpAddr::V6(_) => None,
                })),
            self.ipv6
                .fetch(until, |name| addresses(dns, name, |ip| match ip {
                    IpAddr::V6(ip) => Some(ip),
                    IpAddr::V4(_) => None,
                })),
        );
        txt || mx || ipv4 || ipv6
    }
}

async fn txt_record(dns: &dyn Dns, name: String) -> anyhow::Result<TxtRecord> {
    let records: Vec<Vec<u8>> = dns
        .txt(&name)
        .await?
        .into_iter()
        .map(String::into_bytes)
        .collect();
    Ok(if records.is_empty() {
        TxtRecord::Error(Error::Dns(DnsError::RecordNotFound(ABSENT)))
    } else if name.contains("._domainkey.") {
        DomainKey::parse_records(&records).into()
    } else if name.starts_with("_dmarc.") {
        DmarcRecord::parse_records(&records).into()
    } else {
        SpfRecord::parse_records(&records).into()
    })
}

async fn exchanges(dns: &dyn Dns, name: String) -> anyhow::Result<Found<Mx>> {
    let hosts = dns.mx(&name).await?.into_iter().map(|mx| Mx {
        exchanges: Box::new([mx.host.into_boxed_str()]),
        preference: mx.preference,
    });
    Ok(found(hosts.collect()))
}

async fn addresses<T>(
    dns: &dyn Dns,
    name: String,
    keep: impl Fn(IpAddr) -> Option<T>,
) -> anyhow::Result<Found<T>> {
    Ok(found(
        dns.ips(&name).await?.into_iter().filter_map(keep).collect(),
    ))
}

fn found<T>(records: Vec<T>) -> Found<T> {
    if records.is_empty() {
        return Err(Negative { code: ABSENT });
    }
    Ok(RecordSet {
        records: Arc::from(records),
        dnssec_status: DnssecStatus::default(),
    })
}

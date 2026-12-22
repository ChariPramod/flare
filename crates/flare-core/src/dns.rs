use anyhow::{Context, Result};
use async_trait::async_trait;
use hickory_resolver::{
    TokioResolver,
    config::{NameServerConfig, ResolverConfig},
    net::{NetError, runtime::TokioRuntimeProvider},
    proto::rr::{RData, RecordType},
};
use std::{collections::HashMap, net::IpAddr, sync::Mutex};
use tokio::net::lookup_host;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mx {
    pub preference: u16,
    pub host: String,
}

#[async_trait]
pub trait Dns: Send + Sync {
    async fn txt(&self, name: &str) -> Result<Vec<String>>;
    async fn mx(&self, name: &str) -> Result<Vec<Mx>>;
    async fn cname(&self, name: &str) -> Result<Option<String>>;
    async fn ips(&self, name: &str) -> Result<Vec<IpAddr>>;
    async fn ns(&self, _name: &str) -> Result<Vec<String>> {
        Ok(Vec::new())
    }
}

pub async fn system_ips(host: &str) -> Vec<IpAddr> {
    if let Ok(ip) = host.parse() {
        return vec![ip];
    }
    match lookup_host((host, 0)).await {
        Ok(addresses) => addresses.map(|address| address.ip()).collect(),
        Err(_) => Vec::new(),
    }
}

pub fn fqdn(name: &str) -> String {
    format!("{}.", name.trim_end_matches('.'))
}

fn bare(name: impl ToString) -> String {
    name.to_string().trim_end_matches('.').to_ascii_lowercase()
}

pub struct HickoryDns(TokioResolver);

impl HickoryDns {
    pub fn new(servers: &[String]) -> Result<Self> {
        let resolver = if servers.is_empty() {
            TokioResolver::builder_tokio()?.build()?
        } else {
            let mut name_servers = Vec::new();
            for server in servers {
                let (ip, port) = match server.parse::<std::net::SocketAddr>() {
                    Ok(address) => (address.ip(), address.port()),
                    Err(_) => (
                        server
                            .parse::<IpAddr>()
                            .with_context(|| format!("invalid DNS server {server}"))?,
                        53,
                    ),
                };
                let mut name_server = NameServerConfig::udp_and_tcp(ip);
                for connection in &mut name_server.connections {
                    connection.port = port;
                }
                name_servers.push(name_server);
            }
            TokioResolver::builder_with_config(
                ResolverConfig::from_parts(None, vec![], name_servers),
                TokioRuntimeProvider::default(),
            )
            .build()?
        };
        Ok(Self(resolver))
    }

    async fn records(&self, name: &str, kind: RecordType) -> Result<Vec<RData>> {
        match self.0.lookup(fqdn(name), kind).await {
            Ok(lookup) => Ok(lookup
                .answers()
                .iter()
                .map(|record| record.data.clone())
                .collect()),
            Err(error) if absent(&error) => Ok(Vec::new()),
            Err(error) => Err(error).with_context(|| format!("{kind} lookup for {name} failed")),
        }
    }
}

fn absent(error: &NetError) -> bool {
    error.is_nx_domain() || error.is_no_records_found()
}

#[async_trait]
impl Dns for HickoryDns {
    async fn txt(&self, name: &str) -> Result<Vec<String>> {
        Ok(self
            .records(name, RecordType::TXT)
            .await?
            .into_iter()
            .filter_map(|data| match data {
                RData::TXT(txt) => Some(
                    txt.txt_data
                        .iter()
                        .map(|part| String::from_utf8_lossy(part).into_owned())
                        .collect(),
                ),
                _ => None,
            })
            .collect())
    }

    async fn mx(&self, name: &str) -> Result<Vec<Mx>> {
        let mut hosts: Vec<Mx> = self
            .records(name, RecordType::MX)
            .await?
            .into_iter()
            .filter_map(|data| match data {
                RData::MX(mx) => Some(Mx {
                    preference: mx.preference,
                    host: bare(mx.exchange),
                }),
                _ => None,
            })
            .collect();
        hosts.sort_by_key(|mx| mx.preference);
        Ok(hosts)
    }

    async fn cname(&self, name: &str) -> Result<Option<String>> {
        Ok(self
            .records(name, RecordType::CNAME)
            .await?
            .into_iter()
            .find_map(|data| match data {
                RData::CNAME(target) => Some(bare(target.0)),
                _ => None,
            }))
    }

    async fn ips(&self, name: &str) -> Result<Vec<IpAddr>> {
        match self.0.lookup_ip(fqdn(name)).await {
            Ok(lookup) => Ok(lookup.iter().collect()),
            Err(error) if absent(&error) => Ok(Vec::new()),
            Err(error) => Err(error).with_context(|| format!("address lookup for {name} failed")),
        }
    }

    async fn ns(&self, name: &str) -> Result<Vec<String>> {
        Ok(self
            .records(name, RecordType::NS)
            .await?
            .into_iter()
            .filter_map(|data| match data {
                RData::NS(host) => Some(bare(host.0)),
                _ => None,
            })
            .collect())
    }
}

#[derive(Default)]
pub struct FakeDns {
    txt: Mutex<HashMap<String, Vec<String>>>,
    mx: Mutex<HashMap<String, Vec<Mx>>>,
    cname: Mutex<HashMap<String, String>>,
    ips: Mutex<HashMap<String, Vec<IpAddr>>>,
    ns: Mutex<HashMap<String, Vec<String>>>,
}

impl FakeDns {
    pub fn set_txt(&self, name: &str, values: &[&str]) {
        let values = values.iter().map(|value| (*value).to_owned()).collect();
        self.txt.lock().unwrap().insert(bare(name), values);
    }

    pub fn set_mx(&self, name: &str, hosts: &[(u16, &str)]) {
        let hosts = hosts
            .iter()
            .map(|(preference, host)| Mx {
                preference: *preference,
                host: bare(host),
            })
            .collect();
        self.mx.lock().unwrap().insert(bare(name), hosts);
    }

    pub fn set_cname(&self, name: &str, target: &str) {
        self.cname.lock().unwrap().insert(bare(name), bare(target));
    }

    pub fn set_ips(&self, name: &str, ips: &[IpAddr]) {
        self.ips.lock().unwrap().insert(bare(name), ips.to_vec());
    }

    pub fn set_ns(&self, name: &str, hosts: &[&str]) {
        let hosts = hosts.iter().map(bare).collect();
        self.ns.lock().unwrap().insert(bare(name), hosts);
    }
}

#[async_trait]
impl Dns for FakeDns {
    async fn txt(&self, name: &str) -> Result<Vec<String>> {
        Ok(self
            .txt
            .lock()
            .unwrap()
            .get(&bare(name))
            .cloned()
            .unwrap_or_default())
    }

    async fn mx(&self, name: &str) -> Result<Vec<Mx>> {
        Ok(self
            .mx
            .lock()
            .unwrap()
            .get(&bare(name))
            .cloned()
            .unwrap_or_default())
    }

    async fn cname(&self, name: &str) -> Result<Option<String>> {
        Ok(self.cname.lock().unwrap().get(&bare(name)).cloned())
    }

    async fn ips(&self, name: &str) -> Result<Vec<IpAddr>> {
        Ok(self
            .ips
            .lock()
            .unwrap()
            .get(&bare(name))
            .cloned()
            .unwrap_or_default())
    }

    async fn ns(&self, name: &str) -> Result<Vec<String>> {
        Ok(self
            .ns
            .lock()
            .unwrap()
            .get(&bare(name))
            .cloned()
            .unwrap_or_default())
    }
}

use super::{
    model::{self, Domain},
    records::{self, Kind, Purpose, Record, Status},
    verification,
};
use axum::{Json, extract::State, http::header, response::IntoResponse};
use flare_core::{App, Id, Principal, Result, dns::Dns};
use serde_json::{Value, json};

const TXT_PART: usize = 255;
const PROVIDERS: [(&str, &str, &str); 15] = [
    (
        ".ns.cloudflare.com",
        "Cloudflare",
        "https://dash.cloudflare.com/?to=/:account/:zone/dns",
    ),
    (
        ".awsdns-",
        "Amazon Route 53",
        "https://console.aws.amazon.com/route53/v2/hostedzones",
    ),
    (
        ".domaincontrol.com",
        "GoDaddy",
        "https://dcc.godaddy.com/control/portfolio/{zone}/settings?tab=dns",
    ),
    (
        ".registrar-servers.com",
        "Namecheap",
        "https://ap.www.namecheap.com/Domains/DomainControlPanel/{zone}/advancedns",
    ),
    (
        ".googledomains.com",
        "Google Cloud DNS",
        "https://console.cloud.google.com/net-services/dns/zones",
    ),
    (
        ".squarespacedns.com",
        "Squarespace",
        "https://account.squarespace.com/domains",
    ),
    (
        ".vercel-dns.com",
        "Vercel",
        "https://vercel.com/dashboard/domains",
    ),
    (
        ".digitalocean.com",
        "DigitalOcean",
        "https://cloud.digitalocean.com/networking/domains/{zone}",
    ),
    (".azure-dns.", "Azure DNS", "https://portal.azure.com"),
    (".ui-dns.", "IONOS", "https://my.ionos.com/domains"),
    (".ovh.", "OVHcloud", "https://www.ovh.com/manager"),
    (
        ".gandi.net",
        "Gandi",
        "https://admin.gandi.net/domain/{zone}/records",
    ),
    (
        ".porkbun.com",
        "Porkbun",
        "https://porkbun.com/account/domains",
    ),
    (
        ".wixdns.net",
        "Wix",
        "https://www.wix.com/my-account/domains",
    ),
    (".hetzner.", "Hetzner", "https://dns.hetzner.com"),
];

struct Zone {
    name: String,
    nameservers: Vec<String>,
}

async fn locate(dns: &dyn Dns, domain: &str) -> Zone {
    let registrable = records::zone(domain);
    let mut name = domain;
    loop {
        let nameservers = dns.ns(name).await.unwrap_or_default();
        if !nameservers.is_empty() || name == registrable {
            return Zone {
                name: name.to_owned(),
                nameservers,
            };
        }
        name = name
            .split_once('.')
            .map_or(registrable, |(_, parent)| parent);
    }
}

fn provider(zone: &Zone) -> Value {
    let known = PROVIDERS.iter().find(|(pattern, _, _)| {
        zone.nameservers
            .iter()
            .any(|host| format!(".{host}").contains(pattern))
    });
    json!({
        "name": known.map(|(_, name, _)| name),
        "url": known.map(|(_, _, url)| url.replace("{zone}", &zone.name)),
        "nameservers": zone.nameservers,
    })
}

fn quoted(value: &str) -> String {
    let characters: Vec<char> = value.chars().collect();
    characters
        .chunks(TXT_PART)
        .map(|part| {
            let part: String = part.iter().collect();
            format!("\"{}\"", part.replace('\\', "\\\\").replace('"', "\\\""))
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn line(record: &Record) -> Option<String> {
    let conflict = record.status != Status::Verified && !record.found.is_empty();
    if conflict {
        return Some(format!(
            "; {}: {}",
            record.name,
            record
                .problem
                .as_deref()
                .unwrap_or("Change this record by hand.")
        ));
    }
    let published = record.purpose == Purpose::Dmarc && record.status == Status::Verified;
    let value = if published {
        record.found.first()?
    } else {
        &record.value
    };
    let data = match record.kind {
        Kind::Txt => format!("TXT {}", quoted(value)),
        Kind::Mx => format!("MX {} {value}.", record.priority.unwrap_or_default()),
        Kind::Cname => format!("CNAME {value}."),
    };
    Some(format!("{}. 3600 IN {data}", record.name))
}

struct Export {
    zone: Zone,
    records: Vec<Record>,
}

impl Export {
    async fn read(app: &App, domain: &Domain) -> Self {
        let (zone, examined) = tokio::join!(
            locate(app.dns.as_ref(), &domain.name),
            verification::examine(app, domain)
        );
        Self {
            zone,
            records: examined.records,
        }
    }

    fn file(&self) -> String {
        let lines: Vec<String> = self.records.iter().filter_map(line).collect();
        format!("{}\n", lines.join("\n"))
    }
}

pub async fn file(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<impl IntoResponse> {
    let domain = model::get(&app, principal.tenant, id).await?;
    let export = Export::read(&app, &domain).await;
    let content = format!(
        "$ORIGIN {}.\n$TTL 3600\n{}",
        export.zone.name,
        export.file()
    );
    let headers = [
        (header::CONTENT_TYPE, "text/dns; charset=utf-8".to_owned()),
        (
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{}.zone\"", domain.name),
        ),
    ];
    Ok((headers, content))
}

pub async fn export(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let domain = model::get(&app, principal.tenant, id).await?;
    let export = Export::read(&app, &domain).await;
    let zone = &export.zone;
    let records: Vec<Value> = export
        .records
        .iter()
        .map(|record| {
            let mut body = records::describe(record, &domain.name, record.status);
            body["name"] = records::relative(&record.name, &zone.name).into();
            body
        })
        .collect();
    Ok(Json(json!({
        "object": "domain_dns",
        "domain_id": domain.id,
        "domain": domain.name,
        "zone": zone.name,
        "provider": provider(zone),
        "zone_file": export.file(),
        "records": records,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn long_values_are_split_and_escaped() {
        assert_eq!(quoted("a\"b"), "\"a\\\"b\"");
        let parts = quoted(&"x".repeat(600));
        let lengths: Vec<usize> = parts.split(' ').map(|part| part.len() - 2).collect();
        assert_eq!(lengths, [255, 255, 90]);
    }

    #[test]
    fn providers_are_recognized_by_their_name_servers() {
        let name = |host: &str| {
            let zone = Zone {
                name: "acme.com".into(),
                nameservers: vec![host.into()],
            };
            provider(&zone)["name"].clone()
        };
        assert_eq!(name("ada.ns.cloudflare.com"), "Cloudflare");
        assert_eq!(name("ns-1.awsdns-02.co.uk"), "Amazon Route 53");
        assert_eq!(name("ns1.acme.com"), Value::Null);
    }
}

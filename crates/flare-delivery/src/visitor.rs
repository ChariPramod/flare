use serde_json::{Value, json};

const CLIENTS: [(&str, &str); 19] = [
    ("GoogleImageProxy", "Gmail"),
    ("YahooMailProxy", "Yahoo Mail"),
    ("Thunderbird", "Thunderbird"),
    ("Superhuman", "Superhuman"),
    ("Airmail", "Airmail"),
    ("Microsoft Outlook", "Outlook"),
    ("Outlook-iOS", "Outlook"),
    ("Outlook-Android", "Outlook"),
    ("ms-office", "Outlook"),
    ("MSOffice", "Outlook"),
    ("SamsungBrowser", "Samsung Internet"),
    ("Edg", "Edge"),
    ("OPR/", "Opera"),
    ("FxiOS", "Firefox"),
    ("Firefox/", "Firefox"),
    ("CriOS", "Chrome"),
    ("Chrome/", "Chrome"),
    ("Safari/", "Safari"),
    ("AppleWebKit", "Apple Mail"),
];
const SYSTEMS: [(&str, &str, &str); 7] = [
    ("iPhone", "iOS", "mobile"),
    ("iPad", "iPadOS", "tablet"),
    ("Android", "Android", "tablet"),
    ("Windows", "Windows", "desktop"),
    ("CrOS", "ChromeOS", "desktop"),
    ("Macintosh", "macOS", "desktop"),
    ("Linux", "Linux", "desktop"),
];
const PROXIES: [&str; 2] = ["GoogleImageProxy", "YahooMailProxy"];
const APPLE_PRIVACY_PROXY: &str = "Mozilla/5.0";

fn client(agent: &str) -> Option<&'static str> {
    if agent == APPLE_PRIVACY_PROXY {
        return Some("Apple Mail");
    }
    CLIENTS
        .iter()
        .find(|(mark, _)| agent.contains(mark))
        .map(|(_, name)| *name)
}

fn system(agent: &str) -> (Option<&'static str>, Option<&'static str>) {
    if PROXIES.iter().any(|proxy| agent.contains(proxy)) {
        return (None, None);
    }
    match SYSTEMS.iter().find(|(mark, _, _)| agent.contains(mark)) {
        Some((_, "Android", _)) if agent.contains("Mobile") => (Some("Android"), Some("mobile")),
        Some((_, os, device)) => (Some(os), Some(device)),
        None => (None, None),
    }
}

pub fn annotate(data: &mut Value) {
    let actor = if data["automated"] == true {
        "machine"
    } else {
        "person"
    };
    for kind in ["open", "click"] {
        let Some(visit) = data.get_mut(kind).and_then(Value::as_object_mut) else {
            continue;
        };
        let agent = visit
            .get("userAgent")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        let (client, (os, device)) = (client(agent), system(agent));
        visit.insert("client".into(), json!(client));
        visit.insert("os".into(), json!(os));
        visit.insert("device".into(), json!(device));
        visit.insert("actor".into(), actor.into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agents_are_named() {
        for (agent, expected) in [
            ("Mozilla/5.0", ["Apple Mail", "", ""]),
            (
                "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)",
                ["Gmail", "", ""],
            ),
            (
                "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
                ["Apple Mail", "iOS", "mobile"],
            ),
            (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
                ["Safari", "macOS", "desktop"],
            ),
            (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0",
                ["Edge", "Windows", "desktop"],
            ),
            (
                "Mozilla/4.0 (compatible; MSIE 7.0; Windows NT 10.0; Microsoft Outlook 16.0)",
                ["Outlook", "Windows", "desktop"],
            ),
            (
                "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Thunderbird/128.5",
                ["Thunderbird", "Linux", "desktop"],
            ),
            (
                "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36",
                ["Chrome", "Android", "mobile"],
            ),
            (
                "Mozilla/5.0 (Linux; Android 15; SM-X900) AppleWebKit/537.36 Chrome/131.0 Safari/537.36",
                ["Chrome", "Android", "tablet"],
            ),
            ("", ["", "", ""]),
        ] {
            let mut data = json!({"open": {"userAgent": agent}});
            annotate(&mut data);
            let found = ["client", "os", "device"]
                .map(|field| data["open"][field].as_str().unwrap_or_default().to_owned());
            assert_eq!(found, expected, "{agent}");
            assert_eq!(data["open"]["actor"], "person");
        }
    }

    #[test]
    fn machines_are_told_apart_and_other_events_stay_as_they_are() {
        let mut click = json!({"click": {"userAgent": "curl/8"}, "automated": true});
        annotate(&mut click);
        assert_eq!(click["click"]["actor"], "machine");
        let mut bounce = json!({"bounce": {"type": "Permanent"}});
        annotate(&mut bounce);
        assert_eq!(bounce, json!({"bounce": {"type": "Permanent"}}));
    }
}

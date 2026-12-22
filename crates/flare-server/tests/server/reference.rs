use crate::support::Running;
use axum::Router;
use flare_core::testing::TestApp;
use flare_server::router::router;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};
use tokio_util::sync::CancellationToken;

pub fn description() -> Value {
    serde_json::from_str(include_str!("../../src/openapi.json")).unwrap()
}

pub fn documented(description: &Value) -> BTreeSet<String> {
    let paths = description["paths"].as_object().unwrap();
    paths
        .iter()
        .flat_map(|(path, methods)| {
            let methods = methods.as_object().unwrap().keys();
            methods.map(move |method| format!("{} {path}", method.to_uppercase()))
        })
        .collect()
}

fn contract() -> Value {
    serde_json::from_str(include_str!("../../../../docs/api/openapi.json")).unwrap()
}

fn unnamed(route: &str) -> String {
    route
        .split('/')
        .map(|part| if part.starts_with('{') { "{}" } else { part })
        .collect::<Vec<_>>()
        .join("/")
}

fn served(router: &Router) -> BTreeSet<String> {
    let shown = format!("{router:?}");
    let (routes, _) = shown.split_once("fallback_router").unwrap();
    let mut methods = HashMap::new();
    let mut paths = HashMap::new();
    for route in routes.split("RouteId(").skip(1) {
        let Some((id, rest)) = route.split_once("): ") else {
            continue;
        };
        if let Some(path) = rest.strip_prefix('"') {
            paths.insert(id, path.split('"').next().unwrap());
        } else if let Some((_, allowed)) = rest.split_once("allow_header: Bytes(b\"") {
            methods.insert(id, allowed.split('"').next().unwrap());
        }
    }
    paths
        .iter()
        .flat_map(|(id, path)| {
            let allowed = methods[id].split(',').filter(|method| *method != "HEAD");
            allowed.map(move |method| format!("{method} {path}"))
        })
        .collect()
}

#[tokio::test]
async fn the_description_lists_exactly_the_routes_of_the_server() {
    let test = TestApp::new().await;
    let served = served(&router(test.app.clone(), CancellationToken::new()).unwrap());
    let documented = documented(&description());
    let (dashboard, served): (BTreeSet<_>, BTreeSet<_>) = served
        .into_iter()
        .partition(|route| route.contains(" /v1/") && !documented.contains(route));
    let contract: BTreeSet<_> = self::documented(&contract())
        .iter()
        .map(|route| unnamed(route))
        .collect();
    let extra: Vec<_> = dashboard
        .iter()
        .filter(|route| !contract.contains(&unnamed(route)))
        .collect();
    assert!(extra.is_empty(), "not in docs/api/openapi.json: {extra:?}");
    let answered: BTreeSet<_> = dashboard
        .union(&served)
        .map(|route| unnamed(route))
        .collect();
    let gone: Vec<_> = contract.difference(&answered).collect();
    assert!(
        gone.is_empty(),
        "in docs/api/openapi.json but not served: {gone:?}"
    );
    assert!(served.contains("POST /emails"));
    let missing: Vec<_> = served.difference(&documented).collect();
    let unknown: Vec<_> = documented.difference(&served).collect();
    assert!(
        missing.is_empty() && unknown.is_empty(),
        "edit src/openapi.json: not described {missing:?}, described but not served {unknown:?}"
    );
}

#[tokio::test]
async fn the_reference_page_loads_nothing_from_elsewhere() {
    let server = Running::start(&[]).await;
    let page = reqwest::get(server.url("/reference")).await.unwrap();
    assert_eq!(page.status(), 200);
    let policy = page.headers()["content-security-policy"].to_str().unwrap();
    assert!(policy.starts_with("default-src 'none'; connect-src 'self';"));
    let html = page.text().await.unwrap();
    assert!(html.contains("fetch('/openapi.json')"));
    assert!(!html.contains("http://") && !html.contains("https://"));
    let served = reqwest::get(server.url("/openapi.json")).await.unwrap();
    assert_eq!(served.headers()["content-type"], "application/json");
    assert_eq!(served.json::<Value>().await.unwrap(), description());
    server.stop().await;
}

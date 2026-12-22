use crate::support::{Audience, id};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sqlx::Row;
use std::io::{Cursor, Write};
use zip::{ZipWriter, write::SimpleFileOptions};

const TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#;
const ROOT: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
const STYLES: &str = r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>"#;

fn archive(parts: &[(&str, &str)]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in parts {
        writer
            .start_file(*name, SimpleFileOptions::default())
            .unwrap();
        writer.write_all(content.as_bytes()).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn workbook(sheets: &[(&str, &str)]) -> Vec<u8> {
    let mut listed = String::new();
    let mut links = String::new();
    let mut parts = vec![
        ("[Content_Types].xml".to_owned(), TYPES.to_owned()),
        ("_rels/.rels".to_owned(), ROOT.to_owned()),
        ("xl/styles.xml".to_owned(), STYLES.to_owned()),
    ];
    for (index, (name, rows)) in sheets.iter().enumerate() {
        let n = index + 1;
        listed.push_str(&format!(
            r#"<sheet name="{name}" sheetId="{n}" r:id="s{n}"/>"#
        ));
        links.push_str(&format!(
            r#"<Relationship Id="s{n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{n}.xml"/>"#
        ));
        parts.push((
            format!("xl/worksheets/sheet{n}.xml"),
            format!(
                r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{rows}</sheetData></worksheet>"#
            ),
        ));
    }
    links.push_str(r#"<Relationship Id="st" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>"#);
    parts.push((
        "xl/workbook.xml".to_owned(),
        format!(
            r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>{listed}</sheets></workbook>"#
        ),
    ));
    parts.push((
        "xl/_rels/workbook.xml.rels".to_owned(),
        format!(
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{links}</Relationships>"#
        ),
    ));
    let parts: Vec<(&str, &str)> = parts
        .iter()
        .map(|(name, content)| (name.as_str(), content.as_str()))
        .collect();
    archive(&parts)
}

fn cell(at: &str, text: &str) -> String {
    format!(r#"<c r="{at}" t="inlineStr"><is><t>{text}</t></is></c>"#)
}

fn source(format: &str, data: &str) -> Value {
    json!({"source": {"format": format, "data": data}})
}

fn excel(data: &[u8]) -> Value {
    source("xlsx", &STANDARD.encode(data))
}

async fn preview(app: &Audience, body: Value) -> Value {
    app.request("POST", "/v1/contacts/import/preview", Some(body), 201)
        .await
}

async fn import(app: &Audience, body: Value, status: u16) -> Value {
    app.request("POST", "/v1/contacts/import", Some(body), status)
        .await
}

async fn refused(app: &Audience, body: Value, status: u16, reason: &str) {
    let answer = app
        .request("POST", "/v1/contacts/import/preview", Some(body), status)
        .await;
    let message = answer["message"].as_str().unwrap();
    assert!(message.contains(reason), "{message} has no {reason}");
}

async fn saved(app: &Audience) -> Vec<(String, String, bool)> {
    sqlx::query_as("select email, first_name, unsubscribed from contacts order by email")
        .fetch_all(&app.app.db)
        .await
        .unwrap()
}

async fn count(app: &Audience, table: &str) -> i64 {
    sqlx::query(sqlx::AssertSqlSafe(format!("select count(*) from {table}")))
        .fetch_one(&app.app.db)
        .await
        .unwrap()
        .get(0)
}

#[tokio::test]
async fn text_files_are_read_and_bounded() {
    let app = Audience::new().await;
    let csv = "\u{feff}Email,Name\r\n\r\na@example.org,\"A, \"\"Great\"\"\r\nPerson\"\r\n";
    let found = preview(&app, source("csv", csv)).await;
    assert_eq!(found["headers"], json!(["Email", "Name"]));
    assert_eq!(
        found["sample"],
        json!([["a@example.org", "A, \"Great\"\r\nPerson"]])
    );
    let tsv = "Email\tName\na@example.org\t\"A\tPerson\"";
    let found = preview(&app, source("tsv", tsv)).await;
    assert_eq!(found["sample"], json!([["a@example.org", "A\tPerson"]]));
    for data in [
        "email,email\na@x.com,b@x.com",
        "email, email\na@x.com,b@x.com",
        "email,\na@x.com,A",
        "email\n\"a@x.com",
        "email\n\"done\"bad",
        "constructor\nvalue",
    ] {
        refused(&app, source("csv", data), 422, "").await;
    }
    let long = format!("email\n{}", "a".repeat(4001));
    refused(&app, source("csv", &long), 422, "4,000").await;
    let wide: Vec<String> = (0..101).map(|n| format!("c{n}")).collect();
    refused(&app, source("csv", &wide.join(",")), 422, "100").await;
    let tall = format!("email\n{}", "a@x.com\n".repeat(5001));
    refused(&app, source("csv", &tall), 422, "5,000").await;
    refused(&app, source("csv", &"é".repeat(1_048_577)), 422, "2 MiB").await;
}

#[tokio::test]
async fn json_rows_are_flattened_and_nested_values_refused() {
    let app = Audience::new().await;
    let data = json!([
        {"email": "a@example.org", "properties": {"seats": 2}, "unsubscribed": false},
        {"email": "b@example.org", "first_name": "Bee", "properties": {"active": true}},
    ]);
    let found = preview(&app, source("json", &data.to_string())).await;
    assert_eq!(
        found["headers"],
        json!([
            "email",
            "properties.seats",
            "unsubscribed",
            "first_name",
            "properties.active"
        ])
    );
    assert_eq!(
        found["sample"],
        json!([
            ["a@example.org", "2", "false", "", ""],
            ["b@example.org", "", "", "Bee", "true"]
        ])
    );
    for data in [
        "{}",
        "[]",
        "[null]",
        r#"[{"email":"a@x.com","__proto__":{"x":true}}]"#,
        r#"[{"email":"a@x.com","properties":{"constructor":"x"}}]"#,
        r#"[{"email":"a@x.com","name":{"first":"A"}}]"#,
        r#"[{"email":"a@x.com","properties":{"x":1},"properties.x":2}]"#,
        r#"[{"email":"a@x.com","value":1e999}]"#,
    ] {
        refused(&app, source("json", data), 422, "").await;
    }
}

#[tokio::test]
async fn excel_sheets_are_read_with_their_types() {
    let app = Audience::new().await;
    let header = |names: &[(&str, &str)]| {
        let cells: String = names.iter().map(|(at, text)| cell(at, text)).collect();
        format!(r#"<row r="1">{cells}</row>"#)
    };
    let first = format!(
        r#"{}<row r="2">{}<c r="B2" t="inlineStr"><is><r><t>First</t></r><r><t xml:space="preserve"> Person</t></r></is></c><c r="C2" s="1"><v>46023</v></c></row>"#,
        header(&[("A1", "Email"), ("B1", "Name"), ("C1", "Birthday")]),
        cell("A2", "first@example.org"),
    );
    let second = format!(
        r#"{}<row r="2">{}<c r="B2" t="b"><v>1</v></c></row><row r="3">{}</row>"#,
        header(&[("A1", "Email"), ("B1", "Optout")]),
        cell("A2", "second@example.org"),
        cell("A3", "third@example.org"),
    );
    let data = workbook(&[("First", &first), ("Second", &second)]);
    let found = preview(&app, excel(&data)).await;
    assert_eq!(found["sheets"], json!(["First", "Second"]));
    assert_eq!(found["sheet"], "First");
    assert_eq!(
        found["sample"],
        json!([[
            "first@example.org",
            "First Person",
            "2026-01-01T00:00:00.000Z"
        ]])
    );
    let mut chosen = excel(&data);
    chosen["source"]["sheet"] = json!("Second");
    let found = preview(&app, chosen.clone()).await;
    assert_eq!(
        found["sample"],
        json!([["second@example.org", "true"], ["third@example.org", ""]])
    );
    chosen["source"]["sheet"] = json!("Missing");
    refused(&app, chosen, 422, "Selected Excel sheet").await;
}

#[tokio::test]
async fn unsafe_workbooks_are_refused_before_they_are_opened() {
    let app = Audience::new().await;
    let row = |inside: &str| format!(r#"<row r="1">{}</row>{inside}"#, cell("A1", "email"));
    let formula =
        row(r#"<row r="2"><c r="A2" t="str"><f>"a@x.com"</f><v>a@example.org</v></c></row>"#);
    refused(&app, excel(&workbook(&[("A", &formula)])), 422, "formulas").await;
    refused(&app, source("xlsx", "%%%="), 422, "base64").await;
    let sheet = "xl/worksheets/sheet1.xml";
    let many_sheets = format!("<workbook>{}</workbook>", r#"<sheet name="A"/>"#.repeat(21));
    let many_styles = format!(
        "<styleSheet><cellXfs>{}</cellXfs></styleSheet>",
        "<xf/>".repeat(10_001)
    );
    let huge = "x".repeat(17 * 1024 * 1024);
    for (name, content, reason) in [
        ("xl/sharedStrings.xml", huge.as_str(), "16 MiB"),
        (
            "xl/workbook.xml",
            r#"<!DOCTYPE x [<!ENTITY e "x">]><workbook/>"#,
            "XML",
        ),
        ("xl/vbaProject.bin", "macro", "macros"),
        (
            sheet,
            r#"<worksheet><row r="1000000000"><c r="A1000000000"/></row></worksheet>"#,
            "5,001",
        ),
        (
            sheet,
            r#"<worksheet><cols><col min="1" max="1000000000"/></cols></worksheet>"#,
            "100 columns",
        ),
        (
            sheet,
            r#"<worksheet><row r="&#53;00000000"/></worksheet>"#,
            "",
        ),
        (
            sheet,
            r#"<worksheet><row r="2"><c r="&#88;FD2"/></row></worksheet>"#,
            "",
        ),
        (
            sheet,
            r#"<worksheet><cols><col min="1" max="&#49;00000000"/></cols></worksheet>"#,
            "",
        ),
        (
            sheet,
            r#"<worksheet><cols><col min="+1000000000" max="1"/></cols></worksheet>"#,
            "",
        ),
        (
            sheet,
            r#"<worksheet><mergeCell ref="A1:B1"/></worksheet>"#,
            "merged cells",
        ),
        (
            "xl/workbook.xml",
            r#"<workbook><sheets><sheet name="A" sheetId="&#49;000000000"/></sheets></workbook>"#,
            "worksheet IDs",
        ),
        ("xl/workbook.xml", &many_sheets, "20 sheets"),
        ("xl/styles.xml", &many_styles, "style records"),
        (
            "xl/worksheets/sheet1.xml.extra",
            r#"<worksheet><row r="999999999"/></worksheet>"#,
            "ambiguous XML part",
        ),
        (
            "xl/workbook.xml",
            r#"<workbook><definedNames><definedName name="A">B!$A$1</definedName></definedNames></workbook>"#,
            "named ranges",
        ),
    ] {
        refused(&app, excel(&archive(&[(name, content)])), 422, reason).await;
    }
    let mut broken = archive(&[("xl/workbook.xml", "<workbook/>")]);
    let central = broken
        .windows(4)
        .position(|bytes| bytes == [0x50, 0x4b, 0x01, 0x02])
        .unwrap();
    broken[central + 16..central + 20].fill(0);
    refused(&app, excel(&broken), 422, "checksum").await;
}

#[tokio::test]
async fn a_preview_writes_nothing_and_bounds_its_errors() {
    let app = Audience::new().await;
    let mut body = source(
        "csv",
        &format!("email\na@example.org\n{}", "invalid\n".repeat(75)),
    );
    body["mapping"] = json!({"email": "email"});
    let checked = preview(&app, body.clone()).await["validation"].clone();
    assert_eq!(
        (&checked["valid"], &checked["error_count"]),
        (&json!(1), &json!(75))
    );
    assert_eq!(checked["errors"].as_array().unwrap().len(), 50);
    assert_eq!(checked["errors"][0]["row"], 3);
    body["list_name"] = json!("Never made");
    let answer = import(&app, body, 422).await;
    assert!(
        answer["message"]
            .as_str()
            .unwrap()
            .contains("75 invalid rows")
    );
    assert_eq!(count(&app, "contacts").await, 0);
    assert_eq!(count(&app, "contact_lists").await, 0);
}

#[tokio::test]
async fn invalid_rows_are_named_and_skipped_only_when_asked() {
    let app = Audience::new().await;
    let mut body = source(
        "csv",
        "Email,Name,Optout\ngood@example.org,Good,no\nleft@example.org,Left,Yes\nnot-an-email,Bad,no\n,Empty,no\nwide@example.org,Wide,no,extra\nmaybe@example.org,Maybe,perhaps",
    );
    body["mapping"] = json!({"Email": "email", "Name": "first_name", "Optout": "unsubscribed"});
    let checked = preview(&app, body.clone()).await["validation"].clone();
    assert_eq!(
        checked["errors"],
        json!([
            {"row": 4, "message": "“not-an-email” is not a valid email address"},
            {"row": 5, "message": "The email address is missing"},
            {"row": 6, "message": "This row has 4 columns, but the header has 3"},
            {"row": 7, "message": "Unsubscribed must be yes or no"},
        ])
    );
    import(&app, body.clone(), 422).await;
    body["skip_invalid"] = json!(true);
    let done = import(&app, body, 201).await;
    assert_eq!(
        (
            &done["imported"],
            &done["skipped_invalid"],
            &done["opt_outs_kept"]
        ),
        (&json!(2), &json!(4), &json!(1))
    );
    assert_eq!(
        saved(&app).await,
        [
            ("good@example.org".into(), "Good".into(), false),
            ("left@example.org".into(), "Left".into(), true),
            ("maybe@example.org".into(), String::new(), true),
        ]
    );
    let mut empty = source("csv", "Email\nbad");
    empty["mapping"] = json!({"Email": "email"});
    empty["skip_invalid"] = json!(true);
    let answer = import(&app, empty, 422).await;
    assert!(answer["message"].as_str().unwrap().contains("No row"));
}

#[tokio::test]
async fn every_opt_out_of_a_skipped_row_is_kept() {
    let app = Audience::new().await;
    app.define("seats", "number").await;
    app.contact("known@example.org", json!({"first_name": "Known"}))
        .await;
    let rows = [
        "known@example.org,Changed,many,yes",
        "words@example.org,Words,1,Opted out",
        "twice@example.org,Twice,1,no",
        "Twice@example.org,Twice,many,yes",
        "before@example.org,Before,many,yes",
        "before@example.org,Before,1,no",
        "stays@example.org,Stays,many,no",
        "blank@example.org,Blank,many,",
        "short@example.org,yes",
        "plain@example.org,Plain",
        "Comma, Name,shifted@example.org,1,yes",
        "broken,Broken,1,yes",
    ];
    let mut body = source(
        "csv",
        &format!("Email,Name,Seats,Optout\n{}", rows.join("\n")),
    );
    body["mapping"] = json!({"Email": "email", "Name": "first_name", "Seats": "properties.seats", "Optout": "unsubscribed"});
    let checked = preview(&app, body.clone()).await["validation"].clone();
    assert_eq!(
        (
            &checked["valid"],
            &checked["error_count"],
            &checked["opt_outs"]
        ),
        (&json!(2), &json!(10), &json!(6))
    );
    body["list_name"] = json!("Mixed");
    body["skip_invalid"] = json!(true);
    let done = import(&app, body, 201).await;
    assert_eq!(
        (&done["imported"], &done["opt_outs_kept"]),
        (&json!(2), &json!(6))
    );
    let expected = [
        ("before@example.org", "Before"),
        ("known@example.org", "Known"),
        ("shifted@example.org", ""),
        ("short@example.org", ""),
        ("twice@example.org", "Twice"),
        ("words@example.org", ""),
    ]
    .map(|(email, name)| (email.to_owned(), name.to_owned(), true));
    assert_eq!(saved(&app).await, expected);
    assert_eq!(count(&app, "contact_list_members").await, 2);
}

#[tokio::test]
async fn a_list_is_reused_and_an_opt_out_survives() {
    let app = Audience::new().await;
    let mapping = json!({"Email": "email", "Name": "first_name", "Optout": "unsubscribed"});
    let mut body = source(
        "csv",
        "Email,Name,Optout\nA@example.org,A,false\na@example.org,A new,true\nb@example.org,B,false",
    );
    body["mapping"] = mapping.clone();
    body["list_name"] = json!("Launch");
    let first = import(&app, body, 201).await;
    assert_eq!(
        (&first["created"], &first["duplicates"]),
        (&json!(2), &json!(1))
    );
    let mut body = source("tsv", "Email\tName\tOptout\na@example.org\tLater\tfalse");
    body["mapping"] = mapping;
    body["list_name"] = json!("Launch");
    let next = import(&app, body, 201).await;
    assert_eq!(next["list_id"], first["list_id"]);
    assert_eq!((&next["created"], &next["updated"]), (&json!(0), &json!(1)));
    assert_eq!(
        saved(&app).await[0],
        ("a@example.org".into(), "Later".into(), true)
    );
    assert_eq!(count(&app, "contact_list_members").await, 2);

    let gone = id(&app.get("/contacts/b@example.org").await);
    app.request("DELETE", &format!("/v1/contacts/{gone}"), None, 200)
        .await;
    let mut body = source(
        "json",
        r#"[{"email":"a@example.org"},{"email":"b@example.org"}]"#,
    );
    body["mapping"] = json!({"email": "email"});
    let checked = preview(&app, body.clone()).await["validation"].clone();
    assert_eq!(
        (&checked["existing"], &checked["skipped_deleted"]),
        (&json!(1), &json!(1))
    );
    let done = import(&app, body.clone(), 201).await;
    assert_eq!(
        (&done["updated"], &done["skipped_deleted"]),
        (&json!(1), &json!(1))
    );
    assert_eq!(saved(&app).await[0].1, "Later");

    body["list_id"] = first["list_id"].clone();
    let stranger = app.stranger().await;
    let status = app
        .status_with(&stranger, "POST", "/v1/contacts/import", Some(body.clone()))
        .await;
    assert_eq!(status, 404);
    body["list_name"] = json!("Both");
    import(&app, body, 400).await;
}

#[tokio::test]
async fn properties_are_checked_and_the_old_body_still_works() {
    let app = Audience::new().await;
    let mut body = source(
        "json",
        r#"[{"email":"a@example.org","properties":{"seats":2}},{"email":"b@example.org","properties":{"seats":"many"}}]"#,
    );
    body["mapping"] = json!({"email": "email", "properties.seats": "properties.seats"});
    let answer = import(&app, body.clone(), 422).await;
    assert!(
        answer["message"]
            .as_str()
            .unwrap()
            .contains("Define contact property")
    );
    app.define("seats", "number").await;
    let answer = import(&app, body, 422).await;
    assert!(answer["message"].as_str().unwrap().contains("seats"));
    assert_eq!(count(&app, "contacts").await, 0);

    let old =
        json!({"csv": "Email\na@example.org\nA@example.org", "mapping": {" Email ": "email"}});
    assert_eq!(
        import(&app, old, 201).await,
        json!({"imported": 1, "duplicates": 1})
    );
    let twice = json!({"csv": "Email\nc@example.org", "mapping": {"Email": "email", " Email ": "first_name"}});
    let answer = import(&app, twice, 422).await;
    assert!(
        answer["message"]
            .as_str()
            .unwrap()
            .contains("distinct after trimming")
    );
}

use flare_sdk::{EmailFilter, ExportFormat, Flare, List, Selection, Trigger};

#[tokio::main]
async fn main() -> flare_sdk::Result<()> {
    let flare = Flare::from_env()?;

    let scheduled = EmailFilter {
        status: Some("scheduled".into()),
        ..EmailFilter::default()
    };
    let selection = Selection::matching(scheduled);
    let waiting = flare.emails().count_cancelable(selection.clone()).await?;
    println!("{waiting} scheduled emails");
    if waiting > 0 {
        let canceled = flare.emails().cancel_many(selection).await?;
        println!("{} canceled", canceled.data.len());
    }

    let everything = EmailFilter::default();
    let mut export = flare
        .emails()
        .export(ExportFormat::Csv, &everything)
        .await?;
    let mut size = 0;
    while let Some(part) = export.chunk().await? {
        size += part.len();
    }
    println!("{size} bytes of CSV");

    let trigger = Trigger::new("welcome", "demo-subscriber").value("name", "Ann");
    let started = flare.workflows().trigger(trigger).await?;
    println!("started {}", started.transaction_id);
    for run in flare.workflows().runs("welcome", List::new()).await?.data {
        println!("{} {}", run.id, run.status);
    }
    Ok(())
}

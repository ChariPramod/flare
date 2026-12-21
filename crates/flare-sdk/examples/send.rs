use flare_sdk::{Email, Flare};

#[tokio::main]
async fn main() -> flare_sdk::Result<()> {
    let flare = Flare::from_env()?;
    let email = Email::new("Acme <hello@example.com>", "you@example.com")
        .subject("Hello from Rust")
        .html("<p>It works</p>")
        .tag("source", "example");
    let sent = flare.emails().send(email).await?;
    let details = flare.emails().get(&sent.id).await?;
    println!("{} {:?}", details.id, details.last_event);
    Ok(())
}

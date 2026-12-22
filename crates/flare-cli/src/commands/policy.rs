use super::get;
use crate::output::{Output, fields, text, time};
use anyhow::Result;
use flare_sdk::Flare;

pub async fn run(flare: &Flare, output: Output) -> Result<()> {
    let policy = get(flare, "/v1/sending-policy").await?;
    output.show(&policy, |policy| {
        let usage = &policy["usage"];
        let feedback = &policy["feedback"];
        let marketing = if policy["marketing_enabled"] == true {
            "allowed"
        } else {
            "not allowed"
        };
        fields(&[
            ("state", text(&policy["state"]).replace('_', " ")),
            ("suspended", text(&policy["suspension_reason"])),
            ("daily limit", text(&policy["daily_limit"])),
            ("sent in 24 hours", text(&usage["sent_24h"])),
            ("reserved", text(&usage["reserved"])),
            ("per minute", text(&policy["per_minute_limit"])),
            ("marketing", marketing.into()),
            ("hard bounces", text(&feedback["hard_bounces"])),
            ("complaints", text(&feedback["complaints"])),
            ("reviewed", time(&policy["reviewed_at"])),
        ])
    });
    Ok(())
}

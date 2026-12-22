use crate::{App, Tenant, crypto::hmac_sha256, db::Tx};
use std::collections::HashSet;

const PURPOSE: &[u8] = b"flare-opt-outs-v1";

fn hashes<A: AsRef<str>>(app: &App, tenant: Tenant, addresses: &[A]) -> Vec<Vec<u8>> {
    let key = hmac_sha256(app.config.encryption_key.as_bytes(), &[PURPOSE]);
    addresses
        .iter()
        .map(|address| {
            hmac_sha256(
                &key,
                &[
                    tenant.org_id.as_bytes(),
                    tenant.environment_id.as_bytes(),
                    address.as_ref().to_lowercase().as_bytes(),
                ],
            )
        })
        .collect()
}

pub async fn remember<A: AsRef<str>>(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    addresses: &[A],
) -> sqlx::Result<()> {
    sqlx::query(
        "insert into contact_opt_outs(org_id, environment_id, address_hash)
         select $1, $2, hash from unnest($3::bytea[]) as hash on conflict do nothing",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(hashes(app, tenant, addresses))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn remembered<A: AsRef<str>>(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    addresses: &[A],
) -> sqlx::Result<Vec<bool>> {
    let hashes = hashes(app, tenant, addresses);
    let known: HashSet<Vec<u8>> = sqlx::query_scalar(
        "select address_hash from contact_opt_outs
         where org_id = $1 and environment_id = $2 and address_hash = any($3)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&hashes)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    Ok(hashes.iter().map(|hash| known.contains(hash)).collect())
}

pub async fn is_remembered(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    address: &str,
) -> sqlx::Result<bool> {
    Ok(remembered(app, tx, tenant, &[address]).await? == [true])
}

pub async fn forget(app: &App, tx: &mut Tx, tenant: Tenant, address: &str) -> sqlx::Result<()> {
    sqlx::query(
        "delete from contact_opt_outs
         where org_id = $1 and environment_id = $2 and address_hash = any($3)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(hashes(app, tenant, &[address]))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

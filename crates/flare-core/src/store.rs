use crate::{auth::Tenant, config::StorageConfig, crypto::sha256_hex, db::Tx};
use anyhow::{Context, Result, bail, ensure};
use bytes::Bytes;
use object_store::{
    Attribute, Attributes, ObjectStore, ObjectStoreExt, PutOptions, PutPayload,
    aws::AmazonS3Builder, local::LocalFileSystem, memory::InMemory, path::Path,
};
use sqlx::PgPool;
use std::sync::Arc;
use url::Url;
use uuid::Uuid;

#[derive(Clone)]
pub struct Store {
    inner: Arc<dyn ObjectStore>,
    identity: Option<String>,
    content_types: bool,
}

#[derive(Clone, Debug)]
pub struct Upload {
    pub key: String,
    journal_id: Option<Uuid>,
}

fn s3_identity(endpoint: Option<&str>, region: &str, bucket: &str) -> Result<String> {
    let fallback = format!("https://s3.{region}.amazonaws.com");
    let mut url = Url::parse(endpoint.unwrap_or(&fallback)).context("S3_ENDPOINT is invalid")?;
    let path = url.path().trim_end_matches('/').to_owned();
    url.set_path(if path.is_empty() { "/" } else { &path });
    Ok(sha256_hex(serde_json::to_string(&[
        url.as_str(),
        region,
        bucket,
    ])?))
}

fn check_key(tenant: Tenant, key: &str) -> Result<()> {
    let prefix = format!("{}/{}/", tenant.org_id, tenant.environment_id);
    let clean = key
        .split('/')
        .all(|part| !part.is_empty() && part != "." && part != "..");
    let allowed = key
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"._/-".contains(&byte));
    ensure!(
        key.starts_with(&prefix) && key.len() <= 1024 && clean && allowed,
        "upload key must belong to its tenant"
    );
    Ok(())
}

impl Store {
    pub fn new(config: &StorageConfig) -> Result<Self> {
        match config {
            StorageConfig::S3 {
                endpoint,
                region,
                bucket,
                access_key,
                secret_key,
            } => {
                let mut builder = AmazonS3Builder::new()
                    .with_region(region)
                    .with_bucket_name(bucket)
                    .with_access_key_id(access_key)
                    .with_secret_access_key(secret_key)
                    .with_virtual_hosted_style_request(false);
                if let Some(endpoint) = endpoint {
                    builder = builder
                        .with_endpoint(endpoint.trim_end_matches('/'))
                        .with_allow_http(endpoint.starts_with("http://"));
                }
                Ok(Self {
                    inner: Arc::new(builder.build()?),
                    identity: Some(s3_identity(endpoint.as_deref(), region, bucket)?),
                    content_types: true,
                })
            }
            StorageConfig::Files(directory) => {
                std::fs::create_dir_all(directory)
                    .with_context(|| format!("could not create {}", directory.display()))?;
                let directory = directory.canonicalize()?;
                Ok(Self {
                    inner: Arc::new(LocalFileSystem::new_with_prefix(&directory)?),
                    identity: Some(sha256_hex(format!("file:{}", directory.display()))),
                    content_types: false,
                })
            }
            StorageConfig::Memory => Ok(Self {
                inner: Arc::new(InMemory::new()),
                identity: None,
                content_types: false,
            }),
        }
    }

    pub async fn upload(
        &self,
        db: &PgPool,
        tenant: Tenant,
        key: &str,
        body: impl Into<Bytes>,
        content_type: &str,
    ) -> Result<Upload> {
        check_key(tenant, key)?;
        let journal_id = match &self.identity {
            Some(identity) => {
                let id = Uuid::new_v4();
                sqlx::query(
                    "insert into object_uploads(id, org_id, environment_id, storage_identity, object_key)
                     values ($1, $2, $3, $4, $5)",
                )
                .bind(id)
                .bind(tenant.org_id)
                .bind(tenant.environment_id)
                .bind(identity)
                .bind(key)
                .execute(db)
                .await?;
                Some(id)
            }
            None => None,
        };
        let mut options = PutOptions::default();
        if self.content_types {
            options.attributes =
                Attributes::from_iter([(Attribute::ContentType, content_type.to_owned())]);
        }
        self.inner
            .put_opts(&Path::parse(key)?, PutPayload::from(body.into()), options)
            .await?;
        Ok(Upload {
            key: key.to_owned(),
            journal_id,
        })
    }

    pub async fn adopt(&self, tx: &mut Tx, upload: &Upload) -> Result<()> {
        let Some(id) = upload.journal_id else {
            return Ok(());
        };
        let adopted = sqlx::query(
            "update object_uploads set state = 'adopted', adopted_at = now()
             where id = $1 and state = 'prepared'",
        )
        .bind(id)
        .execute(&mut **tx)
        .await?
        .rows_affected();
        ensure!(adopted == 1, "upload intent is no longer available");
        Ok(())
    }

    pub async fn get(&self, key: &str, limit: usize) -> Result<Bytes> {
        let object = self.inner.get(&Path::parse(key)?).await?;
        if object.meta.size > limit as u64 {
            bail!("stored object exceeds the {limit} byte limit");
        }
        Ok(object.bytes().await?)
    }

    pub async fn remove(&self, key: &str) -> Result<()> {
        match self.inner.delete(&Path::parse(key)?).await {
            Ok(()) | Err(object_store::Error::NotFound { .. }) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    pub async fn ready(&self) -> Result<()> {
        match self.inner.head(&Path::from("flare-readiness-probe")).await {
            Ok(_) | Err(object_store::Error::NotFound { .. }) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }

    pub fn identity(&self) -> Option<&str> {
        self.identity.as_deref()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_matches_the_typescript_api() {
        assert_eq!(
            s3_identity(Some("http://minio:9000"), "us-east-1", "flare").unwrap(),
            "5e7bc41350e1a020c597a4699d6f13e7972e98a6217bbe404e334380d2101565"
        );
    }

    #[test]
    fn keys_outside_the_tenant_are_refused() {
        let tenant = Tenant {
            org_id: Uuid::nil(),
            environment_id: Uuid::nil(),
        };
        let prefix = format!("{}/{}", Uuid::nil(), Uuid::nil());
        assert!(check_key(tenant, &format!("{prefix}/a/message.eml")).is_ok());
        assert!(check_key(tenant, "other/message.eml").is_err());
        assert!(check_key(tenant, &format!("{prefix}/../x")).is_err());
        assert!(check_key(tenant, &format!("{prefix}//x")).is_err());
    }
}

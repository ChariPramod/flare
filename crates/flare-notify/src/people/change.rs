use super::invalid;
use crate::{
    audience::Subscriber,
    model::{Profile, default_locale, default_timezone},
};
use flare_core::{ApiError, Result, db::Tx, input::nullable};
use serde::Deserialize;
use serde_json::{Map, Value, json};

type Given<T> = Option<Option<T>>;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    #[serde(default, deserialize_with = "nullable")]
    first_name: Given<String>,
    #[serde(default, deserialize_with = "nullable")]
    last_name: Given<String>,
    #[serde(default, deserialize_with = "nullable")]
    email: Given<String>,
    #[serde(default, deserialize_with = "nullable")]
    phone: Given<String>,
    #[serde(default, deserialize_with = "nullable")]
    avatar: Given<String>,
    #[serde(default, deserialize_with = "nullable")]
    locale: Given<String>,
    #[serde(default, deserialize_with = "nullable")]
    timezone: Given<String>,
    #[serde(default, deserialize_with = "nullable")]
    data: Given<Map<String, Value>>,
}

impl Change {
    fn check(&self, id: &str) -> Result<()> {
        let profile = Profile {
            subscriber_id: id.to_owned(),
            first_name: self.first_name.clone().flatten(),
            last_name: self.last_name.clone().flatten(),
            email: self.email.clone().flatten(),
            phone: self.phone.clone().flatten(),
            avatar: self.avatar.clone().flatten(),
            locale: self.locale.clone().flatten(),
            timezone: self.timezone.clone().flatten(),
            data: None,
        };
        profile.check().map_err(invalid)
    }

    fn apply(self, profile: &mut Map<String, Value>) {
        for (name, given) in [
            ("firstName", self.first_name),
            ("lastName", self.last_name),
            ("email", self.email),
            ("phone", self.phone),
            ("avatar", self.avatar),
            ("locale", self.locale),
            ("timezone", self.timezone),
        ] {
            match given {
                None => {}
                Some(Some(value)) => {
                    profile.insert(name.into(), value.into());
                }
                Some(None) => {
                    profile.remove(name);
                }
            }
        }
        for (name, default) in [
            ("locale", default_locale()),
            ("timezone", default_timezone()),
        ] {
            profile
                .entry(name)
                .or_insert_with(|| Value::String(default));
        }
        match self.data {
            None => {}
            Some(None) => {
                profile.insert("data".into(), json!({}));
            }
            Some(Some(changes)) => {
                let mut data = profile
                    .get("data")
                    .and_then(Value::as_object)
                    .cloned()
                    .unwrap_or_default();
                for (name, value) in changes {
                    match value {
                        Value::Null => data.remove(&name),
                        value => data.insert(name, value),
                    };
                }
                profile.insert("data".into(), Value::Object(data));
            }
        }
    }

    pub async fn save(self, tx: &mut Tx, id: &str) -> Result<Subscriber> {
        self.check(id)?;
        let profile: Value = sqlx::query_scalar(
            "select profile from subscribers where subscriber_id = $1 for update",
        )
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Subscriber"))?;
        let mut profile = profile.as_object().cloned().unwrap_or_default();
        self.apply(&mut profile);
        Ok(sqlx::query_as(
            "update subscribers set profile = $2, updated_at = now() where subscriber_id = $1 returning *",
        )
        .bind(id)
        .bind(Value::Object(profile))
        .fetch_one(&mut **tx)
        .await?)
    }
}

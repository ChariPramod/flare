# How an email is sent

Every email takes the same way, whether it comes from the API, SMTP, a workflow, a campaign, an automation or a forwarding rule. [Approval, limits and transports](sender-reputation.md) decide whether it may leave.

## Accepting

Flare checks the request, the sender's domain, the limits and the suppressions. It then stores the email, its recipients and the webhook event in one transaction, and only after that answers with an id. An email with an id is not lost when a server stops.

- `POST /emails` sends one email, `POST /emails/batch` up to 100. In a strict batch one mistake refuses all of them; `validation: "permissive"` accepts the correct ones and lists the others.
- At most 50 recipients for one email, counting To, Cc and Bcc.
- Attachments come as base64 in `content` or as an address in `path`. Flare downloads only from public addresses, without redirects. The limits are `MAIL_ATTACHMENT_MAX_BYTES` (10 MiB together), `MAIL_MIME_MAX_BYTES` (25 MiB for the finished email) and `API_BODY_LIMIT` (40 MB for the request).
- `scheduled_at` takes a time with an offset, or words such as `in 2 hours`, up to 30 days ahead.
- `Idempotency-Key` makes a repeated request safe for 24 hours: the same key returns the same id. The same key with other content is refused.

An email can be changed or canceled until its first attempt starts.

## Signing

Flare builds the finished email once, signs it with the DKIM key of the domain and stores it. All attempts send these same bytes. Bcc recipients are not visible in it. Turn off everything at a provider that changes content, such as its own link tracking, or the signature breaks.

## Attempts

An attempt has one of four results:

| Result           | What happens                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Accepted         | The status is `sent`. A later report from the provider makes it `delivered`, `bounced` or `complained`                            |
| Refused for now  | Tried again after 1, 5 and 15 minutes, then with longer pauses for about two days. After four attempts the next transport is used |
| Refused for good | The email fails for this recipient                                                                                                |
| Unknown          | The connection ended after the content was sent. The email is marked as failed and never sent again by itself                     |

If a server accepts only some recipients, only the others are tried again. Suppressions are checked before each attempt.

### Encryption

A domain can require TLS to the recipient. Flare then uses only a transport that can guarantee it: `direct`, an SES configuration set with `TlsPolicy` `REQUIRE`, or an SMTP service for which you state `delivery_tls_required`. Postal cannot guarantee it for one email and is not used for such a domain.

## Bounces, complaints and suppressions

A permanent bounce, a bounce whose reason is unknown, or a complaint puts the address on the suppression list of the organization. So do three temporary bounces of different emails within seven days. A refusal because of your reputation or content does not. Flare then sends nothing more to it, from any environment.

## Domains and tracking

A new domain gets its own DKIM key. The **Domains** page shows the records to publish; `flare domains dns example.com` does the same on the command line. Flare checks verified domains again regularly. A domain that loses its records cannot send until they are back.

Tracking of opens and clicks is off until you turn it on for a domain. It needs a CNAME from the tracking name to the API, with HTTPS. The links work for 90 days. Opens and clicks are estimates: mail programs and filters open links too, and Flare marks the ones it recognizes.

<a id="provider-setup"></a>

## Provider setup

Each provider is an entry in `MAIL_TRANSPORTS`; the [sender guide](sender-reputation.md#configure-named-transport-instances) lists the fields. `INSTANCE` below is its `id`.

**Postal.** Create an organization, a mail server and an API credential in Postal, and allow your domain there. Publish the records of Flare and those of Postal's return path. Add a webhook to `http://flare-server:4000/v1/events/postal/INSTANCE`. Postal signs it with its own key; put the public key where the entry's `webhook_public_key_env` points. Postal calls `flare-server` only because `ops/postal/setup.sh` allows it in Postal's configuration.

**Amazon SES.** Verify the domain in SES, leave its sandbox, and create a configuration set. Send its events to an SNS topic, and subscribe `https://API-HOST/v1/events/sns/INSTANCE` to it. Flare checks the signature of Amazon and confirms the subscription. The credentials need the right to send, to read the configuration set, and `ses:GetEmailIdentity`.

**Any SMTP service.** Set the server, port and credentials. Flare gets no reports from it, so the status stays `sent`, and bounces must arrive as email.

**Direct.** Flare delivers to the mail servers of the recipients. This needs outgoing port 25, reverse DNS for each address, and patience: a new address has no reputation.

`POST /v1/events/postal` and `POST /v1/events/sns` without an id accept reports for emails that an older version sent without named transports. They use `POSTAL_WEBHOOK_PUBLIC_KEY` and `SES_SNS_TOPIC_ARNS`.

## Sending over SMTP

Applications that can only use SMTP connect to `SUBMISSION_SMTP_PORT` with STARTTLS, the user `resend` and an API key as the password. The email takes the same way as one from the API. Recipients that are in the envelope but not in the headers stay hidden.

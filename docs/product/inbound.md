# Received email

Flare can receive the mail of your domains. Read it under **Received email**, get a webhook for each message, forward it, or answer it in a shared inbox.

## Two ways in

**Directly.** Set `INBOUND_SMTP_PORT`, and Flare is the mail server. The MX record of the domain points to `MAIL_RECEIVING_HOST`, and port 25 of that name must reach the port. On the staging host, `ops/staging/smtp.yml` publishes it. Mail for a domain that does not receive is refused.

**Through Postal.** Postal receives the mail and hands it over with a signed request:

1. Create an HTTP endpoint in Postal with the format **RawMessage** and the encoding **BodyAsJSON**.
2. Route the domain to `http://flare-server:4000/v1/inbound/postal/DOMAIN_ID`. Use HTTPS if Postal runs on another machine.
3. Give Flare Postal's public key in `POSTAL_WEBHOOK_PUBLIC_KEY_FILE` or `POSTAL_WEBHOOK_PUBLIC_KEY`. Flare refuses requests without a valid signature.
4. Postal must be allowed to call `flare-server`. `ops/postal/setup.sh` writes this into its configuration.

In both cases, turn on receiving for the domain, publish the MX record that the domain page shows, and wait until it is verified.

## What happens to a message

Flare stores the original in the object store and the receipt in the database, and only then confirms it to the sender. The jobs then read it, store the text and the files, and send the event `email.received`. The event contains the facts about the message, not its content.

A message that arrives twice is stored once. A message that cannot be read fails at once. If the storage does not answer, Flare tries for about five days, then marks the message as failed and sends `email.receiving_failed`. The original stays available.

| Setting                    | Default | Meaning                                     |
| -------------------------- | ------- | ------------------------------------------- |
| `INBOUND_MIME_LIMIT`       | 25 MiB  | One message                                 |
| `INBOUND_ATTACHMENT_LIMIT` | 10 MiB  | One attachment                              |
| `INBOUND_ATTACHMENT_COUNT` | 100     | Attachments of one message                  |
| `INBOUND_HEADER_LIMIT`     | 128 KiB | Headers of one message                      |
| `INBOUND_DAILY_MESSAGES`   | 100,000 | Messages for one organization and day (UTC) |
| `INBOUND_DAILY_BYTES`      | 20 GiB  | Size for one organization and day (UTC)     |

Above a daily limit, Flare asks the sender to try again later. If you raise the size of a message, raise `API_BODY_LIMIT` too when Postal delivers it.

## Reading it

`GET /emails/receiving` lists the mail, like Resend. `GET /v1/inbound/{id}` adds the attempts and the forwarding history, and `/body`, `/raw` and `/attachments/{attachmentId}` below it return the content. The downloads are JSON with base64; `?format=binary` returns the file itself.

The dashboard shows HTML without scripts and without loading remote images. Request logs never contain the content.

`POST /emails/receiving/simulate` creates a received message without any mail server, for tests.

## Forwarding

A forwarding rule belongs to a domain. It matches one address or all of them, and sends a copy to up to ten destinations from a verified sender. Manage the rules on the **Received email** page or at `/v1/forwarding-rules`.

- The copy comes from your sender, answers go to the original one, and files are kept.
- Automatic messages, messages without a sender, and mail that Flare already forwarded are not forwarded. Neither is mail to the domain that received it.
- The copy is an ordinary outgoing email with the same limits and suppressions. While sending is not approved or the limit is reached, forwarding waits and continues later.
- Each message is forwarded once for each rule. Turning a rule off stops what is still waiting.

# Sending approval and reputation

Owning a domain does not allow anybody to send real mail with Flare. The people who run the server, called operators, approve each organization, decide how its mail leaves, and set its limits. This protects the addresses that all organizations share.

An email is delivered only when all of these are true:

1. The organization is approved for this kind of mail: transactional or marketing.
2. The kind has a **route**: a list of transports that an operator has reviewed.
3. The sender's domain is verified, and its DNS records are still right.
4. In Production, a transport other than `direct` has fresh [evidence](#ownership-and-production-readiness) for this domain.
5. The limits have room.

If one is missing, the email is refused at once or waits with the status `held` and a reason. A held email can be canceled or moved, and it leaves when the cause is gone.

Environments in the delivery mode `capture` skip all of this, because their mail stays in the test inbox. `MAIL_SANDBOX=true` does the same for a whole server. It works when an email is accepted: mail that is already waiting still leaves.

## Limits

A new organization is `pending_review` and may send nothing. The limits after approval are **100 recipients in 24 hours and 10 a minute** unless the operator chooses others. They count for all domains, keys and environments together.

- A second attempt for the same recipient does not use the daily limit again, but it counts for the minute.
- Canceled and suppressed recipients give their place back.
- An email with more recipients than the minute allows goes out in parts.

The limit on API requests is something else; see [reliability](../operations/reliability.md#limits).

## The first approval

1. Create the user, for example with `flare-server seed` or an invitation. Sign in and turn on two-factor sign-in under **Settings**.
2. Put the user's id into `FLARE_OPERATOR_USER_IDS`, several separated by commas, and restart the server. `/v1/auth/me` returns it as `user.id`. An empty setting means that nobody is an operator. Being the owner of an organization is not enough.
3. Name the transports in `MAIL_TRANSPORTS`, as described below.
4. Approve the organization on the page `/operator`, or on the server:

   ```sh
   flare-server approve --org acme --evidence "PTR set, port 25 open, not on blocklists" --daily-limit 500
   ```

   This creates the route, sets the limits and writes the audit log. `--transport` and `--ip` choose the transports and their public addresses. Repeat it with `--traffic marketing`, other transports and other addresses for campaigns.

The page `/operator` asks for a new two-factor code, even right after sign-in. The code works for 15 minutes and only in this session. Every change needs a reason and is written to the audit log. API keys, the command line tool and the MCP server cannot do anything of this.

## Platform console

`/operator` is the console for the team that hosts Flare. Access is unchanged: the allowlist, two-factor, a fresh step-up, and an audit entry for every change.

- **Organizations** lists every client with its sending state, the kinds of mail it is approved for, limits, recipients in the last 24 hours and 30 days, bounce and complaint rates, verified domains and members. The list is searched and paged on the server. A count that takes longer than 3 seconds shows "Not available"; the page still loads, so suspend and resume stay reachable.
- **New organization** creates a client with Development and Production environments and invites its first owner by email. A new organization cannot send until it is approved. An owner can be invited again only while the organization has no members; after that, members manage their own team.
- **One organization** shows members, environments and delivery modes, domains, recent campaigns, recent failures, the sending policy with its approval controls and evidence, and the staff actions taken on it.
- **Suspend** and **Resume** both need a reason. Nothing is deleted. The client reads the reason given at suspension on its Home and Settings pages, and its API calls answer 403 `sending_not_approved` with "Sending is paused for this organization." A later policy edit that does not itself suspend keeps that reason.
- **Platform health** is read-only and refreshes every 10 seconds: when the jobs last reported, mail waiting and the age of the oldest, failures in the last hour, webhook deliveries and received mail waiting, and the state of each transport.

Clients never see operator audit entries: `GET /v1/audit-logs` leaves out every `operator.*` action, whose details can hold internal notes, the full policy and the operator's session.

Invitation emails need `FLARE_ACCOUNT_EMAIL_FROM` and a transport other than `direct`. They are sent outside the tenant mail pipeline, which stores content that members of the sending organization could read. A team invitation from a client's Team page uses the same email. It is limited to 50 per organization, then one more per hour, and no email goes out for a repeat invitation to the same address or while the organization is suspended; the link is still returned.

## Configure named transport instances

`MAIL_TRANSPORTS` is a JSON list on one line. Each entry is one way out:

```json
[
  {
    "id": "transactional-postal",
    "kind": "postal",
    "server_id": "postal-main",
    "pool_id": "transactional",
    "credential_version": "v1",
    "url": "http://postal:5000",
    "api_key_env": "MAIN_POSTAL_API_KEY",
    "webhook_public_key_env": "MAIN_POSTAL_PUBLIC_KEY"
  }
]
```

Every entry has `id`, `kind`, `server_id`, `pool_id` and `credential_version`. The names `postal`, `ses` and `smtp` are reserved and cannot be an `id`. The other fields depend on the kind:

| Kind     | Fields                                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------- |
| `direct` | `helo_name`, `source_ips`                                                                                                  |
| `smtp`   | `host`, `port`, `secure`, `delivery_tls_required`, and `username_env` with `password_env` or neither                       |
| `ses`    | `region`, `configuration_set`, `access_key_id_env`, `secret_access_key_env`, `sns_topic_arn`, optional `session_token_env` |
| `postal` | `url`, `api_key_env`, `webhook_public_key_env`                                                                             |

Fields that end in `_env` contain the **name** of a setting, never the secret itself. The public key is the PEM text, not a path. Say `delivery_tls_required: true` only if the service really delivers with TLS only.

When you change a credential, raise `credential_version`, publish a new revision of the route and renew the evidence. Emails that were accepted before stay with the old transport.

How to connect each provider, including its reports, is in [provider setup](email-pipeline.md#provider-setup).

## Routes

A route is for one purpose: transactional or marketing, for customers or for the platform's own mail. It lists transports in the order of preference and the public addresses they send from. Create it on `/operator`, publish it, and assign it to the organization.

- Flare refuses two routes with different purposes that share an address, a server or a pool, so that bad marketing cannot harm sign-in codes. It can only compare what you write down. Whether the addresses are really separate is for you to check.
- A route is changed by publishing a new revision. Emails keep the revision they were accepted with.
- A disabled revision stops all emails that use it.

Campaigns are always marketing. Other mail says what it is with `traffic_class`, or takes the default of the API key or the organization. An operator can fix the kind for a key; the caller cannot change that.

## Ownership and Production readiness

A verified domain shows that the team controls it. It does not show that a certain provider can send authenticated mail for it. For Production, an operator therefore confirms that with evidence, for each domain and each transport of the kinds `postal`, `ses` and `smtp`:

1. Send a message through the transport to a mailbox you control.
2. Read the results of SPF, DKIM and DMARC that the **receiving** server wrote into the headers. Do not trust such headers from anybody else.
3. Enter them on `/operator` under **Domain transport evidence**, with the time and where you keep the proof. For SES, Flare also asks Amazon about the domain.

The checks of DNS, DMARC and evidence must be less than 24 hours old. When one is too old or a record has changed, Production mail waits. A DMARC policy of `p=none` is enough. Postal also needs its return path record.

Evidence is the statement of an operator, not a proof by Flare. Revoke it at once if you doubt it.

## Automatic stop

Flare suspends an organization by itself after the first complaint, or when at least 5% of at least 20 recipients in 24 hours bounced permanently. Only reports from providers count. Reports that arrive as email can be forged, so they never suspend anybody.

An operator who approves it again confirms that the old reports have been looked at. New ones can suspend it again.

A team can remove suppressions it added itself. Those from bounces and complaints can be removed only by an operator, with a reason, under **Restore a protected suppression**. Exceptions are the ones from reports that arrived as email.

Postal reports bounces without saying whether they are permanent, and it reports no complaints. Look at them yourself.

## When mail does not leave

`flare doctor` names most causes. `GET /v1/sending-policy` shows the state, the limits and what is used.

| You see                                                | Do this                                                                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `sending_not_approved`, `sending_suspended`            | An operator looks at the reason and approves                                                                |
| `classification_required`, `credential_class_mismatch` | Send the right `traffic_class`, or let an operator correct the default. Never call a campaign transactional |
| `route_required`, or a disabled or changed route       | Compare the route with `MAIL_TRANSPORTS`                                                                    |
| Evidence is missing, old or revoked                    | Send a new test message and enter the results                                                               |
| Waiting for the limit                                  | Nothing; it continues at `next_attempt_at`. Or raise the limit                                              |
| The outcome is unknown                                 | Look for the message at the provider before you send another one                                            |

## What only a real host can show

Reverse DNS, separate addresses, the results at real mailboxes, reports from real providers and whether mail lands in the inbox have not been tested from this repository. They are part of the [pilot checks](../operations/staging/staging.md#real-pilot-and-recovery-gates). Raise the volume of a new address slowly.

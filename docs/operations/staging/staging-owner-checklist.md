# Staging: what the owner needs to arrange

No account, server, domain or DNS zone has been set up from this repository. This list covers what the owner of the project has to decide, buy and keep. The technical steps are in the [staging runbook](staging.md). Prices and one possible choice of providers are in the [shopping list](staging-shopping-list.md).

## 1. Budget, location and scope

- [ ] Set a monthly limit for the server, address, storage, backups and traffic, and a separate yearly amount for the domain.
- [ ] Choose a region that suits the users and any rules about where data may be.
- [ ] Keep the first pilot to a few mailboxes you control. No customer lists and no marketing.
- [ ] Name one person who looks after the server, the domain renewal, security updates and recovery.

## 2. A host that may send mail

- [ ] Open the hosting account in your own name and turn on two-factor sign-in.
- [ ] Ask the provider the questions below for your exact product and region, before you pay. Keep the answer.

> I plan to run a small staging server that sends permission-based email directly to recipient mail servers, and receives email. Does this product allow outgoing and incoming TCP port 25? Is an approval needed, and can you confirm it before I buy? Do I keep one fixed public IPv4 address, and can I set its reverse DNS to the name of my mail server? Are there limits for email hosting, extra charges for the address or for traffic, or a way to change an address that already has a bad reputation?

- [ ] Confirm that ports 80 and 443 can be open to everyone and SSH only to your own address.
- [ ] Confirm that there is a console for the case that SSH fails.
- [ ] Confirm the full price and how to cancel.

Many providers block outgoing port 25. Opening your own firewall does not change that, and port 587 does not replace it for direct delivery. If another service delivers your mail, such as Amazon SES, you do not need port 25.

## 3. A domain and its DNS

- [ ] Register a domain, or choose a subdomain of one you own. Turn on two-factor sign-in and renewal reminders.
- [ ] Find out which account can change the DNS records. It may be another company than the one that sold the domain.
- [ ] Decide who changes the records: you, from a list, or the person who sets up the server. A separate zone for staging avoids access to other records.
- [ ] Reserve names for the dashboard, the API, the mail server, the sending domain and the tracking links.

The records themselves come later, from the **Domains** page and the runbook:

| Record      | Content                                                          | Who sets it      |
| ----------- | ---------------------------------------------------------------- | ---------------- |
| A           | Dashboard, API and mail names to the fixed address               | DNS account      |
| Reverse DNS | The address to the name of the mail server                       | Hosting provider |
| MX          | The receiving domain to the mail server                          | DNS account      |
| TXT         | Proof of ownership, SPF, DKIM and DMARC                          | DNS account      |
| CNAME       | The tracking name to the API name, and the return path if needed | DNS account      |

Do not replace existing MX or SPF records of an organization without checking what uses them. Do not send mail names through an HTTP proxy.

## 4. Access for the administrator

- [ ] Create a named SSH account with `sudo`, not `root`, and install the administrator's public key. The private key stays on their machine.
- [ ] Check SSH, `sudo` and the provider's console before you restrict anything.
- [ ] Decide who may use Docker on the host. That person controls everything on it.

## 5. Secrets and backups

- [ ] Choose a password manager for the secrets, and a second person who can reach it in an emergency.
- [ ] Choose storage for the encrypted backups with another provider. A second folder on the same server is not enough.
- [ ] Decide how often to back up, how long to keep it, how much data you can afford to lose and how long a recovery may take.
- [ ] Keep the backup key separate from the backups, and neither of them in Git or in a chat.
- [ ] Plan one restore as a test before more people get access.

## 6. Mailboxes and two-factor sign-in

- [ ] Choose the email address of the first user, the contact address for the certificates, and at least two mailboxes at different providers.
- [ ] Have an authenticator app ready, and a safe place for the recovery codes.
- [ ] Decide who may approve sending. Being the owner of an organization in Flare is not enough: the user id goes into `FLARE_OPERATOR_USER_IDS`.
- [ ] Decide the first daily limit and the recipients. Start small.

## 7. Handover form

Fill in what you know, write `pending` for the rest, and send it privately. Passwords, tokens, private keys, two-factor secrets, recovery codes and backup keys do not belong in it.

```text
Monthly limit and currency; yearly amount for the domain:
Hosting provider, product, region:
Reference of the port 25 approval:
Fixed IPv4 and reverse DNS confirmed: yes / pending
Server address; system, processor type, CPUs, memory, disk:
SSH user name:
Who can use the recovery console:
Domain or staging zone:
Registrar and DNS provider:
DNS changes: by me / by the administrator
Address of the first user; contact for certificates:
Test mailboxes:
Who approves sending:
Where the secrets are kept, and by whom:
Where the backups are kept:
Backup frequency and retention; accepted data loss and recovery time:
Who approves spending:
```

## 8. After the installation

Go through the [pilot checks](staging.md#real-pilot-and-recovery-gates) together. A dashboard that opens is not proof that mail arrives or that a backup can be restored. Local tests do not replace these checks either; what they cover is in [acceptance](../../development/acceptance.md).

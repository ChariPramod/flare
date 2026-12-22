# Staging: shopping list and cost

Prices were checked on 2026-10-16, in US dollars before tax. Check them again before you buy. Nothing has been bought, and this page approves no spending.

## Proposal

Allow **$40 a month and about $11 a year for a domain**. That pays for one server with Flare, PostgreSQL, the object store and optionally Postal, and for encrypted backups at a second provider. It is meant for a small pilot with mailboxes you control. One server is not highly available, and one address cannot separate marketing from other mail.

| Item                                                                   | Selection                                                                                                                       | Cost before tax         |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| [OVHcloud VPS](https://us.ovhcloud.com/vps/)                           | VPS-4 2027: 8 CPUs, 24 GB memory, 200 GB disk, x86-64, Ubuntu 24.04, one IPv4 address, standard daily backup, **no commitment** | **$27.50 a month**      |
| [Cloudflare Registrar](https://www.cloudflare.com/products/registrar/) | One `.com` that is not a premium name                                                                                           | **$10.46 a year**       |
| Cloudflare DNS                                                         | Free plan                                                                                                                       | $0                      |
| [Backblaze B2](https://www.backblaze.com/cloud-storage/pricing)        | One private bucket for encrypted backups, about 100 GB                                                                          | About **$0.70 a month** |

That is $28.20 a month, and about $38.66 in the first month with the domain. More backups, traffic, a temporary server for a restore test, taxes and exchange rates can add to it. The $40 are a plan, not a limit that a provider enforces.

This server was chosen for the earlier version of Flare, which needed more memory. Without Postal on the same host a smaller one is likely enough: the [runbook](staging.md#provisioning-checklist) estimates 4 CPUs, 8 GB of memory and 80 GB of disk. Nobody has measured it on a real host.

## Notes on the choices

- The location was Erith in the United Kingdom, where this size was available. Use another region if your data has to be elsewhere. The US shop says that servers outside the US cannot be changed after delivery.
- The advertised $23.37 a month needs a payment for 12 months. Do not commit before the pilot works.
- Select Ubuntu 24.04 yourself; the page suggested a newer one. Leave out control panels and extra disks.
- The daily backup of the provider does not replace [your own encrypted backup](../recovery/backup-recovery.md) at another provider.
- [Postal recommends its own server](https://docs.postalserver.io/getting-started/prerequisites/). Running it next to Flare saves money in a pilot and is not a plan for production.

## Ask about port 25 first

The two help pages of OVHcloud disagreed: its [VPS questions](https://support.us.ovhcloud.com/hc/en-us/articles/48817968371091-OVHcloud-VPS-FAQ) said that port 25 is closed until support opens it, its [mail guide](https://support.us.ovhcloud.com/hc/en-us/articles/4407065448339-How-to-prevent-your-emails-from-being-marked-as-spam) that it is normally open. Both exclude "Local Zones". So ask before you pay:

> I want a VPS-4 in Erith for a small staging mail server, at first with at most 100 recipients a day at mailboxes we control. Before I buy, please confirm that my account can use incoming and outgoing TCP port 25, keep its fixed IPv4 address, and [set the reverse DNS](https://support.us.ovhcloud.com/hc/en-us/articles/360002181530-How-to-Configure-Reverse-DNS). Please also confirm any approval I need, limits for email hosting, and the total monthly price.

Keep the answer. If they refuse, or promise nothing before the purchase, ask another provider.

## Order of steps

1. Open the hosting account with two-factor sign-in and get the written answer about port 25 and reverse DNS.
2. Check price, availability and cancellation, then order the server.
3. Register the domain, or use a subdomain of one you own.
4. Open the backup storage, and keep its access and the backup key in your password manager.
5. Prepare two mailboxes at different providers and an authenticator app.
6. Hand over with the form in the [owner checklist](staging-owner-checklist.md#7-handover-form).

# TASK 259 — Zoho/ZeptoMail spam diagnosis, DNS-first fix, API later

**Date:** 2026-11-24
**Owner request:** "Emails sent through the new Zoho account from SpaceWorker keep landing in spam.
The last app I used allowed API calls and it always worked. Should I add the Zoho API to SpaceWorker?
If the API won't make a difference, fix the MX records first and plan the API for later."

**Status:** DIAGNOSIS COMPLETE — no application code changed yet. DNS/domain verification is the
required first fix. The API is NOT the fix for inbox placement and is deferred.

---

## 1. Verdict (short)

**The API will not fix the spam problem.** SMTP and the ZeptoMail/CPaaS API are two doors into the
*same* sending service, the same IP pools, and the same DKIM signing. Inbox placement is decided by
DNS authentication, domain/IP reputation, content, list behaviour and provider policy — none of which
the transport changes.

**MX alone will not fix it either.** MX records are for *receiving* mail. They make the domain able to
take replies (important for outreach) and remove a weak "domain cannot receive" signal, but they do
not authenticate outbound mail.

**Root cause found: `mainstreetpay.help` has no email DNS at all.** No SPF, no DKIM, no DMARC, no MX,
and the domain is 16 days old (created 2026-11-08). That combination lands in spam regardless of
whether the message left over SMTP or HTTPS.

**Second finding: ZeptoMail/CPaaS is the wrong product for SpaceWorker campaigns.** Zoho's own docs
state: *"Zoho CPaaS supports transactional communications only. We do not support sending of bulk
emails or promotional emails like newsletters or marketing campaign emails."* SpaceWorker campaigns
are bulk cold outreach. Even after DNS is correct, using ZeptoMail for campaigns risks throttling or
account suspension. The already-working Brevo path is the appropriate provider class.

---

## 2. Evidence (live DNS, 2026-11-24)

```
$ dig +short MX mainstreetpay.help              -> (empty)
$ dig +noall +answer TXT mainstreetpay.help     -> (empty)
$ dig +short TXT _dmarc.mainstreetpay.help      -> (empty)
$ dig +short TXT zmail._domainkey.mainstreetpay.help     -> (empty)
$ dig +short TXT zeptomail._domainkey.mainstreetpay.help -> (empty)
$ whois mainstreetpay.help | grep Creation      -> Creation Date: 2026-11-08
```

Working comparison (the account whose mail does reach the inbox):

```
$ dig +short TXT channelryapp.sbs
"v=spf1 include:_spf.mx.cloudflare.net include:_spf.google.com ~all"
"brevo-code:4b11cd47dd7ae93e7be4422701022545"
...
$ dig +short TXT _dmarc.channelryapp.sbs
"v=DMARC1; p=none; rua=mailto:rua@dmarc.brevo.com"
$ dig +short MX channelryapp.sbs
44 route3.mx.cloudflare.net. ...
```

That domain is authenticated (SPF + Brevo domain + DMARC + receiving MX). `mainstreetpay.help` is not.
This is the difference — not SMTP vs API.

**ZeptoMail console screenshot confirms the records are expected but absent:** DKIM is a TXT record at
`<selector>._domainkey.<domain>` and the bounce domain is a CNAME. Zoho also states domain
verification is a **pre-requisite**; an unverified domain cannot send at all. The MX in the user's
question is not one of ZeptoMail's verification records.

---

## 3. Decision

1. **Fix DNS and domain verification first. Do not write API code yet.**
2. Keep the existing Brevo path for campaigns (it is the correct provider class and is already
   authenticated on `channelryapp.sbs`).
3. Re-test placement from the same mailbox after DNS is verified, using real headers
   (`Authentication-Results`), not "it looks better".
4. Plan the ZeptoMail API later **only if** we want: structured provider error codes, no SMTP port
   dependency, per-message request IDs, or programmatic domain/suppression management. It is an
   observability/operational improvement, never a deliverability fix.
5. If the owner still wants Zoho sending for campaigns, use **Zoho Campaigns** (their bulk product),
   not ZeptoMail/CPaaS.

---

## 4. Step-by-step fix (DNS-first)

> The exact DKIM TXT value and bounce CNAME target are generated per domain in the Zoho console and
> cannot be guessed. Pull them from **Zoho CPaaS → Mail Agent → Domains → mainstreetpay.help**.

### 4.1 Decide how the domain receives mail (MX)

Replies to outreach go to the From address, so the From domain must be able to receive. Choose ONE —
these two cannot coexist:

- **Zoho Mail inbox** (recommended if they will read replies in Zoho):
  - `MX @ mx.zoho.com` priority 10
  - `MX @ mx2.zoho.com` priority 20
  - `MX @ mx3.zoho.com` priority 50
  - (Use the exact hosts/priorities Zoho Mail shows for the account's data centre.)
- **Cloudflare Email Routing** (free forwarding to an existing inbox):
  - Enable Email Routing in the Cloudflare dashboard; it installs its own MX records.
  - Do **not** add Zoho MX at the same time.

Also add a **root-domain SPF** TXT (only one SPF record may exist):

```
v=spf1 include:cpaas.net ~all
```

If Zoho Mail also sends for the domain, merge into one record:
`v=spf1 include:zoho.com include:cpaas.net ~all`.
(ZeptoMail's current docs say SPF is not required for verification because the bounce CNAME carries
the return-path SPF; publishing it for the display domain is still good hygiene and costs nothing.)

### 4.2 ZeptoMail domain verification (required to send at all)

In Zoho CPaaS → Domains → `mainstreetpay.help`, copy and publish:

1. **DKIM TXT** — host as shown (typically `<selector>._domainkey`), value as shown.
2. **Bounce CNAME** — host as shown (e.g. `bounce`), target as shown.
   **Cloudflare trap:** set the CNAME to **DNS only** (grey cloud). A proxied CNAME is not a valid
   mail record and verification will fail.
3. Click **Verify** in Zoho. Propagation can take up to 24–48 h.

If the plan is to send from a dedicated outreach subdomain (recommended, see 4.4), add
`outreach.mainstreetpay.help` as the ZeptoMail domain instead and verify that.

### 4.3 DMARC

Start permissive, tighten later. Publish at `_dmarc`:

```
v=DMARC1; p=none; rua=mailto:dmarc@mainstreetpay.help; adkim=r; aspf=r
```

- `p=none` first: collects reports, cannot break delivery.
- After 2–4 weeks of clean reports, move to `p=quarantine`, then `p=reject`.
- `rua` must be a mailbox that exists (needs the MX from 4.1) — or use a DMARC report service.

### 4.4 Reputation plan (what actually moves mail out of spam)

- **Send outreach from a subdomain**, e.g. `outreach.mainstreetpay.help`, verified in ZeptoMail/Brevo.
  Never experiment on the root domain; a subdomain quarantines reputational damage.
- **Warm up:** start at 10–20/day, double only while inbox placement holds. A brand-new domain sending
  a cold list at volume is the single strongest spam signal there is.
- **Keep SpaceWorker's existing safeguards on:** plaintext alternative, visible unsubscribe +
  `List-Unsubscribe` headers (already built by `lib/campaign-message.ts`), per-mailbox daily limits,
  jitter, and the batch deliverability gate.
- **Content:** first sends text-first or very light HTML, one link maximum, no image-only bodies,
  no URL shorteners, real physical address if required by the recipient's jurisdiction.
- **List hygiene:** verified addresses only, suppress hard bounces (the app already does), and never
  re-mail complainers.
- **Monitor:** Google Postmaster Tools for the domain, plus the DMARC `rua` reports.

### 4.5 Verify — do not trust "it looks better"

```
for n in TXT MX; do dig +short $n mainstreetpay.help; done
dig +short TXT _dmarc.mainstreetpay.help
dig +short TXT <selector>._domainkey.mainstreetpay.help
dig +short CNAME <bounce-host>.mainstreetpay.help
```

Then send one real message to a Gmail and an Outlook address and read the received headers:

```
Authentication-Results: mx.google.com;
  spf=pass ... dkim=pass header.d=mainstreetpay.help ... dmarc=pass ...
```

Acceptance: `spf=pass`, `dkim=pass` with `d=` equal to the From domain, `dmarc=pass`, and the message
in the inbox. Anything else is not done.

---

## 5. Appendix — the deferred API work (design only, no code yet)

Only after section 4 is verified should we consider an HTTP-API send path. Scope if approved:

- `prisma/schema.prisma`: `Mailbox.deliveryMethod String @default("smtp")` (`"smtp" | "zeptomail"`).
  Migration must also be reflected in `exe/runtime/standalone/db/schema.sql` + the
  `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` list in `lib/local-exe-db.ts` (EXE/PGlite rule in
  `HOW_WE_MOVE_FAST.md` §5).
- `lib/zeptomail-api.ts`: POST `https://api.zeptomail.com/v1.1/email` (or the console's regional
  host, which is what `cpaas.zoho.com` is), header `Authorization: Zoho-enczapikey <token>`, JSON
  `from/to/subject/htmlbody/textbody/mime_headers`. Map provider error codes into the existing
  `lib/smtp-error-classify.ts` categories so retry/suppression logic is unchanged.
- One send entry point: branch inside `lib/mailer-send.ts` (`sendViaMailbox`) so the drain
  (`app/api/internal/mail-queue-drain/route.ts`) and the probe (`lib/deliverability.ts::runTestSend`)
  keep using one message builder. Never build a second payload path (TASK_144 lesson).
- Mailbox UI: delivery-method selector; API mode stores the Send Mail token in the existing encrypted
  password fields, requires a verified From domain, hides host/port/TLS fields.
- "Test connection" for API mode cannot verify a Send key without sending; make it a real one-message
  test send (the existing `runTestSend` flow), and show the provider's `request_id` on success.
- Tests: mocked `fetch` for payload shape + error mapping; mutation-check the mapping.

**Non-goals / honest limits:** API mode does not improve inbox placement, does not bypass ZeptoMail's
no-bulk policy, and does not remove the need for DNS authentication.

---

## 6. Change log (per owner's "plan before and after every edit" rule)

- 2026-11-24 — diagnosis recorded, DNS evidence captured, decision documented. **No application code
  was edited in this step.** Next edit (if any) happens only after DNS verification, and this file must
  be updated immediately before and after that edit.
- 2026-11-24 (later) — owner added the ZeptoMail records. Live verification re-run; see §7.

---

## 7. Progress log 2026-11-24 — owner's Cloudflare records verified live

Checked against Google DNS (`8.8.8.8`) because `1.1.1.1` was still serving a stale negative cache
from the earlier lookup. Records that are now **LIVE**:

| Record | Name (Cloudflare) | Type | Content | State |
|---|---|---|---|---|
| ZeptoMail DKIM | `811956._domainkey` | TXT | `k=rsa; p=MIIBIjANB…` (2048-bit, two chunks) | **LIVE** ✅ |
| ZeptoMail bounce | `bounce-zem` | CNAME → `cluster89.zeptomail.com` | DNS only (grey cloud) | **LIVE** ✅ |

**Zoho domain verification needs exactly those two records and nothing else** (Zoho's docs: SPF is not
required for verification). So verification is now a click: CPaaS → Domains → `mainstreetpay.help` →
Verify. If it reports pending, wait ~5 min and retry — the DNS itself is already correct.

Still **MISSING** (this is the spam-related part, not the verification part):

| Record | Name | Type | Value | Why |
|---|---|---|---|---|
| SPF | `@` | TXT | `v=spf1 include:cpaas.net ~all` (merge `include:zoho.com` if Zoho Mail also sends) | authorises senders |
| DMARC | `_dmarc` | TXT | `v=DMARC1; p=none; rua=mailto:dmarc@mainstreetpay.help; adkim=r; aspf=r` — **omit `rua=` until a real mailbox exists on the domain**, otherwise use `v=DMARC1; p=none; adkim=r; aspf=r` | receiver policy + reports |
| MX (replies) | `@` | MX | Zoho Mail `mx.zoho.com` 10 / `mx2` 20 / `mx3` 50, **or** Cloudflare Email Routing | receiving only — does not fix spam |

Notes:
- Only ONE SPF TXT may exist at `@`. If Cloudflare Email Routing is enabled later it writes its own
  SPF include — merge, never add a second SPF record.
- Zoho Mail MX only works if the domain is also added inside **Zoho Mail** and a mailbox exists.
  Cloudflare Email Routing is the simpler "forward replies to my existing inbox" option.
- The root `Worker` and `copilot` A record are unrelated to email.
- Next gate after DNS: send one message to Gmail + Outlook and require `spf=pass dkim=pass
  dmarc=pass` in `Authentication-Results`; only then evaluate placement.

### 7.1 Update 2026-11-25 — CPaaS domain now Verified; what is actually live

Live DNS re-check (Google DNS):

```
TXT  @                              "v=spf1 include:cpaas.net ~all"          LIVE
TXT  _dmarc                         "v=DMARC1; p=none; adkim=r; aspf=r"      LIVE
TXT  811956._domainkey              "k=rsa; p=MIIBIjANB…"                     LIVE
CNAME bounce-zem                    cluster89.zeptomail.com                   LIVE
MX   @                              (none)                                    MISSING
TXT  @  zoho-verification=…         (none)                                    MISSING
```

Zoho CPaaS shows `mainstreetpay.help` as **Verified** and 7 sent / 7 delivered. Important: CPaaS
"Delivered" means *the receiving server accepted the message*, not that it reached the inbox.

**ZeptoMail is send-only.** Its "Sender addresses" (`support@`, `admin@`, `notification@`) are From
identities, not inboxes. A real inbox requires either Zoho Mail (which needs MX) or another mail host.
No MX exists on this domain today, so `mainstreetpay.help` cannot receive replies or DMARC reports yet.

**Left to do (revised 2026-11-25 — owner only wants to SEND, not receive):**
1. **No MX and no `rua` are required.** MX is receiving-only; DMARC works without a report address.
   (Optional: a null MX `@ MX 0 .` explicitly declares a send-only domain. Not necessary.)
2. No SPF change needed: `include:cpaas.net` already covers ZeptoMail sending.
3. Add the mailbox in SpaceWorker with the EXACT ZeptoMail settings below — do NOT use the app's
   built-in "Zoho Mail" preset, which points at `smtp.zoho.com`, a different service:

```
Provider:      Custom / self-hosted (do not pick "Zoho Mail")
Host:          smtp.zeptomail.com
Port:          587 (STARTTLS) or 465 (SSL)
Username:      emailapikey
Password:      the SMTP token shown as "Password 1" in CPaaS → SMTP/API
From address:  support@mainstreetpay.help   (any address on the verified domain)
Daily limit:   low at first (warm-up)
```

4. Send one real message to Gmail + Outlook, open "Show original", and require
   `spf=pass dkim=pass dmarc=pass`. Authentication is now in place; inbox placement on a 17-day-old
   domain still depends on reputation/warm-up and content, and ZeptoMail is transactional-only (no
   bulk/campaign mail). For campaigns, keep using the authenticated Brevo path or Zoho Campaigns.

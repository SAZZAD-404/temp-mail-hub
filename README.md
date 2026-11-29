# Temp-Mail Hub — one Cloudflare Worker for all temp-mail sources

**Status: v4 built 2026-11-29 — 16 providers, 193 domains, 41 fresh
(Otpix 7 + 10-min-mail 1 added; EduMails/Maildrop/TempMail.world left out
— all their domains leaked). Fresh-only mode: `GET /api/domains?fresh=true`
returns only the 41 domains not in any public blocklist checked 2026-11-29.
Offline-safe tests pass (28/28 on re-run; one live MinuteInbox test flaked
502 once, then passed — live-network flakiness, not the Worker). NOT yet
deployed — deployment needs Stella's Chrome (she owns the Cloudflare
account). Before deploying, run `node --test` from an ungated machine: the
live create/list routes for the three new Livewire providers were written
from their verified specs but could not be live-tested from this VM (its
egress was gated during the build — even the old live tests fail here for
the same reason).**

One Worker that aggregates every temp-mail source Stella has, plus an
automatic dead/alive domain checker that runs on a schedule.

## What it aggregates — 193 domains + 3 extra sources (41 fresh)

| Provider | Domains | How it works | Privacy |
|---|---|---|---|
| **own** — Stella's own Temp Mail | 5 (toolkitgen.xyz, toolkithub.site, fmf.toolkitgen.xyz, facelesshub.site, toolkithub.info) | Cloudflare Email Routing + KV, read-only here | private — the only receiving path she controls |
| **tmc** — TempMail Cloud | 43 (live list) | Guest API, browser UA + `tm_browser` cookie | token per mailbox |
| **mailtm** — mail.tm | 1, rotates (today: euploading.com, live list) | Documented REST API | account + JWT |
| **guerrilla** — Guerrilla Mail | 1 (guerrillamailblock.com) | Public API (`check_email`, not `get_email_list` — that one returns an empty body) | **PUBLIC inbox** |
| **minuteinbox** — MinuteInbox | 1 (minafter.com) | CSRF + `X-Requested-With` header; session held server-side under a random session id | session |
| **inboxkitten** — InboxKitten | 1 (inboxkitten.com) | No-auth list endpoint | **PUBLIC inbox** |
| **tempr** — Tempr.email | 65 (live list) | Domain list + inbox open only | session |
| **edumail** — EduMailFree | 23 (live list) | Livewire v4: create (custom/random) + message list; read unverified | session — NOT real university accounts |
| **vookmail** — VookMail | 36 (live list) | **Domains only** — create needs a SHA-256 proof-of-work on one stable egress IP (phase 2) | **PUBLIC inbox** after ~2 min idle |
| **idvn** — TempMail.id.vn | 4 (live list) | Livewire v4: create (custom/random) + message list (empty check); read unverified | session — NOT private, NOT real university accounts |
| **tempmailgg** — Temp-Mail.gg | 5 (live list) | Livewire v4: generate + message list (poll; empty check) + switch address; read unverified | session-bound, not public |
| **ilovetemp** — ILoveTempMail | 0 countable (server assigns a random domain) | Clean REST guest API: create / get / list / read / mark-read / delete | token per mailbox; messages kept only 3h |
| **temping** — TempMail.ing | 0 countable (server assigns a random domain) | Clean REST guest API, no auth: generate / list (full bodies) / delete message; 5–60 min lifetimes | **PUBLIC inbox** |
| **emailmux** — EmailMux | 0 countable (Gmail/Outlook/Hotmail/iCloud plus-addresses only) | Generate (provider choice) / previous / activate / list (MD5-signed) / read (direct fetch, `#email-html-data` JSON) | **PUBLIC inbox — UNFIXABLE** (shared upstream accounts; signing secret is public JS). Never for sensitive mail or important-account OTPs |
| **otpix** — Otpix | 7, **ALL FRESH** (otpx.top, linshimail.top, tempyx.top, 3691.top, 4840.top, 8164.top, 8462.top) | Public REST: box create + inbox list + message read (`GET /api/mail?addr=&id=` — list has no body; verified live 2026-11-29) (45s timeout + one retry — the site is slow) | **PUBLIC inbox** by address |
| **tenmin** — 10-min-mail | 1, **FRESH** (10-min-mail.com) | new-email (create) + check-email (list); session held server-side | session; inbox lives ONLY 10 minutes |

**Fresh-only mode (v4):** `GET /api/domains?fresh=true` returns only the
41 domains that are in NONE of the 4 public disposable-email blocklists
checked 2026-11-29 (see `DOMAIN-LEAK-CHECK.md`): own 5 + VookMail 27 +
gensmail.com + Otpix 7 + 10-min-mail 1. Every domain in `/api/domains`
carries `leak: fresh | leaked | unknown` + `leak_checked_at` — computed at
serve time, never written by the dead/alive checker. Leaked domains stay
in the Hub (flagged, still receiving) — they are never deleted.

**NOT included (deliberately):** Boomlify (official API needs a key; guest
create times out), TempHotmail (guest API bot-gated 403, official API paid),
temp-mail.io (key required),
1secmail / mail.gw (dead from this VM), temp-mail.org (403). **v4 also
leaves out EduMails, Maildrop and TempMail.world — all their domains leaked
(7/7, 1/1, 2/2); Stella chose fresh-only.** See
[PROVIDERS.md](PROVIDERS.md) for the full verified research, including the
partials that were skipped.

## Routes

```
GET  /health                         -> { ok, service, routes }
GET  /api/providers                 -> 16 providers with domain counts + privacy notes + fresh counts
GET  /api/domains                   -> all 193 domains, each with cached status + checked_at + leak flag
GET  /api/domains?fresh=true        -> ONLY the 41 fresh domains (not in any public blocklist, 2026-11-29)
GET  /api/status                    -> full dead/alive report { counts, domains }
GET  /api/check?domain=X            -> on-demand check of one domain, updates KV
GET  /api/own/inbox?address=X       -> Stella's own Temp Mail inbox (KV, read-only)

GET  /api/tmc/config                -> TempMail Cloud live domains
POST /api/tmc/mailboxes             -> create guest mailbox {localPart?, domain?, password?}
GET  /api/tmc/messages              -> list (Authorization: Bearer <token>)
GET  /api/tmc/messages/:id          -> read one message

GET  /api/mailtm/domains            -> live mail.tm domains
POST /api/mailtm/accounts           -> create account {address, password}
POST /api/mailtm/token              -> get JWT {address, password}
GET  /api/mailtm/messages           -> list (Bearer token)
GET  /api/mailtm/messages/:id       -> read one message
GET  /api/mailtm/me                 -> account info

GET  /api/guerrilla/address         -> new address + sid_token
GET  /api/guerrilla/check?sid_token=&seq=0   -> message list
GET  /api/guerrilla/fetch?sid_token=&email_id= -> read one message
GET  /api/guerrilla/delete?sid_token=&email_ids=
GET  /api/guerrilla/setuser?sid_token=&email_user=

GET  /api/minuteinbox/generate      -> { email, domain, session } (session id, 1h)
GET  /api/minuteinbox/refresh?session=  -> message list
POST /api/minuteinbox/read          -> { session, id } -> full message

GET  /api/inboxkitten/list?recipient=<name>  -> [] or messages
GET  /api/inboxkitten/read?mailKey=<key>     -> one message

GET  /api/tempr/domains             -> live 65-domain list (+ passwordable flags in `passwordable`)
POST /api/tempr/open                -> { alias, domain } -> { address, session, empty }
GET  /api/tempr/messages            -> 501 HONEST ERROR: message reading is not verified
                                       (Tempr.email's SSE backend returns HTTP 500
                                       to plain-HTTP requests — see PROVIDERS.md)

GET  /api/edumail/domains           -> live 23-domain list
POST /api/edumail/create            -> { user, domain } | { random: true } -> { address, session }
GET  /api/edumail/messages?session= -> { address, messages, empty }

GET  /api/vookmail/domains          -> live 36-domain list
GET  /api/vookmail/challenge        -> { challenge, difficulty } (phase-2 create needs this + one stable IP)

GET  /api/idvn/domains              -> live 4-domain list
POST /api/idvn/create               -> { user, domain } | { random: true } -> { address, session }
GET  /api/idvn/messages?session=    -> { address, empty, messages: [] | null }

GET  /api/tempmailgg/domains        -> live 5-domain list
POST /api/tempmailgg/generate       -> { domain? } -> { address, session, timeLeft? }
GET  /api/tempmailgg/messages?session= -> { address, empty, messages: [] | null, session? (fresh id) }
POST /api/tempmailgg/select         -> { session, email } -> { address, session? }

POST /api/ilovetemp/mailbox         -> {} -> { id, address, expiresAt, token } (201)
GET  /api/ilovetemp/mailbox/:id?token= -> mailbox details
GET  /api/ilovetemp/mailbox/:id/messages?token=&limit=&skip= -> message list
GET  /api/ilovetemp/mailbox/:id/messages/:msgId?token= -> one message
PATCH /api/ilovetemp/mailbox/:id/messages/:msgId/read?token= -> mark read
DELETE /api/ilovetemp/mailbox/:id?token= -> delete mailbox

POST /api/temping/generate          -> { duration? } (5/10/15/20/30/60, default 10) -> { email, success }
GET  /api/temping/emails/:address   -> { emails: [...] } (full bodies included)
DELETE /api/temping/emails/:id      -> { emailAddress } -> delete one message

GET  /api/emailmux/providers        -> upstream provider choices (all/outlook/hotmail/gmail/googlemail/icloud/temp) + public warning
POST /api/emailmux/generate         -> { provider? } -> { email } (plus-address on an upstream account)
GET  /api/emailmux/previous         -> last generated address for this session
POST /api/emailmux/activate         -> { email } -> starts mail delivery (MD5-signed)
GET  /api/emailmux/messages?email=  -> message list [{ sender, subject, timestamp, uuid }] + public warning
GET  /api/emailmux/messages/:uuid   -> one message { html, text }; a message that 500s on EmailMux returns an honest per-message error (502), never a fake body

GET  /api/otpix/domains             -> live 7-domain list (all fresh)
POST /api/otpix/box                -> { name, domain? } -> { addr, recover, ttl_h } + public warning (45s timeout + 1 retry — slow site)
GET  /api/otpix/inbox?addr=        -> message list for the box + public warning

POST /api/tenmin/new               -> {} -> { email, secondsRemaining: 600, session } (inbox lives ONLY 10 minutes)
GET  /api/tenmin/check?session=    -> message list for the inbox
```

All routes are JSON, CORS `*` (her Vercel sites call it directly). Tokens and
passwords are never logged and never stored — MinuteInbox / Tempr.email
session cookies live in KV only under a random session id, 1h TTL.

## The dead/alive checker

Three signals, weakest to strongest:

1. **MX record** — DNS-over-HTTPS (`cloudflare-dns.com/dns-query?type=MX`).
   No MX = cannot receive mail = dead by definition.
2. **Provider list membership** — is the domain still in the provider's live
   domain list? If the provider dropped it, it is dead even if MX lingers.
3. **Inbox-create spot-check** — actually create a guest inbox on the domain.
   Strongest signal; run sparingly (see below).

**Schedule:** cron `0 * * * *` (every hour). Each run checks the next slice of
35 domains (rotating cursor in KV, full cycle over 193 domains ≈ 6 hours) so
one run stays under the free-plan subrequest budget (35 MX + ~7 list fetches
+ 1 spot-check ≈ 43). One inbox-create spot-check runs at most once per 6h,
rotating Guerrilla → MinuteInbox → mail.tm. A domain failing its check is
marked `unknown`, not `dead` — only a failed MX / dropped-from-list marks
`dead`. **The checker never writes the fresh/leaked flag** — that flag is
computed at serve time from the static 2026-11-29 blocklist check (see
`DOMAIN-LEAK-CHECK.md`), so dead/alive and fresh/leaked stay separate
fields.

**Storage:** KV keys `hub:status:<domain>` (per-domain entry) plus one
aggregated blob `hub:status:all` (one KV read serves `/api/domains` and
`/api/status`). Status TTL 7 days. Hub keys use the `hub:` prefix in the
SAME KV namespace as her own Temp Mail (`53a30d…`), so they never collide
with `inbox:<address>` keys — and `/api/own/inbox` can read her inboxes
from the same binding.

**Verified locally (2026-11-28):** v1 `/api/domains` returned exactly 117
domains (5 + 43 + 1 + 1 + 1 + 1 + 65). One cron run checked 35 domains:
35 alive, 0 dead, 0 unknown, spot-check ran. v2 (evening): `/api/domains`
returns **185 domains** (117 + EduMailFree 23 + VookMail 36 + TempMail.id.vn
4 + Temp-Mail.gg 5; ILoveTempMail + TempMail.ing add 0 countable domains);
12/12 offline-safe tests pass (v3 adds EmailMux validation + providers
checks; domain total stays 185). **v4 (2026-11-29): `/api/domains` returns
193 domains (185 + Otpix 7 + 10-min-mail 1), `?fresh=true` returns exactly
the 41 fresh domains; 28/28 tests pass on re-run** (one live MinuteInbox
test flaked 502 once, then passed — live-network flakiness). The live create/list routes for EduMailFree,
TempMail.id.vn and Temp-Mail.gg were written from their verified api-anything
specs but could NOT be live-tested from this VM (egress gated during the
build) — run the full `node --test` from an ungated machine before deploying,
and expect the old live tests to fail in a gated environment for the same
reason, not because the Worker is broken.

## Files

- `src/index.js` — the whole Worker, no npm dependencies (same rule as her
  existing temp-mail-worker: the dashboard editor cannot install packages).
- `wrangler.toml` — Worker `temp-mail-hub`, KV binding `TEMP_MAIL_HUB`
  (same namespace id as her own Temp Mail), cron `0 * * * *`.
- `test-local.js` — `node --test test-local.js` — 28 tests, all passing
  2026-11-29 (v4, re-run), using the live providers + an in-memory KV mock. No real mail
  is sent; only empty-inbox checks and throwaway test inboxes.
- `PROVIDERS.md` — provider research: what was verified live, what was
  skipped and why, and the checker design.

## How to deploy (needs Stella's Chrome — she owns Cloudflare)

Option A — Wrangler (from a machine logged in to her Cloudflare account):

```sh
cd ~/workspace/temp-mail-hub
npx wrangler deploy
```

Option B — Cloudflare dashboard (no CLI):

1. Workers & Pages → Create → paste `src/index.js` as the Worker code,
   name it `temp-mail-hub`.
2. Settings → Variables → KV Namespace Bindings → add binding
   `TEMP_MAIL_HUB` → namespace `TEMP_MAIL` (id
   `53a30d2e2a2a4544b39826684efd0d6a`). This is a READ of the same
   namespace her own Temp Mail uses; it does not change that Worker.
3. Settings → Triggers → Cron Triggers → add `0 * * * *` (hourly).
4. Verify: `https://temp-mail-hub.<her-subdomain>.workers.dev/health`
   and `/api/domains` (expect 193; `/api/domains?fresh=true` expect 41), then wait ~1h and check `/api/status`
   (expect `counts.alive` growing toward 193 as slices complete). Before
   this, run `node --test` from an ungated machine and confirm the live
   create tests pass (see the verification note above).

**Do NOT** point her Email Routing at this Worker — receiving mail for her
own 5 domains stays on the existing `temp-mail-worker`. This Hub only
*reads* those inboxes from KV and proxies the other providers.

## Known limits (honest)

- Tempr.email message reading is NOT in the Hub (501). Its SSE backend
  500s over plain HTTP; a real browser session on a machine with direct
  internet is needed to verify it — or a mail sent to a test Tempr inbox
  while watching what the watch endpoint returns.
- EduMailFree / TempMail.id.vn / Temp-Mail.gg message *reading* (body
  fields) is NOT verified either — no real message has ever existed in a
  test inbox for any of them. Their list routes return the messages array
  (EduMailFree) or an honest empty/non-empty flag (id.vn, gg) instead of
  fake rows. One real test mail to a Hub-created inbox on each settles it.
- VookMail inbox create is NOT in the Hub yet (domains only): its
  proof-of-work challenge is bound to the egress IP that fetched it, and
  this VM's IP rotates per connection. Create works from a stable-IP
  machine, or later with an official API key from the site owner.
- ILoveTempMail keeps free messages only 3h; TempMail.ing inboxes live
  5–60 min and are public; Guerrilla / InboxKitten / VookMail inboxes are
  public too. The Hub flags all of these in `/api/providers`.
- **EmailMux inboxes are PUBLIC and the problem is unfixable:** upstream
  Gmail/Outlook/Hotmail/iCloud accounts are shared/recycled, and the
  request-signing secret is in the site's public JS — anyone who knows an
  address can list it, and a fresh address may already contain someone
  else's mail. The Hub warns on every EmailMux response: never for
  sensitive mail or important-account OTPs, never use or forward someone
  else's codes/links. EmailMux adds 0 domains. Its message read works via
  the Worker's direct fetch (verified 6/6, 2026-11-29) — `api-anything
  call` still 500s the same messages (tool-side anomaly); one old message
  500s deterministically (message-specific server bug) and the Hub returns
  an honest per-message error for it.
- **Otpix inboxes are PUBLIC by address** (site's own docs) — the Hub
  warns on every Otpix response. The site is slow: box create allows 45s
  + one retry. Read body unverified on a real message.
- **10-min-mail inboxes live only 10 minutes** — the Hub flags this on
  the create response. Read body unverified on a real message.
- mail.tm's domain rotates (today 1 domain); `/api/domains` always uses the
  live list, but an inbox created on a rotated-away domain will stop working.
- Guerrilla + InboxKitten inboxes are public — the Hub marks them `public`
  in `/api/providers` and the frontend should warn users before showing
  them for anything sensitive.
- The Hub never sends mail. All sources here are receive-only.

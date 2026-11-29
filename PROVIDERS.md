# Temp-Mail Hub — Provider Research

Verified live from this VM with curl (plain HTTP, no browser, no account, no key)
on **2026-11-28 (Asia/Dhaka)**, unless stated otherwise. No accounts created,
nothing paid, no credentials used. No tokens/passwords are recorded in this file.

Stella already has (do not re-verify here — see `~/workspace/*-api-anything/NOTES.md`):
- **Own Temp Mail** — Cloudflare Email Routing + Worker, 5 own domains, KV-backed. Works.
- **TempMail Cloud** — guest API works plain-HTTP, 43 domains, 4 ops verified.
- **Tempr.email** — 65 domains, inbox via form POST (CSRF+sid) verified; message
  list via SSE backend 500s via curl — PARTIAL.

## Verdict summary

| Verdict | Provider | Domains verified | Why |
|---|---|---|---|
| ✅ USE | mail.tm | 1 (rotates; today: euploading.com) | Full flow verified: domains → create → token → messages |
| ✅ USE | Guerrilla Mail | guerrillamailblock.com (+ guerrillamail.com) | get_email_address + check_email + fetch_email verified |
| ✅ USE | MinuteInbox | 1 confirmed (minafter.com) | Generate → list → read (full HTML body) verified |
| ✅ USE | InboxKitten | 1 (inboxkitten.com) | `GET /api/v1/mail/list?recipient=` returns `[]`, no auth |
| ⚠️ PARTIAL | tempmail.lol | ? (stats API works) | `/v2/inbox/create` hangs (20 s timeout); hCaptcha; account-based v2 API |
| ⚠️ PARTIAL | tempmail.plus | ? | Homepage 200; `/api/mails/<name>` 404 with guessed path; API path unclear |
| ⚠️ PARTIAL | tempail | ? | Session-based `/en/api/kontrol|oku|sil`; no clean REST; needs `oturum` session |
| ⚠️ PARTIAL | mohmal | ? | `/en/create/random` redirects to homepage; no clean API found |
| ⚠️ PARTIAL | emailondeck | ? | Form POST `?act=recap`, server-rendered; no API found |
| ⚠️ PARTIAL | dropmail.me | ? | GraphQL POST returns 405; endpoint unclear from this VM |
| ⚠️ PARTIAL | 10minutemail.net | ? | Homepage 200; bare `ajax.php` = 404; JS bundle not retrievable; flow unclear |
| ⚠️ PARTIAL | sharklasers | ? | Homepage 200; no API found in `gm.js` |
| ⚠️ PARTIAL | yopmail | ? | Homepage 200; inbox fetch 400 / connection fail (000) from this VM |
| ❌ SKIP | temp-mail.org | — | Homepage 403 (bot protection) |
| ❌ SKIP | temp-mail.io | — | API needs key: `{"code":"api_key_empty"}` |
| ❌ SKIP | 1secmail | — | Connection fails (000) from this VM; reported dead elsewhere |
| ❌ SKIP | mail.gw | — | Hangs / timeout (000 after 20 s) from this VM |
| ❌ SKIP | throwawaymail.com | — | Dead (000) |
| ❌ SKIP | 10minutemail.com | — | Homepage 403 |
| ❌ SKIP | fakemailgenerator | — | `/inbox/<name>/` 404; socket.io-based, not Worker-friendly |
| — | Boomlify (known) | — | Official API needs key; guest create times out (see boomlify notes) |
| — | TempHotmail (known) | — | Guest API bot-gated 403; official API paid (see temphotmail notes) |

## ✅ USABLE — details

### 1. mail.tm — https://mail.tm — docs https://docs.mail.tm/
- Auth: none (account password chosen by caller; JWT from `/token`).
- Domains: `GET https://api.mail.tm/domains` → Hydra collection.
  **Today only 1 active domain: `euploading.com`** (domains rotate; check live).
- Create: `POST https://api.mail.tm/accounts` JSON
  `{"address":"<name>@euploading.com","password":"<pw>"}` → 201, account object.
  (Using `mail.tm` as the domain fails 422: "domain not valid" — always use a
  domain from the live list.)
- Token: `POST https://api.mail.tm/token` same body → `{"token":"<JWT>"}`.
- List: `GET https://api.mail.tm/messages` + `Authorization: Bearer <JWT>` →
  Hydra collection, `hydra:totalItems: 0` for a fresh inbox. Verified live.
- Read: `GET https://api.mail.tm/messages/{id}` + Bearer (path per docs;
  body extraction not verified — no real mail was sent to the test inbox).
- Account: `GET https://api.mail.tm/me` + Bearer → account object. Verified.
- Delete: `DELETE https://api.mail.tm/accounts/{id}` + Bearer (per docs).
- Notes: 40 MB quota per account. Test account created 2026-11-28
  (`hubtest…@euploading.com`, throwaway, empty).

### 2. Guerrilla Mail — https://www.guerrillamail.com — API https://api.guerrillamail.com/ajax.php
- Auth: none (session `sid_token` returned by the API, sent with calls; also
  cookie-based). Docs: https://www.guerrillamail.com/GuerrillaMailAPI.html
- Domains: no domain-list endpoint; `get_email_address` returns an address on
  `guerrillamailblock.com` (also guerrillamail.com / sharklasers.com domains
  exist per docs).
- Create: `GET https://api.guerrillamail.com/ajax.php?f=get_email_address&lang=en`
  → `{"email_addr":"…@guerrillamailblock.com","email_timestamp":…,
  "alias":"…","sid_token":"…"}`. Verified live.
- List: `GET …?f=check_email&seq=0` (cookie or sid_token) → `{"list":[…]}`
  including a Welcome message. Verified live.
  Quirk: `f=get_email_list` and `f=get_mail_list` (with `seq=0&sid_token=…`)
  returned an **empty 200 body** from this VM — use `check_email` instead.
- Read: `GET …?f=fetch_email&email_id=<id>` → full message (from/subject/
  excerpt/body). Verified live (welcome message, mail_id from check_email).
- Delete: `f=del_email&email_ids=<id>` (per docs). Set user:
  `f=set_email_user&email_user=<name>&sid_token=…` (per docs).
- Notes: inboxes are public-ish and messages drop after ~1 h.

### 3. MinuteInbox — https://www.minuteinbox.com
- Auth: none (session cookie + `CSRF` token from homepage + `X-Requested-With:
  XMLHttpRequest` header required).
- Domains: 1 confirmed — `minafter.com` (generated address
  `myron.tha@minafter.com`). Site may rotate more; no domain-list endpoint found.
- Create: `GET https://www.minuteinbox.com/index/index?csrf_token=<CSRF>`
  (XHR header) → `{"email":"<random>@minafter.com"}`. Verified live.
- List: `GET https://www.minuteinbox.com/index/refresh?csrf_token=<CSRF>`
  (XHR header) → JSON array of messages (welcome message id 1 present).
  Verified live.
- Read: `POST https://www.minuteinbox.com/index/email` (XHR header)
  form `id=<id>&csrf_token=<CSRF>` → `{"predmet":…,"od":…,"id":"1",
  "enc":"quoted-printable","telo":"<full HTML>"}`. Verified live.
- Delete: `GET/POST /delete-email/<id>` (per JS); download `/download-email/<id>`.
- Notes: CSRF is a 64-hex token embedded in the homepage (`CSRF="…"`).
  Without the XHR header, `/index/index` returns the homepage HTML.

### 4. InboxKitten — https://inboxkitten.com (open source, Mailgun-backed)
- Auth: none. No create step — any name works; the inbox is the address.
- Domains: 1 — `inboxkitten.com`.
- List: `GET https://inboxkitten.com/api/v1/mail/list?recipient=<name>`
  → `[]` for an empty inbox. Verified live.
- Read: `GET https://inboxkitten.com/api/v1/mail/list?mailKey=<key>` (per the
  project's docs; the key comes from a listed message — not verified, no real
  mail was sent).
- Notes: inboxes are public (anyone who knows the name can list it).

## ⚠️ PARTIAL — details

- **tempmail.lol** — `GET https://api.tempmail.lol/v2/stats` works
  (`{"emails_received":…,"clients_connected":0}`). But
  `POST /v2/inbox/create` hangs (000 after 20 s) from this VM; the v2 API is
  account-based (signup/login/challenge) and the site uses hCaptcha.
- **tempmail.plus** — homepage 200; JS references `/api/mails/` and
  `/api/box/hidden`, but `GET /api/mails/test123` → 404 (nginx). Correct
  path not found.
- **tempail** — homepage inline JS defines
  `https://tempail.com/en/api/kontrol|sil|yoket|oku|duzelt|sifre|iletisim/`.
  `kontrol` posts `{oturum, tarih, geri_don}` (session-based); bare POST
  returned empty. No clean REST flow verified.
- **mohmal** — homepage 200; `/en/create` and `/en/create/random` exist as
  links, but `/en/create/random` redirects to the homepage; no address was
  created and no API endpoint was found in the JS bundle.
- **emailondeck** — homepage 200; form posts `?act=recap`; server-rendered,
  no API endpoint found.
- **dropmail.me** — `POST https://dropmail.me/api/graphql` → 405; the
  `graphql.js` bundle could not be fetched (empty); correct endpoint unclear.
- **10minutemail.net** — homepage 200; bare `ajax.php` → site 404 page;
  the main JS bundle fetch returned only ~3 KB (not the real script), so the
  ajax actions could not be extracted.
- **sharklasers** — homepage 200; `js/gm.js` contains no API endpoints.
- **yopmail** — homepage 200; `GET /en/inbox?login=<name>` → 400, and with
  cookies → connection fail (000). HTML-scraping only per other wrappers.

## ❌ SKIP — details

- **temp-mail.org** — homepage 403 (bot protection).
- **temp-mail.io** — `GET https://api.temp-mail.io/v1/domains` →
  `{"error":{"code":"api_key_empty"}}`. API key required.
- **1secmail** — `GET https://www.1secmail.com/api/v1/?action=getDomainList`
  → connection fail (000) from this VM; other tools also report it dead.
- **mail.gw** — `GET https://api.mail.gw/domains` → timeout (000 after 20 s)
  from this VM (mail.tm-compatible API, different operator).
- **throwawaymail.com** — dead (000).
- **10minutemail.com** — homepage 403.
- **fakemailgenerator** — `/inbox/<name>/` → 404; live inbox is socket.io-based.

## Dead / alive checker — what proves a domain is alive

Three signals, strongest last (a Worker can run all three with plain `fetch`):

1. **MX records exist** — DNS-over-HTTPS, e.g.
   `GET https://cloudflare-dns.com/dns-query?name=<domain>&type=MX`
   with `Accept: application/dns-json`. Verified 2026-11-28:
   - `euploading.com` → `10 mx.smtp.is.`
   - `guerrillamailblock.com` → `1 mail.guerrillamailblock.com.`
   - `minafter.com` → `10 mail.minafter.com.`
   - `inboxkitten.com` → `10 mxa.mailgun.org.`, `10 mxb.mailgun.org.`
   - `tempmail.cloud` → `10 mail.tempmail.cloud.`
   - `tempr.email` → `10 mx.discard.email.`
   A domain with no MX cannot receive mail — dead by definition. (In a
   Cloudflare Worker there is no built-in DNS API; use the DoH fetch above.)
2. **Domain is in the provider's live domain list** — e.g. mail.tm
   `GET /domains`, TempMail Cloud `GET /api/config`, Tempr.email homepage
   dropdown. If the provider dropped the domain, it is dead even if MX lingers.
3. **Inbox create works on that domain** — strongest: actually create a guest
   inbox on the domain (mail.tm account, MinuteInbox generate, Guerrilla
   get_email_address) and confirm a 200/201. If create fails, the domain is
   dead for practical purposes.

Recommended checker design for the unified Worker: run (1) + (2) for every
domain on a schedule (cheap, no inbox spam), and run (3) only as a periodic
spot-check or when (1)/(2) disagree. Cache results in KV with a timestamp;
mark a domain `alive` / `dead` / `unknown` (check failed, not the domain).

## Recommendation for the unified Worker

Include, in this order:
1. **Own Temp Mail** (5 domains, Cloudflare Routing + KV) — the only
   receiving path Stella controls.
2. **TempMail Cloud** (43 domains) — guest API, fully verified tier-1.
3. **mail.tm** (1 rotating domain) — clean documented REST API, fully verified.
4. **Guerrilla Mail** (guerrillamailblock.com) — public API, verified via
   check_email/fetch_email (avoid get_email_list — empty-body quirk).
5. **MinuteInbox** (minafter.com) — CSRF + XHR header flow, fully verified.
6. **InboxKitten** (inboxkitten.com) — no-auth list endpoint, verified `[]`.
7. **Tempr.email** (65 domains) — PARTIAL: include domain list + inbox open
   only; message read is unverified (SSE backend 500s).

That is **5 own + 43 + 1 + 1 + 1 + 1 + 65 = 117 domains** reachable from one
Worker with plain `fetch`, no browser, no key. Skip Boomlify (needs key),
TempHotmail (bot-gated + paid), temp-mail.io (key), 1secmail/mail.gw (dead
from this VM), temp-mail.org (403), and the partials above until their flows
are verified.

## v2 additions — researched 2026-11-28, added to the Hub the same evening

Full per-site notes live in `~/workspace/<site>-api-anything/NOTES.md`.
All six were verified tier-1 (plain HTTP, no browser, no key) earlier the
same day; the Hub routes were written from those verified specs. The three
Livewire create/list routes could not be live-tested from this VM (its
egress was gated during the build) — run the full `node --test` from an
ungated machine before deploying.

| Provider | Domains added | Hub shape | Privacy / limits |
|---|---|---|---|
| **EduMailFree** | 23 | domains + create (custom/random) + list (messages array) | session; NOT real university accounts; read unverified |
| **VookMail** | 36 | **domains only** — create needs SHA-256 PoW on one stable egress IP (this VM's IP rotates); official API key only from the site owner | PUBLIC after ~2 min idle; 24h lifetime |
| **TempMail.id.vn** | 4, all MX alive | domains + create (custom/random) + list (empty check) | session; NOT private (site warning); NOT real university accounts; read unverified; official API free tier exists (900 reads/mo, needs her token) |
| **Temp-Mail.gg** | 5, all MX alive | domains + generate + list (poll; empty check) + switch address | session-bound, not public; 5 addresses/session; read unverified; official API free tier 100 req/mo (needs her key) |
| **ILoveTempMail** | 0 countable (no domain-list endpoint) | create / get / list / read / mark-read / delete (clean REST, token per mailbox) | token-gated; free messages kept only 3h; read body unverified on a real message; official MCP is Pro/paid |
| **TempMail.ing** | 0 countable (no domain-list endpoint) | generate / list (full bodies in list) / delete message (clean REST, no auth) | PUBLIC inbox; lifetimes 5–60 min (default 10); rate limit 10 req/60s; body extraction unverified on a real message |

**REJECTED for the Hub in v2, ADDED in v3 at Stella's explicit request:**
EmailMux — 0 domains (Gmail/Outlook/Hotmail plus-addresses only), inbox
effectively public (a fresh address already contained someone else's
newsletter), and its official API has no message-read endpoint, so even a
key would not help. The 2026-11-29 fix attempt changed the read picture:
`GET /en/email/{uuid}` returns HTTP 200 for 6/6 real messages via plain
HTTP (curl + Node fetch) and the `#email-html-data` JSON parses to the full
body — so generate / activate / list / read all work from the Worker's own
`fetch` (NOT via `api-anything call`, which still 500s the same uuids —
tool-side anomaly). The public-inbox problem is UNFIXABLE (shared upstream
accounts + the signing secret is in the site's public JS), so the Hub flags
it `public` in `/api/providers`, warns on every EmailMux response, and
returns an honest per-message error for the one old message that 500s
deterministically (message-specific server bug) instead of failing the
whole inbox.

New total: **117 + 23 + 36 + 4 + 5 = 185 countable domains**, plus
ILoveTempMail and TempMail.ing as extra create-and-read sources. The checker
slice stays 35 domains/hour, so a full cycle is now ≈ 6h instead of ≈ 4h.

## v3 addition — EmailMux, added 2026-11-29 at Stella's explicit request

Full notes in `~/workspace/emailmux-api-anything/NOTES.md` (incl. the
2026-11-29 fix attempt). The Hub routes were written from the verified
spec + the fix-attempt findings.

| Provider | Domains added | Hub shape | Privacy / limits |
|---|---|---|---|
| **EmailMux** | **0 countable** (no own domains — Gmail/Outlook/Hotmail/iCloud plus-addresses only) | generate (provider choice) / previous / activate / list (MD5-signed) / read (direct fetch, `#email-html-data` JSON) | **PUBLIC inbox — UNFIXABLE** (shared/recycled upstream accounts; signing secret `yjd683c@47` is in the site's public frontend JS, so anyone can compute the signature). A fresh address may already contain someone else's mail — never for sensitive mail or important-account OTPs; never use/forward someone else's codes/links. Read verified 6/6 real messages via plain HTTP; `api-anything call` still 500s the same uuids (tool-side anomaly, do not use it). One old message 500s deterministically (message-specific server bug) — Hub returns an honest per-message error for it. Official API has no message-read endpoint, so a key cannot help reading. |

New total: **still 185 countable domains** (EmailMux adds 0), now **14
providers** — ILoveTempMail, TempMail.ing and EmailMux as extra
create-and-read sources. Live create-route tests for EmailMux stay pending
(same as v2).

One gap remains across all six new providers (and Tempr.email): **message
reading on a real message is unverified** — no real mail was ever sent to
any test inbox. The honest fix is one test mail to a Hub-created inbox per
provider, then the read routes can be completed or marked 501 like Tempr's.

## v4 — "fresh domains only", built 2026-11-29 at Stella's request

Stella said she will USE the 41 not-yet-leaked domains, so the Hub is now
built around them. Leak check: `DOMAIN-LEAK-CHECK.md` — 4 public
disposable-email blocklists (disposable/disposable-email-domains,
FGRibreau/mailchecker, martenson/disposable-email-domains,
wesbos/burner-email-providers), checked 2026-11-29: **162/203 leaked, 41
fresh**. Every domain served by `/api/domains` now carries
`leak: "fresh" | "leaked" | "unknown"` + `leak_checked_at` (computed at
serve time from that static check — the hourly dead/alive checker NEVER
writes it, so a cron run cannot overwrite it), and
`GET /api/domains?fresh=true` returns ONLY the 41 fresh domains.
Leaked providers/domains stay in the Hub (they still receive mail) —
flagged, never deleted. `/api/providers` also shows a per-provider `fresh`
count and the total (41).

| Provider | Domains added | Hub shape | Privacy / limits |
|---|---|---|---|
| **Otpix** | **7, ALL FRESH** (otpx.top, linshimail.top, tempyx.top, 3691.top, 4840.top, 8164.top, 8462.top) | domains + box create (`POST /api/box`) + inbox (`GET /api/inbox?addr=`) + message read (`GET /api/mail?addr=&id=` — the inbox list has NO body; body comes from /api/mail, verified live 2026-11-29 on a real message: text 3,430 chars, html 8,056 chars) — clean public REST, no key | **PUBLIC inbox by address** (site's own docs: treat the address like a password). Inbox 72h. Site is SLOW — create/list allow 45s + one retry. |
| **10-min-mail** | **1, FRESH** (10-min-mail.com) | new-email (create) + check-email (list) — session cookie held server-side under a random session id (MinuteInbox pattern) | session; inbox lives ONLY 10 minutes. Read body unverified on a real message |

**LEFT OUT of v4 on purpose (all leaked, Stella chose fresh-only):**
EduMails (7/7 leaked), Maildrop (maildrop.cc leaked), TempMail.world (2/2
leaked). Their research stays in `PROVIDERS-NEW.md` — they can be added
later if she changes her mind, but they are NOT in the v4 Hub.

New total: **185 + 7 + 1 = 193 countable domains, 16 providers, 41 fresh**.
The checker slice stays 35 domains/hour, so a full cycle is still ≈ 6h.
Live create-route tests for Otpix + 10-min-mail stay pending (same as v2/v3).

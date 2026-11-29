// Temp-Mail Hub — one Cloudflare Worker for all of Stella's temp-mail sources.
// NO npm dependencies (same rule as her existing temp-mail-worker: the
// dashboard editor cannot install packages).
//
// Sources aggregated (see ../PROVIDERS.md for live verification, 2026-11-28):
//   1. own       — her own Temp Mail: Cloudflare Email Routing + KV, 5 domains.
//                  The ONLY receiving path she controls. Read-only here.
//   2. tmc       — TempMail Cloud guest API, 43 domains (live list).
//   3. mailtm    — mail.tm documented REST API, 1 rotating domain (live list).
//   4. guerrilla — Guerrilla Mail public API, guerrillamailblock.com.
//   5. minuteinbox — MinuteInbox, minafter.com (CSRF + XHR header flow).
//   6. inboxkitten — InboxKitten, inboxkitten.com, no auth.
//   7. tempr     — Tempr.email, 65 domains. Domain list + inbox open only:
//                  its message-list backend (SSE) 500s over plain HTTP, so
//                  message reading is NOT offered (honest 501, see below).
//   8. edumail   — EduMailFree, 23 domains (Livewire v4). Domain list +
//                  inbox create (custom/random) + message list. Message
//                  *reading* (row/body fields) is unverified — no real
//                  message has ever existed in a test inbox.
//   9. vookmail  — VookMail, 36 domains. DOMAINS ONLY in this version:
//                  list_domains is a plain unauthenticated GET. Inbox
//                  create needs a SHA-256 proof-of-work solved on the same
//                  egress IP as the challenge fetch (this VM's IP rotates,
//                  so create is phase 2 — see PROVIDERS.md).
//  10. idvn      — TempMail.id.vn, 4 domains (Livewire v4). Domain list +
//                  inbox create (custom/random) + message list (empty check;
//                  guest read path is a Filament table action, unverified).
//  11. tempmailgg — Temp-Mail.gg, 5 domains (Livewire v4). Domain list +
//                  inbox generate + message list (poll; empty check) +
//                  switch address. Guest read path unverified.
//  12. ilovetemp — ILoveTempMail, no enumerable domains (server assigns a
//                  random one; observed ilovetempmail.com, dyoxo.com,
//                  zapuuo.com, regityc.com). Clean REST guest API:
//                  create / get / list / read / mark-read / delete.
//                  Adds 0 countable domains.
//  13. temping   — TempMail.ing, no enumerable domains (server assigns a
//                  random one; observed texttoimage.net, animateany.com,
//                  omniflashproai.com, z-image-omni-base.com). Clean REST
//                  guest API, no auth: generate / list (full bodies in the
//                  list response) / delete message. Adds 0 countable
//                  domains. Lifetimes are short (5–60 min, default 10).
//  14. emailmux  — EmailMux, NO own domains (Gmail/Outlook/Hotmail/iCloud
//                  plus-addresses only — the "providers" are upstream
//                  accounts, not domains). Generate / previous / activate /
//                  list / read via plain fetch. Adds 0 countable domains
//                  (Hub stays 185). Inboxes are PUBLIC (shared upstream
//                  accounts + the signing secret is in the site's public
//                  JS — see below). Read via direct fetch ONLY: verified
//                  6/6 real messages 2026-11-29; api-anything call still
//                  500s the same uuids (tool-side anomaly). One old message
//                  500s deterministically (message-specific server bug) —
//                  the Hub returns an honest per-message error for it.
//  15. otpix     — Otpix, 7 domains, all FRESH (not in any public blocklist
//                  checked 2026-11-29). Clean public REST: POST /api/box +
//                  GET /api/inbox. Inboxes are PUBLIC by address (site's
//                  own docs) — flag + warn. The site is SLOW (first create
//                  timed out at 20s; retry at 45s answered in ~8.6s) — long
//                  timeouts + one retry. Read body unverified on a real
//                  message (messages come back in the inbox response).
//  16. tenmin     — 10-min-mail, 1 domain (10-min-mail.com, FRESH). POST
//                  /api/new-email + GET /api/check-email, session cookie
//                  held server-side under a random session id (same pattern
//                  as MinuteInbox). Inbox lives ONLY 10 minutes — flag it.
//                  Read body unverified on a real message.
//
// Fresh / leaked flags (v4, checked 2026-11-29): every domain served by
// /api/domains carries `leak: "fresh" | "leaked" | "unknown"` plus
// `leak_checked_at`. "fresh" = in NONE of the 4 public disposable-email
// blocklists checked (disposable/disposable-email-domains,
// FGRibreau/mailchecker, martenson/disposable-email-domains,
// wesbos/burner-email-providers). "leaked" = in at least one. "unknown" =
// a domain the live lists returned that was never in the checked set
// (e.g. a rotated mail.tm domain). The flag is computed at serve time
// from a static set — the hourly dead/alive checker NEVER writes it, so
// it can never be overwritten by a cron run. See DOMAIN-LEAK-CHECK.md:
// 41 fresh of 203 checked (185 Hub v3 + 18 new candidates); v4 uses only
// the fresh new ones (Otpix 7 + 10-min-mail 1) — EduMails (7/7 leaked),
// Maildrop (leaked) and TempMail.world (2/2 leaked) were left OUT.
//
// Dead/alive checker: a scheduled (cron) run checks every domain with
//   (1) MX record via DNS-over-HTTPS, and (2) membership in the provider's
//   live domain list. A rotating spot-check (max 1 per run, only if the last
//   one is >6h old) actually creates a guest inbox on one create-capable
//   provider. Results live in KV under `hub:status:<domain>` plus one
//   aggregated blob `hub:status:all` (one KV read serves /api/domains and
//   /api/status). Statuses: alive | dead | unknown (check failed, not the domain).
//
// Privacy: Guerrilla and InboxKitten inboxes are PUBLIC (anyone who knows the
// address/name can read them). EmailMux inboxes are PUBLIC too — and worse:
// the upstream Gmail/Outlook/Hotmail/iCloud accounts are shared/recycled,
// so a freshly generated address may already contain someone else's mail
// (verified 2026-11-28/29). Never for sensitive mail or important-account
// OTPs; never use or forward someone else's codes/links. TempMail Cloud
// mailboxes are token-guarded.
// Tokens/passwords are never logged and never stored by this Worker —
// MinuteInbox/Tempr.email session cookies live in KV only under a random
// session id the client holds, with a 1h TTL.
//
// KV binding: TEMP_MAIL_HUB -> the SAME namespace as her own Temp Mail
// (53a30d2e2a2a4544b39826684efd0d6a) so /api/own/inbox can read `inbox:<addr>`
// keys. Hub keys use the `hub:` prefix and never collide with inbox keys.

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const OWN_DOMAINS = [
  "toolkitgen.xyz",
  "toolkithub.site",
  "fmf.toolkitgen.xyz",
  "facelesshub.site",
  "toolkithub.info",
];

// Static fallbacks (live lists are fetched on every /api/domains call).
const TMC_DOMAINS_FALLBACK = [
  "tempmail.cloud", "inbox.tempmail.cloud", "digital.tempmail.cloud",
  "huggsfeld.store", "ulitmtehub.store", "gurmerly.online",
  "hydood.gurmerly.online", "sponserme.store", "buyaitools.site",
  "displayme.store", "rankme.site", "pemoteme.online",
  "maker.buyaitools.site", "buddyy.buyaitools.site",
  "ielan.displayme.store", "jublin.displayme.store", "kanjoosbahi.site",
  "guetshb.store", "advertisehereon.tech", "pemoteusonourweb.store",
  "addyourdoaminhere.sbs", "pemoteusonourweb.site",
  "addyourdoaminhere.site", "pemoteusonourweb.sbs",
  "addyourdoaminhere.store", "addyourdoaminhere.online",
  "pemoteusonourweb.online", "addyourcustomdoaminhere.store",
  "imlimikom.store", "lailmiki.store", "bahitarahero.store",
  "karkambahi.store", "kardarankab.online", "kallokarlabahi.online",
  "bahitarastarha.store", "vornelixa.store", "qevnaro.store",
  "zulmavix.store", "kervunio.store", "nexqoria.store", "tavluniq.store",
  "rovexani.store", "mivqento.store",
];

const TEMPR_DOMAINS_FALLBACK = [
  "tempr.email", "trashmailr.com", "discard.email", "discardmail.com",
  "discardmail.de", "spambog.com", "spambog.de", "spambog.ru", "0815.ru",
  "freundin.ru", "s0ny.net", "1mail.x24hr.com", "from.onmypc.info",
  "now.mefound.com", "mowgli.jungleheart.com", "cr.cloudns.asia",
  "tls.cloudns.asia", "msft.cloudns.asia", "b.cr.cloudns.asia",
  "ssl.tls.cloudns.asia", "sweetxxx.de", "dvd.dns-cloud.net",
  "dvd.dnsabr.com", "bd.dns-cloud.net", "yx.dns-cloud.net",
  "shit.dns-cloud.net", "shit.dnsabr.com", "eu.dns-cloud.net",
  "eu.dnsabr.com", "asia.dnsabr.com", "8.dnsabr.com", "pw.8.dnsabr.com",
  "mm.8.dnsabr.com", "23.8.dnsabr.com", "pw.epac.to", "sexy.camdvr.org",
  "888.dns-cloud.net", "adult-work.info", "trap-mail.de", "m.cloudns.cl",
  "t.woeishyang.com", "pflege-schoene-haut.de", "okmail.p-e.kr",
  "hotbird.giize.com", "as10.ddnsfree.com", "mehr-bitcoin.de",
  "a1b2.cloudns.ph", "spam.ceo", "tester2341.great-site.net",
  "koes.justdied.com", "tempmail.giize.com", "onion.ee.eu.org",
  "smashmail.de", "fikus.work.gd", "tm.cloud-ip.cc", "norengserv.eu.org",
  "cornhub.my.id", "islomfox.ru", "artisballs.dns.army", "digidaw.qd.je",
  "adult.l.cd", "rks.gleeze.com", "myinboxes.gleeze.com",
  "artisballs.onthewifi.com", "codez.space",
];

const EDUMAIL_DOMAINS_FALLBACK = [
  "olive.edu.pl", "mail.olive.edu.pl", "student.olive.edu.pl",
  "semar.edu.pl", "unibiz.edu.pl", "id.semar.edu.pl", "dev.semar.edu.pl",
  "student.semar.edu.pl", "teacher.semar.edu.pl", "lab.agp.edu.pl",
  "up.agp.edu.pl", "campus.agp.edu.pl", "soma.edu.pl", "agp.edu.pl",
  "inbo.email", "inboxin.email", "montecarlo.pw", "kokomail.cc",
  "dailypolicywatch.com", "limemail.biz", "ilyy.org", "securamail.org",
  "warmeta.net",
];

const VOOKMAIL_DOMAINS_FALLBACK = [
  "boxentra.com", "inboxinity.com", "inboxnuvia.com", "lockomail.com",
  "mailentro.com", "mailkivo.com", "mailnexio.com", "mailnuvia.com",
  "mailquix.com", "mailviro.com", "mailvona.com", "mailzena.com",
  "mailziq.com", "mivomail.com", "niramail.com", "privoramail.com",
  "privoxmail.com", "qivomail.com", "qorimail.com", "safixmail.com",
  "secromail.com", "securemailo.com", "tmallbox.com", "trustmailo.com",
  "velnuvia.com", "vexonmail.com", "veylax.com", "vimomail.com",
  "vomailo.com", "zinboxa.com", "mailcogny.com", "hitexi.com",
  "helmetmail.com", "trkolik.com", "ottxt.com", "moiff.com",
];

const IDVN_DOMAINS_FALLBACK = [
  "tempmail.id.vn", "1trick.net", "nghienplus.io.vn", "uki.io.vn",
];

const GG_DOMAINS_FALLBACK = [
  "fibmail.com", "gensmail.com", "gimbmail.com", "bont.edu.gr", "topa.edu.pl",
];

// v4: Otpix — all 7 domains FRESH (none in any public blocklist, 2026-11-29).
const OTPX_DOMAINS_FALLBACK = [
  "otpx.top", "linshimail.top", "tempyx.top", "3691.top", "4840.top",
  "8164.top", "8462.top",
];

const SINGLE_DOMAINS = {
  mailtm: ["euploading.com"], // rotates — live list wins when it answers
  guerrilla: ["guerrillamailblock.com"],
  minuteinbox: ["minafter.com"],
  inboxkitten: ["inboxkitten.com"],
  tenmin: ["10-min-mail.com"], // v4: 10-min-mail, FRESH, inbox lives 10 min
};

// --- fresh / leaked flags (v4) ------------------------------------------------
// Checked 2026-11-29 against 4 public disposable-email blocklists (see
// DOMAIN-LEAK-CHECK.md). 41 fresh of the 203 checked. The flag is computed
// at serve time from this static set — the dead/alive checker never writes
// it, so a cron run can never overwrite it. A domain the live lists return
// that was never checked (e.g. a rotated mail.tm domain) is "unknown".
const LEAK_CHECKED_AT = "2026-11-29";
const FRESH_DOMAINS = new Set([
  // own 5
  "toolkitgen.xyz", "toolkithub.site", "fmf.toolkitgen.xyz",
  "facelesshub.site", "toolkithub.info",
  // VookMail 27 fresh of 36
  "boxentra.com", "inboxnuvia.com", "lockomail.com", "mailentro.com",
  "mailkivo.com", "mailquix.com", "mailviro.com", "mailvona.com",
  "mailziq.com", "niramail.com", "privoramail.com", "qivomail.com",
  "qorimail.com", "safixmail.com", "secromail.com", "trustmailo.com",
  "velnuvia.com", "vexonmail.com", "veylax.com", "vimomail.com",
  "vomailo.com", "zinboxa.com", "mailcogny.com", "helmetmail.com",
  "trkolik.com", "ottxt.com", "moiff.com",
  // Temp-Mail.gg 1 fresh
  "gensmail.com",
  // Otpix 7 fresh
  "otpx.top", "linshimail.top", "tempyx.top", "3691.top", "4840.top",
  "8164.top", "8462.top",
  // 10-min-mail 1 fresh
  "10-min-mail.com",
]);

// Every static fallback domain that is NOT fresh is leaked (it was in at
// least one of the 4 blocklists). Live-only domains are neither.
const LEAKED_DOMAINS = new Set(
  [
    ...OWN_DOMAINS, ...TMC_DOMAINS_FALLBACK, ...TEMPR_DOMAINS_FALLBACK,
    ...EDUMAIL_DOMAINS_FALLBACK, ...VOOKMAIL_DOMAINS_FALLBACK,
    ...IDVN_DOMAINS_FALLBACK, ...GG_DOMAINS_FALLBACK,
    ...Object.values(SINGLE_DOMAINS).flat(), ...OTPX_DOMAINS_FALLBACK,
  ].filter((d) => !FRESH_DOMAINS.has(d)),
);

function leakStatus(domain) {
  const d = domain.toLowerCase();
  if (FRESH_DOMAINS.has(d)) return "fresh";
  if (LEAKED_DOMAINS.has(d)) return "leaked";
  return "unknown";
}

const PROVIDERS = [
  { id: "own", name: "Own Temp Mail", site: "https://temp-mail-six-sigma.vercel.app",
    privacy: "private", note: "Stella's own domains via Cloudflare Email Routing + KV. The only receiving path she controls.", domains: OWN_DOMAINS },
  { id: "tmc", name: "TempMail Cloud", site: "https://tempmail.cloud",
    privacy: "token", note: "Guest mailboxes, password-protected, token per mailbox. Official receiving API is paused; guest frontend API is used.", domains: TMC_DOMAINS_FALLBACK },
  { id: "mailtm", name: "mail.tm", site: "https://mail.tm",
    privacy: "account", note: "Documented REST API. Domain rotates; always use the live list.", domains: SINGLE_DOMAINS.mailtm },
  { id: "guerrilla", name: "Guerrilla Mail", site: "https://www.guerrillamail.com",
    privacy: "public", note: "PUBLIC inbox — anyone who knows the address can read it. Messages drop after ~1h.", domains: SINGLE_DOMAINS.guerrilla },
  { id: "minuteinbox", name: "MinuteInbox", site: "https://www.minuteinbox.com",
    privacy: "session", note: "Session cookie + CSRF flow; the Hub holds the session server-side under a random session id.", domains: SINGLE_DOMAINS.minuteinbox },
  { id: "inboxkitten", name: "InboxKitten", site: "https://inboxkitten.com",
    privacy: "public", note: "PUBLIC inbox — anyone who knows the name can list it. Open source, Mailgun-backed.", domains: SINGLE_DOMAINS.inboxkitten },
  { id: "tempr", name: "Tempr.email", site: "https://tempr.email",
    privacy: "session", note: "PARTIAL: domain list + inbox open work. Message reading is NOT verified — its SSE backend returns 500 over plain HTTP.", domains: TEMPR_DOMAINS_FALLBACK },
  { id: "edumail", name: "EduMailFree", site: "https://edumailfree.com",
    privacy: "session", note: "Academic-style .edu.pl-family domains. Guest inboxes are session-bound. NOT real university accounts — never for student-discount claims. Message reading (row/body fields) is NOT verified — no real message has ever existed in a test inbox.", domains: EDUMAIL_DOMAINS_FALLBACK },
  { id: "vookmail", name: "VookMail", site: "https://www.vookmail.com",
    privacy: "public", note: "DOMAINS ONLY in this version. Guest inboxes are PUBLIC after ~2 min idle (site's own FAQ). Inbox create needs a SHA-256 proof-of-work on one stable egress IP — phase 2.", domains: VOOKMAIL_DOMAINS_FALLBACK },
  { id: "idvn", name: "TempMail.id.vn", site: "https://tempmail.id.vn",
    privacy: "session", note: "Guest inboxes are NOT private (site's own warning: others may share access). NOT real university accounts. Guest message reading is NOT verified — the read path is a Filament table action, not a plain URL.", domains: IDVN_DOMAINS_FALLBACK },
  { id: "tempmailgg", name: "Temp-Mail.gg", site: "https://temp-mail.gg",
    privacy: "session", note: "Guest inboxes are session-bound, not public (verified by experiment). 2 EDU domains owned by the site — NOT real university accounts. Guest message reading is NOT verified. Guest quota is 5 addresses per session.", domains: GG_DOMAINS_FALLBACK },
  { id: "ilovetemp", name: "ILoveTempMail", site: "https://ilovetempmail.com",
    privacy: "token", note: "No enumerable domains — the server assigns a random domain at creation, so it adds 0 countable domains. Token-gated inboxes (not public). Free messages are kept only 3h — read fast.", domains: [] },
  { id: "temping", name: "TempMail.ing", site: "https://tempmail.ing",
    privacy: "public", note: "No enumerable domains — the server assigns a random domain at creation, so it adds 0 countable domains. PUBLIC inbox (address alone opens it). Lifetimes are short: 5–60 min, default 10. Rate limit 10 req/60s.", domains: [] },
  { id: "emailmux", name: "EmailMux", site: "https://emailmux.com",
    privacy: "public", note: "No own domains — Gmail/Outlook/Hotmail/iCloud plus-addresses only, so it adds 0 countable domains. PUBLIC inbox — anyone who knows the address can list it (the signing secret is in the site's public JS; upstream accounts are shared/recycled, so a fresh address may already contain someone else's mail). Never for sensitive mail or important-account OTPs; never use or forward someone else's codes/links. Read works via direct fetch (verified 6/6 real messages 2026-11-29); one old message 500s deterministically (message-specific server bug) — the read route returns an honest per-message error for it, never a fake body.", domains: [] },
  { id: "otpix", name: "Otpix", site: "https://otpx.top",
    privacy: "public", note: "v4 — 7 domains, ALL FRESH (not in any public blocklist checked 2026-11-29). Clean public REST: POST /api/box + GET /api/inbox. PUBLIC inbox by address — anyone who knows the full address can read it (site's own docs: treat the address like a password). Inbox 72h. The site is SLOW — create allows a long timeout + one retry. Read body unverified on a real message (messages come back in the inbox response).", domains: OTPX_DOMAINS_FALLBACK },
  { id: "tenmin", name: "10-min-mail", site: "https://www.10-min-mail.com",
    privacy: "session", note: "v4 — 1 domain (10-min-mail.com), FRESH. Session cookie held server-side under a random session id (same pattern as MinuteInbox). Inbox lives ONLY 10 minutes — good for one OTP, bad for anything slow. Read body unverified on a real message (messages come back in the check-email response).", domains: SINGLE_DOMAINS.tenmin },
];

// Checker tuning: keep a scheduled run under the free-plan subrequest budget.
const CHECK_CHUNK = 35; // domains checked per cron run (35 MX + ~7 lists + 1 spot-check); full cycle over 193 domains ≈ 6h
const SPOT_CHECK_MIN_GAP_MS = 6 * 60 * 60 * 1000; // at most one inbox-create spot-check per 6h
const STATUS_TTL_SECONDS = 7 * 24 * 3600; // cached statuses live a week
const SESSION_TTL_SECONDS = 3600;

// --- small helpers ----------------------------------------------------------

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders() },
  });
}

function err(message, status = 400, extra = {}) {
  return json({ error: message, ...extra }, status);
}

// fetch with a timeout; returns null on network error / timeout (never throws).
async function timedFetch(url, opts = {}, ms = 8000) {
  try {
    const res = await fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
    return res;
  } catch {
    return null;
  }
}

async function safeJson(res) {
  if (!res) return null;
  const text = await res.text();
  try { return JSON.parse(text); } catch { return { raw: text }; }
}

function browserHeaders(extra = {}) {
  return {
    "User-Agent": UA,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: "https://tempmail.cloud/",
    Origin: "https://tempmail.cloud",
    ...extra,
  };
}

function isValidDomain(d) {
  return typeof d === "string" && /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(d);
}

// --- MD5 (RFC 1321), pure JS, no deps ----------------------------------------
// WebCrypto (crypto.subtle) has no MD5. EmailMux signs its activate/list
// calls with MD5(secret + email + timestamp) — so the Worker computes it
// here. The secret is NOT a private credential: it is embedded in
// EmailMux's own public frontend JS (/static/index.js) for anyone to read,
// which is exactly why EmailMux inboxes are public.
function md5Hex(input) {
  const bytes = new TextEncoder().encode(input);
  const shifts = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  const K = [];
  for (let i = 0; i < 64; i++) K.push(Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
  const padded = [...bytes, 0x80];
  while (padded.length % 64 !== 56) padded.push(0);
  const bitLen = bytes.length * 8;
  for (const v of [bitLen >>> 0, Math.floor(bitLen / 4294967296) >>> 0]) {
    padded.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
  }
  const rotl = (x, c) => ((x << c) | (x >>> (32 - c))) >>> 0;
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let off = 0; off < padded.length; off += 64) {
    const M = [];
    for (let j = 0; j < 16; j++) {
      M.push((padded[off + j * 4] | (padded[off + j * 4 + 1] << 8) | (padded[off + j * 4 + 2] << 16) | (padded[off + j * 4 + 3] << 24)) >>> 0);
    }
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + M[g]) >>> 0;
      A = D; D = C; C = B; B = (B + rotl(F, shifts[i])) >>> 0;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const hexWord = (n) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  return [a0, b0, c0, d0].map(hexWord).join("");
}

// --- EmailMux helpers --------------------------------------------------------
// PUBLIC signing secret (site's own frontend JS) — NOT a private credential.
const EMAILMUX_SECRET = "yjd683c@47";
const EMAILMUX_PROVIDERS = ["all", "outlook", "hotmail", "gmail", "googlemail", "icloud", "temp"];
const EMAILMUX_PUBLIC_WARNING = "PUBLIC inbox — anyone who knows the address can list it, and a fresh address may already contain someone else's mail. Never for sensitive mail or important-account OTPs; never use or forward someone else's codes/links.";

function emailmuxSignedHeaders(email) {
  const timestamp = String(Date.now());
  return {
    timestamp,
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      "X-API-Timestamp": timestamp,
      "X-API-Signature": md5Hex(EMAILMUX_SECRET + email + timestamp),
    },
  };
}

// Parse an EmailMux message-detail page: the body is JSON in a
// <script id="email-html-data"> tag. Returns the HTML string, or null if
// the page has no such tag (e.g. the server's generic 500 page for a
// message whose rendering breaks — message-specific bug, not a whole-inbox
// failure). Never invent a body.
function parseEmailmuxBody(html) {
  if (!html) return null;
  const m = html.match(/<script[^>]*id=["']email-html-data["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return null;
  const raw = m[1].trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === "string") return parsed;
    if (parsed && typeof parsed === "object") {
      return parsed.html || parsed.body || parsed.content || parsed.message || JSON.stringify(parsed);
    }
    return String(parsed);
  } catch {
    return raw;
  }
}

function emailmuxText(html) {
  if (!html) return "";
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, " ").trim();
}

// --- provider live domain lists ---------------------------------------------

async function fetchTmcDomains() {
  const res = await timedFetch("https://tempmail.cloud/api/config", { headers: browserHeaders() });
  const data = await safeJson(res);
  // NOTE: /api/config returns domains as OBJECTS {id, active, domain, ...},
  // not strings — map them down and keep only active ones.
  const raw = data && Array.isArray(data.domains) ? data.domains : null;
  if (!raw) return null;
  const list = raw
    .filter((d) => d && typeof d.domain === "string" && d.active !== false)
    .map((d) => d.domain);
  return list.length ? list : null;
}

async function fetchMailtmDomains() {
  const res = await timedFetch("https://api.mail.tm/domains", { headers: { Accept: "application/ld+json" } });
  const data = await safeJson(res);
  const members = data && Array.isArray(data["hydra:member"]) ? data["hydra:member"] : null;
  if (!members) return null;
  const list = members.filter((m) => m.isActive !== false).map((m) => m.domain).filter(Boolean);
  return list.length ? list : null;
}

function parseTemprDomains(html) {
  if (!html) return null;
  const out = [];
  const re1 = /<option[^>]*value="([^"]+)"[^>]*data-passwordable="(true|false)"/gi;
  const re2 = /<option[^>]*data-passwordable="(true|false)"[^>]*value="([^"]+)"/gi;
  let m;
  while ((m = re1.exec(html))) out.push({ domain: m[1], passwordable: m[2] === "true" });
  if (!out.length) while ((m = re2.exec(html))) out.push({ domain: m[2], passwordable: m[1] === "true" });
  return out.length ? out : null;
}

async function fetchTemprDomains() {
  const res = await timedFetch("https://tempr.email/en/", { headers: { "User-Agent": UA } });
  if (!res) return null;
  const html = await res.text();
  const parsed = parseTemprDomains(html);
  return parsed ? parsed.map((p) => p.domain) : null;
}

// --- Livewire v4 helpers (EduMailFree / TempMail.id.vn / Temp-Mail.gg) --------
// Homepages carry HTML-escaped JSON snapshots in wire:snapshot="..." attrs
// and a CSRF token in data-csrf (gg, idvn) or <meta name="csrf-token">.
function unescapeHtml(s) {
  return s.replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function parseLivewireSnapshots(html) {
  const out = [];
  if (!html) return out;
  const re = /wire:snapshot="([^"]*)"/g;
  let m;
  while ((m = re.exec(html))) {
    try {
      const j = JSON.parse(unescapeHtml(m[1]));
      // Store the DECODED snapshot string: that is what Livewire expects
      // back in the next /livewire/update body.
      out.push({ name: (j.memo && j.memo.name) || "", snapshot: unescapeHtml(m[1]), data: j.data || {} });
    } catch { /* a snapshot that does not parse is skipped, not fatal */ }
  }
  return out;
}

function parseCsrf(html) {
  if (!html) return null;
  const a = html.match(/data-csrf="([^"]+)"/);
  if (a) return a[1];
  const b = html.match(/<meta[^>]*name="csrf-token"[^>]*content="([^"]+)"/i);
  if (b) return b[1];
  const c = html.match(/<meta[^>]*content="([^"]+)"[^>]*name="csrf-token"/i);
  return c ? c[1] : null;
}

function collectCookies(setCookieHeaders) {
  return (setCookieHeaders || [])
    .map((h) => String(h).split(";")[0].trim())
    .filter((p) => p.includes("="))
    .join("; ");
}

function getSetCookieArray(res) {
  if (!res) return [];
  return typeof res.headers.getSetCookie === "function"
    ? res.headers.getSetCookie()
    : [res.headers.get("set-cookie") || ""];
}

// One homepage GET: returns { html, cookie, csrf, snapshots } or null.
async function livewireHome(url, referer) {
  const res = await timedFetch(url, { headers: { "User-Agent": UA } }, 15000);
  if (!res) return null;
  const html = await res.text();
  return {
    html,
    cookie: collectCookies(getSetCookieArray(res)),
    csrf: parseCsrf(html),
    snapshots: parseLivewireSnapshots(html),
  };
}

function findSnapshot(snapshots, name) {
  return (snapshots || []).find((s) => s.name === name) || null;
}

// One Livewire v4 update POST. Returns the parsed response JSON or null.
// The response carries the next snapshot in components[0].snapshot.
async function livewireUpdate(url, { csrf, snapshot, cookie, updates = {}, calls = [], referer }) {
  const res = await timedFetch(url, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      "Content-Type": "application/json",
      "X-CSRF-TOKEN": csrf,
      "X-Livewire": "",
      "X-Requested-With": "XMLHttpRequest",
      Referer: referer,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({
      _token: csrf,
      components: [{ snapshot, updates, calls: calls.map(([method, params]) => ({ path: "", method, params: params || [] })) }],
    }),
  }, 20000);
  if (!res) return null;
  return safeJson(res);
}

function snapshotOf(updateResponse) {
  const c = updateResponse && Array.isArray(updateResponse.components) ? updateResponse.components[0] : null;
  return c && typeof c.snapshot === "string" ? c.snapshot : null;
}

async function fetchVookmailDomains() {
  const res = await timedFetch("https://www.vookmail.com/api/v1/domains?lang=en", { headers: { "User-Agent": UA } });
  const data = await safeJson(res);
  if (!data) return null;
  // Shape seen 2026-11-28: { domains: [...] } with objects or strings,
  // sometimes grouped. Tolerate all three shapes.
  let raw = null;
  if (Array.isArray(data)) raw = data;
  else if (Array.isArray(data.domains)) raw = data.domains;
  else if (data.groups && typeof data.groups === "object") {
    raw = Object.values(data.groups).flat().filter(Boolean);
  }
  if (!raw) return null;
  const list = raw
    .map((d) => (typeof d === "string" ? d : d && d.domain))
    .filter((d) => isValidDomain(d));
  return list.length ? [...new Set(list)] : null;
}

async function fetchEdumailDomains() {
  const home = await livewireHome("https://edumailfree.com/", "https://edumailfree.com/");
  if (!home) return null;
  const snap = findSnapshot(home.snapshots, "frontend.actions");
  const domains = snap && Array.isArray(snap.data.domains) ? snap.data.domains[0] : null;
  if (Array.isArray(domains)) {
    const list = domains.filter((d) => isValidDomain(d));
    if (list.length) return [...new Set(list)];
  }
  return null;
}

async function fetchIdvnDomains() {
  const res = await timedFetch("https://tempmail.id.vn/en", { headers: { "User-Agent": UA } });
  if (!res) return null;
  const html = await res.text();
  const options = [...html.matchAll(/<option[^>]*value="([^"]+)"/gi)]
    .map((m) => m[1].trim().toLowerCase())
    .filter((d) => isValidDomain(d));
  const list = [...new Set(options)];
  // The homepage domain <select> holds exactly the receiving domains; a
  // wildly different count means the page changed — fall back instead.
  return list.length >= 2 && list.length <= 12 ? list : null;
}

async function fetchGgDomains() {
  const home = await livewireHome("https://temp-mail.gg/", "https://temp-mail.gg/");
  if (!home) return null;
  const snap = findSnapshot(home.snapshots, "email-generator");
  const domains = snap && Array.isArray(snap.data.domains) ? snap.data.domains[0] : null;
  if (Array.isArray(domains)) {
    const list = domains.filter((d) => isValidDomain(d));
    if (list.length) return [...new Set(list)];
  }
  // Cross-check: the domain <select> <option>s hold the same list.
  const options = [...home.html.matchAll(/<option[^>]*value="([^"]+)"/gi)]
    .map((m) => m[1].trim().toLowerCase())
    .filter((d) => isValidDomain(d));
  const list = [...new Set(options)];
  return list.length >= 2 && list.length <= 12 ? list : null;
}

// --- Otpix live domain list (v4) ---------------------------------------------
// The homepage lists the live domains; keep only the 7 known ones so a
// page redesign cannot inject junk. Falls back to the static list.
async function fetchOtpxDomains() {
  const res = await timedFetch("https://otpx.top/", { headers: { "User-Agent": UA } }, 15000);
  if (!res) return null;
  const html = await res.text();
  const found = [...new Set(OTPX_DOMAINS_FALLBACK.filter((d) => html.includes(d)))];
  return found.length >= 1 ? found : null;
}

// Live lists for every provider (fallback to the static lists on failure).
async function liveDomainMap() {
  const [tmc, mailtm, tempr, edumail, vookmail, idvn, gg, otpix] = await Promise.all([
    fetchTmcDomains(), fetchMailtmDomains(), fetchTemprDomains(),
    fetchEdumailDomains(), fetchVookmailDomains(), fetchIdvnDomains(), fetchGgDomains(),
    fetchOtpxDomains(),
  ]);
  return {
    own: OWN_DOMAINS,
    tmc: tmc || TMC_DOMAINS_FALLBACK,
    mailtm: mailtm || SINGLE_DOMAINS.mailtm,
    guerrilla: SINGLE_DOMAINS.guerrilla,
    minuteinbox: SINGLE_DOMAINS.minuteinbox,
    inboxkitten: SINGLE_DOMAINS.inboxkitten,
    tempr: tempr || TEMPR_DOMAINS_FALLBACK,
    edumail: edumail || EDUMAIL_DOMAINS_FALLBACK,
    vookmail: vookmail || VOOKMAIL_DOMAINS_FALLBACK,
    idvn: idvn || IDVN_DOMAINS_FALLBACK,
    tempmailgg: gg || GG_DOMAINS_FALLBACK,
    ilovetemp: [],
    temping: [],
    emailmux: [],
    otpix: otpix || OTPX_DOMAINS_FALLBACK,
    tenmin: SINGLE_DOMAINS.tenmin,
  };
}

function allDomains(map) {
  const seen = new Set();
  const out = [];
  for (const p of PROVIDERS) {
    for (const d of map[p.id] || p.domains) {
      const lower = d.toLowerCase();
      if (!seen.has(lower)) { seen.add(lower); out.push({ domain: lower, provider: p.id }); }
    }
  }
  return out;
}

// --- dead/alive checker ------------------------------------------------------

async function hasMx(domain) {
  const res = await timedFetch(
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`,
    { headers: { Accept: "application/dns-json" } },
    6000,
  );
  const data = await safeJson(res);
  if (!data) return null; // check itself failed -> unknown, not dead
  if (data.Status !== 0) return false;
  return Array.isArray(data.Answer) && data.Answer.length > 0;
}

async function checkDomain(domain, liveMap) {
  const mx = await hasMx(domain);
  const inList = liveMap
    ? Object.values(liveMap).some((list) =>
        Array.isArray(list) &&
        list.some((d) => typeof d === "string" && d.toLowerCase() === domain.toLowerCase()))
    : null;
  let status;
  if (mx === false) status = "dead";
  else if (mx === true && inList === false) status = "dead"; // MX lingers but provider dropped it
  else if (mx === true) status = "alive";
  else status = "unknown";
  return {
    domain: domain.toLowerCase(),
    status,
    mx: mx === null ? "unknown" : mx,
    inProviderList: inList === null ? "unknown" : inList,
    checked_at: new Date().toISOString(),
  };
}

// One inbox-create spot-check, rotating providers. Returns {provider, domain, ok} or null.
async function spotCheck(env, lastRun) {
  const now = Date.now();
  const last = lastRun && lastRun.spotCheckAt ? Date.parse(lastRun.spotCheckAt) : 0;
  if (now - last < SPOT_CHECK_MIN_GAP_MS) return null;
  const rotation = ["guerrilla", "minuteinbox", "mailtm"];
  const idx = ((lastRun && lastRun.spotCheckCount) || 0) % rotation.length;
  const provider = rotation[idx];
  let ok = false;
  let domain = "";
  try {
    if (provider === "guerrilla") {
      domain = "guerrillamailblock.com";
      const res = await timedFetch("https://api.guerrillamail.com/ajax.php?f=get_email_address&lang=en");
      const data = await safeJson(res);
      ok = !!(data && data.email_addr && data.email_addr.endsWith("@" + domain));
    } else if (provider === "minuteinbox") {
      domain = "minafter.com";
      const home = await timedFetch("https://www.minuteinbox.com/", { headers: { "User-Agent": UA } });
      const html = home ? await home.text() : "";
      const csrf = (html.match(/CSRF\s*=\s*"([0-9a-f]{32,})"/) || [])[1];
      if (csrf) {
        const res = await timedFetch(
          `https://www.minuteinbox.com/index/index?csrf_token=${csrf}`,
          { headers: { "User-Agent": UA, "X-Requested-With": "XMLHttpRequest" } },
        );
        const data = await safeJson(res);
        ok = !!(data && data.email && data.email.endsWith("@" + domain));
      }
    } else if (provider === "mailtm") {
      const domains = await fetchMailtmDomains();
      domain = (domains && domains[0]) || "euploading.com";
      const name = `hubspot${Math.random().toString(36).slice(2, 10)}`;
      const pw = `Hub!${Math.random().toString(36).slice(2, 10)}Aa1`;
      const res = await timedFetch("https://api.mail.tm/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: `${name}@${domain}`, password: pw }),
      });
      ok = res !== null && (res.status === 201 || res.status === 200);
    }
  } catch { ok = false; }
  return { provider, domain, ok, checked_at: new Date().toISOString() };
}

// --- KV status store ---------------------------------------------------------

async function readStatusBlob(env) {
  if (!env.TEMP_MAIL_HUB) return { domains: {}, updated_at: null };
  const blob = await env.TEMP_MAIL_HUB.get("hub:status:all", "json");
  return blob && typeof blob === "object" ? blob : { domains: {}, updated_at: null };
}

async function writeStatusBlob(env, blob) {
  if (!env.TEMP_MAIL_HUB) return;
  blob.updated_at = new Date().toISOString();
  await env.TEMP_MAIL_HUB.put("hub:status:all", JSON.stringify(blob), { expirationTtl: STATUS_TTL_SECONDS });
}

async function upsertStatus(env, blob, entry) {
  blob.domains[entry.domain] = entry;
  if (env.TEMP_MAIL_HUB) {
    await env.TEMP_MAIL_HUB.put(`hub:status:${entry.domain}`, JSON.stringify(entry), { expirationTtl: STATUS_TTL_SECONDS });
  }
  return blob;
}

// --- TempMail Cloud proxy (browser UA + fresh tm_browser cookie) --------------

async function tmcFetch(path, opts = {}) {
  const cookie = await (async () => {
    try {
      const home = await timedFetch("https://tempmail.cloud/", { headers: browserHeaders() }, 6000);
      if (!home) return "";
      const raw = typeof home.headers.getSetCookie === "function"
        ? home.headers.getSetCookie()
        : [home.headers.get("set-cookie") || ""];
      const m = raw.join("; ").match(/tm_browser=([^;]+)/);
      return m ? `tm_browser=${m[1]}` : "";
    } catch { return ""; }
  })();
  const headers = browserHeaders({
    ...(cookie ? { Cookie: cookie } : {}),
    ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    ...(opts.body ? { "Content-Type": "application/json" } : {}),
  });
  let last = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await timedFetch(`https://tempmail.cloud${path}`, {
      method: opts.method || "GET",
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }, 8000);
    if (!res) { last = null; continue; }
    const data = await safeJson(res);
    if (res.status >= 500 && attempt === 0) continue;
    return { status: res.status, data };
  }
  return { status: 502, data: { error: "TempMail Cloud did not answer." } };
}

// --- MinuteInbox / Tempr.email session helpers --------------------------------

function sessionCookieValue(setCookieHeaders) {
  const joined = setCookieHeaders.join("; ");
  const m = joined.match(/(?:PHPSESSID|sid)=([^;]+)/);
  return m ? m[0] : "";
}

async function storeSession(env, prefix, value) {
  const id = crypto.randomUUID();
  if (env.TEMP_MAIL_HUB) {
    await env.TEMP_MAIL_HUB.put(`hub:session:${prefix}:${id}`, JSON.stringify(value), { expirationTtl: SESSION_TTL_SECONDS });
  }
  return id;
}

async function readSession(env, prefix, id) {
  if (!env.TEMP_MAIL_HUB || !id) return null;
  return env.TEMP_MAIL_HUB.get(`hub:session:${prefix}:${id}`, "json");
}

// --- Worker ------------------------------------------------------------------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders() });
    }

    // --- index / health ------------------------------------------------------
    if (path === "/" || path === "/health") {
      return json({
        ok: true,
        service: "temp-mail-hub",
        providers: PROVIDERS.map((p) => p.id),
        routes: [
          "GET /api/providers", "GET /api/domains", "GET /api/status",
          "GET /api/check?domain=X",
          "GET /api/own/inbox?address=X",
          "GET /api/tmc/config", "POST /api/tmc/mailboxes",
          "GET /api/tmc/messages", "GET /api/tmc/messages/:id",
          "GET /api/mailtm/domains", "POST /api/mailtm/accounts",
          "POST /api/mailtm/token", "GET /api/mailtm/messages",
          "GET /api/mailtm/messages/:id",
          "GET /api/guerrilla/address", "GET /api/guerrilla/check",
          "GET /api/guerrilla/fetch",
          "GET /api/minuteinbox/generate", "GET /api/minuteinbox/refresh",
          "POST /api/minuteinbox/read",
          "GET /api/inboxkitten/list", "GET /api/inboxkitten/read",
          "GET /api/tempr/domains", "POST /api/tempr/open",
          "GET /api/edumail/domains", "POST /api/edumail/create",
          "GET /api/edumail/messages",
          "GET /api/vookmail/domains", "GET /api/vookmail/challenge",
          "GET /api/idvn/domains", "POST /api/idvn/create",
          "GET /api/idvn/messages",
          "GET /api/tempmailgg/domains", "POST /api/tempmailgg/generate",
          "GET /api/tempmailgg/messages", "POST /api/tempmailgg/select",
          "POST /api/ilovetemp/mailbox", "GET /api/ilovetemp/mailbox/:id",
          "GET /api/ilovetemp/mailbox/:id/messages",
          "GET /api/temping/generate", "GET /api/temping/emails/:address",
          "POST /api/emailmux/generate", "GET /api/emailmux/previous",
          "POST /api/emailmux/activate", "GET /api/emailmux/messages",
          "GET /api/emailmux/messages/:uuid",
          "GET /api/otpix/domains", "POST /api/otpix/box",
          "GET /api/otpix/inbox", "GET /api/otpix/mail",
          "POST /api/tenmin/new", "GET /api/tenmin/check",
        ],
      });
    }

    // --- providers ------------------------------------------------------------
    if (path === "/api/providers" && request.method === "GET") {
      return json({
        providers: PROVIDERS.map((p) => ({
          id: p.id, name: p.name, site: p.site, privacy: p.privacy,
          note: p.note, domains: p.domains.length,
          fresh: p.domains.filter((d) => FRESH_DOMAINS.has(d.toLowerCase())).length,
        })),
        fresh_domains_total: FRESH_DOMAINS.size,
        leak_checked_at: LEAK_CHECKED_AT,
      });
    }

    // --- aggregated domains (live lists, annotated with cached status) --------
    // v4: every domain also carries leak: "fresh" | "leaked" | "unknown"
    // (computed at serve time from the static 2026-11-29 blocklist check —
    // the dead/alive checker NEVER writes it) and leak_checked_at.
    // ?fresh=true returns ONLY the fresh domains (Stella's fresh-only mode).
    if (path === "/api/domains" && request.method === "GET") {
      const freshOnly = url.searchParams.get("fresh") === "true";
      const map = await liveDomainMap();
      const blob = await readStatusBlob(env);
      let domains = allDomains(map).map(({ domain, provider }) => ({
        domain,
        provider,
        leak: leakStatus(domain),
        leak_checked_at: leakStatus(domain) === "unknown" ? null : LEAK_CHECKED_AT,
        status: (blob.domains[domain] && blob.domains[domain].status) || "unknown",
        checked_at: (blob.domains[domain] && blob.domains[domain].checked_at) || null,
      }));
      const freshCount = domains.filter((d) => d.leak === "fresh").length;
      const leakedCount = domains.filter((d) => d.leak === "leaked").length;
      if (freshOnly) domains = domains.filter((d) => d.leak === "fresh");
      return json({
        total: domains.length,
        fresh: freshCount, leaked: leakedCount,
        leak_checked_at: LEAK_CHECKED_AT,
        fresh_only: freshOnly,
        updated_at: blob.updated_at, domains,
      });
    }

    // --- full status report ----------------------------------------------------
    if (path === "/api/status" && request.method === "GET") {
      const blob = await readStatusBlob(env);
      const entries = Object.values(blob.domains);
      const counts = { alive: 0, dead: 0, unknown: 0 };
      for (const e of entries) counts[e.status] = (counts[e.status] || 0) + 1;
      return json({ updated_at: blob.updated_at, counts, checked: entries.length, domains: blob.domains });
    }

    // --- on-demand check ---------------------------------------------------------
    if (path === "/api/check" && request.method === "GET") {
      const domain = (url.searchParams.get("domain") || "").toLowerCase().trim();
      if (!isValidDomain(domain)) return err("Pass a valid domain, e.g. ?domain=tempr.email", 400);
      const map = await liveDomainMap();
      const entry = await checkDomain(domain, map);
      const blob = await readStatusBlob(env);
      await upsertStatus(env, blob, entry);
      await writeStatusBlob(env, blob);
      return json(entry);
    }

    // --- own Temp Mail inbox (read-only, same KV keys as temp-mail-worker) --------
    if (path === "/api/own/inbox" && request.method === "GET") {
      const address = (url.searchParams.get("address") || "").toLowerCase().trim();
      const parts = address.split("@");
      if (parts.length !== 2 || !parts[0] || !OWN_DOMAINS.includes(parts[1])) {
        return err("Invalid address. Use one of: " + OWN_DOMAINS.map((d) => "@" + d).join(", "), 400);
      }
      if (!env.TEMP_MAIL_HUB) return err("KV is not bound on this Worker.", 500);
      const messages = (await env.TEMP_MAIL_HUB.get(`inbox:${address}`, "json")) || [];
      return json({ address, messages });
    }

    // --- TempMail Cloud proxy ------------------------------------------------------
    if (path === "/api/tmc/config" && request.method === "GET") {
      const domains = await fetchTmcDomains();
      if (!domains) return json({ domains: TMC_DOMAINS_FALLBACK, live: false });
      return json({ domains, live: true });
    }
    if (path === "/api/tmc/mailboxes" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const r = await tmcFetch("/api/mailboxes", { method: "POST", body });
      return json(r.data, r.status);
    }
    if (path === "/api/tmc/messages" && request.method === "GET") {
      const token = bearer(request) || url.searchParams.get("token") || "";
      if (!token) return err("Pass the mailbox token (Authorization: Bearer <token>).", 401);
      const r = await tmcFetch("/api/messages", { token });
      return json(r.data, r.status);
    }
    {
      const m = path.match(/^\/api\/tmc\/messages\/([^/]+)$/);
      if (m && request.method === "GET") {
        const token = bearer(request) || url.searchParams.get("token") || "";
        if (!token) return err("Pass the mailbox token (Authorization: Bearer <token>).", 401);
        const r = await tmcFetch(`/api/messages/${encodeURIComponent(m[1])}`, { token });
        return json(r.data, r.status);
      }
    }

    // --- mail.tm proxy ---------------------------------------------------------------
    if (path === "/api/mailtm/domains" && request.method === "GET") {
      const domains = await fetchMailtmDomains();
      if (!domains) return json({ domains: SINGLE_DOMAINS.mailtm, live: false });
      return json({ domains, live: true });
    }
    if (path === "/api/mailtm/accounts" && request.method === "POST") {
      return passthroughJson(request, "https://api.mail.tm/accounts", "POST");
    }
    if (path === "/api/mailtm/token" && request.method === "POST") {
      return passthroughJson(request, "https://api.mail.tm/token", "POST");
    }
    if (path === "/api/mailtm/messages" && request.method === "GET") {
      const auth = bearer(request);
      if (!auth) return err("Pass the account token (Authorization: Bearer <token>).", 401);
      const res = await timedFetch("https://api.mail.tm/messages", { headers: { Authorization: `Bearer ${auth}`, Accept: "application/ld+json" } });
      return json(await safeJson(res), res ? res.status : 502);
    }
    {
      const m = path.match(/^\/api\/mailtm\/messages\/([^/]+)$/);
      if (m && request.method === "GET") {
        const auth = bearer(request);
        if (!auth) return err("Pass the account token (Authorization: Bearer <token>).", 401);
        const res = await timedFetch(`https://api.mail.tm/messages/${encodeURIComponent(m[1])}`, { headers: { Authorization: `Bearer ${auth}`, Accept: "application/ld+json" } });
        return json(await safeJson(res), res ? res.status : 502);
      }
    }
    if (path === "/api/mailtm/me" && request.method === "GET") {
      const auth = bearer(request);
      if (!auth) return err("Pass the account token (Authorization: Bearer <token>).", 401);
      const res = await timedFetch("https://api.mail.tm/me", { headers: { Authorization: `Bearer ${auth}`, Accept: "application/ld+json" } });
      return json(await safeJson(res), res ? res.status : 502);
    }

    // --- Guerrilla Mail proxy (whitelisted functions only) ------------------------------
    if (path.startsWith("/api/guerrilla/") && request.method === "GET") {
      const fn = path.slice("/api/guerrilla/".length);
      const allowed = {
        address: { f: "get_email_address", extra: { lang: "en" } },
        check: { f: "check_email", params: ["sid_token", "seq"] },
        fetch: { f: "fetch_email", params: ["sid_token", "email_id"] },
        delete: { f: "del_email", params: ["sid_token", "email_ids"] },
        setuser: { f: "set_email_user", params: ["sid_token", "email_user"] },
      };
      const spec = allowed[fn];
      if (!spec) return err("Unknown Guerrilla route. Use address, check, fetch, delete or setuser.", 404);
      const q = new URLSearchParams({ f: spec.f, ...(spec.extra || {}) });
      for (const p of spec.params || []) {
        const v = url.searchParams.get(p);
        if (v) q.set(p, v);
      }
      // check_email defaults: seq=0
      if (fn === "check" && !q.has("seq")) q.set("seq", "0");
      const res = await timedFetch(`https://api.guerrillamail.com/ajax.php?${q.toString()}`, {
        headers: { "User-Agent": UA },
      });
      const data = await safeJson(res);
      return json(data && data.raw !== undefined ? { raw: data.raw } : data, res ? res.status : 502);
    }

    // --- MinuteInbox (session held server-side under a random session id) ----------------
    if (path === "/api/minuteinbox/generate" && request.method === "GET") {
      const home = await timedFetch("https://www.minuteinbox.com/", { headers: { "User-Agent": UA } });
      if (!home) return err("MinuteInbox did not answer.", 502);
      const html = await home.text();
      const csrf = (html.match(/CSRF\s*=\s*"([0-9a-f]{32,})"/) || [])[1];
      const setCookie = typeof home.headers.getSetCookie === "function"
        ? home.headers.getSetCookie()
        : [home.headers.get("set-cookie") || ""];
      const cookie = sessionCookieValue(setCookie);
      if (!csrf) return err("MinuteInbox homepage did not contain a CSRF token.", 502);
      const res = await timedFetch(
        `https://www.minuteinbox.com/index/index?csrf_token=${csrf}`,
        { headers: { "User-Agent": UA, "X-Requested-With": "XMLHttpRequest", ...(cookie ? { Cookie: cookie } : {}) } },
      );
      const data = await safeJson(res);
      if (!data || !data.email) return err("MinuteInbox did not generate an address.", 502);
      const sessionId = await storeSession(env, "mi", { csrf, cookie });
      return json({ email: data.email, domain: data.email.split("@")[1] || "minafter.com", session: sessionId });
    }
    if (path === "/api/minuteinbox/refresh" && request.method === "GET") {
      const session = await readSession(env, "mi", url.searchParams.get("session") || "");
      if (!session) return err("Unknown or expired MinuteInbox session. Generate a new inbox first.", 401);
      const res = await timedFetch(
        `https://www.minuteinbox.com/index/refresh?csrf_token=${session.csrf}`,
        { headers: { "User-Agent": UA, "X-Requested-With": "XMLHttpRequest", ...(session.cookie ? { Cookie: session.cookie } : {}) } },
      );
      return json(await safeJson(res), res ? res.status : 502);
    }
    if (path === "/api/minuteinbox/read" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const session = await readSession(env, "mi", body.session || "");
      if (!session) return err("Unknown or expired MinuteInbox session. Generate a new inbox first.", 401);
      if (!body.id) return err("Pass {session, id}.", 400);
      const form = new URLSearchParams({ id: String(body.id), csrf_token: session.csrf });
      const res = await timedFetch("https://www.minuteinbox.com/index/email", {
        method: "POST",
        headers: { "User-Agent": UA, "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/x-www-form-urlencoded", ...(session.cookie ? { Cookie: session.cookie } : {}) },
        body: form.toString(),
      });
      return json(await safeJson(res), res ? res.status : 502);
    }

    // --- InboxKitten ----------------------------------------------------------------------
    if (path === "/api/inboxkitten/list" && request.method === "GET") {
      const recipient = url.searchParams.get("recipient") || "";
      if (!recipient) return err("Pass ?recipient=<name> (the part before @inboxkitten.com).", 400);
      const res = await timedFetch(`https://inboxkitten.com/api/v1/mail/list?recipient=${encodeURIComponent(recipient)}`);
      return json(await safeJson(res), res ? res.status : 502);
    }
    if (path === "/api/inboxkitten/read" && request.method === "GET") {
      const mailKey = url.searchParams.get("mailKey") || "";
      if (!mailKey) return err("Pass ?mailKey=<key> from a listed message.", 400);
      const res = await timedFetch(`https://inboxkitten.com/api/v1/mail/list?mailKey=${encodeURIComponent(mailKey)}`);
      return json(await safeJson(res), res ? res.status : 502);
    }

    // --- Tempr.email (domains + inbox open ONLY; message read is unverified) -----------------
    if (path === "/api/tempr/domains" && request.method === "GET") {
      const res = await timedFetch("https://tempr.email/en/", { headers: { "User-Agent": UA } });
      if (res) {
        const parsed = parseTemprDomains(await res.text());
        if (parsed) return json({ domains: parsed.map((p) => p.domain), passwordable: parsed, live: true });
      }
      return json({ domains: TEMPR_DOMAINS_FALLBACK, live: false });
    }
    if (path === "/api/tempr/open" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const alias = String(body.alias || "").trim();
      const domain = String(body.domain || "tempr.email").toLowerCase().trim();
      if (!/^[a-zA-Z0-9._+-]{1,32}$/.test(alias)) return err("Pass an alias of 1-32 letters, digits, . _ + -.", 400);
      if (!TEMPR_DOMAINS_FALLBACK.includes(domain) && !(await fetchTemprDomains() || []).includes(domain)) {
        return err("Unknown Tempr.email domain. Check GET /api/tempr/domains.", 400);
      }
      const home = await timedFetch("https://tempr.email/en/", { headers: { "User-Agent": UA } }, 15000);
      if (!home) return err("Tempr.email did not answer.", 502);
      const html = await home.text();
      const csrf = (html.match(/login-csrf"\s+value="([0-9a-f]{32,})"/) || html.match(/name="login-csrf"[^>]*value="([0-9a-f]{32,})"/) || [])[1];
      const setCookie = typeof home.headers.getSetCookie === "function"
        ? home.headers.getSetCookie()
        : [home.headers.get("set-cookie") || ""];
      const cookie = sessionCookieValue(setCookie);
      if (!csrf) return err("Tempr.email homepage did not contain a CSRF token.", 502);
      const form = new URLSearchParams({
        "login-alias": alias,
        "login-domains": domain,
        "login-domainType": "list",
        "login-hp": "",
        "login-language": "en",
        "login-submit": String(Date.now() / 1000),
        "login-csrf": csrf,
      });
      // NOTE: the inbox POST is slow (~13s observed 2026-11-28) — long timeout + one retry.
      let res = null;
      let inboxHtml = "";
      for (let attempt = 0; attempt < 2 && !res; attempt++) {
        res = await timedFetch("https://tempr.email/en/inbox/list.htm", {
          method: "POST",
          headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded", ...(cookie ? { Cookie: cookie } : {}) },
          body: form.toString(),
        }, 25000);
      }
      if (!res) return err("Tempr.email did not answer the inbox open.", 502);
      inboxHtml = await res.text();
      const opened = /inbox-messages-list|There are currently no emails/i.test(inboxHtml);
      if (!opened) return err("Tempr.email did not open the inbox (unexpected response).", 502);
      const sessionId = await storeSession(env, "tempr", { sid: cookie, address: `${alias}@${domain}` });
      return json({
        address: `${alias}@${domain}`,
        session: sessionId,
        empty: /There are currently no emails/i.test(inboxHtml),
        note: "Inbox opened. Message listing is NOT verified for Tempr.email — its SSE backend returns 500 over plain HTTP, so use GET /api/tempr/messages only to see that status.",
      });
    }
    if (path === "/api/tempr/messages" && request.method === "GET") {
      return err(
        "Tempr.email message reading is not available in this Hub: its message list comes from a Datastar SSE backend (mta.trashmailr.com:81) that returns HTTP 500 to plain-HTTP requests. Domain list and inbox open work; message rows do not.",
        501,
        { provider: "tempr", verified: false },
      );
    }

    // --- EduMailFree (Livewire v4; create + list, read unverified) ---------------
    if (path === "/api/edumail/domains" && request.method === "GET") {
      const domains = await fetchEdumailDomains();
      if (!domains) return json({ domains: EDUMAIL_DOMAINS_FALLBACK, live: false });
      return json({ domains, live: true });
    }
    if (path === "/api/edumail/create" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const random = body.random === true || !body.user;
      const user = String(body.user || "").trim().toLowerCase();
      const domain = String(body.domain || "olive.edu.pl").toLowerCase().trim();
      if (!random && !/^[a-z0-9][a-z0-9._-]{0,30}$/.test(user)) return err("Pass {user, domain} (user: 1-31 letters, digits, . _ -) or {random:true}.", 400);
      if (!EDUMAIL_DOMAINS_FALLBACK.includes(domain)) return err("Unknown EduMailFree domain. Check GET /api/edumail/domains.", 400);
      const home = await livewireHome("https://edumailfree.com/", "https://edumailfree.com/");
      if (!home || !home.csrf) return err("EduMailFree did not answer.", 502);
      const snap = findSnapshot(home.snapshots, "frontend.actions");
      if (!snap) return err("EduMailFree homepage did not contain the actions component.", 502);
      const res = await livewireUpdate("https://edumailfree.com/livewire/update", {
        csrf: home.csrf, snapshot: snap.snapshot, cookie: home.cookie,
        updates: random ? {} : { user, domain },
        calls: [[random ? "random" : "create", []]],
        referer: "https://edumailfree.com/",
      });
      if (!res) return err("EduMailFree did not answer the create.", 502);
      // A successful create 302s to /mailbox (fetch follows it), so the
      // response may be the mailbox HTML ({raw}) instead of update JSON.
      let address = null;
      let nextSnapshot = snapshotOf(res);
      if (res.raw) {
        const snaps = parseLivewireSnapshots(res.raw);
        const act = findSnapshot(snaps, "frontend.actions");
        if (act && act.data.email) address = act.data.email;
      } else if (nextSnapshot) {
        try { const j = JSON.parse(nextSnapshot); if (j.data && j.data.email) address = j.data.email; } catch { /* fall through */ }
      }
      if (!address && !random) address = `${user}@${domain}`;
      if (!address) {
        // Last resort: read the mailbox page with the session cookie.
        const mbox = await timedFetch("https://edumailfree.com/mailbox", { headers: { "User-Agent": UA, ...(home.cookie ? { Cookie: home.cookie } : {}) } });
        if (mbox) {
          const snaps = parseLivewireSnapshots(await mbox.text());
          const act = findSnapshot(snaps, "frontend.actions");
          if (act && act.data.email) address = act.data.email;
        }
      }
      if (!address) return err("EduMailFree create did not return an address.", 502);
      const sessionId = await storeSession(env, "edumail", { cookie: home.cookie, address });
      return json({
        address, session: sessionId,
        note: "Message listing works via GET /api/edumail/messages. Reading a message's body fields is NOT verified — no real message has ever existed in a test inbox.",
      });
    }
    if (path === "/api/edumail/messages" && request.method === "GET") {
      const session = await readSession(env, "edumail", url.searchParams.get("session") || "");
      if (!session) return err("Unknown or expired EduMailFree session. Create a new inbox first.", 401);
      const res = await timedFetch("https://edumailfree.com/mailbox", { headers: { "User-Agent": UA, ...(session.cookie ? { Cookie: session.cookie } : {}) } });
      if (!res) return err("EduMailFree did not answer.", 502);
      const snaps = parseLivewireSnapshots(await res.text());
      const app = findSnapshot(snaps, "frontend.app");
      if (!app) return err("EduMailFree mailbox page did not contain the inbox component.", 502);
      const messages = Array.isArray(app.data.messages) ? app.data.messages : [];
      return json({ address: session.address, messages, empty: messages.length === 0 });
    }

    // --- VookMail (domains only in this version; create is phase 2) --------------
    if (path === "/api/vookmail/domains" && request.method === "GET") {
      const domains = await fetchVookmailDomains();
      if (!domains) return json({ domains: VOOKMAIL_DOMAINS_FALLBACK, live: false });
      return json({ domains, live: true });
    }
    if (path === "/api/vookmail/challenge" && request.method === "GET") {
      const res = await timedFetch("https://www.vookmail.com/api/v1/challenge", { headers: { "User-Agent": UA } });
      const data = await safeJson(res);
      if (!data || !data.challenge) return err("VookMail did not answer the challenge.", 502);
      return json({ ...data, note: "Create is NOT in this Hub yet: the proof-of-work challenge is bound to the egress IP that fetched it, so challenge+solve+create must share one stable connection. Domains only for now." });
    }

    // --- TempMail.id.vn (Livewire v4; create + list, read unverified) -------------
    if (path === "/api/idvn/domains" && request.method === "GET") {
      const domains = await fetchIdvnDomains();
      if (!domains) return json({ domains: IDVN_DOMAINS_FALLBACK, live: false });
      return json({ domains, live: true });
    }
    if (path === "/api/idvn/create" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const random = body.random === true || !body.user;
      const user = String(body.user || "").trim().toLowerCase();
      const domain = String(body.domain || "tempmail.id.vn").toLowerCase().trim();
      if (!random && !/^[a-z0-9][a-z0-9._-]{0,30}$/.test(user)) return err("Pass {user, domain} (user: 1-31 letters, digits, . _ -) or {random:true}.", 400);
      if (!IDVN_DOMAINS_FALLBACK.includes(domain)) return err("Unknown TempMail.id.vn domain. Check GET /api/idvn/domains.", 400);
      const home = await livewireHome("https://tempmail.id.vn/en", "https://tempmail.id.vn/en");
      if (!home || !home.csrf) return err("TempMail.id.vn did not answer.", 502);
      const snap = findSnapshot(home.snapshots, "temp-mail.home");
      if (!snap) return err("TempMail.id.vn homepage did not contain the mail component.", 502);
      const res = await livewireUpdate("https://tempmail.id.vn/livewire/update", {
        csrf: home.csrf, snapshot: snap.snapshot, cookie: home.cookie,
        updates: random ? {} : { customMail: user, domain },
        calls: [[random ? "createRandom" : "saveCustomMail", []]],
        referer: "https://tempmail.id.vn/en",
      });
      if (!res) return err("TempMail.id.vn did not answer the create.", 502);
      // Create redirects to /inbox (fetch follows it); the inbox HTML shows
      // the address. For a custom create the address is already known.
      let address = random ? null : `${user}@${domain}`;
      if (res.raw) {
        const m = res.raw.match(/([a-z0-9._+-]+@(tempmail\.id\.vn|1trick\.net|nghienplus\.io\.vn|uki\.io\.vn))/i);
        if (m) address = m[1].toLowerCase();
      }
      if (!address) return err("TempMail.id.vn create did not return an address.", 502);
      const sessionId = await storeSession(env, "idvn", { cookie: home.cookie, address });
      return json({
        address, session: sessionId,
        note: "Guest inboxes are NOT private (site's own warning). Message listing works via GET /api/idvn/messages; reading a message's body is NOT verified — the read path is a Filament table action, not a plain URL.",
      });
    }
    if (path === "/api/idvn/messages" && request.method === "GET") {
      const session = await readSession(env, "idvn", url.searchParams.get("session") || "");
      if (!session) return err("Unknown or expired TempMail.id.vn session. Create a new inbox first.", 401);
      const res = await timedFetch("https://tempmail.id.vn/inbox", { headers: { "User-Agent": UA, ...(session.cookie ? { Cookie: session.cookie } : {}) } });
      if (!res) return err("TempMail.id.vn did not answer.", 502);
      const html = await res.text();
      const empty = /No mail yet/i.test(html);
      return json({
        address: session.address, empty, messages: empty ? [] : null,
        ...(empty ? {} : { note: "Mail exists but message rows are NOT returned: the guest read path is a Filament table action and is unverified — no real message has been sent to a test inbox yet." }),
      });
    }

    // --- Temp-Mail.gg (Livewire v4; generate + list, read unverified) -------------
    if (path === "/api/tempmailgg/domains" && request.method === "GET") {
      const domains = await fetchGgDomains();
      if (!domains) return json({ domains: GG_DOMAINS_FALLBACK, live: false });
      return json({ domains, live: true });
    }
    if (path === "/api/tempmailgg/generate" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const domain = String(body.domain || "fibmail.com").toLowerCase().trim();
      if (!GG_DOMAINS_FALLBACK.includes(domain)) return err("Unknown Temp-Mail.gg domain. Check GET /api/tempmailgg/domains.", 400);
      const home = await livewireHome("https://temp-mail.gg/", "https://temp-mail.gg/");
      if (!home || !home.csrf) return err("Temp-Mail.gg did not answer.", 502);
      const snap = findSnapshot(home.snapshots, "email-generator");
      if (!snap) return err("Temp-Mail.gg homepage did not contain the generator component.", 502);
      const res = await livewireUpdate("https://temp-mail.gg/livewire/update", {
        csrf: home.csrf, snapshot: snap.snapshot, cookie: home.cookie,
        updates: { selectedDomain: domain },
        calls: [["generateEmail", []]],
        referer: "https://temp-mail.gg/",
      });
      if (!res) return err("Temp-Mail.gg did not answer the generate.", 502);
      const next = snapshotOf(res);
      let address = null;
      let timeLeft = null;
      if (next) {
        try { const j = JSON.parse(next); if (j.data) { address = j.data.email || null; timeLeft = j.data.timeLeft || null; } } catch { /* fall through */ }
      }
      if (!address) return err("Temp-Mail.gg generate did not return an address.", 502);
      const sessionId = await storeSession(env, "gg", { csrf: home.csrf, snapshot: next, cookie: home.cookie, address });
      return json({
        address, session: sessionId, ...(timeLeft ? { timeLeft } : {}),
        note: "Guest quota is 5 addresses per session. Message listing works via GET /api/tempmailgg/messages; reading a message's body is NOT verified — no real message has been sent to a test inbox yet.",
      });
    }
    if (path === "/api/tempmailgg/messages" && request.method === "GET") {
      const session = await readSession(env, "gg", url.searchParams.get("session") || "");
      if (!session || !session.snapshot) return err("Unknown or expired Temp-Mail.gg session. Generate a new inbox first.", 401);
      // Poll exactly as the component's wire:poll.20s does: an update with
      // empty calls. The snapshot changes on every update, so store the new
      // one and hand the caller a fresh session id.
      const res = await livewireUpdate("https://temp-mail.gg/livewire/update", {
        csrf: session.csrf, snapshot: session.snapshot, cookie: session.cookie,
        updates: {}, calls: [], referer: "https://temp-mail.gg/",
      });
      if (!res) return err("Temp-Mail.gg did not answer.", 502);
      const next = snapshotOf(res);
      const comp = Array.isArray(res.components) ? res.components[0] : null;
      const html = (comp && comp.effects && comp.effects.html) || "";
      const empty = /No messages yet/i.test(html);
      let newSession = null;
      if (next) newSession = await storeSession(env, "gg", { csrf: session.csrf, snapshot: next, cookie: session.cookie, address: session.address });
      return json({
        address: session.address, empty, messages: empty ? [] : null,
        ...(newSession ? { session: newSession } : {}),
        ...(!empty ? { note: "Mail exists but message rows are NOT returned: the guest read path is server-rendered HTML inside the poll response and is unverified — no real message has been sent to a test inbox yet." } : {}),
      });
    }
    if (path === "/api/tempmailgg/select" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const session = await readSession(env, "gg", body.session || "");
      if (!session || !session.snapshot) return err("Unknown or expired Temp-Mail.gg session. Generate a new inbox first.", 401);
      const email = String(body.email || "").trim().toLowerCase();
      if (!email.includes("@")) return err("Pass {session, email} — an address created in this session.", 400);
      const res = await livewireUpdate("https://temp-mail.gg/livewire/update", {
        csrf: session.csrf, snapshot: session.snapshot, cookie: session.cookie,
        updates: {}, calls: [["selectEmailFromHistory", [email]]],
        referer: "https://temp-mail.gg/",
      });
      if (!res) return err("Temp-Mail.gg did not answer.", 502);
      const next = snapshotOf(res);
      let active = null;
      if (next) {
        try { const j = JSON.parse(next); if (j.data) active = j.data.email || null; } catch { /* fall through */ }
      }
      if (!active) return err("Temp-Mail.gg did not switch to that address (it may belong to another session).", 502);
      const newSession = next
        ? await storeSession(env, "gg", { csrf: session.csrf, snapshot: next, cookie: session.cookie, address: active })
        : null;
      return json({ address: active, ...(newSession ? { session: newSession } : {}) });
    }

    // --- ILoveTempMail (clean REST guest API; token per mailbox) -------------------
    {
      const m = path.match(/^\/api\/ilovetemp\/mailbox\/([^/]+)(\/messages(?:\/([^/]+))?(?:\/read)?)?$/);
      const isCreate = path === "/api/ilovetemp/mailbox" && request.method === "POST";
      const isList = path === "/api/ilovetemp/mailbox" && request.method === "GET";
      if (isCreate) {
        const res = await timedFetch("https://api.ilovetempmail.com/v2/anonymous/mailbox", {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": UA },
          body: JSON.stringify({ requireToken: true }),
        });
        const data = await safeJson(res);
        if (!res || res.status !== 201) return json(data || { error: "ILoveTempMail did not answer." }, res ? res.status : 502);
        return json({ ...data, note: "Free messages are kept only 3h — read fast. Keep the token: it is the only key to this mailbox." }, 201);
      }
      if (m) {
        const id = decodeURIComponent(m[1]);
        const msgId = m[3] ? decodeURIComponent(m[3]) : null;
        const token = url.searchParams.get("token") || request.headers.get("X-Mailbox-Token") || "";
        if (!token) return err("Pass the mailbox token (?token= or X-Mailbox-Token header) from the create response.", 401);
        const headers = { "X-Mailbox-Token": token, "User-Agent": UA };
        if (request.method === "GET" && !m[2]) {
          const res = await timedFetch(`https://api.ilovetempmail.com/v2/anonymous/mailbox/${encodeURIComponent(id)}`, { headers });
          return json(await safeJson(res), res ? res.status : 502);
        }
        if (request.method === "GET" && m[2] && !msgId) {
          const q = new URLSearchParams({
            limit: url.searchParams.get("limit") || "20",
            skip: url.searchParams.get("skip") || "0",
          });
          const res = await timedFetch(`https://api.ilovetempmail.com/v2/anonymous/mailbox/${encodeURIComponent(id)}/messages?${q}`, { headers });
          return json(await safeJson(res), res ? res.status : 502);
        }
        if (request.method === "GET" && msgId) {
          const res = await timedFetch(`https://api.ilovetempmail.com/v2/anonymous/mailbox/${encodeURIComponent(id)}/messages/${encodeURIComponent(msgId)}`, { headers });
          return json(await safeJson(res), res ? res.status : 502);
        }
        if (request.method === "PATCH" && m[2] && msgId && path.endsWith("/read")) {
          const res = await timedFetch(`https://api.ilovetempmail.com/v2/anonymous/mailbox/${encodeURIComponent(id)}/messages/${encodeURIComponent(msgId)}/read`, { method: "PATCH", headers });
          return json(await safeJson(res), res ? res.status : 502);
        }
        if (request.method === "DELETE" && !m[2]) {
          const res = await timedFetch(`https://api.ilovetempmail.com/v2/anonymous/mailbox/${encodeURIComponent(id)}`, { method: "DELETE", headers });
          return json(await safeJson(res), res ? res.status : 502);
        }
      }
      if (isList) return err("List mailboxes is not a guest operation. Create a mailbox first (POST /api/ilovetemp/mailbox).", 400);
    }

    // --- TempMail.ing (clean REST guest API, no auth; short lifetimes) ------------
    if (path === "/api/temping/generate" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const duration = Number(body.duration ?? 10);
      if (![5, 10, 15, 20, 30, 60].includes(duration)) return err("Pass {duration} of 5, 10, 15, 20, 30 or 60 minutes (default 10).", 400);
      const res = await timedFetch("https://api.tempmail.ing/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": UA },
        body: JSON.stringify({ duration }),
      });
      const data = await safeJson(res);
      if (!res || res.status !== 200) return json(data || { error: "TempMail.ing did not answer." }, res ? res.status : 502);
      return json({ ...data, note: "PUBLIC inbox — anyone who knows the address can read it. Lifetime is short (default 10 min); the list response already contains full message bodies." });
    }
    {
      const m = path.match(/^\/api\/temping\/emails\/([^/]+)$/);
      if (m && request.method === "GET") {
        const address = decodeURIComponent(m[1]);
        if (!address.includes("@")) return err("Pass the full address, e.g. /api/temping/emails/name@texttoimage.net", 400);
        const res = await timedFetch(`https://api.tempmail.ing/api/emails/${encodeURIComponent(address)}`, { headers: { "User-Agent": UA } });
        return json(await safeJson(res), res ? res.status : 502);
      }
      if (m && request.method === "DELETE") {
        let body = {};
        try { body = await request.json(); } catch { body = {}; }
        const emailAddress = String(body.emailAddress || "").trim();
        if (!emailAddress.includes("@")) return err("Pass {emailAddress} — the mailbox the message belongs to.", 400);
        const res = await timedFetch(`https://api.tempmail.ing/api/emails/${encodeURIComponent(m[1])}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json", "User-Agent": UA },
          body: JSON.stringify({ emailAddress }),
        });
        return json(await safeJson(res), res ? res.status : 502);
      }
    }

    // --- EmailMux (plus-addresses on upstream Gmail/Outlook/Hotmail/iCloud) --
    // No own domains — adds 0 countable domains (Hub stays 185). Generate /
    // activate / list / read all via plain fetch. Read uses DIRECT fetch
    // only: verified 6/6 real messages 2026-11-29 (api-anything call still
    // 500s the same uuids — tool-side anomaly, do not use it here). One old
    // message 500s deterministically (message-specific server bug): the
    // read route returns an honest per-message error for it and never fails
    // the whole inbox. PUBLIC inboxes — warn on every response.
    if (path === "/api/emailmux/providers" && request.method === "GET") {
      return json({
        providers: EMAILMUX_PROVIDERS,
        note: "These are UPSTREAM providers (Gmail, Outlook, Hotmail, iCloud, …), not EmailMux's own domains. Generated addresses are plus-addresses on those accounts. EmailMux adds 0 countable domains.",
        warning: EMAILMUX_PUBLIC_WARNING,
      });
    }
    if (path === "/api/emailmux/generate" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const provider = String(body.provider || body.domain || "all").toLowerCase().trim();
      if (!EMAILMUX_PROVIDERS.includes(provider)) {
        return err("Pass {provider} of: " + EMAILMUX_PROVIDERS.join(", ") + " (default \"all\").", 400);
      }
      const res = await timedFetch("https://emailmux.com/generate-email", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": UA, Referer: "https://emailmux.com/" },
        body: JSON.stringify({ domains: [provider] }),
      });
      const data = await safeJson(res);
      if (!res || res.status !== 200 || !data || !data.email) {
        return json(data || { error: "EmailMux did not answer the generate." }, res ? res.status : 502);
      }
      return json({ ...data, provider, warning: EMAILMUX_PUBLIC_WARNING });
    }
    if (path === "/api/emailmux/previous" && request.method === "GET") {
      const res = await timedFetch("https://emailmux.com/previous-email", {
        headers: { "User-Agent": UA, Accept: "application/json", Referer: "https://emailmux.com/" },
      });
      const data = await safeJson(res);
      return json(data && data.raw !== undefined ? { raw: data.raw } : (data || { error: "EmailMux did not answer." }), res ? res.status : 502);
    }
    if (path === "/api/emailmux/activate" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const email = String(body.email || "").trim().toLowerCase();
      if (!email.includes("@")) return err("Pass {email} — the address to start receiving mail for.", 400);
      const { headers } = emailmuxSignedHeaders(email);
      const res = await timedFetch(`https://emailmux.com/use-email?email=${encodeURIComponent(email)}`, { headers });
      const data = await safeJson(res);
      if (!res || res.status !== 200) {
        return json(data || { error: "EmailMux did not answer the activate." }, res ? res.status : 502);
      }
      return json({ ...data, email, warning: EMAILMUX_PUBLIC_WARNING });
    }
    if (path === "/api/emailmux/messages" && request.method === "GET") {
      const email = (url.searchParams.get("email") || "").trim().toLowerCase();
      if (!email.includes("@")) return err("Pass ?email=<address> — the activated EmailMux address.", 400);
      const { headers } = emailmuxSignedHeaders(email);
      const res = await timedFetch(`https://emailmux.com/emails?email=${encodeURIComponent(email)}`, { headers });
      const data = await safeJson(res);
      if (!res) return err("EmailMux did not answer.", 502);
      if (res.status !== 200) return json(data || { error: "EmailMux did not answer the list." }, res.status);
      const messages = Array.isArray(data) ? data : [];
      return json({
        email,
        messages,
        empty: messages.length === 0,
        warning: EMAILMUX_PUBLIC_WARNING,
        note: "A never-activated address returns a pseudo welcome row (uuid WelcomeToEmailMux) instead of real mail. Rows here are only the list — open one via GET /api/emailmux/messages/:uuid.",
      });
    }
    {
      const m = path.match(/^\/api\/emailmux\/messages\/([^/]+)$/);
      if (m && request.method === "GET") {
        const uuid = decodeURIComponent(m[1]);
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(uuid)) return err("Pass a message uuid from the list (e.g. /api/emailmux/messages/<uuid>).", 400);
        const res = await timedFetch(`https://emailmux.com/en/email/${encodeURIComponent(uuid)}`, {
          headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
        });
        if (!res) return err("EmailMux did not answer.", 502);
        if (res.status === 404) {
          return json({ error: "Ei message ta pawa jay nai (EmailMux 404).", uuid, provider: "emailmux" }, 404);
        }
        if (res.status !== 200) {
          // One old message 500s deterministically — a message-specific
          // server bug. Honest per-message error; the inbox/list is fine.
          return json({
            error: "Ei message ta khola jay nai — EmailMux er server ei message ta render korte pare na (message-specific server bug). Onno message gulo thik ache.",
            uuid, provider: "emailmux", upstream_status: res.status,
          }, 502);
        }
        const html = await res.text();
        const bodyHtml = parseEmailmuxBody(html);
        if (bodyHtml === null) {
          return json({
            error: "Ei message ta khola jay nai — EmailMux er page e message er body pawa jay nai.",
            uuid, provider: "emailmux",
          }, 502);
        }
        return json({ uuid, html: bodyHtml, text: emailmuxText(bodyHtml), warning: EMAILMUX_PUBLIC_WARNING });
      }
    }

    // --- Otpix (v4; clean public REST, all 7 domains FRESH, PUBLIC inbox) --
    // The site is SLOW (first create timed out at 20s; retry at 45s
    // answered in ~8.6s) — long timeouts + one retry on create/list.
    const OTPX_PUBLIC_WARNING = "PUBLIC inbox — anyone who knows the full address can read the box (site's own docs: treat the address like a password). Never for sensitive mail or important-account OTPs.";
    if (path === "/api/otpix/domains" && request.method === "GET") {
      const domains = await fetchOtpxDomains();
      if (!domains) return json({ domains: OTPX_DOMAINS_FALLBACK, live: false });
      return json({ domains, live: true });
    }
    if (path === "/api/otpix/box" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch { body = {}; }
      const name = String(body.name || body.user || body.localPart || "").trim().toLowerCase();
      const domain = String(body.domain || "otpx.top").toLowerCase().trim();
      if (!/^[a-z0-9][a-z0-9._-]{0,30}$/.test(name)) return err("Pass {name, domain?} (name: 1-31 letters, digits, . _ -).", 400);
      if (!OTPX_DOMAINS_FALLBACK.includes(domain)) return err("Unknown Otpix domain. Check GET /api/otpix/domains.", 400);
      const addr = `${name}@${domain}`;
      let res = null;
      let data = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await timedFetch("https://otpx.top/api/box", {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": UA },
          body: JSON.stringify({ addr }),
        }, 45000);
        if (res) { data = await safeJson(res); break; }
      }
      if (!res || res.status !== 200 || !data || !data.ok) {
        return json(data || { error: "Otpix did not answer the box create." }, res ? res.status : 502);
      }
      return json({ ...data, addr, warning: OTPX_PUBLIC_WARNING });
    }
    if (path === "/api/otpix/inbox" && request.method === "GET") {
      const addr = (url.searchParams.get("addr") || url.searchParams.get("email") || "").trim().toLowerCase();
      if (!addr.includes("@")) return err("Pass ?addr=<full address>, e.g. ?addr=name@otpx.top", 400);
      const domain = addr.split("@")[1] || "";
      if (!OTPX_DOMAINS_FALLBACK.includes(domain)) return err("Unknown Otpix domain. Check GET /api/otpix/domains.", 400);
      let res = null;
      let data = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await timedFetch(`https://otpx.top/api/inbox?addr=${encodeURIComponent(addr)}`, {
          headers: { "User-Agent": UA, Accept: "application/json" },
        }, 45000);
        if (res) { data = await safeJson(res); break; }
      }
      if (!res || res.status !== 200) {
        return json(data || { error: "Otpix did not answer the inbox." }, res ? res.status : 502);
      }
      return json({
        ...data, addr, warning: OTPX_PUBLIC_WARNING,
        note: "List only: messages here have id/sender/subject but NO body. Open one with GET /api/otpix/mail?addr=<address>&id=<message id> — that returns text + html + codes.",
      });
    }
    if (path === "/api/otpix/mail" && request.method === "GET") {
      const addr = (url.searchParams.get("addr") || url.searchParams.get("email") || "").trim().toLowerCase();
      const id = (url.searchParams.get("id") || "").trim();
      if (!addr.includes("@")) return err("Pass ?addr=<full address>&id=<message id>.", 400);
      const domain = addr.split("@")[1] || "";
      if (!OTPX_DOMAINS_FALLBACK.includes(domain)) return err("Unknown Otpix domain. Check GET /api/otpix/domains.", 400);
      if (!/^[a-z0-9]+$/.test(id)) return err("Pass a valid ?id=<message id> from the inbox list.", 400);
      let res = null;
      let data = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        res = await timedFetch(`https://otpx.top/api/mail?addr=${encodeURIComponent(addr)}&id=${encodeURIComponent(id)}`, {
          headers: { "User-Agent": UA, Accept: "application/json" },
        }, 45000);
        if (res) { data = await safeJson(res); break; }
      }
      if (!res || res.status !== 200 || !data || !data.ok) {
        return json(data || { error: "Otpix did not answer the message." }, res ? res.status : 502);
      }
      return json({ ...data, addr, warning: OTPX_PUBLIC_WARNING });
    }

    // --- 10-min-mail (v4; 1 FRESH domain, inbox lives ONLY 10 minutes) --------
    // Session cookie held server-side under a random session id — same
    // pattern as MinuteInbox. Create + list are verified; read body is
    // unverified on a real message (messages come back in check-email).
    if (path === "/api/tenmin/new" && request.method === "POST") {
      const res = await timedFetch("https://www.10-min-mail.com/api/new-email", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": UA },
        body: JSON.stringify({}),
      }, 15000);
      const data = await safeJson(res);
      if (!res || res.status !== 200 || !data || !data.email) {
        return json(data || { error: "10-min-mail did not answer the create." }, res ? res.status : 502);
      }
      const cookie = collectCookies(getSetCookieArray(res));
      const sessionId = await storeSession(env, "tenmin", { cookie, email: data.email });
      return json({
        email: data.email, secondsRemaining: data.secondsRemaining, session: sessionId,
        note: "Inbox lives ONLY 10 minutes (600s). Good for one OTP, bad for anything slow. Use GET /api/tenmin/check?session= to list mail.",
      });
    }
    if (path === "/api/tenmin/check" && request.method === "GET") {
      const session = await readSession(env, "tenmin", url.searchParams.get("session") || "");
      if (!session) return err("Unknown or expired 10-min-mail session. Create a new inbox first (POST /api/tenmin/new).", 401);
      const res = await timedFetch("https://www.10-min-mail.com/api/check-email", {
        headers: { "User-Agent": UA, ...(session.cookie ? { Cookie: session.cookie } : {}) },
      }, 15000);
      const data = await safeJson(res);
      if (!res) return err("10-min-mail did not answer.", 502);
      return json({
        ...data, email: session.email,
        note: "Messages come back in this response. Body extraction is NOT verified on a real message — no real mail has been sent to a test inbox yet.",
      }, res.status);
    }

    return json({ error: "Not found" }, 404);
  },

  // --- scheduled dead/alive checker ------------------------------------------------------
  async scheduled(event, env) {
    const blob = await readStatusBlob(env);
    const lastRun = blob.lastRun || { cursor: 0, spotCheckCount: 0, spotCheckAt: null };
    const map = await liveDomainMap();
    const domains = allDomains(map);

    // Rotating slice so one run stays under the subrequest budget.
    // NOTE (v4): the checker writes ONLY the dead/alive status (status/mx/
    // inProviderList) — the fresh/leaked flag is computed at serve time
    // from the static 2026-11-29 blocklist check and is never stored here.
    const start = lastRun.cursor % Math.max(domains.length, 1);
    const slice = [];
    for (let i = 0; i < CHECK_CHUNK && domains.length; i++) {
      slice.push(domains[(start + i) % domains.length]);
    }
    for (const { domain } of slice) {
      try {
        const entry = await checkDomain(domain, map);
        await upsertStatus(env, blob, entry);
      } catch { /* one domain failing must not kill the run */ }
    }

    // Rotating inbox-create spot-check (at most one per 6h).
    const spot = await spotCheck(env, lastRun);
    if (spot) {
      lastRun.spotCheckCount = (lastRun.spotCheckCount || 0) + 1;
      lastRun.spotCheckAt = spot.checked_at;
      if (spot.domain && blob.domains[spot.domain]) {
        blob.domains[spot.domain].spotCheck = { ok: spot.ok, checked_at: spot.checked_at, provider: spot.provider };
      }
    }

    lastRun.cursor = (start + slice.length) % Math.max(domains.length, 1);
    lastRun.ran_at = new Date().toISOString();
    lastRun.checked_this_run = slice.length;
    lastRun.total_domains = domains.length;
    blob.lastRun = lastRun;
    await writeStatusBlob(env, blob);
  },
};

function bearer(request) {
  const h = request.headers.get("Authorization") || "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7) : "";
}

// Forward a client JSON body to an upstream POST endpoint, returning its JSON.
async function passthroughJson(request, upstreamUrl, method) {
  let body = null;
  try { body = await request.text(); } catch { body = null; }
  const headers = { "Content-Type": "application/json" };
  const auth = bearer(request);
  if (auth) headers.Authorization = `Bearer ${auth}`;
  const res = await timedFetch(upstreamUrl, { method, headers, body: body || undefined });
  return json(await safeJson(res), res ? res.status : 502);
}

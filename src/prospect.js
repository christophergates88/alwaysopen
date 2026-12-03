// The Prospector, inside the site (Dec 2 2026). It used to be a Claude scheduled task that stopped running, so the
// pipeline was empty. Every 10 minutes this finds a few businesses (one trade in one town at a time), reads each one's
// own website for its name and a public contact address, grades it with the same audit a visitor gets, and keeps a
// ready draft for the ones graded C, D or F: one short, honest email with their grade, the first things we'd fix, and a
// link to their own live audit page.
//
// It SENDS NOTHING by itself. Cloudflare's Email Service, which carries every client email and alert, is for
// transactional mail only; cold email through it could get that sending shut off. sendReady() takes the sender it is
// given (a real mailbox, once Christopher picks one), and mailed letters (mail.js) stay the other road.
//
// What is kept (table prospects): Google's place ID, and what the business's own website says (its name, a contact
// address), our grade and our words for the fixes. Nothing else of Google's is written down.
// Limits: mail_meta 'prospect' {mode off|preview|on, daily, towns, trades, monthLookups}; lookups are counted per month
// so Google stays inside its free allowance; one email per business, ever, and never to an address that said stop.
import { places, runAudit } from './audit.js';
import { nameMatch } from './mail.js';
import { validEmail, emailKey, suppressed, stopLink, ensureLeadMail } from './leadmail.js';

const SITE = 'https://alwaysopenoffice.com', MAX = '(706) 460-2226', DAY = 86400e3;
const DEFAULTS = { mode: 'off', daily: 20, perRun: 3, monthLookups: 900, preview: 5, walk: 40,
  towns: ['Eatonton, GA', 'Milledgeville, GA', 'Madison, GA', 'Greensboro, GA', 'Gray, GA', 'Monticello, GA', 'Covington, GA', 'Macon, GA', 'Athens, GA', 'Conyers, GA', 'Warner Robins, GA', 'Dublin, GA'],
  trades: ['plumber', 'HVAC contractor', 'electrician', 'auto repair shop', 'roofing contractor', 'landscaper', 'pest control', 'garage door repair', 'tree service', 'towing service', 'appliance repair', 'insurance agency'] };
const one = s => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const iso = t => new Date(t).toISOString();

const ready = new WeakSet();
export async function ensureProspects(env) {
  if (ready.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS prospects (id INTEGER PRIMARY KEY AUTOINCREMENT, place_id TEXT UNIQUE, name TEXT DEFAULT '', town TEXT DEFAULT '', trade TEXT DEFAULT '', email TEXT DEFAULT '', email_key TEXT DEFAULT '', grade TEXT DEFAULT '', score INTEGER, fixes TEXT DEFAULT '', status TEXT DEFAULT 'skipped', note TEXT DEFAULT '', found_at TEXT, sent_at TEXT, lead_id INTEGER)"),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS prospects_status ON prospects (status, found_at)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS mail_meta (k TEXT PRIMARY KEY, v TEXT, at TEXT)')
  ]);
  ready.add(env.DB);
}
const meta = async (env, k) => { const r = await env.DB.prepare('SELECT v FROM mail_meta WHERE k = ?1').bind(k).first().catch(() => null); return r ? r.v : ''; };
const setMeta = (env, k, v) => env.DB.prepare('INSERT OR REPLACE INTO mail_meta (k, v, at) VALUES (?1, ?2, ?3)').bind(k, String(v), iso(Date.now())).run();
export async function prospectCfg(env) { let c = {}; try { c = JSON.parse((await meta(env, 'prospect')) || '{}'); } catch (e) { c = {}; } const o = Object.assign({}, DEFAULTS, c); o.daily = Math.max(1, Math.min(100, +o.daily || 20)); if (!Array.isArray(o.towns) || !o.towns.length) o.towns = DEFAULTS.towns; if (!Array.isArray(o.trades) || !o.trades.length) o.trades = DEFAULTS.trades; return o; }
export async function setProspectCfg(env, patch) { const c = await prospectCfg(env); const next = Object.assign({}, c, patch || {}); if (!['off', 'preview', 'on'].includes(next.mode)) next.mode = 'off'; await setMeta(env, 'prospect', JSON.stringify(next)); return next; }

// ---------- reading a business's own website ----------
const JUNK = /(^|[.@-])(no-?reply|donotreply|example|sentry|wixpress|godaddy|domain|yourname|youremail|email@|user@|name@|test@|privacy|abuse|postmaster|webmaster)|\.(png|jpe?g|gif|webp|svg|css|js)$|@(sentry\.|.*\.wixpress\.|.*squarespace\.|.*wordpress\.|.*shopify\.|schema\.org|w3\.org)/i;
const decode = s => String(s).replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCharCode(parseInt(n, 16))).replace(/&amp;/g, '&').replace(/&(?:nbsp|#160);/g, ' ').replace(/&(?:quot|#34);/g, '"').replace(/&(?:apos|#39|rsquo);/g, '’').replace(/&(?:ndash|mdash);/g, '-');
export function emailsIn(html, host) {
  const found = new Map(), h = String(host || '').replace(/^www\./, '').toLowerCase();
  const add = (e, w) => { e = decode(e).trim().toLowerCase().replace(/^mailto:/, '').split('?')[0]; if (!validEmail(e) || JUNK.test(e)) return; const own = h && e.split('@')[1].replace(/^www\./, '') === h; found.set(e, Math.max(found.get(e) || 0, w + (own ? 2 : 0) + (/^(info|office|contact|hello|service|sales|admin|owner|support)@/.test(e) ? 1 : 0))); };
  for (const m of String(html).matchAll(/mailto:([^"'\s>?]+)/gi)) add(m[1], 3);
  for (const m of String(html).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').matchAll(/[A-Za-z0-9._%+-]{1,60}@[A-Za-z0-9.-]{1,80}\.[A-Za-z]{2,10}/g)) add(m[0], 1);
  return [...found.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]);
}
// The business's name as its own site gives it: og:site_name, else the parts of the page title.
export function namesIn(html) {
  const out = [], og = /<meta[^>]+property=["']og:site_name["'][^>]*content=["']([^"']{2,90})["']/i.exec(html) || /<meta[^>]+content=["']([^"']{2,90})["'][^>]*property=["']og:site_name["']/i.exec(html);
  if (og) out.push(one(decode(og[1])));
  const t = /<title[^>]*>([\s\S]{2,200}?)<\/title>/i.exec(html);
  if (t) for (const part of decode(t[1]).split(/\s[|\-–—:·»]\s|\s*\|\s*/)) { const p = one(part); if (p.length >= 3 && p.length <= 70 && !/^(home|welcome|contact|about)( us| page)?$/i.test(p)) out.push(p); }
  return [...new Set(out)];
}
async function page(url, h) {
  const f = (h && h.fetch) || fetch, ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await f(url, { redirect: 'follow', signal: ctrl.signal, headers: { 'user-agent': 'Mozilla/5.0 (compatible; AlwaysOpenAudit/1.0; +https://alwaysopenoffice.com)', accept: 'text/html' } });
    if (!r.ok || !/html/i.test(r.headers.get('content-type') || 'text/html')) return null;
    return { url: r.url || url, html: (await r.text()).slice(0, 400000) };
  } catch (e) { return null; } finally { clearTimeout(timer); }
}
export async function readSite(url, h) {
  const home = await page(url, h);
  if (!home) return null;
  let host = ''; try { host = new URL(home.url).hostname; } catch (e) { host = ''; }
  let emails = emailsIn(home.html, host);
  if (!emails.length) {
    // the contact page the site itself links to, else the usual address
    const link = /href=["']([^"'#]*contact[^"'#]*)["']/i.exec(home.html);
    let next = ''; try { next = new URL(link ? link[1] : '/contact', home.url).href; } catch (e) { next = ''; }
    if (next && new URL(next).hostname === host) { const c = await page(next, h); if (c) emails = emailsIn(c.html, host); }
  }
  return { host, names: namesIn(home.html), emails };
}

// ---------- finding and grading ----------
const monthKey = now => 'prospect-lookups:' + iso(now).slice(0, 7);
async function spend(env, now, n) { const k = monthKey(now), v = (+(await meta(env, k)) || 0) + n; await setMeta(env, k, v); return v; }
async function known(env, pid, email) {
  const q = async (sql, ...a) => { try { return await env.DB.prepare(sql).bind(...a).first(); } catch (e) { return null; } };
  if (pid && await q('SELECT 1 AS x FROM rival_profile WHERE place_id = ?1 AND found = 1', pid)) return 'already a client';
  if (pid && await q('SELECT 1 AS x FROM leads WHERE place_id = ?1', pid)) return 'already in the pipeline';
  if (email) {
    if (await suppressed(env, email)) return 'asked us not to email';
    const k = emailKey(email);
    if (await q('SELECT 1 AS x FROM leads WHERE email_key = ?1 OR lower(email) = ?2', k, email)) return 'already in the pipeline';
    if (await q("SELECT 1 AS x FROM prospects WHERE email_key = ?1 AND status IN ('ready', 'sent')", k)) return 'same address as another business';
    if (await q('SELECT 1 AS x FROM app_clients WHERE lower(email) = ?1', email)) return 'already a client';
  }
  return '';
}
const save = (env, pid, o, now) => env.DB.prepare('INSERT OR IGNORE INTO prospects (place_id, name, town, trade, email, email_key, grade, score, fixes, status, note, found_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)')
  .bind(pid, o.name || '', o.town || '', o.trade || '', o.email || '', o.email ? emailKey(o.email) : '', o.grade || '', o.score == null ? null : o.score, o.fixes || '', o.status || 'skipped', one(o.note).slice(0, 120), iso(now)).run();

// One business from Google's list. p: {id, displayName, websiteUri, businessStatus}. Returns what happened.
async function consider(env, p, town, trade, now, h) {
  const pid = String(p.id || '').slice(0, 200), gname = one(p.displayName && p.displayName.text);
  const skip = async (note, more) => { await save(env, pid, Object.assign({ town, trade, note }, more || {}), now); return 'skipped: ' + note; };
  if (!pid) return 'skipped: no id';
  if (p.businessStatus && p.businessStatus !== 'OPERATIONAL') return skip('not open');
  const dup = await known(env, pid, '');
  if (dup) return skip(dup);
  // Their own site gives the name and a contact address. A business with no site, or none we can read, is still graded
  // for the walk-in list: its name is looked up fresh from Google whenever the list is shown, never written down.
  const site = p.websiteUri ? await (h.readSite || readSite)(p.websiteUri, h) : null;
  const name = site ? (site.names.find(n => nameMatch(n, gname, town) || nameMatch(gname, n, town)) || '') : '';
  let email = '';
  if (name) for (const e of site.emails.slice(0, 4)) { if (!(await known(env, '', e))) { email = e; break; } }
  let a;
  try { a = await (h.run || runAudit)(env, name || gname, town); await spend(env, now, 2); } catch (e) { return 'failed: audit'; }   // not saved: tried again another day
  if (!a || !a.found || String(a.business.id || '') !== pid) return skip('audit matched another business', { name });
  if (/^[AB]$/.test(a.grade)) return skip('already in good shape', { name, grade: a.grade, score: a.score });
  const fixes = (a.findings || []).slice(0, 3).map(f => ({ title: f.title, fix: f.fix }));
  const why = !p.websiteUri ? 'no website' : !site ? 'website did not load' : !name ? 'website is not clearly theirs' : !email ? 'no public email' : '';
  await save(env, pid, { name, town, trade, email, grade: a.grade, score: a.score, fixes: JSON.stringify(fixes), status: email ? 'ready' : 'visit', note: why }, now);
  return email ? 'ready' : 'visit';
}

// Every 10 minutes. h: {search, readSite, run, fetch} for tests.
export async function prospectCron(env, now, h) {
  now = now || Date.now(); h = h || {};
  await ensureProspects(env);
  const cfg = await prospectCfg(env);
  if (cfg.mode === 'off' || !env.PLACES_KEY && !h.search) return { off: true };
  const waiting = (await env.DB.prepare("SELECT COUNT(*) AS n FROM prospects WHERE status = 'ready'").first()).n;
  const toVisit = (await env.DB.prepare("SELECT COUNT(*) AS n FROM prospects WHERE status IN ('ready', 'visit')").first()).n;
  if (toVisit >= cfg.walk && waiting >= (cfg.mode === 'preview' ? cfg.preview : cfg.daily * 2)) return { enough: toVisit };
  if (toVisit >= cfg.walk * 3) return { enough: toVisit };
  if ((+(await meta(env, monthKey(now))) || 0) >= cfg.monthLookups) return { budget: 'used' };
  const pairs = cfg.towns.length * cfg.trades.length;
  let cur = (+(await meta(env, 'prospect-cursor')) || 0) % pairs;
  const out = { ready: 0, skipped: 0, looked: 0 };
  for (let hop = 0; hop < 2 && out.looked < cfg.perRun; hop++) {
    const town = cfg.towns[cur % cfg.towns.length], trade = cfg.trades[Math.floor(cur / cfg.towns.length) % cfg.trades.length];
    let list = [];
    try { list = await (h.search || ((q) => places(env, 'places:searchText', { textQuery: q, pageSize: 20 }, ['id', 'displayName', 'websiteUri', 'businessStatus'])))(trade + ' in ' + town); await spend(env, now, 1); } catch (e) { return Object.assign(out, { error: 'search failed' }); }
    const ids = list.map(p => String(p.id || '')).filter(Boolean);
    const seen = new Set(ids.length ? ((await env.DB.prepare('SELECT place_id FROM prospects WHERE place_id IN (' + ids.map((x, i) => '?' + (i + 1)).join(',') + ')').bind(...ids).all()).results || []).map(r => r.place_id) : []);
    const fresh = list.filter(p => p.id && !seen.has(String(p.id)));
    for (const p of fresh.slice(0, cfg.perRun - out.looked)) { const r = await consider(env, p, town, trade, now, h); out.looked++; if (r === 'ready') out.ready++; else if (r === 'visit') out.visit = (out.visit || 0) + 1; else out.skipped++; }
    if (fresh.length <= cfg.perRun) { cur = (cur + 1) % pairs; await setMeta(env, 'prospect-cursor', cur); }   // this town and trade is used up: on to the next
    else break;
  }
  return out;
}

// ---------- the one email ----------
// Pure. p: a prospects row. link: their audit page. stop: their stop link.
export function prospectMail(p, link, stop, env) {
  let fixes = []; try { fixes = JSON.parse(p.fixes || '[]'); } catch (e) { fixes = []; }
  fixes = fixes.filter(f => f && f.title).slice(0, 3);
  const name = one(p.name), town = one(p.town).replace(/,\s*[A-Z]{2}$/, ''), addr = one((env && env.BUSINESS_ADDRESS) || '');
  const subject = (name + ': we graded how you look on Google (' + p.grade + ')').slice(0, 140);
  const lines = ['Hi,',
    'I’m Chris with Always Open in Eatonton, Georgia. We looked up ' + name + ' the way a customer in ' + town + ' would, on Google and on your website, and graded what they see: ' + p.grade + '.',
    ...(fixes.length ? [(fixes.length === 1 ? 'The first thing we’d fix:' : 'What we’d fix first:'), ...fixes.map((f, i) => (i + 1) + '. ' + f.title + '. ' + f.fix)] : []),
    'Your full audit is free and shows what we saw: ' + link,
    'This is what we do: Max answers your phone at any hour, and we keep the Google side current. Try it for a month. If it’s not worth it, you don’t pay for it.',
    'Reply to this email and I’ll answer, or call ' + MAX + ' any hour.', 'Chris', 'Always Open'];
  const why = 'This is the only email we’ll send unless you reply. We wrote because ' + name + ' is listed publicly as a business in ' + town + '.';
  const who = 'Always Open, a service of Lake Country Foam Party, LLC' + (addr ? ', ' + addr : '') + '.';
  const html = '<!doctype html><html><body style="margin:0;padding:22px;font:16px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#1c2330;max-width:560px">' +
    lines.map(l => '<p style="margin:0 0 14px">' + esc(l).replace(esc(link), '<a href="' + esc(link) + '">' + esc(link.replace('https://', '')) + '</a>') + '</p>').join('') +
    '<p style="margin:22px 0 0;font-size:12px;line-height:1.5;color:#7A8396">' + esc(why) + ' ' + esc(who) + '<br><a href="' + esc(stop) + '" style="color:#7A8396">Don’t email me again</a></p></body></html>';
  return { subject, html, text: lines.join('\n\n') + '\n\n--\n' + why + ' ' + who + '\nDon’t email me again: ' + stop };
}

// Sends up to today's allowance of ready drafts with the sender it is given (h.send(to, mail) -> 'sent' or why not).
// Weekdays 9 AM to 3 PM Eastern, a few per run so a day's mail is spread out. Each gets its own audit page and stop link.
export async function sendReady(env, now, h) {
  now = now || Date.now(); h = h || {};
  if (typeof h.send !== 'function') return { held: 'no sender chosen' };
  if (!one(env.BUSINESS_ADDRESS || '')) return { held: 'no postal address set' };
  await ensureProspects(env); await ensureLeadMail(env);
  const cfg = await prospectCfg(env);
  if (cfg.mode !== 'on') return { off: true };
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(now)).map(x => [x.type, x.value]));
  if (/Sat|Sun/.test(p.weekday) || +p.hour < 9 || +p.hour >= 15) return { quiet: true };
  const today = (await env.DB.prepare("SELECT COUNT(*) AS n FROM prospects WHERE status = 'sent' AND sent_at > ?1").bind(iso(now - DAY)).first()).n;
  const rows = ((await env.DB.prepare("SELECT * FROM prospects WHERE status = 'ready' ORDER BY id LIMIT ?1").bind(Math.max(0, Math.min(2, cfg.daily - today))).all()).results) || [];
  const out = { sent: 0, failed: 0 };
  for (const r of rows) {
    if (await suppressed(env, r.email)) { await env.DB.prepare("UPDATE prospects SET status = 'skipped', note = 'asked us not to email' WHERE id = ?1").bind(r.id).run(); continue; }
    // claimed first, so two runs never send one business two emails
    const c = await env.DB.prepare("UPDATE prospects SET status = 'sending' WHERE id = ?1 AND status = 'ready'").bind(r.id).run();
    if (!(c.meta && c.meta.changes)) continue;
    const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', t = [...crypto.getRandomValues(new Uint8Array(16))].map(x => a[x % a.length]).join('');
    const ins = await env.DB.prepare("INSERT INTO leads (at, name, email, phone, business, town, type, plan, link, notes, origin, ip_hash, status, sms_ok, ref, token, audit, audit_at, grade, fixes, place_id, email_key) VALUES (?1, '', ?2, '', ?3, ?4, ?5, '', '', ?6, ?7, '', 'prospect', 'no', '', ?8, 'prospect', ?1, ?9, ?10, ?11, ?12)")
      .bind(iso(now), r.email, r.name, r.town, r.trade, 'Emailed their grade (' + r.grade + ').', 'prospect ' + r.id, t, r.grade, r.fixes, r.place_id, r.email_key).run();
    const leadId = ins.meta.last_row_id, stop = await stopLink(env, leadId), m = prospectMail(r, SITE + '/your-audit/' + t, stop, env);
    let res = 'failed';
    try { res = await h.send(r.email, Object.assign({}, m, { headers: { 'List-Unsubscribe': '<' + stop + '>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } })); } catch (e) { res = 'failed: ' + one((e && e.message) || e).slice(0, 80); }
    if (res === 'sent') { await env.DB.prepare("UPDATE prospects SET status = 'sent', sent_at = ?1, lead_id = ?2 WHERE id = ?3").bind(iso(now), leadId, r.id).run(); out.sent++; }
    else { await env.DB.prepare("UPDATE prospects SET status = 'ready', note = ?1 WHERE id = ?2").bind(one(res).slice(0, 120), r.id).run(); await env.DB.prepare("DELETE FROM leads WHERE id = ?1 AND origin LIKE 'prospect %'").bind(leadId).run().catch(() => {}); out.failed++; break; }
  }
  return out;
}

// For HQ: counts, and the ready drafts as they would be sent (sample links, nothing is created).
export async function prospectStatus(env, now) {
  now = now || Date.now();
  await ensureProspects(env);
  const cfg = await prospectCfg(env);
  const by = ((await env.DB.prepare('SELECT status, COUNT(*) AS n FROM prospects GROUP BY status').all()).results) || [];
  const why = ((await env.DB.prepare("SELECT note, COUNT(*) AS n FROM prospects WHERE status = 'skipped' GROUP BY note ORDER BY n DESC LIMIT 8").all()).results) || [];
  const drafts = (((await env.DB.prepare("SELECT * FROM prospects WHERE status = 'ready' ORDER BY id LIMIT 10").all()).results) || []).map(r => { const m = prospectMail(r, SITE + '/your-audit/(their link)', SITE + '/lead/stop?(their link)', env); return { to: r.email, town: r.town, trade: r.trade, grade: r.grade, subject: m.subject, text: m.text }; });
  return { mode: cfg.mode, daily: cfg.daily, counts: Object.fromEntries(by.map(r => [r.status, r.n])), skipped_why: why, lookups_this_month: +(await meta(env, monthKey(now))) || 0, lookups_cap: cfg.monthLookups, drafts };
}

// ---------- the walk-in list (Dec 2 2026: "only free, no money involved") ----------
// The businesses worth a visit, worst grade first, nearest town first in his list of towns. Names, addresses and map
// links are looked up fresh from Google by place ID each time (Place Details, inside its own free monthly allowance,
// counted in mail_meta) and never stored. h.details for tests.
async function details(env, pid, h) {
  if (h && h.details) return h.details(pid);
  const r = await fetch('https://places.googleapis.com/v1/places/' + encodeURIComponent(pid), { headers: { 'X-Goog-Api-Key': env.PLACES_KEY, 'X-Goog-FieldMask': 'displayName,formattedAddress,googleMapsUri' } });
  if (!r.ok) return null;
  const j = await r.json();
  return { name: one(j.displayName && j.displayName.text), address: one(j.formattedAddress), maps: one(j.googleMapsUri) };
}
export async function walkList(env, now, n, h) {
  now = now || Date.now();
  await ensureProspects(env);
  const cfg = await prospectCfg(env), k = 'prospect-details:' + iso(now).slice(0, 7);
  const rows = ((await env.DB.prepare("SELECT * FROM prospects WHERE status IN ('ready', 'visit') ORDER BY score, id LIMIT 200").all()).results) || [];
  const rank = t => { const i = cfg.towns.indexOf(t); return i < 0 ? 99 : i; };
  rows.sort((a, b) => rank(a.town) - rank(b.town) || (a.score || 0) - (b.score || 0));
  const out = [];
  let used = +(await meta(env, k)) || 0;
  for (const r of rows.slice(0, n || 8)) {
    let d = null;
    if (used < 4000) { try { d = await details(env, r.place_id, h); used++; } catch (e) { d = null; } }
    let fixes = []; try { fixes = JSON.parse(r.fixes || '[]'); } catch (e) { fixes = []; }
    out.push({ id: r.id, name: (d && d.name) || r.name || 'A ' + r.trade + ' in ' + r.town, address: (d && d.address) || r.town, maps: (d && d.maps) || '', town: r.town, trade: r.trade, grade: r.grade, fixes, email: r.email, why: r.note });
  }
  await setMeta(env, k, used);
  const left = rows.length;
  return { list: out, left };
}
// After a visit. outcome: 'interested' | 'no' | 'later' | 'gone' (closed or not a fit). 'later' comes back in 30 days.
export async function markVisit(env, id, outcome, now) {
  now = now || Date.now();
  const o = ['interested', 'no', 'later', 'gone'].includes(outcome) ? outcome : 'no';
  const r = await env.DB.prepare("UPDATE prospects SET status = 'visited', note = ?1, sent_at = ?2 WHERE id = ?3 AND status IN ('ready', 'visit')").bind(o, iso(now), +id).run();
  return { ok: !!(r.meta && r.meta.changes), outcome: o };
}
// The next weekday morning at 9:30 Eastern, as a UTC time.
export function nextMorning(now) {
  for (let d = 1; d <= 4; d++) {
    const t = new Date(now + d * DAY), p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(t).map(x => [x.type, x.value]));
    if (/Sat|Sun/.test(p.weekday)) continue;
    for (const off of [5, 4]) { const at = Date.parse(p.year + '-' + p.month + '-' + p.day + 'T' + String(9 + off).padStart(2, '0') + ':30:00Z'); if (+new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(new Date(at)) === 9) return at; }
  }
  return now + DAY;
}
// "Interested, and OK for Max to call" (his choice, Dec 2 2026): the owner said yes in front of Christopher, who types
// their name and number and taps the button with them. That yes is sealed (ledger.js), and Max calls the next weekday
// morning from Christopher's calls line to set a time for him to come by: the same calls-for-Christopher machinery as
// Gates HQ (hqcalls.js), so the call opens with the automated-and-recorded notice and goes through the calling rules.
// b: {id, name, phone, business}. Returns {ok, call_at} or {ok: false, why}.
export async function bookWithMax(env, b, now) {
  now = now || Date.now();
  const d = String(b.phone || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) return { ok: false, why: 'That phone number doesn\u2019t look right.' };
  const who = one(b.name).slice(0, 40), biz = one(b.business).slice(0, 80) || 'the business';
  const H = await import('./hqcalls.js'), he = (await import('./hqdb.js')).hqEnv(env);
  await H.ensureHqCalls(he);
  const number = '+1' + d, at = nextMorning(now);
  const dup = await he.DB.prepare("SELECT id FROM hq_calls_out WHERE number = ?1 AND status IN ('approved', 'dialing', 'talking')").bind(number).first();
  if (dup) return { ok: true, call_at: iso(at), already: true };
  try { await (await import('./ledger.js')).sealRecord(he, { kind: 'consent_form', client_id: 'gates-hq', phone: number, body: { how: 'said yes in person to a call from Max, the automated assistant, to set a time; Christopher entered it with them on the walk-in list', who, business: biz, prospect: +b.id || null, at: iso(now) } }); } catch (e) { /* the call's own record still follows */ }
  const goal = 'Set a day and time for Christopher to come by ' + biz + ' and go over their free Google audit' + (who ? ' with ' + who : '') + '. ' + (who ? who + ' met Christopher in person and said a call to set this up was fine. ' : 'They met Christopher in person and said a call to set this up was fine. ') + 'It takes about 15 minutes and costs nothing. He lives in Eatonton and comes to them.';
  await he.DB.prepare("INSERT INTO hq_calls_out (at, number, business, goal, avail, status, approved_at, consent) VALUES (?1, ?2, ?3, ?4, ?5, 'approved', ?6, 1)")
    .bind(iso(now), number, biz, goal, 'Weekdays between 9:30 AM and 4:30 PM, or Saturday morning. A short visit, about 15 minutes. Only one visit on any one day. Never 6:00 to 8:00 PM.', iso(at)).run();
  return { ok: true, call_at: iso(at) };
}
// "Later" visits come back after 30 days (the cron).
export async function walkSweep(env, now) {
  now = now || Date.now();
  await env.DB.prepare("UPDATE prospects SET status = 'visit', note = 'asked to come back later' WHERE status = 'visited' AND note = 'later' AND sent_at < ?1").bind(iso(now - 30 * DAY)).run().catch(() => {});
}
// What to say at the door: pure, from our own words.
export function doorLine(x) {
  const f = (x.fixes || [])[0];
  return 'Hi, I\u2019m Chris, I live here in Eatonton. I run Always Open. We graded how ' + (x.name || 'your business') + ' looks to people searching Google, and you got a ' + x.grade + '.' + (f ? ' The first thing I\u2019d fix: ' + f.title.toLowerCase() + '.' : '') + ' Can I show you the audit? It\u2019s free.';
}
const PAGE_CSS = 'body{margin:0;background:#0A0D13;color:#E8ECF4;font:17px/1.45 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;padding:18px 14px 60px;max-width:560px;margin:auto}h1{font-size:1.5rem;margin:0 0 4px}.sub{color:#8A93A6;margin:0 0 18px}.c{border:1px solid #232A38;border-radius:16px;padding:16px;margin:0 0 14px;background:#10141D}.g{float:right;font:800 30px/1 system-ui;width:52px;height:52px;border-radius:50%;display:grid;place-items:center;border:2px solid #FF6A5E;color:#FF6A5E;box-shadow:0 0 12px rgba(255,106,94,.5)}.g.C{border-color:#FF8A5E;color:#FF8A5E}.n{font-weight:700;font-size:1.15rem;margin:0 60px 2px 0}.a{color:#8A93A6;margin:0 60px 10px 0}.f{margin:0 0 4px}.say{background:#0A0D13;border-radius:10px;padding:10px 12px;margin:10px 0;color:#C9D1E0;font-size:.95rem}.b{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.b a,.b button{flex:1 1 30%;min-height:46px;border-radius:10px;border:1px solid #2A3345;background:#161C28;color:#E8ECF4;font:600 15px system-ui;text-decoration:none;display:grid;place-items:center;padding:0 8px}.b .go{background:#FF6A5E;color:#1A0605;border:0}.b .yes{background:#5CC9A4;color:#04140E;border:0}.nil{color:#8A93A6;text-align:center;padding:40px 0}.mx{margin-top:12px;border-top:1px solid #232A38;padding-top:12px}.mx input{display:block;width:100%;box-sizing:border-box;min-height:46px;margin:0 0 8px;border-radius:10px;border:1px solid #2A3345;background:#0A0D13;color:#E8ECF4;font:16px system-ui;padding:0 12px}';
export function walkHtml(w, tok) {
  const cards = w.list.map(x => '<div class="c" id="p' + x.id + '"><div class="g ' + esc(x.grade) + '">' + esc(x.grade) + '</div><p class="n">' + esc(x.name) + '</p><p class="a">' + esc(x.address) + ' \u00b7 ' + esc(x.trade) + '</p>' +
    (x.fixes || []).map((f, i) => '<p class="f">' + (i + 1) + '. ' + esc(f.title) + '</p>').join('') +
    '<p class="say"><b>Say:</b> ' + esc(doorLine(x)) + '</p><div class="b">' + (x.maps ? '<a class="go" href="' + esc(x.maps) + '">Directions</a>' : '') +
    '<button class="yes" data-open="' + x.id + '">Interested</button><button data-id="' + x.id + '" data-o="later">Come back</button><button data-id="' + x.id + '" data-o="no">Not interested</button><button data-id="' + x.id + '" data-o="gone">Closed / not a fit</button></div>' +
    '<div class="mx" id="m' + x.id + '" hidden data-biz="' + esc(x.name) + '"><p class="f"><b>Have Max call them tomorrow morning to set a time?</b></p><p class="a" style="margin:0 0 8px">Ask them: \u201cOK if Max, my automated assistant, calls you to set a time? The call may be recorded.\u201d</p>' +
    '<input placeholder="Their first name" autocomplete="off" class="nm"><input placeholder="Their phone number" inputmode="tel" autocomplete="off" class="ph"><div class="b"><button class="yes" data-max="' + x.id + '">They said yes: have Max call</button><button data-id="' + x.id + '" data-o="interested">I\u2019ll call them myself</button></div><p class="er" style="color:#FF8A5E;margin:8px 0 0"></p></div></div>').join('');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Walk-in list</title><style>' + PAGE_CSS + '</style></head><body><h1>Walk-in list</h1><p class="sub">' +
    (w.list.length ? 'Worst grades first, closest towns first. ' + w.left + ' graded and waiting. Tap what happened after each visit.' : '') + '</p>' + (cards || '<p class="nil">Nothing to visit yet. The Prospector is still grading businesses; check back in an hour.</p>') +
    '<script>var T=' + JSON.stringify(String(tok || '')) + ';function post(o,b,c){b.disabled=true;o.t=T;fetch("/ops/walk/done",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(o)}).then(function(r){return r.json()}).then(function(j){if(j&&j.ok){c.style.opacity=.45;var w=j.call_at?"Max calls "+new Date(j.call_at).toLocaleString([],{weekday:"long",hour:"numeric",minute:"2-digit"}):"Saved: "+j.outcome;c.querySelector(".b").innerHTML="<span style=\\"color:#5CC9A4\\">"+w+"</span>";var m=c.querySelector(".mx");if(m)m.hidden=true}else{b.disabled=false;var e=c.querySelector(".er");if(e)e.textContent=(j&&j.why)||"That didn\u2019t save. Try again."}}).catch(function(){b.disabled=false})}document.addEventListener("click",function(e){var o=e.target.closest("button[data-open]");if(o){document.getElementById("m"+o.dataset.open).hidden=false;return}var x=e.target.closest("button[data-max]");if(x){var c=document.getElementById("p"+x.dataset.max),m=document.getElementById("m"+x.dataset.max);post({id:x.dataset.max,outcome:"interested",max:true,name:m.querySelector(".nm").value,phone:m.querySelector(".ph").value,business:m.dataset.biz},x,c);return}var b=e.target.closest("button[data-id]");if(!b)return;post({id:b.dataset.id,outcome:b.dataset.o},b,document.getElementById("p"+b.dataset.id))});</script></body></html>';
}
export async function handleWalk(req, env, url, h) {
  if (url.pathname === '/ops/walk/done') {
    let b = {}; try { b = await req.json(); } catch (e) { b = {}; }
    if (req.method !== 'POST' || !(await h.allowed(req, env, url, String(b.t || '')))) return new Response('{"ok":false}', { status: 403, headers: { 'content-type': 'application/json' } });
    let call = null;
    if (b.outcome === 'interested' && b.max) { call = await bookWithMax(env, b); if (!call.ok) return new Response(JSON.stringify(call), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } }); }
    const r = await markVisit(env, b.id, b.outcome);
    return new Response(JSON.stringify(Object.assign(r, call ? { ok: true, call_at: call.call_at } : {})), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }
  if (!(await h.allowed(req, env, url))) return new Response('Not found', { status: 404 });
  return new Response(walkHtml(await walkList(env, Date.now(), 8, h), await h.boardToken(env)), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer', 'set-cookie': await h.boardCookie(env) } });
}
// Weekdays at 8 AM Eastern, once: how many are waiting, and the link. h.ping(title, body, click).
export async function walkMorning(env, now, h) {
  now = now || Date.now();
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(now)).map(x => [x.type, x.value]));
  const day = p.year + '-' + p.month + '-' + p.day;
  if (/Sat|Sun/.test(p.weekday) || +p.hour !== 8 || (await meta(env, 'walk-morning')) === day) return 0;
  await ensureProspects(env);
  const cfg = await prospectCfg(env);
  if (cfg.mode === 'off') return 0;
  const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM prospects WHERE status IN ('ready', 'visit')").first()).n;
  await setMeta(env, 'walk-morning', day);
  if (!n || !h || !h.ping) return 0;
  await h.ping('Always Open: ' + n + ' businesses worth a visit', 'Graded C, D or F, with what to say at the door. Tap for today\u2019s list.', SITE + '/ops/walk');
  return n;
}

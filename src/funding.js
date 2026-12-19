// Funding watch: every paid service Always Open runs on, checked so clients never lose service because an account ran dry.
// Pushes go to Christopher's phone (and email) only. Each alert repeats on its own schedule until it's fixed:
// a warning once a day, an urgent one every 4 hours.
//   Twilio (calls, texts, numbers, carrier fees): prepaid. Balance read every hour, days left worked out from the last week's spending.
//   Claude (Max's voice brain): prepaid credits. No balance API, so the hourly test call and every live call watch for the
//     "credit balance is too low" answer. Max falls back to the backup model on his own, but the push goes out at once.
//   Google Maps (Places lookups): card billing. A billing or quota refusal on any lookup sends a push.
//   Yearly renewals (domain, Apple Developer): RENEWALS in wrangler.toml, reminders 30, 7 and 1 days before.
const pushOps = async (...a) => { try { return await (await import('./app.js')).opsPing(...a); } catch (e) { return 0; } };
const mailOps = async (env, subject, text, neon) => { try { return await (await import('./app.js')).mailOwner(env, subject, text, neon, 'Always Open money watch'); } catch (e) { return 'off'; } };

// Days left is what matters (Dec 19, 2026): a flat $25 floor warned every day for weeks while $19.89 still covered about
// 80 days of the line's real spending. So it warns when about two weeks are left, and the dollar floors only catch a
// balance too small to ride out one busy day or a monthly number fee.
const TWILIO_WARN_DAYS = 14, TWILIO_URGENT_DAYS = 3, TWILIO_WARN_USD = 5, TWILIO_URGENT_USD = 2;
const WARN_EVERY = 24 * 3600e3, URGENT_EVERY = 4 * 3600e3;

let ready = false;
async function ensure(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare('CREATE TABLE IF NOT EXISTS funding_log (at TEXT NOT NULL, service TEXT NOT NULL, value REAL, PRIMARY KEY (at, service))'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS funding_alerts (k TEXT PRIMARY KEY, at INTEGER)'),
  ]);
  ready = true;
}

// One push per key per gap. level: 'warn' | 'urgent' | 'ok' (ok clears the key so the next problem alerts right away).
// once: a reminder that goes out a single time (a renewal's 30-, 7- and 1-day notes), never repeated daily.
export async function fundAlert(env, key, level, title, body, opts) {
  await ensure(env);
  // Only this key's own levels: clearing 'twilio' must not clear 'twilio-read'.
  if (level === 'ok') { await env.DB.prepare('DELETE FROM funding_alerts WHERE k LIKE ?1').bind(key + ':%').run(); return 'cleared'; }
  const k = key + ':' + level, now = Date.now();
  const row = await env.DB.prepare('SELECT at FROM funding_alerts WHERE k = ?1').bind(k).first();
  const every = (opts && opts.every) || (level === 'urgent' ? URGENT_EVERY : WARN_EVERY);
  if (row && (opts && opts.once || now - row.at < every)) return 'limited';
  await env.DB.prepare('INSERT INTO funding_alerts (k, at) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET at = excluded.at').bind(k, now).run();
  // Loud at night only for Twilio running dry: at zero, callers get nothing, not even the voicemail backup.
  const loud = key === 'twilio' && level === 'urgent';
  // At night it arrives silently, so it also goes on the list the 7 AM push reads out.
  try { const { isNight } = await import('./push.js'); if (!loud && isNight(now)) await env.DB.prepare('INSERT INTO ops_night (at, type, detail) VALUES (?1, ?2, ?3)').bind(new Date(now).toISOString(), 'funding:' + key, String(title).slice(0, 200)).run(); } catch (e) { /* the push still goes */ }
  // The push says what happened, then exactly what to do; the email is the same on one neon page.
  const doThis = opts && opts.doThis;
  await pushOps(env, title, body + (doThis ? '\nDo this: ' + doThis : ''), level === 'urgent' ? 'urgent' : 'high', level === 'urgent' ? 'rotating_light' : 'moneybag', '', loud);
  await mailOps(env, title, body + (doThis ? '\n\nDo this: ' + doThis : ''), { tone: 'bad', sign: level === 'urgent' ? 'ACT NOW' : '1 THING', title: String(title).replace(/^Always Open:\s*/, ''), who: 'money watch',
    doThis: doThis ? [doThis] : [], stats: opts && opts.stats, lines: [{ k: 'What happened', v: body, bad: true }], preheader: doThis || body });
  return 'sent';
}

// Spending per day from hourly balance readings: only the drops count (top-ups are ignored).
export function burnPerDay(readings) {
  const r = readings.slice().sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (r.length < 2) return 0;
  let spent = 0;
  for (let i = 1; i < r.length; i++) { const d = r[i - 1].value - r[i].value; if (d > 0) spent += d; }
  const days = (Date.parse(r[r.length - 1].at) - Date.parse(r[0].at)) / 864e5;
  return days >= 0.25 ? spent / days : 0;
}
export function twilioLevel(balance, perDay) {
  const daysLeft = perDay > 0 ? balance / perDay : Infinity;
  if (balance < TWILIO_URGENT_USD || daysLeft < TWILIO_URGENT_DAYS) return { level: 'urgent', daysLeft };
  if (balance < TWILIO_WARN_USD || daysLeft < TWILIO_WARN_DAYS) return { level: 'warn', daysLeft };
  return { level: 'ok', daysLeft };
}
const usd = n => '$' + (Math.round(n * 100) / 100).toFixed(2);
const daysText = d => !isFinite(d) ? 'no spending yet to measure' : (d < 1 ? 'less than a day' : 'about ' + Math.floor(d) + (Math.floor(d) === 1 ? ' day' : ' days')) + ' at the current pace';

async function twilio(env) {
  if (!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN)) return null;
  const r = await fetch('https://api.twilio.com/2010-04-01/Accounts/' + env.TWILIO_ACCOUNT_SID + '/Balance.json', { headers: { Authorization: 'Basic ' + btoa(env.TWILIO_ACCOUNT_SID + ':' + env.TWILIO_AUTH_TOKEN) } });
  if (!r.ok) { await fundAlert(env, 'twilio-read', 'warn', 'Always Open: couldn\'t read the Twilio balance', 'Twilio didn\'t answer when we checked the balance (code ' + r.status + ').', { doThis: 'Nothing if this is the only one. If it comes again tomorrow, log in at console.twilio.com and check the account is active.' }); return null; }
  const j = await r.json();
  const balance = +j.balance;
  if (!isFinite(balance)) return null;
  const at = new Date().toISOString();
  await env.DB.prepare('INSERT OR REPLACE INTO funding_log (at, service, value) VALUES (?1, ?2, ?3)').bind(at, 'twilio', balance).run();
  const rows = ((await env.DB.prepare("SELECT at, value FROM funding_log WHERE service = 'twilio' AND at > ?1 ORDER BY at").bind(new Date(Date.now() - 7 * 864e5).toISOString()).all()).results) || [];
  const perDay = burnPerDay(rows), lv = twilioLevel(balance, perDay);
  const body = 'Twilio has ' + usd(balance) + ' left. At about ' + usd(perDay) + ' a day, that\'s ' + daysText(lv.daysLeft) + '. Calls, Max and texts all stop when it hits zero.';
  if (lv.level === 'ok') await fundAlert(env, 'twilio', 'ok');
  else await fundAlert(env, 'twilio', lv.level, lv.level === 'urgent' ? 'Always Open: Twilio is almost out of money' : 'Always Open: Twilio balance is getting low', body,
    { doThis: 'Add money at console.twilio.com (Billing), or turn on auto-recharge so this never happens again.', stats: [{ n: usd(balance), label: 'left', tone: 'bad' }, { n: usd(perDay), label: 'a day' }, { n: isFinite(lv.daysLeft) ? String(Math.floor(lv.daysLeft)) : '–', label: 'days left', tone: 'bad' }] });
  return { balance, perDay, daysLeft: lv.daysLeft, level: lv.level };
}

// Called from Max's brain when Claude refuses, and from the hourly test call.
export function isCreditError(msg) { return /credit balance|billing|insufficient|quota|payment required/i.test(String(msg || '')); }
export async function claudeProblem(env, msg) {
  if (!isCreditError(msg)) return;
  await fundAlert(env, 'claude', 'urgent', 'Always Open: Max\'s Claude credits ran out', 'Max switched to his backup and calls are still answered, but he sounds less natural until credits are added. (Claude said: "' + String(msg).slice(0, 120) + '")', { doThis: 'Add credits at console.anthropic.com (Billing), and turn on auto-reload.' });
}
async function claudeHourly(env) {
  try {
    const r = await env.DB.prepare("SELECT detail FROM voice_log WHERE kind = 'claude-check' ORDER BY at DESC LIMIT 1").first();
    if (!r) return null;
    const j = JSON.parse(r.detail || '{}');
    if (j.ok) { await fundAlert(env, 'claude', 'ok'); return { ok: true }; }
    if (j.key && isCreditError(j.error)) await claudeProblem(env, j.error);
    return { ok: false, error: String(j.error || '').slice(0, 120) };
  } catch (e) { return null; }
}

// Called from the Places helper when Google refuses a lookup.
export async function googleProblem(env, status, text) {
  if (status !== 403 && status !== 429 && !/billing|quota|exceeded/i.test(String(text || ''))) return;
  await fundAlert(env, 'google', status === 429 ? 'warn' : 'urgent', status === 429 ? 'Always Open: Google lookups hit a limit' : 'Always Open: Google stopped our lookups',
    'Free audits and Competitor Watch stop until it’s fixed. (Google said ' + status + ': ' + String(text || '').slice(0, 120) + ')',
    { doThis: status === 429 ? 'Nothing if it clears in an hour. If not, raise the daily limit at console.cloud.google.com (APIs, Places, Quotas).' : 'Check the card on file at console.cloud.google.com (Billing).' });
}

// "alwaysopenoffice.com:2027-10-24|Apple Developer:2027-04-02"
export function renewalsDue(spec, now) {
  const out = [];
  for (const part of String(spec || '').split('|')) {
    const m = /^\s*(.+?)\s*:\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(part);
    if (!m) continue;
    const days = Math.ceil((Date.parse(m[2] + 'T12:00:00Z') - now) / 864e5);
    for (const at of [30, 7, 1]) if (days <= at && days > (at === 30 ? 7 : at === 7 ? 1 : -1)) { out.push({ name: m[1], date: m[2], days, bucket: at }); break; }
  }
  return out;
}

// The Always Open check (a scheduled task outside the worker) writes a heartbeat each run. If it stops, new leads,
// signups and calls stop being filed in Always Open HQ and the daily summary stops, so the hourly pass watches for it.
// It is a nuisance, not an emergency: since Nov 4, 2026 the website drafts the review replies itself, and every lead,
// signup, call and client message reaches Christopher by push and email the moment it happens. So a stopped check is
// said once a day, in plain words, never as an urgent push. (Until Nov 11 it went out as "urgent" every four hours and
// said reviews weren't being drafted: 25 pushes in five days, for something that could wait.)
// Once it has been off for 3 days it was most likely switched off on purpose, so the reminder drops to once a week
// (Dec 19, 2026: it had gone out every day for a month).
const CHECK_WARN_H = 14, CHECK_URGENT_H = 30, CHECK_QUIET_H = 72, CHECK_QUIET_EVERY = 7 * 864e5;
export async function ensureHeartbeats(env) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS heartbeats (task TEXT PRIMARY KEY, at TEXT)').run();
}
export function checkLevel(lastIso, now) {
  const t = Date.parse(lastIso || '');
  if (!t) return { level: 'unknown', hours: 0 };
  const h = (now - t) / 3600e3;
  return { level: h >= CHECK_URGENT_H ? 'urgent' : (h >= CHECK_WARN_H ? 'warn' : 'ok'), hours: h };
}
const etTime = iso => new Date(iso).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' });
export async function checkHeartbeat(env, now) {
  await ensureHeartbeats(env);
  now = now || Date.now();
  const r = await env.DB.prepare("SELECT at FROM heartbeats WHERE task = 'check'").first();
  const lv = checkLevel(r && r.at, now);
  if (lv.level === 'unknown') return { check: 'no heartbeat yet' };
  if (lv.level === 'ok') { await fundAlert(env, 'check-run', 'ok'); return { check: 'ok' }; }
  const h = Math.floor(lv.hours), ago = h >= 48 ? Math.floor(h / 24) + ' days' : h + ' hours', quiet = lv.hours >= CHECK_QUIET_H;
  const sent = await fundAlert(env, 'check-run', 'warn', lv.level === 'urgent' ? 'Always Open: HQ has stopped updating itself' : 'Always Open: HQ hasn’t updated itself lately',
    'The Always Open check last ran ' + etTime(r.at) + ' (' + ago + ' ago). New leads, signups, calls and client messages still reach you right away. They just aren’t being filed in Always Open HQ, and the daily summary isn’t being written.' + (quiet ? ' If you switched it off on purpose, nothing is wrong; this reminder now comes once a week.' : ''),
    { doThis: 'Tell Claude: “turn the Always Open check back on.” Or open claude.ai, Scheduled tasks, and turn on “Always Open check”.',
      stats: [{ n: h >= 48 ? String(Math.floor(h / 24)) : String(h), label: (h >= 48 ? 'days' : 'hours') + ' since it ran', tone: 'bad' }],
      every: quiet ? CHECK_QUIET_EVERY : undefined });
  return { check: lv.level, alert: sent };
}
export async function checkRunLine(env) {
  try { await ensureHeartbeats(env); const r = await env.DB.prepare("SELECT at FROM heartbeats WHERE task = 'check'").first(); if (!r) return 'no run recorded yet'; const lv = checkLevel(r.at, Date.now()); return 'last ran ' + etTime(r.at) + (lv.level === 'ok' ? '' : (lv.level === 'urgent' ? ' (STOPPED)' : ' (late)')); } catch (e) { return 'unknown'; }
}

export async function fundingCron(env) {
  await ensure(env);
  // Hourly is enough; the worker cron runs every 10 minutes.
  const last = await env.DB.prepare("SELECT at FROM funding_log WHERE service = 'tick' ORDER BY at DESC LIMIT 1").first();
  if (last && Date.now() - Date.parse(last.at) < 55 * 60000) return { skipped: true };
  await env.DB.prepare("INSERT OR REPLACE INTO funding_log (at, service, value) VALUES (?1, 'tick', 0)").bind(new Date().toISOString()).run();
  await env.DB.prepare('DELETE FROM funding_log WHERE at < ?1').bind(new Date(Date.now() - 30 * 864e5).toISOString()).run();
  const t = await twilio(env).catch(() => null);
  const c = await claudeHourly(env);
  const hb = await checkHeartbeat(env).catch(() => null);
  for (const r of renewalsDue(env.RENEWALS, Date.now())) {
    await fundAlert(env, 'renew:' + r.name + ':' + r.date + ':' + r.bucket, r.days <= 1 ? 'urgent' : 'warn', 'Always Open: ' + r.name + ' renews ' + (r.days <= 1 ? 'tomorrow' : 'in ' + r.days + ' days'),
      r.name + ' renews on ' + r.date + '. If the payment fails, it stops working.', { once: true, doThis: 'Make sure the card on file for ' + r.name + ' still works.' });
  }
  return { twilio: t, claude: c, check: hb };
}

// For the HQ board.
export async function fundingState(env) {
  await ensure(env);
  const rows = ((await env.DB.prepare("SELECT at, value FROM funding_log WHERE service = 'twilio' AND at > ?1 ORDER BY at").bind(new Date(Date.now() - 7 * 864e5).toISOString()).all()).results) || [];
  if (!rows.length) return { twilio: 'not read yet' };
  const bal = rows[rows.length - 1].value, perDay = burnPerDay(rows), lv = twilioLevel(bal, perDay);
  return { twilio: usd(bal) + ', ' + daysText(lv.daysLeft) + (lv.level === 'ok' ? '' : (lv.level === 'urgent' ? ' (URGENT)' : ' (low)')) };
}

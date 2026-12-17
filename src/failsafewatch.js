// The Failsafe's backup watch, in the cloud (Nov 29, 2026). Christopher asked "If Claude stops for me how do we make
// sure ... Failsafe ... continue to work", then "Go do all of it". Until now the Failsafe's watch was only a Claude
// scheduled task ("Failsafe watch", 8:12 AM and 7:12 PM) and its page a Claude page. If his Claude plan lapsed or
// Claude went down, it would never trip, and the person he named would never get his letter.
//
// This runs on Always Open's own 10-minute timer, on Gates HQ's database (hqEnv), and works the same row the Claude watch
// and both Failsafe pages use (hq_kv 'failsafe'). Each part writes down that it's done in the fields the Claude watch
// already reads, so nothing goes twice, whoever gets there first.
//   - While the Claude watch is running (its last watch line under 26 hours old), this only stands by.
//   - When the Claude watch has missed two runs in a row, this watches with the same rules: a warning after 3 quiet
//     days and after 4 (phone push, a Gates HQ 2 card, an email, each with a check-in link), and a stop after 5. It
//     tells him once, the first time it takes over (that also means his Claude scheduled tasks stopped).
//   - A stop that hasn't reached his contact 30 minutes after it started is finished here: texts answered as him off,
//     the letter by email (Always Open's mail, replies go to his Gmail) and the text (from his number, through the Mac),
//     and he is told. A stop from Gates HQ 2 (by 'gateshq2') or from here (by 'cloud') is finished at once.
//   - What needs Claude and stays with the Claude watch, if it still runs: switching off Claude scheduled tasks (they
//     stop with Claude anyway) and cancelling open Robinhood orders (only reachable through Claude).
//   - Turn back on from Gates HQ 2 leaves an all-clear for his contact here (allclear), sent on the next run.
//   - A drill asked for from Gates HQ 2 (drill_req) emails him, never his contact, exactly what the backup would send.
// His contact's name, email and phone live only in that private row ('katie'), never in this public code.
// The check-in link (/hq/fs/<ci>) is the backup's own: "I'm here" and nothing else. Its token (ci) is made here once.
import { hqEnv } from './hqdb.js';
import { proofMode, sealTrip, tripSealed } from './failsafeproof.js';

const MIN = 60e3, H = 60 * MIN, DAY = 24 * H;
export const CLAUDE_QUIET_MS = 26 * H;   // the Claude watch runs twice a day: 26 hours means two runs missed
export const GRACE_MS = 30 * MIN;        // a stop someone else started gets this long to finish before this finishes it
const CLAIM_MS = 15 * MIN;               // a part claimed by a run that died is free again after this
const SITE = 'https://alwaysopenoffice.com';
const FROM = { email: 'reminders@alwaysopenoffice.com', name: "Chris's Failsafe" };
const EMAIL_RX = /^[^\s@<>"]+@[^\s@<>"]+\.[A-Za-z]{2,}$/;

const iso = t => new Date(t).toISOString();
const ms = s => { const t = Date.parse(s || ''); return isFinite(t) ? t : 0; };
const ph10 = p => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// "Sun, Nov 29, 12:11 PM" in New York time
export function fmtET(t) {
  const d = new Date(t);
  if (isNaN(d)) return '';
  return d.toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
export function leftWords(left) {
  if (left <= 0) return 'now';
  const d = Math.floor(left / DAY), h = Math.floor((left % DAY) / H), m = Math.floor((left % H) / MIN);
  if (d) return plural(d, 'day') + (h ? ' ' + plural(h, 'hour') : '');
  if (h) return plural(h, 'hour') + (m ? ' ' + m + ' min' : '');
  return Math.max(1, m) + ' min';
}
export function agoWords(a) {
  if (a < 90e3) return 'just now';
  if (a < H) return Math.round(a / MIN) + ' minutes ago';
  if (a < 36 * H) return plural(Math.round(a / H), 'hour') + ' ago';
  return plural(Math.round(a / DAY), 'day') + ' ago';
}
function token() {
  const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', r = crypto.getRandomValues(new Uint8Array(32));
  return [...r].map(x => a[x % a.length]).join('');
}
function sameText(a, b) { a = String(a); b = String(b); if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }

// ---------- the row ----------
export async function readFs(h) {
  const r = await h.DB.prepare("SELECT v FROM hq_kv WHERE k = 'failsafe'").first();
  if (!r || !r.v) return null;
  try { return JSON.parse(r.v) || null; } catch (e) { return null; }
}
// json_set on the row. sets: [[path, value, isJson]]; paths are fixed in this file. Returns how many rows changed.
async function put(h, sets, cond) {
  const parts = [], args = [];
  sets.forEach(([p, val, j], i) => { parts.push("'" + p + "', " + (j ? 'json(?' + (i + 1) + ')' : '?' + (i + 1))); args.push(j ? JSON.stringify(val) : String(val)); });
  const r = await h.DB.prepare("UPDATE hq_kv SET v = json_set(v, " + parts.join(', ') + ") WHERE k = 'failsafe'" + (cond || '')).bind(...args).run();
  return +((r && r.meta && r.meta.changes) || 0);
}
// One part of a stop, taken by one run only: the claim is written before the work, and only where the part isn't done.
async function claim(h, part, doneField, now) {
  const r = await h.DB.prepare("UPDATE hq_kv SET v = json_set(v, '$.trip." + part + "_claim', ?1) WHERE k = 'failsafe' AND json_extract(v, '$.state') = 'tripped' " +
    "AND IFNULL(json_extract(v, '$.trip." + doneField + "'), '') = '' AND IFNULL(json_extract(v, '$.trip." + part + "_claim'), '') < ?2").bind(iso(now), iso(now - CLAIM_MS)).run();
  return +((r && r.meta && r.meta.changes) || 0) === 1;
}

// His last sign of life: the same signs the Claude watch counts (I'm here, a tap or a question in Gates HQ 2, a text he
// wrote himself, a text he approved, an email it saw him send), and the end of away mode.
export async function lastSign(h, v, now) {
  const q = async sql => { try { const r = await h.DB.prepare(sql).first(); return r ? r.t : null; } catch (e) { return null; } };
  const list = [
    [v.checkin_at, "you tapped I'm here"],
    [await q("SELECT MAX(at) AS t FROM hqb_actions WHERE actor = 'you'"), 'a tap in Gates HQ 2'],
    [await q('SELECT MAX(at) AS t FROM hqb_asks'), 'a question you asked Gates HQ 2'],
    [await q('SELECT MAX(at) AS t FROM hq_text_lessons'), 'a text you wrote'],
    [await q("SELECT MAX(sent_at) AS t FROM hq_text_out WHERE kind IN ('suggest', 'job') AND status IN ('sending', 'sent', 'done')"), 'a text you approved'],
    [v.watch && v.watch.gmail_seen, 'an email you sent']
  ];
  let t = 0, why = '';
  for (const [s, w] of list) { const x = Math.min(ms(s), now); if (x > t) { t = x; why = w; } }
  const away = ms(v.away_until);
  if (away && away <= now && away > t) { t = away; why = 'the end of away mode'; }
  if (!t) { t = Math.min(ms(v.armed_at) || now, now); why = 'when the Failsafe was turned on'; }
  return { t, why };
}
const hoursOf = v => Math.max(48, (+v.days || 5) * 24);

// ---------- sending ----------
async function mailOne(env, x, to, subject, text, html, replyTo) {
  if (x.mail) return x.mail({ to, subject, text, html, replyTo });
  let why = '';
  if (env.SEND_MAIL) {
    const msg = Object.assign({ to, from: FROM, subject, text }, html ? { html } : {}, replyTo ? { replyTo } : {});
    try { await env.SEND_MAIL.send(msg); return 'sent'; } catch (e) {
      why = String((e && e.message) || e).slice(0, 120);
      try { await env.SEND_MAIL.send({ to, from: FROM, subject, text }); return 'sent'; } catch (e2) { why = String((e2 && e2.message) || e2).slice(0, 120) || why; }
    }
  }
  // the old path reaches only his own inbox
  if (to === env.MAIL_TO && env.EMAIL && env.MAIL_FROM) {
    try {
      const { EmailMessage } = await import('cloudflare:email');
      const raw = ['From: "' + FROM.name.replace(/'/g, '') + '" <' + env.MAIL_FROM + '>', 'To: <' + to + '>', 'Subject: ' + subject.replace(/[^\x20-\x7E]/g, ''),
        'Message-ID: <' + crypto.randomUUID() + '@' + (env.MAIL_FROM.split('@')[1] || 'localhost') + '>', 'Date: ' + new Date().toUTCString(), 'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit'].join('\r\n') + '\r\n\r\n' + text;
      await env.EMAIL.send(new EmailMessage(env.MAIL_FROM, to, raw));
      return 'sent';
    } catch (e) { why = why || String((e && e.message) || e).slice(0, 120); }
  }
  return why ? 'failed: ' + why : 'off';
}
async function pushHim(env, x, p) {
  if (x.push) return x.push(p);
  try { return await (await import('./push.js')).push(env, p); } catch (e) { return 'failed'; }
}
async function card(h, id, now, title, detail, link) {
  try {
    await h.DB.prepare("INSERT OR IGNORE INTO hqb_dfy (id, at, kind, title, detail, steps, link_url, link_label, copy, status) VALUES (?1, ?2, 'failsafe', ?3, ?4, '[]', ?5, 'I''m here', '', 'new')")
      .bind(id, iso(now), title, detail, link).run();
    return true;
  } catch (e) { return false; }
}
async function letterOf(h) {
  try { const r = await h.DB.prepare("SELECT v FROM hq_kv WHERE k = 'failsafe-letter'").first(); return r && r.v ? JSON.parse(r.v) : null; } catch (e) { return null; }
}
const FALLBACK_SUBJECT = "Chris's Failsafe went off: your instructions";
const FALLBACK_TEXT = "This is an automatic email from the Failsafe Chris set up. If you can reach Chris, he's probably fine and can turn it back on. " +
  "What already stopped by itself: his phone answering texts for him and his automatic jobs. Nothing here is urgent, and nothing will spend or move money on its own. " +
  "Please don't delete anything or close accounts for now.\n\nSent automatically by Chris's Failsafe.";

// The letter is plain text (headings in capitals, "- " items, "  - " sub-items); the email gets this HTML version too,
// the same way the Failsafe page draws it.
export function letterHtml(reason, text) {
  const F = 'font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;';
  let html = '', items = [];
  const flush = () => {
    if (!items.length) return;
    html += '<ul style="margin:4px 0;padding-left:20px">' + items.map(it => '<li style="margin:4px 0">' + esc(it.t) +
      (it.s.length ? '<ul style="margin:4px 0 0;padding-left:20px">' + it.s.map(y => '<li style="margin:2px 0">' + esc(y) + '</li>').join('') + '</ul>' : '') + '</li>').join('') + '</ul>';
    items = [];
  };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) { flush(); continue; }
    if (/^  - /.test(line) && items.length) { items[items.length - 1].s.push(line.slice(4)); continue; }
    if (/^- /.test(line)) { items.push({ t: line.slice(2), s: [] }); continue; }
    flush();
    if (/[A-Z]/.test(line) && line === line.toUpperCase() && line.length < 60) html += '<h3 style="' + F + 'font-size:15px;letter-spacing:.04em;color:#9b1c1c;margin:22px 0 6px">' + esc(line) + '</h3>';
    else html += '<p style="margin:8px 0">' + esc(line) + '</p>';
  }
  flush();
  const top = reason ? '<p style="' + F + 'font-size:16px;margin:0 0 12px;padding:10px 12px;background:#fff4f2;border-left:4px solid #d92d20;font-weight:600;color:#1d1f23">' + esc(reason) + '</p>' : '';
  return top + '<div style="' + F + 'font-size:16px;line-height:1.5;color:#1d1f23;max-width:620px">' + html + '</div>';
}
export function reasonLine(t, now) {
  if (t.reason === 'button') return "Chris pressed his Failsafe stop button on " + fmtET(ms(t.at) || now) + ' Eastern.';
  return "Chris hasn't checked in for 5 days. The last sign of him was " + fmtET(ms(t.last_seen) || ms(t.at) || now) + ' Eastern.';
}
export function contactText(reason) {
  const why = reason === 'button' ? 'Chris pressed his emergency stop' : "Chris hasn't checked in for 5 days";
  return "Automatic message from Chris's Failsafe: " + why + ', so all of his automatic systems have stopped. Nothing is urgent. ' +
    "Your instructions are in your email (subject: Chris's Failsafe). If you can reach Chris, he can turn it back on.";
}
export const ALL_CLEAR_TEXT = "Automatic message from Chris's Failsafe: all clear. Chris turned his systems back on. Nothing for you to do.";
const link = v => SITE + '/hq/fs/' + v.ci;

// ---------- the watch ----------
// x (tests): { mail, push }. Returns one line for the cron log.
export async function fsWatch(env, now, x) {
  now = now || Date.now(); x = x || {};
  const h = hqEnv(env);
  let v = await readFs(h);
  if (!v) return 'no failsafe';
  if (!v.ci) { await put(h, [['$.ci', token()]], " AND IFNULL(json_extract(v, '$.ci'), '') = ''"); v = await readFs(h); }
  const out = [];
  if (v.drill_req && !(v.cloud_drill && ms(v.cloud_drill.at) >= ms(v.drill_req))) out.push(await drill(env, h, v, now, x));
  if (v.state === 'tripped') {
    // two proofs (Dec 16, 2026): a stop is believed only when sealed, or when it's a silence stop and he really was quiet
    const pr = await proven(env, h, v, now);
    if (!pr.ok && proofMode(env) === 'enforce') { out.push(await refuse(env, h, v, pr, now, x)); return out.join(' '); }
    if (!pr.ok && !(v.proof && v.proof.trip_at === String((v.trip || {}).at || ''))) await put(h, [['$.proof', { at: iso(now), ok: false, why: pr.why, mode: 'watch', trip_at: String((v.trip || {}).at || '') }, true]]);
    out.push(await finish(env, h, await readFs(h), now, x)); return out.join(' ');
  }
  if (v.state !== 'armed') { out.push(v.state ? 'state ' + v.state : 'no state'); return out.join(' '); }
  if (v.allclear && !v.allclear.sent_at) out.push(await allClear(env, h, v, now, x));
  const claudeAt = ms(v.watch && v.watch.at);
  if (claudeAt && now - claudeAt < CLAUDE_QUIET_MS) {
    await put(h, [['$.cloud', { at: iso(now), mode: 'standby', claude_at: iso(claudeAt) }, true]]);
    out.push('standby: the Claude watch ran ' + agoWords(now - claudeAt));
    return out.join(' ');
  }
  // the Claude watch has missed two runs: this one watches
  const ls = await lastSign(h, v, now);
  const trip = hoursOf(v), w1h = trip - 48, w2h = trip - 24;
  const quietH = Math.floor((now - ls.t) / H);
  const took = (v.cloud && v.cloud.took_over_at) || '';
  const line = r => put(h, [['$.cloud', { at: iso(now), mode: 'watching', claude_at: claudeAt ? iso(claudeAt) : '', took_over_at: took || iso(now), last_seen: iso(ls.t), why: ls.why, quiet_h: quietH, result: r }, true]]);
  if (!took) {
    // tell him once: this also means his Claude scheduled tasks aren't running
    await line('took over');
    const since = claudeAt ? 'since ' + fmtET(claudeAt) : 'yet';
    const body = "Your Failsafe's Claude watch hasn't run " + since + ", so the Cloudflare backup is watching now, with the same 5-day rule. Nothing for you to do. If Claude stopped, your Claude scheduled tasks stopped too.";
    await pushHim(env, x, { title: 'Failsafe: the backup is watching', body, priority: 'default', tags: 'shield' });
    await mailOne(env, x, env.MAIL_TO, "Failsafe: Claude's watch stopped, the backup took over", body + '\n\nCheck in any time: ' + link(v) + '\n\nSent by your Failsafe.', '', '');
  }
  const away = ms(v.away_until);
  if (away > now) { await line('away until ' + fmtET(away)); out.push('watching: away until ' + fmtET(away)); return out.join(' '); }
  const warn = v.warn || {};
  if (quietH < w1h) {
    if (warn.w1 || warn.w2) await put(h, [['$.warn', {}, true]]);
    const r = 'Last sign of you ' + agoWords(now - ls.t) + ' (' + ls.why + ').';
    await line(r); out.push('watching: ' + r); return out.join(' ');
  }
  if (quietH < w2h && !warn.w1) { out.push(await warning(env, h, v, ls, 'w1', Math.floor(w1h / 24), now, x)); await line(out[out.length - 1]); return out.join(' '); }
  if (quietH >= w2h && quietH < trip && !warn.w2) { out.push(await warning(env, h, v, ls, 'w2', Math.floor(w2h / 24), now, x)); await line(out[out.length - 1]); return out.join(' '); }
  if (quietH >= trip) {
    const mine = { at: iso(now), reason: 'silence', by: 'cloud', last_seen: iso(ls.t) };
    mine.seal = await sealTrip(env, mine);
    const ch = await put(h, [['$.state', 'tripped'], ['$.trip', mine, true], ['$.warn', {}, true]], " AND json_extract(v, '$.state') = 'armed'");
    if (ch) await line('stopped everything');
    out.push(await finish(env, h, await readFs(h), now, x));
    return out.join(' ');
  }
  const r = Math.floor(quietH / 24) + ' quiet days, warning already sent. It stops everything ' + fmtET(ls.t + trip * H) + ' unless you check in.';
  await line(r); out.push('watching: ' + r);
  return out.join(' ');
}

async function warning(env, h, v, ls, slot, days, now, x) {
  // claimed first, so two runs never warn twice
  if (!(await put(h, [['$.warn.' + slot, iso(now)]], " AND json_extract(v, '$.state') = 'armed' AND IFNULL(json_extract(v, '$.warn." + slot + "'), '') = ''"))) return 'warning ' + slot + ' already sent';
  const left = leftWords(ls.t + hoursOf(v) * H - now), who = (v.katie && v.katie.name) || 'your contact';
  const L = link(v);
  const p = await pushHim(env, x, { title: "Failsafe: tap I'm here", body: 'No sign of you for ' + days + ' days. In ' + left + ' it stops everything and emails ' + who + '. Tap to check in.', priority: 'high', tags: 'warning', click: L });
  await card(h, 'failsafe-warn-' + iso(ls.t).slice(0, 10) + '-' + days, now, "Tap I'm here: your Failsafe stops in " + left, 'No sign of you for ' + days + " days. Tap I'm here, or Done here, to keep everything running.", L);
  const m = await mailOne(env, x, env.MAIL_TO, 'Failsafe: no sign of you for ' + days + ' days',
    'Your Failsafe stops everything and emails ' + who + ' in ' + left + ' unless you check in.\n\nTap to check in: ' + L + '\n\nAny tap in Gates HQ 2 counts too.\n\n' +
    "Sent by your Failsafe's Cloudflare backup (the Claude watch hasn't run" + (ms(v.watch && v.watch.at) ? ' since ' + fmtET(ms(v.watch.at)) : '') + ').', '', '');
  return 'WARNING ' + days + ' days quiet (push ' + p + ', email ' + m + '); stops in ' + left;
}

// Is this stop proven? Sealed by this Worker, or a silence stop that the signs of life themselves bear out (then it is
// sealed here, so Always Open's own part believes it too).
export async function proven(env, h, v, now) {
  const t = (v && v.trip) || {};
  if (await tripSealed(env, t)) return { ok: true, how: 'seal' };
  if (t.reason === 'silence') {
    const at = Math.min(ms(t.at) || now, now);
    const ls = await lastSign(h, v, at);
    const away = ms(v.away_until);
    const quietH = (at - ls.t) / H;
    if (!(away > at) && quietH >= hoursOf(v) - 1) {
      const seal = await sealTrip(env, t);
      if (seal) await put(h, [['$.trip.seal', seal]], " AND json_extract(v, '$.state') = 'tripped' AND IFNULL(json_extract(v, '$.trip.at'), '') = '" + String(t.at || '').replace(/[^0-9TZ:.-]/g, '') + "'");
      return { ok: true, how: 'quiet ' + Math.floor(quietH) + ' h' };
    }
    return { ok: false, why: 'a silence stop, but the last sign of him was ' + agoWords(at - ls.t) + ' before it (' + ls.why + ')', ls };
  }
  return { ok: false, why: 'a stop with no seal (' + String(t.reason || 'no reason').slice(0, 20) + ', by ' + String(t.by || 'nobody').slice(0, 20) + ')' };
}
// A stop with no proof: back to armed, nothing sent, and he is told once in 6 hours.
async function refuse(env, h, v, pr, now, x) {
  const t = v.trip || {};
  const rec = { at: iso(now), trip_at: String(t.at || ''), reason: String(t.reason || '').slice(0, 20), by: String(t.by || '').slice(0, 20), why: String(pr.why || '').slice(0, 160) };
  await h.DB.prepare("UPDATE hq_kv SET v = json_set(json_remove(v, '$.trip'), '$.state', 'armed', '$.refused', json(?1)) WHERE k = 'failsafe' AND json_extract(v, '$.state') = 'tripped' AND IFNULL(json_extract(v, '$.trip.at'), '') = ?2")
    .bind(JSON.stringify(rec), rec.trip_at).run();
  if (now - ms(v.refused_told_at) >= 6 * H) {
    await put(h, [['$.refused_told_at', iso(now)]]);
    const body = 'Something set your Failsafe to stopped (' + fmtET(ms(t.at) || now) + ' Eastern), but it was not your Stop button and you were not quiet for ' + Math.round(hoursOf(v) / 24) +
      ' days. Nothing was sent, nobody was told, billing is untouched, and it is back on. If you meant to stop it, hold Stop in Gates HQ 2. If you did not, something wrote to your database: tell Claude.';
    await pushHim(env, x, { title: 'Failsafe: a false stop was refused', body, priority: 'high', tags: 'rotating_light' });
    await mailOne(env, x, env.MAIL_TO, 'Failsafe: a false stop was refused', body + '\n\nSent by your Failsafe.', '', '');
  }
  return 'REFUSED a stop with no proof: ' + rec.why;
}

// Finish a stop: everything here that isn't done yet. Safe to run again: each part is claimed, then marked done.
async function finish(env, h, v, now, x) {
  const t = (v && v.trip) || {};
  const at = ms(t.at) || now;
  const own = t.by === 'cloud' || t.by === 'gateshq2';
  if (!own && now - at < GRACE_MS) return 'stopped ' + agoWords(now - at) + ' (' + (t.by || 'someone') + '): waiting for it to finish';
  if (t.cloud_done_at) return 'stopped since ' + fmtET(at);
  const done = [], failed = [];
  const k = v.katie || {};
  // 1. texts answered as him: off (the mode it had is kept for Turn back on)
  try {
    const p = await h.DB.prepare("SELECT v FROM hq_kv WHERE k = 'textpilot'").first();
    const m = p && p.v ? (JSON.parse(p.v) || {}).mode : '';
    if (m && m !== 'off') {
      if (!t.textpilot_was) await put(h, [['$.trip.textpilot_was', m]]);
      await h.DB.prepare("UPDATE hq_kv SET at = ?1, v = json_set(v, '$.mode', 'off') WHERE k = 'textpilot'").bind(iso(now)).run();
      done.push('texts answered as you: off');
    }
  } catch (e) { failed.push('texts answered as you'); }
  // 2. the letter, by email
  if (!t.katie_email_at) {
    if (!EMAIL_RX.test(k.email || '')) failed.push("your contact's email (no address on file)");
    else if (await claim(h, 'katie_email', 'katie_email_at', now)) {
      const L = await letterOf(h), subject = (L && L.subject) || FALLBACK_SUBJECT, text = (L && L.final_text) || ((k.name ? k.name + ',\n' : '') + FALLBACK_TEXT);
      const reason = reasonLine(t, now);
      const r = await mailOne(env, x, k.email, subject, reason + '\n\n' + text, letterHtml(reason, text), env.MAIL_TO || '');
      if (r === 'sent') { await put(h, [['$.trip.katie_email_at', iso(now)], ['$.trip.katie_email_by', 'cloud']]); done.push((k.name || 'your contact') + ' emailed'); }
      else { await put(h, [['$.trip.katie_email_claim', '']]); failed.push((k.name || 'your contact') + "'s email (" + r + ')'); }
    }
  }
  // 3. the text, from his number through the Mac
  if (!t.katie_text_id) {
    if (!ph10(k.phone)) failed.push("your contact's text (no number on file)");
    else if (await claim(h, 'katie_text', 'katie_text_id', now)) {
      try {
        const r = await h.DB.prepare("INSERT INTO hq_text_out (at, kind, handle, name, body, status, why) VALUES (?1, 'failsafe', ?2, ?3, ?4, 'approved', 'Failsafe: contact')")
          .bind(iso(now), ph10(k.phone), String(k.name || '').slice(0, 40), contactText(t.reason)).run();
        await put(h, [['$.trip.katie_text_id', String((r.meta && r.meta.last_row_id) || 'queued')]]);
        done.push((k.name || 'your contact') + "'s text queued (your Mac sends it)");
      } catch (e) { await put(h, [['$.trip.katie_text_claim', '']]); failed.push((k.name || 'your contact') + "'s text"); }
    }
  }
  // 4. tell him
  if (!t.chris_told_at && await claim(h, 'chris_told', 'chris_told_at', now)) {
    const fresh = await readFs(h), ft = (fresh && fresh.trip) || t;
    const what = t.reason === 'button' ? 'You pressed stop' : '5 quiet days';
    const parts = [ft.katie_email_at ? (k.name || 'Your contact') + ' emailed' : '', ft.katie_text_id ? 'texted' : ''].filter(Boolean).join(' and ');
    await pushHim(env, x, { title: 'Failsafe: everything is stopped', body: what + '. Texts answered as you are off' + (parts ? ', ' + parts : '') + '. Turn it back on in Gates HQ 2: All, then Failsafe.', priority: 'high', tags: 'rotating_light', click: link(v) });
    await mailOne(env, x, env.MAIL_TO, 'Your Failsafe stopped everything',
      'Your Failsafe stopped everything (' + what.toLowerCase() + ', ' + fmtET(at) + ').\n\n' +
      (done.length ? 'Done: ' + done.join('; ') + '.\n' : '') + (failed.length ? 'Not done yet (it tries again every 10 minutes): ' + failed.join('; ') + '.\n' : '') +
      '\nWhat only Claude can do: switch off your Claude scheduled tasks and cancel open Robinhood orders. If the Claude watch still runs, it does those on its next run.\n\n' +
      'To undo it: open Gates HQ 2, tap All, then Failsafe, and hold Turn back on.\n\nSent by your Failsafe.', '', '');
    await put(h, [['$.trip.chris_told_at', iso(now)]]);
    done.push('you were told');
  }
  const sets = [['$.trip.cloud_at', iso(now)], ['$.trip.cloud_note', failed.join('; ')]];
  if (!failed.length) sets.push(['$.trip.cloud_done_at', iso(now)]);
  await put(h, sets, " AND json_extract(v, '$.state') = 'tripped'");
  return 'STOP finished here: ' + (done.join('; ') || 'nothing left') + (failed.length ? '. Not yet: ' + failed.join('; ') : '');
}

async function allClear(env, h, v, now, x) {
  if (!(await put(h, [['$.allclear.claim', iso(now)]], " AND IFNULL(json_extract(v, '$.allclear.sent_at'), '') = '' AND IFNULL(json_extract(v, '$.allclear.claim'), '') < '" + iso(now - CLAIM_MS) + "'"))) return 'all clear: another run has it';
  const a = v.allclear || {}, k = v.katie || {}, did = [];
  if (a.email && EMAIL_RX.test(k.email || '')) {
    const r = await mailOne(env, x, k.email, "All clear from Chris's Failsafe", (k.name ? k.name + ',\n\n' : '') + 'All clear: Chris turned his systems back on. Nothing for you to do.\n\nSent automatically by Chris\'s Failsafe.', '', env.MAIL_TO || '');
    did.push('email ' + r);
  }
  if (a.text && ph10(k.phone)) {
    try { await h.DB.prepare("INSERT INTO hq_text_out (at, kind, handle, name, body, status, why) VALUES (?1, 'failsafe', ?2, ?3, ?4, 'approved', 'Failsafe: all clear')").bind(iso(now), ph10(k.phone), String(k.name || '').slice(0, 40), ALL_CLEAR_TEXT).run(); did.push('text queued'); }
    catch (e) { did.push('text failed'); }
  }
  await put(h, [['$.allclear.sent_at', iso(now)], ['$.allclear.did', did.join(', ') || 'nobody to tell']]);
  return 'all clear: ' + (did.join(', ') || 'nobody to tell');
}

async function drill(env, h, v, now, x) {
  const L = await letterOf(h), k = v.katie || {};
  const notes = [];
  if (!EMAIL_RX.test(k.email || '')) notes.push("no email address on file for your contact");
  if (!ph10(k.phone)) notes.push('no phone number on file for your contact');
  if (!L) notes.push('no letter saved (the short fallback letter would go)');
  const reason = 'Example: Chris pressed his Failsafe stop button on ' + fmtET(now) + ' Eastern.';
  const text = (L && L.final_text) || FALLBACK_TEXT;
  const intro = "This is a drill of your Failsafe's Cloudflare backup. Nothing was stopped. Below is exactly what " + (k.name || 'your contact') +
    " would get from the backup (it comes from Always Open's mail; a reply goes to your Gmail).";
  const r = await mailOne(env, x, env.MAIL_TO, '[DRILL] ' + ((L && L.subject) || FALLBACK_SUBJECT), intro + '\n\n' + reason + '\n\n' + text,
    '<p style="font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:15px;margin:0 0 12px;padding:10px 12px;background:#eef6ff;border-left:4px solid #2563eb">' + esc(intro) + '</p>' + letterHtml(reason, text), '');
  if (r !== 'sent') notes.unshift('the drill email did not send (' + r + ')');
  await put(h, [['$.cloud_drill', { at: iso(now), ok: r === 'sent' && !notes.length, sent: r === 'sent', note: notes.join('; ') }, true]]);
  return 'drill: email ' + r + (notes.length ? ' (' + notes.join('; ') + ')' : '');
}

// ---------- the check-in link: /hq/fs/<ci> ----------
function page(title, body, status) {
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex"><title>' + esc(title) + '</title><style>' +
    'body{margin:0;background:#0b0d10;color:#f2f4f6;font:17px/1.45 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif;padding:28px 18px}' +
    'main{max-width:520px;margin:0 auto;display:grid;gap:14px}h1{font-size:34px;margin:0;letter-spacing:.02em}p{margin:0}.dim{color:#8e98a4;font-size:15px}' +
    'button{width:100%;min-height:84px;border-radius:16px;border:3px solid #2fd27a;background:rgba(47,210,122,.1);color:#2fd27a;font:900 32px/1 -apple-system,Helvetica,Arial,sans-serif;letter-spacing:.06em;cursor:pointer}' +
    '.ok{color:#2fd27a}.warn{color:#ffb020}.stop{color:#ff3b30}</style></head><body><main>' + body + '</main></body></html>';
  return new Response(html, { status: status || 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" } });
}
// env: the whole worker env (the check-in reads Gates HQ's database through hqEnv). A GET never changes anything, so a
// mail scanner opening the link can't check him in; the button is a POST.
export async function handleCheckin(req, env, tok, now) {
  now = now || Date.now();
  const nf = () => page('Not found', '<h1>Not found</h1>', 404);
  if (!/^[A-Za-z0-9]{32}$/.test(tok || '')) return nf();
  const h = hqEnv(env);
  const v = await readFs(h).catch(() => null);
  if (!v || !v.ci || !sameText(tok, v.ci)) return nf();
  if (v.state === 'tripped') {
    return page('Failsafe stopped', '<h1 class="stop">STOPPED</h1><p>Your Failsafe stopped everything on ' + esc(fmtET(ms(v.trip && v.trip.at) || now)) + '.</p>' +
      '<p class="dim">To turn it back on: open Gates HQ 2, tap All, then Failsafe, and hold Turn back on.</p>');
  }
  if (req.method === 'POST') {
    const ch = await put(h, [['$.checkin_at', iso(now)], ['$.warn', {}, true]], " AND json_extract(v, '$.state') = 'armed'");
    try { await h.DB.prepare("UPDATE hqb_dfy SET status = 'done' WHERE kind = 'failsafe' AND status = 'new'").run(); } catch (e) { /* the card can wait */ }
    return page('Checked in', ch ? '<h1 class="ok">YOU\'RE CHECKED IN</h1><p>The 5-day clock restarted. Nothing else to do.</p>' : '<h1>Try again</h1><p>Your Failsafe didn\'t answer. Open Gates HQ 2 and tap anything: that counts too.</p>');
  }
  const ls = await lastSign(h, v, now), away = ms(v.away_until);
  const quiet = now - ls.t, warn = quiet >= (hoursOf(v) - 48) * H;
  const state = away > now ? '<p class="warn">Away mode until ' + esc(fmtET(away)) + '.</p>'
    : '<p class="' + (warn ? 'warn' : 'ok') + '">Last sign of you: ' + esc(agoWords(quiet)) + ', ' + esc(ls.why) + '.</p>' +
      '<p class="dim">If you go quiet, it stops everything in ' + esc(leftWords(ls.t + hoursOf(v) * H - now)) + '.</p>';
  return page('Failsafe', '<h1>FAILSAFE</h1>' + state + '<form method="post"><button type="submit">I\'M HERE</button></form>');
}

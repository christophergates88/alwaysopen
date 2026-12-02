// The call-back promise, enforced. When a caller wants the owner to call them, Max names a time. The owner gets a nudge
// before it, marks it done or asks for thirty more minutes, and if the window passes with nothing, Max calls the customer
// once to set a new time. The customer is never left hanging, even by the owner.
// Outbound calls follow rules the server enforces: only to someone who asked for a call back on this matter, never between
// 9 PM and 8 AM for them, one attempt plus one retry, the first sentence says it is an automated assistant and may be
// recorded, "stop" or 9 ends calls for good, and regulated lines get no outbound calls at all (the owner is pushed instead).
// Loaded late so the rules here can be tested without the worker's own imports.
const pushClient = async (...a) => { try { return await (await import('./app.js')).pushClient(...a); } catch (e) { return 0; } };
import { normTown } from './radar.js';
const logAct = async (...a) => { try { return await (await import('./biz.js')).logAct(...a); } catch (e) {} };

const SITE = 'https://alwaysopenoffice.com';
const TWILIO = 'https://api.twilio.com/2010-04-01/Accounts/';
const GRACE_MIN = 20;      // how long after the promised time before it counts as missed
const NUDGE_MIN = 10;      // owner nudge this long before the promised time
const CRON_MIN = 10;       // the worker cron runs every 10 minutes

const readyDBs = new WeakSet();
export async function ensureCallbacks(env) {
  if (readyDBs.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS callbacks (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL, call_sid TEXT DEFAULT '', phone TEXT NOT NULL, name TEXT DEFAULT '', reason TEXT DEFAULT '', due_at TEXT NOT NULL, status TEXT DEFAULT 'pending', created TEXT, nudged_at TEXT DEFAULT '', attempts INTEGER DEFAULT 0, last_result TEXT DEFAULT '', urgent INTEGER DEFAULT 0, note TEXT DEFAULT '')"),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS callbacks_due ON callbacks (status, due_at)'),
    env.DB.prepare('CREATE TABLE IF NOT EXISTS call_optout (client_id TEXT NOT NULL, phone10 TEXT NOT NULL, at TEXT, PRIMARY KEY (client_id, phone10))'),
  ]);
  readyDBs.add(env.DB);
}

export function ph10(s) { let d = String(s == null ? '' : s).replace(/\D/g, ''); if (d.length === 11 && d[0] === '1') d = d.slice(1); return d.length === 10 ? d : ''; }
const E164 = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

// ---------- time zones ----------
// Each line keeps its business's time zone (voice_lines.tz, set when the line is bought from the client's state or
// phone; Chris can correct it in D1). A connected Google Calendar's own zone wins; a line with none stored works it out
// from its town and number; Eastern only when nothing says otherwise.
const ET = 'America/New_York', CT = 'America/Chicago', MT = 'America/Denver', PT = 'America/Los_Angeles';
const ZONE_CODES = {
  [ET]: '203 475 860 959 302 202 771 239 305 321 324 352 386 407 561 645 656 689 727 728 754 772 786 813 863 904 941 954 229 404 470 478 678 706 762 770 912 943 ' +
    '260 317 463 574 765 502 606 859 207 227 240 301 410 443 667 339 351 413 508 617 774 781 857 978 231 248 269 313 517 586 616 679 734 810 947 989 603 ' +
    '201 551 609 640 732 848 856 862 908 973 212 315 329 332 347 363 516 518 585 607 624 631 646 680 716 718 838 845 914 917 929 934 252 336 472 704 743 828 910 919 980 984 ' +
    '216 220 234 283 326 330 380 419 436 440 513 567 614 740 937 215 223 267 272 412 445 484 570 582 610 717 724 814 835 878 401 803 821 839 843 854 864 423 865 802 ' +
    '276 434 540 571 686 703 757 804 826 948 304 681',
  [CT]: '205 251 256 334 483 659 938 327 479 501 870 217 224 309 312 331 447 464 618 630 708 730 773 779 815 847 861 872 219 319 515 563 641 712 316 620 785 913 ' +
    '225 318 337 457 504 985 218 320 507 612 651 763 924 952 228 601 662 769 235 314 417 557 573 636 660 816 975 402 531 701 405 539 572 580 918 615 629 731 901 931 ' +
    '210 214 254 281 325 346 361 409 430 432 469 512 682 713 726 737 806 817 830 832 903 936 940 945 956 972 979 262 274 353 414 534 608 715 920',
  [MT]: '303 719 720 970 983 748 406 505 575 385 435 801 307 915',
  'America/Phoenix': '480 520 602 623',
  [PT]: '209 213 279 310 323 341 350 369 408 415 424 442 510 530 559 562 619 626 628 650 657 661 669 707 714 747 760 805 818 820 831 840 858 909 916 925 949 951 ' +
    '702 725 775 458 503 541 971 206 253 360 425 509 564 357 738 837',
  'America/Anchorage': '907', 'Pacific/Honolulu': '808', 'America/Puerto_Rico': '787 939 340', 'Pacific/Guam': '671'
};
// Area codes that cross a time-zone line: the first zone is the usual one.
const SPLIT_CODES = { 850: [CT, ET], 448: [CT, ET], 812: [ET, CT], 930: [ET, CT], 270: [CT, ET], 364: [CT, ET], 906: [ET, CT], 308: [CT, MT], 605: [CT, MT], 208: ['America/Boise', PT], 986: ['America/Boise', PT], 928: ['America/Phoenix', MT] };
const AREA = {};
for (const z in ZONE_CODES) for (const c of ZONE_CODES[z].split(' ')) AREA[c] = [z];
for (const c in SPLIT_CODES) AREA[c] = SPLIT_CODES[c];
const STATE_TZ = {};
for (const [z, list] of [[ET, 'CT DE DC FL GA IN KY ME MD MA MI NH NJ NY NC OH PA RI SC VT VA WV'], [CT, 'AL AR IL IA KS LA MN MS MO NE ND OK SD TN TX WI'], [MT, 'CO MT NM UT WY'], [PT, 'CA NV OR WA'],
  ['America/Boise', 'ID'], ['America/Phoenix', 'AZ'], ['America/Anchorage', 'AK'], ['Pacific/Honolulu', 'HI'], ['America/Puerto_Rico', 'PR VI'], ['Pacific/Guam', 'GU']]) for (const s of list.split(' ')) STATE_TZ[s] = z;
// States split by a time-zone line: there, the area code of the business's phone says which side it is on.
const SPLIT_STATES = { FL: [ET, CT], IN: [ET, CT], KY: [ET, CT], MI: [ET, CT], TN: [CT, ET], TX: [CT, MT], KS: [CT, MT], NE: [CT, MT], ND: [CT, MT], SD: [CT, MT], ID: ['America/Boise', PT], OR: [PT, 'America/Boise'] };
// The zones a phone number's area code may be in (none when it is not a US number we know).
export function zonesOfNumber(p) { const d = ph10(p); return d ? (AREA[d.slice(0, 3)] || []) : []; }
// The state in a typed town, read the way people type it (Nov 24, 2026: "Honolulu Hawaii", "Phoenix AZ", "Phoenix, AZ 85001"
// all used to fall to Eastern). With a comma any two-letter state works; without one it must be a real code in capitals
// after a longer town name ("Orlando" and "Eatonton" end in letters but are no state; "Peru in" is not read as Indiana).
// A full state name or the old short forms ("Ariz.") come from radar.js's reader. Guam and the Virgin Islands are added here.
const EXTRA_NAMES = { guam: 'GU', 'u.s. virgin islands': 'VI', 'us virgin islands': 'VI', 'virgin islands': 'VI' };
export function stateOfTown(town) {
  let s = String(town || '').replace(/\s+/g, ' ').trim().replace(/[\s,]*\b\d{5}(-\d{4})?\s*$/, '').replace(/,?\s*(usa|u\.s\.a\.?|u\.s\.?|united states)$/i, '').replace(/[\s,.;]+$/, '').trim();
  if (!s) return '';
  let m = /,\s*([A-Za-z]{2})$/.exec(s);
  if (m) return STATE_TZ[m[1].toUpperCase()] ? m[1].toUpperCase() : '';
  m = /^.+\s([A-Z]{2})$/.exec(s);
  if (m) return STATE_TZ[m[1]] ? m[1] : '';
  const low = s.toLowerCase();
  for (const n in EXTRA_NAMES) if (low.endsWith(n) && low.length > n.length && /[\s,]/.test(low.charAt(low.length - n.length - 1))) return EXTRA_NAMES[n];
  const r = normTown(s), q = /, ([A-Z]{2})$/.exec(r);
  if (q && STATE_TZ[q[1]] && !/(^|[\s,])[A-Za-z]{2}\.?$/.test(s)) return q[1];
  return '';
}
// The zones a state is in (the zones of a split state, usual one first).
export function zonesOfState(st) { return SPLIT_STATES[st] || (STATE_TZ[st] ? [STATE_TZ[st]] : []); }
export function zoneOfState(town) { return STATE_TZ[stateOfTown(town)] || ''; }
// The business's zone from what we know at sign-up: its state (from the town), its own phone, the number we bought.
// guessed is true when no state could be found: the zone then came from a phone number or the Eastern default, and
// the operator may want to check it.
export function zoneGuess(o) {
  o = o || {};
  const st = stateOfTown(o.town), sz = STATE_TZ[st] || '';
  const byPhone = [o.phone, o.number].map(p => zonesOfNumber(p)[0]).filter(Boolean);
  if (sz) { const alt = SPLIT_STATES[st]; const hit = alt && byPhone.find(z => alt.indexOf(z) > -1); return { tz: hit || sz, guessed: false }; }
  return { tz: byPhone[0] || ET, guessed: true };
}
export function lineZone(o) { return zoneGuess(o).tz; }
const zoneSeen = {};
export function zoneOk(tz) {
  if (!tz || typeof tz !== 'string') return false;
  if (zoneSeen[tz] == null) { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); zoneSeen[tz] = true; } catch (e) { zoneSeen[tz] = false; } }
  return zoneSeen[tz];
}
// voice_lines.tz is added on first use (the live table predates it).
const tzReady = new WeakSet();
export async function ensureLineTz(env) {
  if (!env || !env.DB || tzReady.has(env.DB)) return;
  try { await env.DB.prepare("ALTER TABLE voice_lines ADD COLUMN tz TEXT DEFAULT ''").run(); } catch (e) { /* already there */ }
  tzReady.add(env.DB);
}

export async function tzFor(env, cid) {
  try { const g = await env.DB.prepare('SELECT tz FROM gcal_tokens WHERE client_id = ?1').bind(cid).first(); if (g && zoneOk(g.tz)) return g.tz; } catch (e) {}
  try {
    const l = await env.DB.prepare('SELECT * FROM voice_lines WHERE client_id = ?1 ORDER BY number LIMIT 1').bind(cid).first();
    if (l) return zoneOk(l.tz) ? l.tz : lineZone({ town: l.town, number: l.number });
  } catch (e) {}
  return ET;
}

// The owner switched Max off from the app (the same rule as withOwner in app.js: HQ's on_air, unless the owner paused it).
export function ownerOff(ownerSet) { try { return !!(JSON.parse(ownerSet || '{}') || {}).off; } catch (e) { return false; } }
export function lineLive(row) { return !!(row && +row.on_air && !ownerOff(row.owner_set)); }

// What a customer said to a yes-or-no question on an outbound call (check-ins, call-back times): 'yes', 'no', 'stop',
// 'unclear' (both, or neither), or '' (nothing at all). "No problems", "not a single issue" and "nothing wrong" are yeses.
// Any way of saying stop, in English or Spanish, anywhere in the answer: "no no no stop", "yes please stop", "remove my number".
// ("it won't stop leaking" and "stopped working" are answers about the work, not requests.)
const ANS_STOP = /\b(stop calling|stop (these|the) calls|stop (texting|contacting|bothering|harassing)|don'?t (call|contact|ring)|dont call|do not (call|contact)|never call|no more (calls|texts)|remove (me|my (number|name|info))|delete (me|my (number|name|info))|take me off|take my number off|get me off|unsubscribe|opt ?-?out|put me on (the |your )?(do not call|dnc)|(?<!won'?t |wont |doesn'?t |can'?t |cannot |not |never |didn'?t )\bstop\b(?! (leaking|working|dripping|running|holding|raining|flowing|the leak))|no me llam\w*|no llam\w*|no mas llamadas|quiten mi numero|saquen mi numero|dejen de llamar|dejenme en paz|\bpare\b|\bparen\b)\b|\bstop\b(?! (leaking|working|dripping|running|holding|raining|flowing|the leak))/;
const ANS_FINE = /\b(no|not any|not a single|not one|zero|never had any|haven'?t had any|hasn'?t had any|didn'?t have any|without any)\s+(real\s+|more\s+)?(problems?|issues?|complaints?|trouble|troubles|leaks?|drips?|worries)\b|\bnothing('?s| is| was| went)?\s+(wrong|broken|leaking)\b|\bnot (a |one )?(problem|issue)\b|\bnot bad\b|\bcan'?t complain\b|\b(couldn'?t|could not|never) (be |been )?better\b|\bno worries\b/g;
const ANS_BAD = /\b(not|isn'?t|wasn'?t|aren'?t|ain'?t|never|hasn'?t|haven'?t|hadn'?t)\s+(\w+\s+)?(working|worked|holding( up)?|held( up)?|right|good|great|fixed|fine|ok|okay)\b|\b(doesn'?t|didn'?t|won'?t|does not|did not|will not|can'?t|cannot)\s+(\w+\s+)?(work|hold|seem|stop)\b|\b(stopped|quit) working\b/g;
const ANS_UNSURE = /\b(not sure|unsure|don'?t know|do not know|dunno|maybe|say (that|it) again|repeat that|what was that|who is this)\b/;
const ANS_YES = /\b(yes|yeah|yep|yup|ya|yea|sure|ok|okay|fine|good|great|perfect|excellent|awesome|works|working|worked|held|holding|it did|it has|absolutely|definitely|correct|right|that works|sounds good|si|claro|bueno|vale|esta bien|por supuesto|perfecto|correcto|esta perfecto|funciona|funciono)\b/;
const ANS_NO = /\b(no|nope|nah|not|problems?|issues?|wrong|leaks?|leaking|leaked|drips?|dripping|broke|broken|bad|worse|terrible|awful|sooner|asap|soon as|problemas?|nada|nunca|mal|peor|no funciona)\b/;
export function readAnswer(digits, speech) {
  const d = String(digits == null ? '' : digits).trim();
  if (d === '9') return 'stop';
  if (d === '1') return 'yes';
  if (d === '2') return 'no';
  let t = String(speech == null ? '' : speech).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘]/g, '\'').replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return d ? 'unclear' : '';
  if (ANS_STOP.test(t)) return 'stop';
  t = t.replace(ANS_FINE, ' fine ').replace(ANS_BAD, ' broken ');
  const yes = ANS_YES.test(t), no = ANS_NO.test(t);
  if (ANS_UNSURE.test(t) || yes === no) return 'unclear';
  return yes ? 'yes' : 'no';
}

// Local clock pieces for a moment in a timezone.
export function local(tz, at) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz || 'America/New_York', hour: 'numeric', minute: 'numeric', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' });
  const o = {}; for (const x of f.formatToParts(new Date(at))) o[x.type] = x.value;
  return { hour: +o.hour % 24, minute: +o.minute, day: o.year + '-' + o.month + '-' + o.day, wd: o.weekday };
}
// The UTC instant for a local wall-clock time on a given local day (searches around the offset, DST-safe enough for a callback).
export function fromLocal(tz, day, hh, mm) {
  const guess = Date.parse(day + 'T' + String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0') + ':00Z');
  for (const off of [0, -4, -5, -6, -7, -8, -9, -10, 1, 2, 3]) {
    const t = guess - off * 3600e3, l = local(tz, t);
    if (l.day === day && l.hour === hh && l.minute === mm) return t;
  }
  return guess + 4 * 3600e3;
}
export function sayTime(hh, mm) {
  const h12 = ((hh + 11) % 12) + 1, ap = hh < 12 ? 'AM' : 'PM';
  return h12 + (mm ? ':' + String(mm).padStart(2, '0') : '') + ' ' + ap;
}
export function spokenTime(hh, mm) {
  const h12 = ((hh + 11) % 12) + 1, ap = hh < 12 ? 'in the morning' : (hh < 17 ? 'this afternoon' : 'this evening');
  return (mm === 0 ? h12 + ' o\'clock' : (mm === 30 ? h12 + ' thirty' : (mm === 15 ? h12 + ' fifteen' : h12 + ' forty-five'))) + ' ' + ap;
}

// Propose the next time the owner can call: after "busy until" if the owner set one today, else the next quarter hour at least
// 45 minutes out, inside 8 AM to 6 PM local; past that, 9:15 the next morning.
export function proposeSlot(tz, now, busyUntil, hours) {
  // `hours` (optional): the business's open hours by weekday, { Mon: [openMinute, closeMinute], ... }. Without it, 8 AM to 6 PM.
  const l = local(tz, now);
  const win = wd => hours ? (hours[wd] || null) : [8 * 60, 18 * 60];
  const first = w => hours ? w[0] + 15 : 9 * 60 + 15;
  let day = l.day, wd = l.wd, ahead = 0, mins = l.hour * 60 + l.minute + 45;
  if (busyUntil && busyUntil.day === day) { const bu = busyUntil.hh * 60 + busyUntil.mm + 15; if (bu > mins) mins = bu; }
  mins = Math.ceil(mins / 15) * 15;
  let w = win(wd);
  if (w && mins < w[0]) mins = first(w);
  while (!w || mins > w[1] - (hours ? 30 : 0)) {
    if (++ahead > 7) { ahead = 1; w = [8 * 60, 18 * 60]; mins = 9 * 60 + 15; day = new Date(Date.parse(l.day + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10); break; }
    day = new Date(Date.parse(day + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
    wd = WDAY[new Date(Date.parse(day + 'T12:00:00Z')).getUTCDay()];
    w = win(wd);
    if (w) mins = first(w);
  }
  const hh = Math.floor(mins / 60), mm = mins % 60;
  const when = ahead === 0 ? '' : (ahead === 1 ? ' tomorrow' : ' on ' + WDAY_LONG[WDAY.indexOf(wd)]);
  let spoken = spokenTime(hh, mm);
  if (ahead) spoken = spoken.replace('this afternoon', 'in the afternoon').replace('this evening', 'in the evening');
  return { day, hh, mm, at: fromLocal(tz, day, hh, mm), text: sayTime(hh, mm), spoken: spoken + when, tomorrow: ahead === 1, ahead };
}
const WDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function busyFromLine(line, tz) {
  try { const o = JSON.parse(line.owner_set || '{}'); const b = o.busyUntil; if (b && b.day === local(tz, Date.now()).day && /^\d{1,2}:\d{2}$/.test(b.v)) { const [hh, mm] = b.v.split(':').map(Number); return { day: b.day, hh, mm }; } } catch (e) {}
  return null;
}
export function callbacksOff(line) { try { return JSON.parse(line.owner_set || '{}').callbacksOff === true; } catch (e) { return false; } }
// Call-backs with a time on them come with Pro (the pricing page; app.js features()). A line with no client account
// (Always Open's own line, a test line) and a regulated office's line keep what they had: only a business on Starter
// or Growth goes without the promised time, and Max takes the message for a call back instead.
export async function promiseAllowed(env, line) {
  if (!line || !line.client_id) return true;
  try {
    const c = await env.DB.prepare('SELECT tier, feats, regulated FROM app_clients WHERE client_id = ?1').bind(line.client_id).first();
    if (!c || +c.regulated) return true;
    return !!(await import('./app.js')).features(c).callbacks;
  } catch (e) { return true; }
}

// What Max is told for this call: the time to offer and how to say the owner is busy.
export async function slotForLine(env, line) {
  if (!line || callbacksOff(line) || !(await promiseAllowed(env, line))) return null;
  const tz = await tzFor(env, line.client_id);
  const busy = busyFromLine(line, tz);
  // Inside the business's own hours (what the owner set for booking, or read from their hours).
  let hours = null;
  try { hours = (await import('./availability.js')).bookingOf(line).days; } catch (e) { hours = null; }
  const s = proposeSlot(tz, Date.now(), busy, hours);
  return Object.assign(s, { busyText: busy ? 'on a job until ' + sayTime(busy.hh, busy.mm) : 'out on a job right now' });
}

// Turn Max's note ("today 15:15" / "tomorrow 09:15" / "") into a due time; fall back to the proposed slot.
export function dueFromNote(tz, text, fallback) {
  const m = /^(today|tomorrow)\s+(\d{1,2}):(\d{2})$/i.exec(String(text || '').trim());
  if (!m) return fallback ? fallback.at : 0;
  const nowL = local(tz, Date.now());
  let day = nowL.day;
  if (/tomorrow/i.test(m[1])) day = new Date(Date.parse(day + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
  const hh = Math.min(23, +m[2]), mm = Math.min(59, +m[3]);
  if (hh < 7 || hh > 20) return fallback ? fallback.at : 0;
  return fromLocal(tz, day, hh, mm);
}

// From the end of a call: the caller asked to be called back.
export async function createCallback(env, line, call, note, slot) {
  if (!line || callbacksOff(line) || !note || note.callbackWanted !== true || !(await promiseAllowed(env, line))) return null;
  const phone = E164.test(note.callback || '') ? note.callback : (E164.test(call.caller || '') ? call.caller : '');
  if (!phone) return null;
  await ensureCallbacks(env);
  const tz = await tzFor(env, line.client_id);
  const due = dueFromNote(tz, note.callbackAt, slot) || (slot && slot.at) || (Date.now() + 3600e3);
  try { await (await import('./ledger.js')).sealRecord(env, { kind: 'consent_spoken', client_id: line.client_id, phone, body: { how: 'asked Max for a call back on this call', call: call.id || '', reason: String(note.reason || '').slice(0, 80), due: new Date(due).toISOString() } }); } catch (e) { /* recorded best effort */ }
  const r = await env.DB.prepare('INSERT INTO callbacks (client_id, call_sid, phone, name, reason, due_at, status, created, urgent) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)')
    .bind(line.client_id, call.id || '', phone, String(note.name || '').slice(0, 60), String(note.reason || '').slice(0, 80), new Date(due).toISOString(), 'pending', new Date().toISOString(), note.urgent ? 1 : 0).run();
  return r && r.meta ? r.meta.last_row_id : null;
}

function fmtPhone(p) { const d = ph10(p); return d ? '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6) : ''; }

// For the app: today's promises and anything overdue.
export async function callbackState(env, cid) {
  await ensureCallbacks(env);
  const tz = await tzFor(env, cid);
  const rows = ((await env.DB.prepare("SELECT * FROM callbacks WHERE client_id = ?1 AND status IN ('pending','missed','asap','noanswer') AND created > ?2 ORDER BY due_at LIMIT 12").bind(cid, new Date(Date.now() - 3 * 864e5).toISOString()).all()).results) || [];
  const out = rows.map(r => {
    const l = local(tz, Date.parse(r.due_at)), today = local(tz, Date.now()).day;
    return { id: r.id, name: r.name || '', phone: r.phone, phoneText: fmtPhone(r.phone), reason: r.reason || '', dueAt: r.due_at, dueText: (l.day === today ? '' : (l.wd + ' ')) + sayTime(l.hour, l.minute), status: r.status, urgent: !!+r.urgent, note: r.note || '' };
  });
  const doneToday = await env.DB.prepare("SELECT COUNT(*) AS n FROM callbacks WHERE client_id = ?1 AND status = 'done' AND created > ?2").bind(cid, new Date(Date.now() - 864e5).toISOString()).first().catch(() => null);
  return { list: out, doneToday: +(doneToday && doneToday.n) || 0 };
}

// App: POST /api/callbacks { action: 'done' | 'later' | 'busy', id?, until? }
export async function apiCallbacks(req, env, c, line) {
  await ensureCallbacks(env);
  let b = {}; try { b = await req.json(); } catch (e) {}
  const cid = c.client_id;
  if (b.action === 'busy') {
    // "On a job until 3:00": Max offers times after that for the rest of today.
    const v = String(b.until || '').trim();
    if (v && !/^\d{1,2}:\d{2}$/.test(v)) return { ok: false, error: 'Give a time like 15:00.' };
    const raw = await env.DB.prepare('SELECT number, owner_set FROM voice_lines WHERE client_id = ?1 LIMIT 1').bind(cid).first();
    if (!raw) return { ok: false, error: 'No phone line yet.' };
    let o = {}; try { o = JSON.parse(raw.owner_set || '{}'); } catch (e) {}
    if (v) o.busyUntil = { v, day: local(await tzFor(env, cid), Date.now()).day }; else delete o.busyUntil;
    await env.DB.prepare('UPDATE voice_lines SET owner_set = ?1 WHERE number = ?2').bind(JSON.stringify(o), raw.number).run();
    return { ok: true, message: v ? 'Max will offer call-backs after ' + v + '.' : 'Cleared.' };
  }
  const id = +b.id || 0;
  const row = id ? await env.DB.prepare('SELECT * FROM callbacks WHERE id = ?1 AND client_id = ?2').bind(id, cid).first() : null;
  if (!row) return { ok: false, error: 'Not found.' };
  if (b.action === 'done') {
    await env.DB.prepare("UPDATE callbacks SET status = 'done' WHERE id = ?1").bind(id).run();
    await logAct(env, c, 'Called ' + (row.name || fmtPhone(row.phone)) + ' back').catch(() => {});
    return { ok: true, message: 'Marked done.' };
  }
  if (b.action === 'later') {
    // already called back (Nov 10: a second tap reopened it and Max rang the customer about a matter that was done)
    if (row.status === 'done') return { ok: false, error: 'That one is already marked done.' };
    const due = Math.max(Date.now(), Date.parse(row.due_at)) + 30 * 60e3;
    await env.DB.prepare("UPDATE callbacks SET due_at = ?1, status = 'pending', nudged_at = '' WHERE id = ?2").bind(new Date(due).toISOString(), id).run();
    const tz = await tzFor(env, cid), l = local(tz, due);
    const told = line && !+line.regulated ? await placeCall(env, line, Object.assign({}, row, { due_at: new Date(due).toISOString() }), 'later', { newText: spokenTime(l.hour, roundQ(l.minute)) }) : { ok: false, why: 'regulated' };
    return { ok: true, message: told.ok ? 'Moved to ' + sayTime(l.hour, l.minute) + '. Max is letting them know.' : 'Moved to ' + sayTime(l.hour, l.minute) + '. Let them know if you can.' };
  }
  return { ok: false, error: 'Bad request' };
}
function roundQ(m) { return Math.round(m / 15) * 15 % 60; }

// ---------- outbound calls ----------
async function callOptedOut(env, cid, phone) {
  const p10 = ph10(phone);
  const a = await env.DB.prepare('SELECT 1 AS x FROM call_optout WHERE client_id = ?1 AND phone10 = ?2').bind(cid, p10).first().catch(() => null);
  if (a) return true;
  const b = await env.DB.prepare('SELECT 1 AS x FROM biz_customers WHERE client_id = ?1 AND phone10 = ?2 AND optout = 1').bind(cid, p10).first().catch(() => null);
  if (b) return true;
  // Nov 24, 2026: a STOP text stops Max's calls too (it used to leave the confirm call going). A START text later never
  // clears this: stopBoth wrote the call list as well.
  const c = await env.DB.prepare('SELECT 1 AS x FROM sms_optout WHERE client_id = ?1 AND phone10 = ?2').bind(cid, p10).first().catch(() => null);
  return !!c;
}
// Nov 24, 2026: a stop in one channel is a stop in both. A STOP text left Max's calls going, and "stop" said on a call left
// the reminder texts going (customers added by booking have no biz_customers row to carry it). Either stop writes both
// lists and closes the consent on that number's open follow-ups, so nothing already queued goes out. A START text
// re-opens texts only (sms.js); nothing a customer texts clears the call list.
export async function stopBoth(env, cid, phone, at) {
  const p10 = ph10(phone), t = at || new Date().toISOString();
  if (!cid || !p10) return;
  // sealed record (ledger.js): the stop, kept for good
  try { await (await import('./ledger.js')).sealRecord(env, { kind: 'optout', client_id: cid, phone: p10, body: { lists: ['calls', 'texts'], at: t } }); } catch (e) { /* the lists below still hold */ }
  for (const tb of ['call_optout', 'sms_optout']) {
    try { await env.DB.prepare('CREATE TABLE IF NOT EXISTS ' + tb + ' (client_id TEXT NOT NULL, phone10 TEXT NOT NULL, at TEXT, PRIMARY KEY (client_id, phone10))').bind().run(); } catch (e) { /* already there */ }
    try { await env.DB.prepare('INSERT OR REPLACE INTO ' + tb + ' (client_id, phone10, at) VALUES (?1,?2,?3)').bind(cid, p10, t).run(); } catch (e) { /* the other list still holds */ }
  }
  try { await env.DB.prepare("UPDATE app_followups SET consent = 0 WHERE client_id = ?1 AND status = 'open' AND consent = 1 AND substr(replace(replace(replace(replace(replace(replace(COALESCE(phone, ''), '(', ''), ')', ''), '-', ''), ' ', ''), '+', ''), '.', ''), -10) = ?2").bind(cid, p10).run(); } catch (e) { /* the lists above still stop it */ }
}
// The number a customer can call the business back on, for Max to say: the business's own phone from its map card, else
// the line Max calls from. '' when neither is a real number.
export async function reachPhone(env, cid) {
  const m = await env.DB.prepare('SELECT phone FROM map_listing WHERE client_id = ?1').bind(cid).first().catch(() => null);
  if (m && /^[2-9]\d{2}[2-9]\d{6}$/.test(ph10(m.phone))) return ph10(m.phone);
  const l = await env.DB.prepare('SELECT number FROM voice_lines WHERE client_id = ?1 ORDER BY number LIMIT 1').bind(cid).first().catch(() => null);
  return l ? ph10(l.number) : '';
}
// No outbound call between 9 PM and 8 AM: in the business's zone, and in the customer's own (by their area code) when that
// is a different one. Area codes that cross a zone line are checked on both sides.
export function callHoursOk(tz, at, phone) {
  const t = at || Date.now(), ok = z => { const h = local(z, t).hour; return h >= 8 && h < 21; };
  if (!ok(tz)) return false;
  for (const z of zonesOfNumber(phone)) if (z !== tz && !ok(z)) return false;
  return true;
}

// placeCall(env, line, row, kind, extra): the rules live here, not in the callers.
export async function placeCall(env, line, row, kind, extra) {
  if (!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.VOICE_KEY)) return { ok: false, why: 'not set up' };
  if (!line || +line.regulated) return { ok: false, why: 'regulated' };
  if (!E164.test(row.phone || '') || !E164.test(line.number || '')) return { ok: false, why: 'bad number' };
  if (await callOptedOut(env, line.client_id, row.phone)) return { ok: false, why: 'opted out' };
  const tz = await tzFor(env, line.client_id);
  if (!callHoursOk(tz, Date.now(), row.phone)) return { ok: false, why: 'after hours' };
  if ((+row.attempts || 0) >= 2) return { ok: false, why: 'tried twice' };
  const q = new URLSearchParams({ id: String(row.id), k: kind, n: extra && extra.newText ? extra.newText : '' });
  // they asked for this call back on this matter: their express consent (TCPA), the one kind of consent a call-back needs
  const d = await dialOut(env, line, row.phone, '/voice/out/' + env.VOICE_KEY + '?' + q.toString(), '/voice/outstatus/' + env.VOICE_KEY + '?id=' + row.id, null, { kind: 'callback', client_id: line.client_id, consent: 1 });
  if (!d.ok && d.later) return d;   // not yet (another call going, or their hours): no try is spent
  await env.DB.prepare("UPDATE callbacks SET attempts = attempts + 1, last_result = ?1 WHERE id = ?2").bind(d.ok ? 'calling' : 'failed: ' + String(d.why || '').slice(0, 80), row.id).run().catch(() => {});
  if (!d.ok) return d;
  const j = { sid: d.sid };
  try { await logAct(env, { client_id: line.client_id, staff: 'Max' }, 'Max called ' + (row.name || fmtPhone(row.phone)) + (kind === 'later' ? ' about the new time' : ' to set a new time')); } catch (e) {}
  return { ok: true, sid: j.sid };
}

// The one door for an outbound call. Callers check their own rules first (asked for it, attempts, regulated); then the
// proven calling rules (src/callrules.js mayDial, proofs/prove.mjs) decide here, for every call, with no way around them:
// the callee's local hours and their state's, every opt-out list, consent for an artificial voice to a cell phone, the
// daily and per-number caps, one call at a time, and the notice first. gate: { kind, client_id, consent, lineType,
// onNationalDnc, dncFresh, stateSkipped, optList }. A call with no gate is never placed.
// extra: more Twilio call settings for one kind of call (Outreach tunes the person-or-machine check; null removes one).
export async function dialOut(env, line, to, path, statusPath, extra, gate) {
  if (!gate || !gate.kind) return { ok: false, why: 'no calling rules for this call' };
  const d = await dialGate(env, Object.assign({ to, from: line.number }, gate), gate.now);
  if (!d.ok) { if (globalThis.process && process.env.DIAL_DEBUG) console.error('DIAL HELD', gate.kind, to, d.why); return { ok: false, why: 'held by the calling rules: ' + d.why.join('; '), rules: d.why, later: d.later }; }
  const base = { To: to, From: line.number, Url: SITE + path, Method: 'POST', StatusCallback: SITE + statusPath, StatusCallbackMethod: 'POST', Timeout: '25', MachineDetection: 'Enable' };
  const all = Object.assign(base, extra || {});
  for (const k of Object.keys(all)) if (all[k] == null) delete all[k];
  const form = new URLSearchParams(all);
  let r, j = {};
  try {
    r = await fetch(TWILIO + env.TWILIO_ACCOUNT_SID + '/Calls.json', { method: 'POST', headers: { Authorization: 'Basic ' + btoa(env.TWILIO_ACCOUNT_SID + ':' + env.TWILIO_AUTH_TOKEN), 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() });
    j = await r.json().catch(() => ({}));
  } catch (e) { return { ok: false, why: 'Twilio unreachable' }; }
  if (!r.ok || !j.sid) return { ok: false, why: String(j.message || ('Twilio answered ' + r.status)).slice(0, 120) };
  await logDial(env, gate, line.number, to, j.sid, gate.now);
  return { ok: true, sid: j.sid };
}
export { callOptedOut, fmtPhone, xml, xa };

// ---------- the facts the calling rules need ----------
// dial_log: every call placed (kept like the call records), for the daily and per-number counts and "one at a time".
const dialReady = new WeakSet();
export async function ensureDialLog(env) {
  if (dialReady.has(env.DB)) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS dial_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, kind TEXT NOT NULL, client_id TEXT DEFAULT '', from_num TEXT DEFAULT '', to10 TEXT NOT NULL, sid TEXT DEFAULT '', done INTEGER DEFAULT 0)"),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS dial_log_to ON dial_log (to10, at)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS dial_log_from ON dial_log (from_num, done, at)'),
    env.DB.prepare('CREATE INDEX IF NOT EXISTS dial_log_sid ON dial_log (sid)')
  ]);
  dialReady.add(env.DB);
}
async function logDial(env, gate, from, to, sid, now) {
  try {
    await ensureDialLog(env);
    await env.DB.prepare('INSERT INTO dial_log (at, kind, client_id, from_num, to10, sid) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(new Date(now || Date.now()).toISOString(), gate.kind, gate.client_id || '', String(from || ''), ph10(to), sid || '').run();
    const { sealRecord } = await import('./ledger.js');
    await sealRecord(env, { at: now, kind: 'call_placed', client_id: gate.client_id || '', phone: to, body: { call_kind: gate.kind, from: String(from || ''), sid, consent: +gate.consent || 0, line_type: gate.lineType == null ? 0 : +gate.lineType } });
  } catch (e) { /* the call is placed; the count catches up from Twilio's own log */ }
}
// Twilio's status callback for any outbound call: a finished call frees its line for the next one.
export async function dialDone(env, sid, status) {
  if (!sid || !/^(completed|busy|no-answer|failed|canceled)$/.test(String(status || ''))) return;
  try { await ensureDialLog(env); await env.DB.prepare('UPDATE dial_log SET done = 1 WHERE sid = ?1').bind(String(sid)).run(); } catch (e) { /* the 15-minute window frees it anyway */ }
}
async function anyOptOut(env, lists, phone) {
  const p10 = ph10(phone);
  if (!p10) return true;
  for (const cid of lists) if (await callOptedOut(env, cid, phone)) return true;
  return false;
}
// The decision for one call, with every fact it was made on (for the record). Never throws: no facts, no call.
export async function dialGate(env, g, now) {
  try {
    const { factsFor, decide } = await import('./callrules.js');
    const { holiday } = await import('./outreach.js');
    await ensureDialLog(env);
    const at = now || Date.now(), dayAgo = new Date(at - 864e5).toISOString(), to10 = ph10(g.to);
    // the caps live in the private rules (walls.js loads them with the walls): none loaded, no call this tick
    const { wallsFor } = await import('./walls.js');
    const W = await wallsFor(env.DB, g.kind === 'hq' ? 'hq_kv' : 'lab_kv');
    const caps = g.caps || (W.limits && W.limits.calls && W.limits.calls[g.kind]) || null;
    if (!caps) return { ok: false, why: ['the call limits are not loaded'], later: true };
    const optedOut = await anyOptOut(env, [...new Set([g.client_id, 'always-open', g.optList].filter(Boolean))], g.to);
    const placedToday = ((await env.DB.prepare('SELECT COUNT(*) AS n FROM dial_log WHERE kind = ?1 AND client_id = ?2 AND at > ?3').bind(g.kind, g.client_id || '', dayAgo).first()) || {}).n || 0;
    const toNumber24h = ((await env.DB.prepare('SELECT COUNT(*) AS n FROM dial_log WHERE to10 = ?1 AND at > ?2').bind(to10, dayAgo).first()) || {}).n || 0;
    // one call at a time from a line: calls to customers wait for each other; an owner's own urgent ring waits only for
    // another ring to the owner, never for a customer call (the rule holds for each of the two, proofs/prove.mjs)
    const selfKinds = "('owner', 'interview')", self = g.kind === 'owner' || g.kind === 'interview';
    const liveNow = ((await env.DB.prepare('SELECT COUNT(*) AS n FROM dial_log WHERE from_num = ?1 AND done = 0 AND at > ?2 AND kind ' + (self ? 'IN ' : 'NOT IN ') + selfKinds).bind(String(g.from || ''), new Date(at - 15 * 60e3).toISOString()).first()) || {}).n || 0;
    const facts = factsFor({ kind: g.kind, to: g.to, at, consent: g.consent, lineType: g.lineType, optedOut, placedToday, toNumber24h, liveNow,
      onNationalDnc: g.onNationalDnc, dncFresh: g.dncFresh, stateSkipped: g.stateSkipped, caps, isHoliday: holiday, zones: zonesOfNumber,
      local: (tz, t) => { const l = local(tz, t); return { hour: l.hour, minute: l.minute, wd: l.wd, ymd: l.day }; } });
    const d = decide(facts);
    // hours and "another call is going" pass on their own: the caller tries again on a later tick
    d.later = !d.ok && d.why.every(w => /calling hours|still going|time zone/.test(w));
    return Object.assign(d, { facts });
  } catch (e) { return { ok: false, why: ['the calling rules could not run (' + String((e && e.message) || e).slice(0, 80) + ')'], later: true }; }
}

const xa = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const xml = s => new Response('<?xml version="1.0" encoding="UTF-8"?><Response>' + s + '</Response>', { headers: { 'content-type': 'text/xml' } });

// Twilio asks what to say: /voice/out/<key>?id=&k=reset|later&n=<spoken new time>
export async function outboundTwiml(env, url, form) {
  const id = +url.searchParams.get('id') || 0, kind = url.searchParams.get('k') || 'reset', newText = String(url.searchParams.get('n') || '').slice(0, 60);
  const row = id ? await env.DB.prepare('SELECT c.*, l.business, l.regulated FROM callbacks c LEFT JOIN voice_lines l ON l.client_id = c.client_id WHERE c.id = ?1').bind(id).first() : null;
  if (!row || +row.regulated) return xml('<Hangup/>');
  // Nov 24, 2026: every call to a customer says, once, a number to reach the business on (person or answering machine),
  // read digit by digit the way Outreach reads its call-back number; and the owner is "the owner" or "they", never "he".
  const rp = await reachPhone(env, row.client_id), { speakPhone } = await import('./outreach.js');
  const reach = rp ? 'You can reach ' + xa(row.business || 'the business') + ' at ' + speakPhone(rp) + '. ' : '';
  if (String(form.get('AnsweredBy') || '').startsWith('machine')) {
    await env.DB.prepare("UPDATE callbacks SET last_result = 'voicemail' WHERE id = ?1").bind(id).run().catch(() => {});
    return xml('<Say>Hello, this is Max, the automated assistant for ' + xa(row.business) + '. The owner got held up and could not call when they said. They will try you again as soon as they are free. Sorry about that. ' + reach + 'Goodbye.</Say><Hangup/>');
  }
  const first = (row.name ? 'Hi ' + xa(row.name.split(' ')[0]) + '. ' : 'Hi. ') + 'This is Max, the automated assistant for ' + xa(row.business) + '. This call may be recorded. ' + reach;
  const act = SITE + '/voice/outg/' + env.VOICE_KEY + '?id=' + id + '&k=' + kind;
  if (kind === 'later') {
    return xml('<Gather input="dtmf speech" numDigits="1" timeout="5" action="' + xa(act) + '" method="POST"><Say>' + first + 'The owner needs about thirty more minutes, so they will call you at ' + xa(newText || 'the new time') + '. If that does not work, press 2. If you would rather not get calls like this, press 9. Otherwise, that is all. Thank you.</Say></Gather><Say>Thank you. Goodbye.</Say><Hangup/>');
  }
  return xml('<Gather input="dtmf speech" numDigits="1" timeout="6" action="' + xa(act) + '" method="POST"><Say>' + first + 'The owner got held up and could not call when they said. Can they call you at ' + xa(newText || 'the next time they are free') + '? Press 1 or say yes if that works. Press 2 if you would rather they call as soon as they are free. Press 9 if you do not want any more calls like this.</Say></Gather><Say>Sorry, I did not catch that. They will call you as soon as they can. Goodbye.</Say><Hangup/>');
}

// The customer answered: /voice/outg/<key>?id=&k=
export async function outboundGather(env, url, form) {
  const id = +url.searchParams.get('id') || 0, kind = url.searchParams.get('k') || 'reset';
  const row = id ? await env.DB.prepare('SELECT * FROM callbacks WHERE id = ?1').bind(id).first() : null;
  if (!row) return xml('<Hangup/>');
  // "Sure, no problem" is a yes; an answer with both a yes and a no in it is asked once more, never taken as a no.
  const ans = readAnswer(form.get('Digits'), form.get('SpeechResult'));
  const yes = ans === 'yes', no = ans === 'no', stop = ans === 'stop';
  const who = row.name || fmtPhone(row.phone);
  if (stop) {
    await env.DB.prepare('INSERT OR REPLACE INTO call_optout (client_id, phone10, at) VALUES (?1,?2,?3)').bind(row.client_id, ph10(row.phone), new Date().toISOString()).run();
    await stopBoth(env, row.client_id, row.phone);   // no more texts either (Nov 24, 2026)
    await env.DB.prepare("UPDATE callbacks SET status = 'optout', last_result = 'asked not to be called' WHERE id = ?1").bind(id).run();
    await pushClient(env, row.client_id, { aps: { alert: { title: who + ' asked not to be called', body: 'Max will not call them again. Call them yourself if you still need to.' }, sound: 'default', 'thread-id': 'callbacks' }, screen: 'home' }).catch(() => {});
    return xml('<Say>Understood. No more calls like this. Goodbye.</Say><Hangup/>');
  }
  if (no) {
    await env.DB.prepare("UPDATE callbacks SET status = 'asap', last_result = 'wants a call as soon as possible' WHERE id = ?1").bind(id).run();
    await pushClient(env, row.client_id, { aps: { alert: { title: who + ' wants a call as soon as you are free', body: (row.reason || 'They are waiting on you') + '. Tap to see the number.' }, sound: 'default', 'thread-id': 'callbacks' }, screen: 'home' }).catch(() => {});
    return xml('<Say>Got it. The owner will call you as soon as they are free. Thank you. Goodbye.</Say><Hangup/>');
  }
  if (kind === 'later') return xml('<Say>Thank you. Goodbye.</Say><Hangup/>');
  if (yes) {
    await env.DB.prepare("UPDATE callbacks SET status = 'pending', nudged_at = '', last_result = 'agreed to the new time' WHERE id = ?1").bind(id).run();
    const tz = await tzFor(env, row.client_id), l = local(tz, Date.parse(row.due_at));
    await pushClient(env, row.client_id, { aps: { alert: { title: who + ' said ' + sayTime(l.hour, l.minute) + ' works', body: 'Max set it up. You will get a nudge before.' }, sound: 'default', 'thread-id': 'callbacks' }, screen: 'home' }).catch(() => {});
    return xml('<Say>Good. The owner will call you then. Thank you. Goodbye.</Say><Hangup/>');
  }
  if (ans === 'unclear' && url.searchParams.get('a') !== '1') {
    const act = SITE + '/voice/outg/' + env.VOICE_KEY + '?id=' + id + '&k=' + kind + '&a=1';
    return xml('<Gather input="dtmf speech" numDigits="1" timeout="6" action="' + xa(act) + '" method="POST"><Say>Sorry, just so I have it right: press 1 if that time works, or press 2 if you would rather they call as soon as they are free.</Say></Gather><Say>Sorry, I did not catch that. The owner will call you as soon as they can. Goodbye.</Say><Hangup/>');
  }
  return xml('<Say>Sorry, I did not catch that. The owner will call you as soon as they can. Goodbye.</Say><Hangup/>');
}

export async function outboundStatus(env, url, form) {
  const id = +url.searchParams.get('id') || 0, st = String(form.get('CallStatus') || '');
  if (id && /^(no-answer|busy|failed|canceled)$/.test(st)) {
    await env.DB.prepare("UPDATE callbacks SET last_result = ?1, status = CASE WHEN status = 'missed' THEN 'noanswer' ELSE status END WHERE id = ?2").bind(st, id).run().catch(() => {});
    const row = await env.DB.prepare('SELECT * FROM callbacks WHERE id = ?1').bind(id).first();
    if (row && row.status === 'noanswer') await pushClient(env, row.client_id, { aps: { alert: { title: 'Call ' + (row.name || fmtPhone(row.phone)) + ' back', body: 'Max tried to reach them and could not. ' + (row.reason || '') }, sound: 'default', 'thread-id': 'callbacks' }, screen: 'home' }).catch(() => {});
  }
  return new Response('ok');
}

// Every 10 minutes: nudge the owner before a promise, and when one is missed, have Max set a new time.
export async function callbackCron(env) {
  await ensureCallbacks(env);
  const now = Date.now();
  const soon = ((await env.DB.prepare("SELECT * FROM callbacks WHERE status = 'pending' AND nudged_at = '' AND due_at <= ?1 ORDER BY due_at LIMIT 50").bind(new Date(now + NUDGE_MIN * 60e3).toISOString()).all()).results) || [];
  for (const r of soon) {
    const tz = await tzFor(env, r.client_id), l = local(tz, Date.parse(r.due_at));
    await pushClient(env, r.client_id, { aps: { alert: { title: (r.name || fmtPhone(r.phone)) + ' at ' + sayTime(l.hour, l.minute), body: (r.reason ? r.reason + '. ' : '') + 'You said you would call. Tap when it is done.' }, sound: 'default', 'thread-id': 'callbacks' }, screen: 'home' }).catch(() => {});
    await env.DB.prepare("UPDATE callbacks SET nudged_at = ?1 WHERE id = ?2").bind(new Date().toISOString(), r.id).run();
  }
  const late = ((await env.DB.prepare("SELECT c.*, l.number, l.business, l.regulated, l.owner_set, l.facts FROM callbacks c LEFT JOIN voice_lines l ON l.client_id = c.client_id WHERE c.status = 'pending' AND c.due_at < ?1 ORDER BY c.due_at LIMIT 30").bind(new Date(now - GRACE_MIN * 60e3).toISOString()).all()).results) || [];
  let called = 0;
  for (const r of late) {
    // claimed first, like every other job that calls a customer: two ticks at once never dial twice (Nov 10)
    const cl = await env.DB.prepare("UPDATE callbacks SET status = 'missed' WHERE id = ?1 AND status = 'pending'").bind(r.id).run();
    if (!(cl && cl.meta && cl.meta.changes)) continue;
    // a business that is no longer a client: Max does not phone its customers (Nov 10)
    const act = await env.DB.prepare('SELECT active, tier FROM app_clients WHERE client_id = ?1').bind(r.client_id).first().catch(() => null);
    if (act && !+act.active) continue;
    // Max phoning the customer for a new time is sold with Pro; on other plans the owner was nudged and it stays theirs
    if (act && act.tier && act.tier !== 'Pro') continue;
    const tz = await tzFor(env, r.client_id);
    // inside the business's own days and hours (Nov 10: a Friday evening reset offered Saturday to a Mon-Fri business)
    let hours = null; try { hours = (await import('./availability.js')).bookingOf(r).days; } catch (e) { hours = null; }
    const slot = proposeSlot(tz, now, busyFromLine(r, tz), hours);
    const line = r.number ? { client_id: r.client_id, number: r.number, business: r.business, regulated: r.regulated, owner_set: r.owner_set } : null;
    // Reset only once from the cron; a second attempt comes from Twilio's own retry rules (no-answer leaves it for the owner).
    const res = line && +r.attempts === 0 ? await placeCall(env, line, Object.assign({}, r, { due_at: new Date(slot.at).toISOString() }), 'reset', { newText: slot.spoken }) : { ok: false, why: line ? 'tried' : 'no line' };
    if (res.ok) { called++; await env.DB.prepare('UPDATE callbacks SET due_at = ?1 WHERE id = ?2').bind(new Date(slot.at).toISOString(), r.id).run(); }
    await pushClient(env, r.client_id, { aps: { alert: { title: 'You missed ' + (r.name || fmtPhone(r.phone)), body: res.ok ? 'Max is calling them now to offer ' + slot.text + '.' : 'Call them back when you can. ' + (r.reason || '') }, sound: 'default', 'thread-id': 'callbacks' }, screen: 'home' }).catch(() => {});
  }
  return { nudged: soon.length, missed: late.length, called };
}

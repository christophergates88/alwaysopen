// The link between this worker and Gates HQ's own brain (a separate, private worker: gates-hq-brain).
// 1. The brain checks the Mac's key against a hash kept here (hq_kv 'mac-key-sha'), so the key itself is never copied.
// 2. Each watches the other. Christopher gets one push when Gates HQ stops (never between 10 PM and 7 AM; a stop at night
//    is said at 7), and one when it's back. Nothing is said before the brain has answered once.
//
// Dec 29, 2026: the check used to fetch the brain's workers.dev address. Cloudflare refuses that between two Workers of
// one account (error 1042, a 404), so a healthy Gates HQ read as stopped for two weeks. It pushed "stopped" by mistake,
// and after that a real stop would have said nothing, because "stopped" had already been said. Now:
//   - it asks through a service binding (BRAIN in wrangler.toml). A test fails if a workers.dev address here has none.
//   - it needs two signs before it says "stopped": /health fails AND the brain's own 5-minute mark (hq_kv 'brain-tick')
//     is old. So a broken check can't pass for a stop, and can't hide a real one either.
//   - /health failing while the mark stays fresh is a different push, said once, after 40 minutes.
export const BRAIN_URL = 'https://gates-hq-brain.christophergates-cg.workers.dev';
const STALE_MIN = 15;          // three missed 5-minute passes
const STOP_FAILS = 2, UNREACHED_FAILS = 4;   // checks in a row, 10 minutes apart. By the 4th, a real stop's mark is old, so one stop is never two pushes
const ANSWER_MS = 10000;
const hourET = (ms) => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hour12: false }).format(new Date(ms))) % 24;

export async function brainLink(env, now, ping, fetcher = fetch, answerMs = ANSWER_MS) {
  await env.DB.prepare('CREATE TABLE IF NOT EXISTS hq_kv (k TEXT PRIMARY KEY, at TEXT, v TEXT)').run();
  const nowIso = new Date(now).toISOString();
  if (env.LEADS_KEY) {
    const old = await env.DB.prepare("SELECT at FROM hq_kv WHERE k = 'mac-key-sha'").first();
    if (!old || now - Date.parse(old.at || 0) > 864e5) {
      const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.LEADS_KEY)))].map(b => b.toString(16).padStart(2, '0')).join('');
      await env.DB.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('mac-key-sha', ?1, ?2)").bind(nowIso, h).run();
    }
  }
  const row = await env.DB.prepare("SELECT v FROM hq_kv WHERE k = 'brain-watch'").first();
  let st = {}; try { st = JSON.parse(row?.v || '{}'); } catch (e) { st = {}; }
  const { ok, why } = await askBrain(env, fetcher, answerMs);
  const tick = await env.DB.prepare("SELECT at FROM hq_kv WHERE k = 'brain-tick'").first();
  const tickMs = Date.parse(tick?.at || ''), working = now - tickMs <= STALE_MIN * 60e3;   // no mark at all: not working
  const awake = hourET(now) >= 7 && hourET(now) < 22;
  let said = '';
  if (ok) {
    if (st.alerted === 'stopped') { await ping('Gates HQ is back', 'It is running again, and your screens are current.'); said = 'back'; }
    else if (st.alerted) { await ping('Gates HQ answers its check again', 'Its own work kept running the whole time. Nothing for you to do.'); said = 'answers again'; }
    st = { seenOk: true, fails: 0, alerted: false, okAt: nowIso };
  } else if (st.seenOk) {
    st.fails = (st.fails || 0) + 1; st.why = why;
    if (!working && st.fails >= STOP_FAILS && st.alerted !== 'stopped' && awake) {
      await ping('Gates HQ has stopped', `${isFinite(tickMs) ? 'It last worked ' + when(tickMs, now) + '. ' : ''}Your screens may be out of date until it's back. You'll get one more push then.`);
      st.alerted = 'stopped'; said = 'stopped';
    } else if (working && st.fails >= UNREACHED_FAILS && !st.alerted && awake) {
      await ping('Gates HQ is not answering its check', `Its own work is still running, but Always Open can't reach it (${why}). Open Gates HQ: if it loads, only this check needs a fix.`);
      st.alerted = 'unreached'; said = 'not answering';
    }
  }
  await env.DB.prepare("INSERT OR REPLACE INTO hq_kv (k, at, v) VALUES ('brain-watch', ?1, ?2)").bind(nowIso, JSON.stringify(st)).run();
  return said || (ok ? 'ok' : st.seenOk ? 'failing' : 'not deployed yet');
}
// Is it healthy? { ok, why }: why is a few plain words for the push and the brain-watch row.
async function askBrain(env, fetcher, ms) {
  const via = env.BRAIN && typeof env.BRAIN.fetch === 'function' ? (u, i) => env.BRAIN.fetch(u, i) : fetcher;
  let timer;
  const late = new Promise(r => { timer = setTimeout(() => r({ ok: false, why: 'no answer in ' + ms / 1000 + ' seconds' }), ms); });
  const ask = (async () => {
    try {
      const r = await via(BRAIN_URL + '/health', { signal: AbortSignal.timeout(ms) });
      const j = await r.json().catch(() => null);
      if (r.status === 200 && j && j.ok === true) return { ok: true, why: '' };
      return { ok: false, why: j && Number.isFinite(j.last_pass_min_ago) ? 'its last pass was ' + j.last_pass_min_ago + ' minutes ago' : 'it answered ' + r.status };
    } catch (e) { return { ok: false, why: /abort|timeout/i.test(String(e && (e.name || e.message))) ? 'no answer in ' + ms / 1000 + ' seconds' : 'it could not be reached' }; }
  })();
  try { return await Promise.race([ask, late]); } finally { clearTimeout(timer); }
}
// "at 3:10 PM", or "on Dec 18 at 3:10 PM" when that wasn't today
function when(ms, now) {
  const et = (t, o) => new Date(t).toLocaleString('en-US', Object.assign({ timeZone: 'America/New_York' }, o));
  const day = t => et(t, { month: 'short', day: 'numeric' }), clock = et(ms, { hour: 'numeric', minute: '2-digit' });
  return (day(ms) === day(now) ? '' : 'on ' + day(ms) + ' ') + 'at ' + clock;
}

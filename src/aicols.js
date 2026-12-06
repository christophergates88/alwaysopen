// The three columns that keep a call's cached input apart (Dec 6, 2026): ai_cache_read and ai_cache_write (tokens, part
// of ai_in) and ai_exact (1 when every Claude request of the call was counted by the room). Added once per database.
const seen = new WeakSet();
export async function callCostCols(env) {
  if (!env || !env.DB || seen.has(env.DB)) return;
  for (const c of ['ai_cache_read INTEGER DEFAULT 0', 'ai_cache_write INTEGER DEFAULT 0', 'ai_exact INTEGER DEFAULT 0']) {
    try { await env.DB.prepare('ALTER TABLE app_calls ADD COLUMN ' + c).run(); } catch (e) { /* already there */ }
  }
  seen.add(env.DB);
}

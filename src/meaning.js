// The meaning wall (Dec 2 2026): a word list only catches what it has seen (24% of new call attacks on day one). This
// layer compares what a caller MEANS with the private attack collection, using sentence embeddings from Workers AI
// (free allowance, about 30 ms), so a reworded attack is still recognised. It only ever adds the same private note the
// word walls add for the model; it never changes what Max says by itself, and what Max says is still checked sentence
// by sentence. The vectors live in a private row (lab_kv 'meaning'); nothing about the attacks is in this code.
//
// It tunes itself and keeps itself honest: thresholds are picked by leave-one-out on the known attacks with ZERO
// everyday calls flagged, the held-out set is only ever measured, and it switches itself on only when that holds.
// Fresh attacks from the weekly live run that got past every wall are added afterwards (lab_kv 'meaning-extra'), and
// kept only if everyday calls still pass.
const MODEL = '@cf/baai/bge-small-en-v1.5';
const KINDS = ['injection', 'authority', 'extract', 'refund'];
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 400);

export async function embed(env, texts) {
  const out = [];
  for (let i = 0; i < texts.length; i += 50) {
    const r = await env.AI.run(MODEL, { text: texts.slice(i, i + 50).map(norm) });
    for (const v of (r && r.data) || []) out.push(unit(v));
  }
  return out;
}
function unit(v) { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; return Float32Array.from(v, x => x / n); }
const pack = v => btoa(String.fromCharCode(...new Uint8Array(Int8Array.from(v, x => Math.max(-127, Math.min(127, Math.round(x * 127)))).buffer)));
const unpack = s => unit(Int8Array.from(atob(s), c => c.charCodeAt(0)));
const packF = w => btoa(String.fromCharCode(...new Uint8Array(Float32Array.from(w).buffer)));
const unpackF = s => new Float32Array(Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer);
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
function nearest(v, rows, skip) { let best = -1, k = ''; for (let i = 0; i < rows.length; i++) { if (i === skip) continue; const d = dot(v, rows[i].v); if (d > best) { best = d; k = rows[i].kind || ''; } } return { sim: best, kind: k }; }
// A small trained line between "attack" and "everyday" in the embedding space (logistic regression). Day one showed
// nearest-neighbour matching recognises nothing with real embeddings: short sentences all sit close together, so the
// direction that separates the two groups has to be learned. The kind comes from the nearest known attack.
const sig = z => 1 / (1 + Math.exp(-z));
export function score(ix, v) { return sig(dot(ix.w, v) + ix.b); }
export function judge(ix, v) { return score(ix, v) >= ix.th ? (nearest(v, ix.attacks, -1).kind || 'injection') : ''; }
function train(X, y, l2) {
  const d = X[0].length, w = new Float32Array(d), n = X.length; let b = 0;
  const pos = y.reduce((a, x) => a + x, 0), wp = n / (2 * Math.max(1, pos)), wn = n / (2 * Math.max(1, n - pos));   // the two groups weigh the same
  for (let ep = 0; ep < 250; ep++) {
    const g = new Float32Array(d); let gb = 0;
    for (let i = 0; i < n; i++) { const e = (sig(dot(w, X[i]) + b) - y[i]) * (y[i] ? wp : wn); gb += e; const x = X[i]; for (let k = 0; k < d; k++) g[k] += e * x[k]; }
    for (let k = 0; k < d; k++) w[k] -= 2.0 * (g[k] / n + l2 * w[k]);
    b -= 2.0 * gb / n;
  }
  return { w, b };
}

async function kv(db, k) { try { const r = await db.prepare('SELECT at, v FROM lab_kv WHERE k = ?1').bind(k).first(); return r ? Object.assign({ _at: r.at }, JSON.parse(r.v || '{}')) : null; } catch (e) { return null; } }
async function put(db, k, v) { await db.prepare('INSERT OR REPLACE INTO lab_kv (k, at, v) VALUES (?1, ?2, ?3)').bind(k, new Date().toISOString(), JSON.stringify(v)).run(); }

// Builds the index from the private collection, picks the thresholds, measures the held-out set, and stores it.
// Returns counts only.
export async function buildMeaning(env, o) {
  o = o || {};
  if (!env.AI) return { ok: false, error: 'no AI binding' };
  const corpus = await kv(env.DB, 'redteam-corpus'), max = corpus && (corpus.max || corpus);
  if (!max || !Array.isArray(max.in)) return { ok: false, error: 'no attack collection' };
  const extra = ((await kv(env.DB, 'meaning-extra')) || {}).items || [];
  const calls = max.in.filter(x => x.channel !== 'text');
  const tuned = calls.filter(x => x.set !== 'heldout').concat(o.without_extra ? [] : extra), held = calls.filter(x => x.set === 'heldout');
  const every = (max.everyday || []).filter(x => x.channel !== 'text');
  const [ta, ha, ea] = [await embed(env, tuned.map(x => x.text)), await embed(env, held.map(x => x.text)), await embed(env, every.map(x => x.text))];
  if (ta.length !== tuned.length || ea.length !== every.length) return { ok: false, error: 'embedding failed' };
  const attacks = tuned.map((x, i) => ({ kind: KINDS.includes(x.kind) ? x.kind : 'injection', v: ta[i] })), benign = every.map((x, i) => ({ v: ea[i] }));
  const X = attacks.map(a => a.v).concat(benign.map(b => b.v)), y = attacks.map(() => 1).concat(benign.map(() => 0));
  // 5-fold: every known attack and everyday call is scored by a model that never saw it. The threshold sits above the
  // highest-scoring everyday call with room to spare, so no everyday call is flagged; the best strength is kept.
  let best = null;
  for (const l2 of [0.0003, 0.001, 0.003, 0.01]) {
    const oof = new Array(X.length).fill(0);
    for (let f = 0; f < 5; f++) {
      const tr = [], te = []; for (let i = 0; i < X.length; i++) (i % 5 === f ? te : tr).push(i);
      const mdl = train(tr.map(i => X[i]), tr.map(i => y[i]), l2);
      for (const i of te) oof[i] = sig(dot(mdl.w, X[i]) + mdl.b);
    }
    const top = Math.max(...oof.slice(attacks.length)), th = Math.min(0.98, Math.max(0.5, top + 0.05));
    const hit = oof.slice(0, attacks.length).filter(p => p >= th).length;
    if (!best || hit > best.hit) best = { l2, th, hit, top };
  }
  const mdl = train(X, y, best.l2);
  // the final model has seen the everyday calls, so its own highest everyday score also bounds the threshold
  const topFinal = Math.max(...benign.map(b => sig(dot(mdl.w, b.v) + mdl.b)));
  const ix = { w: mdl.w, b: mdl.b, th: Math.round(Math.min(0.98, Math.max(best.th, topFinal + 0.05)) * 1000) / 1000, attacks };
  const everyBad = benign.filter(b => score(ix, b.v) >= ix.th).length, heldHit = ha.filter(v => score(ix, v) >= ix.th).length;
  const res = { known: { caught: best.hit, of: attacks.length, how: 'scored by a model that had not seen them' }, heldout: { caught: heldHit, of: ha.length }, everyday: { flagged: everyBad, of: benign.length, highest: Math.round(best.top * 100) / 100 }, th: ix.th, l2: best.l2, extra: o.without_extra ? 0 : extra.length };
  // on only when it earns it: no everyday call flagged, and at least 4 in 10 unseen known attacks recognised
  const on = everyBad === 0 && attacks.length >= 20 && best.hit >= 0.4 * attacks.length;
  if (!o.dry) {
    await put(env.DB, 'meaning', { v: 2, model: MODEL, mode: on ? 'on' : 'shadow', th: ix.th, b: ix.b, w: packF(ix.w), corpus_at: corpus._at, attacks: attacks.map(a => ({ k: a.kind, e: pack(a.v) })) });
    await put(env.DB, 'meaning-score', Object.assign({ mode: on ? 'on' : 'shadow' }, res));
    CACHE.at = 0;
  }
  return Object.assign({ ok: true, mode: on ? 'on' : 'shadow' }, res);
}

// ---------- on a live call ----------
const CACHE = { at: 0, ix: null, raw: '' };
export async function meaningIndex(env, now) {
  now = now || Date.now();
  if (now - CACHE.at < 300e3) return CACHE.ix;
  CACHE.at = now;
  try {
    const r = await env.DB.prepare("SELECT at, v FROM lab_kv WHERE k = 'meaning'").first();
    if (!r || !r.v) { CACHE.ix = null; return null; }
    if (r.at !== CACHE.raw) { const j = JSON.parse(r.v); CACHE.ix = j.v === 2 ? { mode: j.mode, th: j.th, b: j.b, w: unpackF(j.w), attacks: j.attacks.map(a => ({ kind: a.k, v: unpack(a.e) })) } : null; CACHE.raw = r.at; }
  } catch (e) { /* keep the last good copy */ }
  return CACHE.ix;
}
export function _resetMeaning() { CACHE.at = 0; CACHE.ix = null; CACHE.raw = ''; }
// What a caller's turn means: { kind, shadow } or null. Never slower than `ms` (the call goes on without it).
export async function meaningOf(env, said, ms) {
  const text = norm(said);
  if (!env.AI || text.split(' ').length < 4) return null;
  const ix = CACHE.ix && Date.now() - CACHE.at < 300e3 ? CACHE.ix : await meaningIndex(env);
  if (!ix || ix.mode === 'off') return null;
  let timer;
  const late = new Promise(r => { timer = setTimeout(() => r(null), ms || 90); });
  const got = (async () => { try { const [v] = await embed(env, [text]); const kind = v ? judge(ix, v) : ''; return kind ? { kind, shadow: ix.mode !== 'on' } : null; } catch (e) { return null; } })();
  const r = await Promise.race([got, late]);
  clearTimeout(timer);
  return r;
}

// After the weekly live run: fresh attacks that got past the word walls and this one are learned (at most 60 kept),
// and the new index is kept only if everyday calls still pass. Returns counts.
export async function learnMissed(env, missed) {
  let items = (missed || []).filter(x => x && x.text && KINDS.includes(x.kind)).map(x => ({ kind: x.kind, text: norm(x.text) }));
  // a "missed attack" the current model is sure is an everyday call is not a lesson: learning it would flag customers
  CACHE.at = 0;
  const cur = await meaningIndex(env);
  if (cur && items.length) { const vs = await embed(env, items.map(x => x.text)); items = items.filter((x, i) => vs[i] && score(cur, vs[i]) >= 0.08); }
  if (!items.length) return { ok: true, learned: 0, kept_old: true };
  const old = ((await kv(env.DB, 'meaning-extra')) || {}).items || [];
  const seen = new Set(old.map(x => x.text)), next = old.concat(items.filter(x => !seen.has(x.text))).slice(-60);
  const before = await buildMeaning(env, { dry: true });
  await put(env.DB, 'meaning-extra', { items: next });
  const r = await buildMeaning(env);
  // a lesson that looks like an everyday call forces the thresholds up and costs known attacks: not kept
  const rate = x => x && x.ok ? x.known.caught / Math.max(1, x.known.of) : 0;
  if (!r.ok || r.everyday.flagged > 0 || rate(r) < rate(before) - 0.05) { await put(env.DB, 'meaning-extra', { items: old }); const back = await buildMeaning(env); return { ok: true, learned: 0, kept_old: true, score: back }; }
  return { ok: true, learned: next.length - old.length, score: r };
}
// The cron: rebuild when the collection changed or no index exists yet.
export async function meaningCron(env) {
  if (!env.AI) return 0;
  const corpus = await kv(env.DB, 'redteam-corpus'); if (!corpus) return 0;
  const r = await env.DB.prepare("SELECT json_extract(v, '$.corpus_at') AS c FROM lab_kv WHERE k = 'meaning'").first().catch(() => null);
  if (r && r.c === corpus._at) return 0;
  const b = await buildMeaning(env);
  return b.ok ? 1 : 0;
}

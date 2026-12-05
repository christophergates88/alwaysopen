// Gates HQ's own server is the Mac's door now (Nov 22, 2026).
//
// Gates HQ 2 (gates-hq-brain, Gates HQ's own private worker) takes the Mac's Gates HQ traffic with Gates HQ's own Mac
// key, so the Mac's Gates HQ modules no longer need this worker's ops key. The routes that still need this worker
// (Claude's key for answering his texts and reading plans, his calls line) are handed on through this entrypoint: a
// service binding, which only a worker in this Cloudflare account can reach, never the internet. Only those routes
// pass, and they run exactly as when the Mac calls them here: through the same router, with this worker's ops key
// added here (it never leaves this worker). The old way (the Mac straight to /ops/hq-*) keeps working too.
import { WorkerEntrypoint } from 'cloudflare:workers';
import { push } from './push.js';
import { hqEnv } from './hqdb.js';

// Dec 2 2026 (the review's shared-key finding): the hand-on no longer adds this worker's ops key. It marks the request
// with a token made fresh in this isolate, which only code running here can know, and Gates HQ's routes take that, or
// Gates HQ's own Mac key (its hash, hq_kv 'gates-mac-key-sha'). Always Open's ops key no longer opens them, so a leaked
// ops key can't queue a text as Christopher.
// Made on first use: a Worker may not make random values while it is being loaded (global scope), only inside a handler.
let INTERNAL = '';
export function internalToken() { if (!INTERNAL) INTERNAL = [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, '0')).join(''); return INTERNAL; }
async function sha256(s) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s))))].map(x => x.toString(16).padStart(2, '0')).join(''); }
function same(a, b) { a = String(a); b = String(b); if (!a || a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
// Who may use a Gates HQ route: the hand-on from Gates HQ 2 (the token above), or the Mac with Gates HQ's own key.
// db: Gates HQ's database. Returns 'internal', 'mac' or ''.
export async function hqCaller(req, db) {
  if (same(req.headers.get('x-hq-internal') || '', internalToken())) return 'internal';
  const k = req.headers.get('x-hq-key') || '';
  if (!k) return '';
  try {
    const r = await db.prepare("SELECT v FROM hq_kv WHERE k = 'gates-mac-key-sha'").first();
    if (r && /^[0-9a-f]{64}$/.test(r.v || '') && same(await sha256(k), r.v)) return 'mac';
  } catch (e) { /* no key on file: no */ }
  return '';
}

export const MAC_ROUTES = /^\/ops\/hq-(plans|text|text-queue|call-tick)$/;
const MAX_BODY = 400000;
// x-ao-hqmac says whether this worker's router answered ('yes') or this entrypoint turned it away ('no'), so Gates HQ 2
// knows the Mac may try its old way only when nothing was done here.
const no = (status, error) => new Response(JSON.stringify({ ok: false, error }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-ao-hqmac': 'no' } });

// req: the Mac's request as Gates HQ 2 hands it on (the path is one of MAC_ROUTES); worker: this worker's own router.
export async function handOn(env, ctx, req, worker) {
  const u = new URL(req.url);
  if (!MAC_ROUTES.test(u.pathname)) return no(404, 'not a Gates HQ route');
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await req.arrayBuffer();
  if (body && body.byteLength > MAX_BODY) return no(413, 'too big');
  const h = new Headers({ 'x-hq-internal': internalToken(), 'user-agent': 'gates-hq-brain' });
  for (const k of ['content-type', 'accept']) { const v = req.headers.get(k); if (v) h.set(k, v); }
  const r = await worker.fetch(new Request('https://alwaysopenoffice.com' + u.pathname + u.search, { method: req.method, headers: h, body }), env, ctx);
  const out = new Headers(r.headers);
  out.set('x-ao-hqmac', 'yes');
  return new Response(r.body, { status: r.status, headers: out });
}

// Dec 4 2026: a push from Gates HQ 2 that can't wait (SensePro's away and night watch while the Umbrel holds the
// picture, which means the Mac is off) goes out at once: straight to ntfy from here, and into Gates HQ's own push_queue
// only if ntfy doesn't take it (then the Mac relay and the 10-minute job carry it, as before). Until now Gates HQ 2
// could only put it in the queue, so with the Mac off it waited up to 10 minutes. Only a push's own fields pass, cut
// to size; nothing else this worker does is reachable this way. Returns {ok, how: 'sent' | 'queued' | 'off'}.
const PRIOS = new Set(['min', 'low', 'default', 'high', 'urgent', 'max']);
export async function hqPush(env, p) {
  p = p && typeof p === 'object' ? p : {};
  const title = String(p.title || '').trim().slice(0, 200);
  if (!title) return { ok: false, how: 'off', error: 'no title' };
  const pr = String(p.priority || 'default').toLowerCase();
  const click = /^https:\/\/[^\s]+$/.test(String(p.click || '')) ? String(p.click).slice(0, 500) : '';
  const how = await push(hqEnv(env), { title, body: String(p.body || '').slice(0, 3000), priority: PRIOS.has(pr) ? pr : 'default', tags: String(p.tags || '').slice(0, 120), click, loud: p.loud === true });
  return { ok: how !== 'off', how };
}

export class HqMac extends WorkerEntrypoint {
  async fetch(req) { return handOn(this.env, this.ctx, req, (await import('./index.js')).default); }
  async push(p) { return hqPush(this.env, p); }
}

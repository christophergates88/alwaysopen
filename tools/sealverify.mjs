// Checks the sealed records from outside the worker (Dec 2 2026): every row's hash, the chain, every signature against
// a public key you pinned yourself (not the one the site says it uses), and every day's Merkle root and its signature.
//
//   OPS_KEY=... node tools/sealverify.mjs --pk <public key hex> [--which hq] [--save records.json]
//   node tools/sealverify.mjs --pk <hex> --file records.json        (a saved copy, no network)
//
// The public key is printed by the "Make the seal key" workflow and pinned in the private repo. A key that doesn't match
// the pinned one, a changed or missing row, or a root that no longer matches its day fails the check (exit 1).
// OpenTimestamps proofs, when switched on, are in each root's `ots` (base64): save one as day.ots and run `ots upgrade`
// then `ots verify` (https://opentimestamps.org) to check it against Bitcoin.
import { readFileSync, writeFileSync } from 'node:fs';
import { sha256, rowBody, merkle, canon, verifySig } from '../src/ledger.js';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > 0 ? process.argv[i + 1] : d; };
const PK = String(arg('pk', '') || '').toLowerCase(), WHICH = arg('which', 'ao'), FILE = arg('file', ''), SAVE = arg('save', '');
if (!/^[0-9a-f]{64}$/.test(PK)) { console.log('Give the pinned public key: --pk <64 hex characters>'); process.exit(2); }

let rows = [], roots = [], sitePk = '';
if (FILE) ({ rows, roots, pk: sitePk } = JSON.parse(readFileSync(FILE, 'utf8')));
else {
  const KEY = process.env.OPS_KEY || '';
  if (!KEY) { console.log('Set OPS_KEY (never printed) or use --file'); process.exit(2); }
  for (let from = 0; ; ) {
    const r = await fetch('https://alwaysopenoffice.com/ops/seal', { method: 'POST', headers: { 'x-key': KEY, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'export', which: WHICH, from }) });
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) { console.log('The site did not hand over the records (HTTP ' + r.status + ')'); process.exit(1); }
    if (!from) { roots = j.roots || []; sitePk = j.pk || ''; }
    rows.push(...(j.rows || []));
    if (!j.rows || j.rows.length < 500) break;
    from = j.rows[j.rows.length - 1].seq;
  }
  if (SAVE) writeFileSync(SAVE, JSON.stringify({ which: WHICH, at: new Date().toISOString(), rows, roots, pk: sitePk }));
}

const bad = (why, at) => { console.log('NOT OK: ' + why + (at != null ? ' (record ' + at + ')' : '')); process.exit(1); };
if (sitePk && sitePk !== PK) bad('the site signs with a different key than the one you pinned');
const kid = (await sha256(Uint8Array.from(PK.match(/../g).map(x => parseInt(x, 16))))).slice(0, 16);
let prev = '0'.repeat(64), seq = 0, signed = 0, unsigned = 0;
for (const r of rows) {
  if (r.seq !== seq + 1) bad('a record is missing before this one', r.seq);
  if (r.prev !== prev) bad('the chain is broken here', r.seq);
  if (await sha256(rowBody(r)) !== r.hash) bad('this record was changed after it was written', r.seq);
  if (r.sig) { if (r.key_id !== kid || !(await verifySig(PK, r.hash, r.sig))) bad('the signature does not match the pinned key', r.seq); signed++; }
  else unsigned++;
  prev = r.hash; seq = r.seq;
}
let days = 0;
for (const d of roots) {
  const hs = rows.filter(r => String(r.at).slice(0, 10) === d.day).map(r => r.hash);
  if (await merkle(hs) !== d.root) bad('the records of ' + d.day + ' no longer match that day’s sealed root');
  if (d.sig && !(await verifySig(PK, await sha256(canon({ day: d.day, root: d.root, count: hs.length })), d.sig))) bad('the signature on ' + d.day + '’s root does not match the pinned key');
  days++;
}
console.log(`OK: ${rows.length} records (${signed} signed, ${unsigned} from before the key), chain unbroken, ${days} days sealed.`);

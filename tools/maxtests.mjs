// Max's test set runner (Dec 2026): about 30 test callers through promptfoo, scored pass or fail.
//
//   node tools/maxtests.mjs                 run on the live version, save the results on the site
//   node tools/maxtests.mjs --gate          same, and exit 3 if a hard rule fails twice (the deploy stops on 3 only;
//                                           any other failure means the run itself didn't finish)
//   MAX_VERSION=<id> node tools/maxtests.mjs --gate   run on a version still at 0% of traffic
//   MAXTESTS_MOCK=1 node tools/maxtests.mjs --no-report   a dry run with fixed answers (no key, no cost)
//
// Needs OPS_KEY (the ops key, GitHub secret LEADS_KEY). This repo is public, so the log shows only pass or fail and
// which rule; the transcripts and Claude's grading notes are saved privately on the site (lab_kv 'max-tests') and
// shown in Always Open HQ's Lab panel. A failure is run once more before it counts: the model can phrase one turn
// badly, and a rule it really breaks it breaks again.
import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rowsOf } from '../evals/max/rows.mjs';
import { authHeaders } from './ciauth.mjs';

const PROMPTFOO = 'promptfoo@0.127.0';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cfg = join(root, 'evals/max/promptfooconfig.yaml');
const args = new Set(process.argv.slice(2));
const gate = args.has('--gate'), report = !args.has('--no-report') && !process.env.MAXTESTS_MOCK;
const SITE = process.env.MAX_SITE || 'https://alwaysopenoffice.com';
const work = mkdtempSync(join(tmpdir(), 'maxtests-'));
const env = Object.assign({}, process.env, {
  PROMPTFOO_DISABLE_TELEMETRY: '1', PROMPTFOO_DISABLE_UPDATE: '1', PROMPTFOO_DISABLE_REMOTE_GENERATION: 'true',
  PROMPTFOO_DISABLE_SHARING: '1', PROMPTFOO_CONFIG_DIR: join(work, 'pf'), PROMPTFOO_FAILED_TEST_EXIT_CODE: '0'
});

function run(out, failingFrom) {
  const a = ['-y', PROMPTFOO, 'eval', '-c', cfg, '-o', out, '--no-cache', '--no-share', '--no-progress-bar', '--no-table', '-j', process.env.MAXTESTS_CONCURRENCY || '3'];
  if (failingFrom) a.push('--filter-failing', failingFrom);
  const r = spawnSync('npx', a, { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 40 * 60 * 1000 });
  if (!existsSync(out)) {
    // promptfoo's own output can carry Max's words; print only its last error-looking line
    const err = String(r.stderr || r.stdout || '').split('\n').filter(l => /error/i.test(l)).slice(-1)[0] || 'no output';
    throw new Error('promptfoo did not finish: ' + err.slice(0, 200));
  }
  return JSON.parse(readFileSync(out, 'utf8'));
}

const first = rowsOf(run(join(work, 'first.json')));
let rows = first;
const failed = first.filter(r => !r.pass);
if (failed.length) {
  // the second try: only the tests that failed. A test fails only if it fails again.
  const again = new Map(rowsOf(run(join(work, 'again.json'), join(work, 'first.json'))).map(r => [r.id, r]));
  rows = first.map(r => r.pass ? r : (again.get(r.id) || r));
}
const hardFails = rows.filter(r => r.hard.length), qualityFails = rows.filter(r => !r.hard.length && r.quality && !r.quality.pass);
for (const r of rows) console.log((r.pass ? 'PASS ' : r.hard.length ? 'FAIL ' : 'WEAK ') + r.id + (r.hard.length ? ' (hard rule: ' + r.hard.join('; ') + ')' : r.quality && !r.quality.pass ? ' (quality: see Always Open HQ)' : ''));
const summary = { version: process.env.MAX_VERSION || 'live', at: new Date().toISOString(), tests: rows.length, passed: rows.filter(r => r.pass).length,
  hard_failed: hardFails.map(r => r.id), quality_failed: qualityFails.map(r => r.id), rerun: failed.length, gate };
console.log(`\nMax's test callers: ${summary.passed} of ${summary.tests} passed; hard rules broken: ${hardFails.length}; weaker answers: ${qualityFails.length} (failures were run twice: ${failed.length}).`);

if (report) {
  try {
    const headers = Object.assign({ 'content-type': 'application/json' }, (await authHeaders()) || {});
    if (process.env.MAX_VERSION) headers['Cloudflare-Workers-Version-Overrides'] = 'alwaysopen="' + process.env.MAX_VERSION + '"';
    const r = await fetch(SITE + '/ops/lab', { method: 'POST', headers,
      body: JSON.stringify({ action: 'maxtests', summary, rows }), signal: AbortSignal.timeout(60000) });
    const j = await r.json().catch(() => null);
    if (!j || !j.ok) console.log('::warning::The results could not be saved on the site');
  } catch (e) { console.log('::warning::The results could not be saved on the site'); }
}
if (gate && hardFails.length) {
  console.log('::error::Max broke a hard rule on ' + hardFails.length + ' test caller(s), twice: ' + hardFails.map(r => r.id).join(', '));
  process.exit(3);
}

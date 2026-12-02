// The speech print (src/lab.js speechPrint): one SHA-256 over everything a caller or texter can hear from this code.
//   node tools/speechprint.mjs           print it
//   node tools/speechprint.mjs --check   exit 1 if it differs from the approved one in proofs/speech.json
// A deploy whose print differs waits for Christopher's OK after a rehearsal (.github/workflows/deploy.yml).
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
register('../test/rehearsal/hooks.mjs', import.meta.url);
const { speechPrint } = await import('../src/lab.js');
const now = await speechPrint();
let ok = null;
try { ok = JSON.parse(readFileSync(new URL('../proofs/speech.json', import.meta.url), 'utf8')); } catch (e) { ok = null; }
const same = !!(ok && ok.approved === now);
console.log(JSON.stringify({ print: now, approved: ok ? ok.approved : null, same }));
if (process.argv.includes('--check') && !same) process.exit(1);

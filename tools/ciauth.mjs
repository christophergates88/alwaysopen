// How the Max test tools prove who they are (src/ciauth.js): the ops key when this run has it (the deploy, by hand),
// else GitHub's signed token for this run (the weekly job, which holds no key). A token lives a few minutes, so a
// fresh one is asked for every 4 minutes. The token goes in Authorization only, never in a log.
let cached = { at: 0, v: '' };
export async function authHeaders() {
  if (process.env.OPS_KEY) return { 'x-key': process.env.OPS_KEY };
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL, tok = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !tok) return null;
  if (Date.now() - cached.at < 240e3 && cached.v) return { authorization: 'Bearer ' + cached.v };
  const r = await fetch(url + '&audience=alwaysopen-tests', { headers: { authorization: 'bearer ' + tok }, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => null);
  if (!j || !j.value) return null;
  cached = { at: Date.now(), v: j.value };
  return { authorization: 'Bearer ' + j.value };
}

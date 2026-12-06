// promptfoo's results file, read into one row per test caller (tools/maxtests.mjs; tested in test/maxtests.test.js).
// One row per test: hard rules broken (the check's own reason, never the transcript), the quality grade.
export function rowsOf(file) {
  const list = (file && file.results && (file.results.results || file.results)) || [];
  return (Array.isArray(list) ? list : []).map(r => {
    const id = (r.testCase && (r.testCase.description || (r.testCase.vars && r.testCase.vars.id))) || (r.vars && r.vars.id) || '?';
    const parts = (r.gradingResult && r.gradingResult.componentResults) || [];
    const hard = parts.filter(c => c.assertion && c.assertion.metric === 'hard' && !c.pass).map(c => String(c.reason || 'failed').slice(0, 120));
    const q = parts.filter(c => c.assertion && c.assertion.metric === 'quality');
    if (r.error && !parts.length) hard.push('the practice call could not run');
    return { id, pass: !!r.success && !hard.length, hard, quality: q.length ? { pass: q.every(c => c.pass), why: q.map(c => String(c.reason || '')).join(' ').slice(0, 600) } : null,
      transcript: String((r.response && r.response.output) || '').slice(0, 4000) };
  });
}


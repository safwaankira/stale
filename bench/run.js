// Re-runs Stale on the saved real chatbot answers and writes the results
// (with the CMC call log) to bench/results.json. Usage: CMC_API_KEY=... node bench/run.js
const fs = require('fs');
const path = require('path');
const { check } = require('../lib/verify');
const presets = require('../data/presets.json');

(async () => {
  const out = { run_at: new Date().toISOString(), source: presets.source, answers: [] };
  out.answers_model = presets.items.map(p => p.model);
  let claims = 0, checked = 0, wrong = 0, offs = [];
  for (const p of presets.items) {
    const r = await check(p.answer);
    claims += r.summary.claims; checked += r.summary.checked; wrong += r.summary.wrong;
    for (const c of r.claims) if (c.verdict === 'wrong' && c.kind !== 'rank' && c.off != null) offs.push(c.off);
    out.answers.push({ id: p.id, question: p.question, summary: { ...r.summary, worst: r.summary.worst && `${r.summary.worst.coin ? r.summary.worst.coin.symbol + ' ' : ''}${r.summary.worst.label}: ${r.summary.worst.claimed_text} vs ${r.summary.worst.actual_text}` },
      claims: r.claims.map(c => ({ coin: c.coin && c.coin.symbol, kind: c.kind, said: c.claimed_text, cmc: c.actual_text, verdict: c.verdict, off: c.off_text, last_true: c.last_true || null })), raw: r.claims, calls: r.calls });
  }
  offs.sort((a, b) => a - b);
  // Per-model scorecard, written into data/presets.json for the page.
  const byModel = {};
  presets.items.forEach((p, i) => {
    const a = out.answers[i]; const m = byModel[p.model] || (byModel[p.model] = { model: p.model, answers: 0, checked: 0, wrong: 0, offs: [], dates: [] });
    m.answers++; if (a.summary.claims > 0) m.with_numbers = (m.with_numbers || 0) + 1; m.checked += a.summary.checked; m.wrong += a.summary.wrong;
    for (const c of a.raw) { if (c.verdict === 'wrong' && c.kind !== 'rank' && c.off != null) m.offs.push(c.off); if (c.last_true) m.dates.push(c.last_true); }
  });
  const med = xs => { const v = [...xs].sort(); return v.length ? v[Math.floor((v.length - 1) / 2)] : null; };
  const scorecard = Object.values(byModel).map(m => ({ model: m.model, answers: m.answers, with_numbers: m.with_numbers || 0, checked: m.checked, wrong: m.wrong,
    median_error: m.offs.length ? Math.round([...m.offs].sort((a, b) => a - b)[Math.floor((m.offs.length - 1) / 2)]) : null,
    last_true: m.dates.length ? new Date(med(m.dates)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : null }))
    .sort((a, b) => b.wrong / b.checked - a.wrong / a.checked);
  const file = path.join(__dirname, '..', 'data', 'presets.json');
  const pj = JSON.parse(fs.readFileSync(file, 'utf8')); pj.scorecard = scorecard; pj.scorecard_at = out.run_at;
  fs.writeFileSync(file, JSON.stringify(pj, null, 2));
  out.scorecard = scorecard;
  for (const a of out.answers) delete a.raw;
  out.totals = { answers: presets.items.length, claims, checked, wrong, correct: checked - wrong, wrong_share: +(wrong / checked * 100).toFixed(1), median_error_pct_of_wrong_non_rank: offs.length ? +offs[Math.floor(offs.length / 2)].toFixed(1) : null };
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out.totals));
})().catch(e => { console.error(e.message); process.exit(1); });

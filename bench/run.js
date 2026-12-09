// Re-runs Stale on the saved real chatbot answers and writes the results
// (with the CMC call log) to bench/results.json. Usage: CMC_API_KEY=... node bench/run.js
const fs = require('fs');
const path = require('path');
const { check } = require('../lib/verify');
const presets = require('../data/presets.json');

(async () => {
  const out = { run_at: new Date().toISOString(), source: presets.source, answers: [] };
  let claims = 0, checked = 0, wrong = 0, offs = [];
  for (const p of presets.items) {
    const r = await check(p.answer);
    claims += r.summary.claims; checked += r.summary.checked; wrong += r.summary.wrong;
    for (const c of r.claims) if (c.verdict === 'wrong' && c.kind !== 'rank' && c.off != null) offs.push(c.off);
    out.answers.push({ id: p.id, question: p.question, summary: { ...r.summary, worst: r.summary.worst && `${r.summary.worst.coin ? r.summary.worst.coin.symbol + ' ' : ''}${r.summary.worst.label}: ${r.summary.worst.claimed_text} vs ${r.summary.worst.actual_text}` },
      claims: r.claims.map(c => ({ coin: c.coin && c.coin.symbol, kind: c.kind, said: c.claimed_text, cmc: c.actual_text, verdict: c.verdict, off: c.off_text })), calls: r.calls });
  }
  offs.sort((a, b) => a - b);
  out.totals = { answers: presets.items.length, claims, checked, wrong, correct: checked - wrong, wrong_share: +(wrong / checked * 100).toFixed(1), median_error_pct_of_wrong_non_rank: offs.length ? +offs[Math.floor(offs.length / 2)].toFixed(1) : null };
  fs.writeFileSync(path.join(__dirname, 'results.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out.totals));
})().catch(e => { console.error(e.message); process.exit(1); });

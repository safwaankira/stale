const { PAST } = require('./extract');

// Once the numbers are current, an old date in front of them is false: drop an "As of <old date>," that opens a
// sentence, list item or clause when every number it frames was just checked as current. Any other position, or any doubt
// (past tense, a number that is wrong or was not checked), leaves the text alone.
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DAY = '\\d{1,2}(?:st|nd|rd|th)?';
const WHEN = `(?:(?:early|mid|late|to)[- ])*(?:(?:${DAY} )?${MONTH}(?: ${DAY})?,? )?20\\d\\d(?:-\\d\\d){0,2}`;
const MINE = 'my (?:last|latest|most recent|knowledge|training)(?: (?:knowledge|training|data|update|cut-?off))*';
const AS_OF = `\\bas of (?:${MINE}(?:,? (?:in |from |on )?\\(?${WHEN}\\)?)?|${WHEN})`;
const FRAMING = new RegExp(`${AS_OF},[ \\t]{1,3}(\\S)`, 'gi');
// What may stand right before the phrase, read from a short slice so long whitespace costs nothing.
const OPENS_LINE = /(?:^|\n)[ \t]*(?:(?:[-*•>]|#{1,6}|\d{1,2}[.)])[ \t]+)?$/;
const OPENS_SENTENCE = /[.!?]["')\]]?[ \t]+$/;
const OPENS_CLAUSE = /[:;][ \t]+$/;
const PAST_RE = new RegExp(`\\b(?:${PAST})\\b`, 'i');

// Is the date in the phrase before this month? No date at all ("as of my last update") counts as old.
function isOld(phrase, today) {
  const y = /20\d\d/.exec(phrase);
  if (!y) return true;
  const iso = /20\d\d-(\d\d)/.exec(phrase), name = new RegExp(`\\b${MONTH}(?= )`, 'i').exec(phrase);
  const month = iso ? Number(iso[1]) : name ? MONTHS.indexOf(name[0].slice(0, 3).toLowerCase()) + 1
    : /late/i.test(phrase) ? 12 : /mid/i.test(phrase) ? 8 : /early/i.test(phrase) ? 4 : 12; // last month it covers
  return `${y[0]}-${String(month).padStart(2, '0')}` < today.slice(0, 7);
}

function dropOldDates(text, claims, today) {
  return text.replace(FRAMING, (m, next, at) => {
    const lead = (at > 40 ? '\u0001' : '') + text.slice(Math.max(0, at - 40), at), upper = m[0] === 'A';
    const opener = lead.replace(/however,[ \t]{1,3}$/i, '');
    const opens = OPENS_LINE.test(opener) || OPENS_CLAUSE.test(opener) || (OPENS_SENTENCE.test(opener) && (upper || opener !== lead));
    if (!opens || !isOld(m, today)) return m;
    // What the phrase frames: the rest of its sentence (a list marker's "1." does not end one), plus the list it introduces.
    const from = at + m.length - 1;
    const stop = /(?<![\s:]\d{1,2})[.!?](?=\s+["'(\[*]*[A-Z0-9$#])|\n/.exec(text.slice(from));
    let end = stop ? from + stop.index + 1 : text.length;
    if (/:[\s*]*$/.test(text.slice(from, end))) end += /^(?:\s*(?:[-*•#]|\d+[.)]).*(?:\n|$))*/.exec(text.slice(end))[0].length;
    const framed = claims.filter(c => c.start >= from && c.end <= end);
    if (!framed.length || framed.some(c => c.verdict !== 'correct')) return m;
    // A fact between the date and the first number may be what the date is about ("As of 2021, El Salvador accepts Bitcoin, and...").
    if (/;|\b(?:and|but|while|where|which|so)\b/i.test(text.slice(from, framed[0].start).replace(/^[^]*:/, ''))) return m;
    let rest = '', pos = from;
    for (const c of framed) { rest += text.slice(pos, c.start) + ' '; pos = c.end; }
    rest = (rest + text.slice(pos, end)).replace(/\btop \d+|(?:^|[\s:])\d{1,2}[.)](?=\s)|\b24[- ]?h(?:ours?)?\b/gim, ' ');
    if (PAST_RE.test(rest) || /\d/.test(rest)) return m;
    return opener === lead && (upper || OPENS_LINE.test(lead)) ? next.toUpperCase() : next;
  });
}

module.exports = { dropOldDates };

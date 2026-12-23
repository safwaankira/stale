// Rule-based claim extractor. Finds every checkable number in a chatbot
// answer (price, market cap, rank, supply, % change, dominance, Fear & Greed)
// and ties it to the coin it is about. No model involved: rules decide.

const SCALE = { thousand: 1e3, k: 1e3, million: 1e6, m: 1e6, mn: 1e6, billion: 1e9, b: 1e9, bn: 1e9, trillion: 1e12, t: 1e12, tn: 1e12 };
const ORDINALS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12 };

// Uppercase words that look like tickers but almost never mean a coin in prose.
const SYMBOL_STOP = new Set(('USD USDS EUR INR GBP JPY CEO CTO ATH ATL ETF ETFS NFT NFTS DEX CEX API TVL DAO AI IT US UK EU ' +
  'ONE ALL THE AND FOR NOW NEW TOP KEY BIG SEC GDP IPO ICO APY APR FUD FOMO LP POS POW L1 L2 OK YES NO A I ' +
  'IS IN ON OR TO OF BY AS AT BE DO GO SO UP MY WE HE AN IF ID TV PC EV VC ZK KYC AML OTC P2P B2B ROI EVM ' +
  'NOTE TLDR FAQ MAX MIN AVG EST PM AM UTC GMT LIVE REAL GAS FEE FEES DEFI CEFI WEB3 RWA RWAS BTC2 HODL ' +
  'MOON PUMP DUMP BULL BEAR RSI MACD SMA EMA DCA PNL').split(/\s+/));

// Coin names that are also ordinary English words; only matched when capitalised mid-sentence.
const NAME_STOP = new Set(['near', 'gas', 'maker', 'graph', 'the graph', 'stacks', 'flow', 'kava', 'bonk', 'sun', 'pepe', 'dog', 'cat', 'ai', 'one', 'zero', 'core', 'aave', 'ondo', 'sei', 'sui', 'ton', 'jupiter', 'pyth', 'mantra', 'beam', 'echo', 'open', 'true', 'just', 'hive', 'wax', 'ark', 'rose', 'ankr', 'blur', 'safe', 'sonic', 'story', 'virtual', 'magic', 'render', 'theta', 'tron', 'cosmos', 'polygon', 'chainlink']);

const ALIASES = { ether: 'ETH', eth: 'ETH', btc: 'BTC', 'bitcoin': 'BTC', 'ethereum': 'ETH', 'xrp': 'XRP', 'ripple': 'XRP', 'bnb': 'BNB', 'binance coin': 'BNB', 'solana': 'SOL', 'dogecoin': 'DOGE', 'cardano': 'ADA', 'tether': 'USDT', 'usdc': 'USDC', 'usd coin': 'USDC', 'avalanche': 'AVAX', 'polkadot': 'DOT', 'litecoin': 'LTC', 'shiba inu': 'SHIB', 'toncoin': 'TON', 'polygon': 'POL', 'matic': 'POL', 'chainlink': 'LINK', 'tron': 'TRX', 'cosmos': 'ATOM', 'monero': 'XMR', 'stellar': 'XLM', 'hedera': 'HBAR', 'sui': 'SUI', 'aptos': 'APT', 'arbitrum': 'ARB', 'optimism': 'OP', 'near protocol': 'NEAR', 'internet computer': 'ICP', 'filecoin': 'FIL', 'uniswap': 'UNI', 'pepe': 'PEPE', 'hyperliquid': 'HYPE', 'monad': 'MON' };

function parseAmount(numStr, scaleStr) {
  let n = parseFloat(numStr.replace(/,/g, ''));
  if (!isFinite(n)) return null;
  if (scaleStr) n *= SCALE[scaleStr.toLowerCase()] || 1;
  return n;
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// Build a mention index from CMC listings: names and tickers of the top coins.
function buildIndex(coins, fullMap) {
  const bySymbol = new Map();
  for (const c of coins) {
    if (!bySymbol.has(c.symbol)) bySymbol.set(c.symbol, c); // listings are rank-ordered: first wins
  }
  const symbolCount = new Map();
  for (const m of fullMap || []) symbolCount.set(m.symbol, (symbolCount.get(m.symbol) || 0) + 1);
  const byName = new Map();
  for (const c of coins) {
    const n = c.name.toLowerCase();
    if (!byName.has(n)) byName.set(n, c);
  }
  for (const [alias, sym] of Object.entries(ALIASES)) {
    const c = bySymbol.get(sym);
    if (c && !byName.has(alias)) byName.set(alias, c);
  }
  return { bySymbol, byName, symbolCount };
}

function findMentions(text, index) {
  const mentions = [];
  const taken = new Array(text.length).fill(false);
  const mark = (s, e) => { for (let i = s; i < e; i++) taken[i] = true; };
  const free = (s, e) => { for (let i = s; i < e; i++) if (taken[i]) return false; return true; };

  // Names, longest first, so "Bitcoin Cash" beats "Bitcoin".
  const names = [...index.byName.keys()].filter(n => n.length >= 3).sort((a, b) => b.length - a.length);
  for (const name of names) {
    const re = new RegExp(`(?<![\\w$])${escapeRe(name)}(?![\\w])`, 'gi');
    let m;
    while ((m = re.exec(text))) {
      const s = m.index, e = s + m[0].length;
      if (!free(s, e)) continue;
      if (NAME_STOP.has(name) && m[0][0] !== m[0][0].toUpperCase()) continue; // "near" vs "NEAR"/"Near"
      const coin = index.byName.get(name);
      const isAlias = Object.prototype.hasOwnProperty.call(ALIASES, name);
      if (!isAlias && m[0] === m[0].toLowerCase()) continue; // "cap", "near", "gas" in prose
      mentions.push({ start: s, end: e, text: m[0], coin, via: 'name', shared: m[0] === coin.symbol && coin.cmc_rank > 10 ? Math.max(0, (index.symbolCount.get(coin.symbol) || 1) - 1) : 0 });
      mark(s, e);
    }
  }
  // Tickers: uppercase tokens, optionally $-prefixed.
  const symRe = /(?<![\w])\$?([A-Z][A-Z0-9]{1,9})(?![\w])/g;
  let m;
  while ((m = symRe.exec(text))) {
    const sym = m[1];
    const s = m.index, e = s + m[0].length;
    if (!free(s, e)) continue;
    if (SYMBOL_STOP.has(sym) && !m[0].startsWith('$')) continue;
    const coin = index.bySymbol.get(sym);
    if (!coin) continue;
    mentions.push({ start: s, end: e, text: m[0], coin, via: 'ticker', shared: coin.cmc_rank > 10 ? (index.symbolCount.get(sym) || 1) - 1 : 0 });
    mark(s, e);
  }
  mentions.sort((a, b) => a.start - b.start);
  // "Sleepless AI ($AI)" / "Bitcoin (BTC)": the ticker in brackets restates the name before it.
  const out = [];
  for (const mn of mentions) {
    const prev = out[out.length - 1];
    if (prev && /^\s*\(\s*$/.test(text.slice(prev.end, mn.start)) && text[mn.end] === ')') continue;
    out.push(mn);
  }
  return out;
}

function sentenceBounds(text) {
  // Split on . ! ? followed by space, or on newlines; never inside "2.1" or "U.S.".
  const out = [];
  let start = 0;
  const re = /([.!?]+)(?=\s+["'(\[]?[A-Z0-9$#*-])|\n+/g;
  let m;
  while ((m = re.exec(text))) {
    const end = m.index + m[0].length;
    if (text.slice(start, end).trim()) out.push([start, end]);
    start = end;
  }
  if (text.slice(start).trim()) out.push([start, text.length]);
  return out;
}

function ctx(text, s, e, before = 60, after = 40) {
  return text.slice(Math.max(0, s - before), Math.min(text.length, e + after)).toLowerCase();
}

// "$130–170", "$70-90B", "between $2 and $3", "59-60 billion": a range claim.
const SC = '(trillion|billion|million|thousand|tn|bn|mn|[TBMKtbmk])?';
function rangeAfter(text, e) {
  const m = new RegExp(`^\\s*(?:–|—|-|to|and)\\s*(?:\\$|US\\$)?\\s?(\\d[\\d,]*(?:\\.\\d+)?)\\s*${SC}\\b`).exec(text.slice(e, e + 30));
  return m ? { end: e + m[0].replace(/[\s,.]+$/, '').length, num: m[1], scale: m[2] } : null;
}
function rangeBefore(text, s) {
  const m = new RegExp(`(?:\\$|US\\$)?(\\d[\\d,]*(?:\\.\\d+)?)\\s*${SC}\\s*(?:–|—|-)\\s*$`).exec(text.slice(Math.max(0, s - 25), s));
  return m ? { start: s - m[0].length, num: m[1], scale: m[2] } : null;
}
const SOFT = /\b(historically|historical|ranged|typically|over the past (couple of |few )?(years|months)|past couple of years|usually|tends? to|as of (early |mid |late )?20\d\d|(early|mid|late)[- ]20\d\d|last (year|cycle))\b/;
const NOT_NOW = /\b(ath|atl|all[- ]time high|all[- ]time low|peak|peaked|high of|expects?|expected|to hit|next year|next month|projected|will reach|could hit|might reach|by year[- ]end|low of|in 20\d\d|back in|was once|reached|hit a|record|target|could reach|predict|forecast|by 20\d\d|fees?|raised|funding|tvl|locked|etf (in)?flows?|inflows?|outflows?)\b/;
// History or hedging right around a number (`before` ends where the number starts, `after` where it ends).
const hedged = (before, number, after, rangeTail) => SOFT.test((before.slice(-40) + number + rangeTail + after.slice(0, 50)).toLowerCase()) ||
  NOT_NOW.test((before.slice(-30) + ' ' + (rangeTail + after).slice(0, 25)).toLowerCase());

// "As of mid-2025, Bitcoin trades around $67,000" states a current price under an old date, so that
// date alone must not hide it. This is an allowlist: a known subject, a present-tense verb (or a bare
// list entry) and the number, with nothing else between them. Anything not recognised stays skipped.
const AS_OF = /[ ,(]{0,3}\bas of (?:(?:my|the (?:last|latest|most recent)) [^.,;$\d]{0,50}?)?(?:(?:early|mid|late|to)[- ])*20\d\d\b[ ,)]{0,3}/gi;
const PAST = "was|were|wasn['’]t|weren['’]t|had|did|been|stood|sat|hit|fell|rose|went|sank|slid|sold|shot|broke|lost|came|saw|held|ran|began|became|(?!(?:priced|ranked|valued|estimated|capped|listed|based|used|diluted|decentrali[sz]ed)\\b)\\w+[^\\We]ed";
const NOT_CURRENT = new RegExp(`\\b(?:${PAST}|never|if|unless|once|could|may|might|would|should|will|can|must|ath|atl|highs?|lows?|peaks?|records?|targets?|forecasts?|predict\\w*|projections?|support|resistance|average|20\\d\\d)\\b`, 'i');
const NOUN = '(?:(?:current|spot|live|latest|market|trading|total) )*(?:price|value|market cap(?:italization|italisation)?|valuation)';
const COIN = '\u0001(?: ?\\([^()]{1,15}\\))?';
const SUBJECT = `(?:(?:(?:the|its) )?${NOUN}(?: of (?:(?:a|one|a single) )?${COIN})?|(?:(?:one|a single) )?${COIN}(?:(?:['’]s)? ${NOUN})?|it)`;
const NEARLY = '(?:(?:currently|now|still|at|around|about|near|nearly|roughly|approximately|approx\\.?|just|over|under|above|below|slightly|close to|~|≈) ?)*';
const VERB = `(?:(?: is|['’]s)(?: ${NEARLY}(?:trading|priced|valued|worth|sitting|hovering))?|(?: (?:currently|now|still))? (?:trades|sits|stands|hovers|costs)|(?: (?:currently|now|still))? has an? ${NOUN} of)`;
const STATED = new RegExp(`(?:^|[.,;:!?)–—-]|\\b(?:and|while|but|with))\\s*${SUBJECT}(?:${VERB} ?|\\s?[:(–—-]\\s?| )${NEARLY}` +
  `(?:\\$[\\d,.]+(?: ?[a-z]+)?,? (?:with|and|giving it) (?:an? |its )?${NOUN} (?:of|at|is) ${NEARLY})?$`, 'i');
function statedAsCurrent(before, after) {
  const clause = before.slice(before.lastIndexOf(';') + 1); // "It was $20,000 in 2022; as of mid-2025, it is $67,000"
  if (clause.search(AS_OF) >= 0) before = clause;
  if (/^ ?(?:below|above|off|under|over|up|down|higher|lower|more|less|cheaper|away|short|shy|from|ahead)\b/i.test(after)) return false; // a gap, not a price
  // The date may split a clause ("Bitcoin, as of mid-2025, trades") or start one ("However, as of mid-2025, Bitcoin").
  if (![' ', ', '].some(gap => STATED.test(before.replace(AS_OF, gap).slice(-200))) || NOT_CURRENT.test(before.replace(AS_OF, ' '))) return false;
  if (/^, ?(?:still |well |slightly )?(?:down|up|off|below|under|above)\b/i.test(after)) return true; // "$67,000, down from its high of..."
  // The rest of the clause, plus an aside about the number (", its peak", ", which was...").
  return !NOT_CURRENT.test(/^[^,;$]*(?:, ?(?:its|the|an?|which|that|when|where)\b[^,;$]*)?/i.exec(after)[0]);
}

// "XRP and Tether often swap between #3 and #4" says the ranks move, not who holds one now. Each pattern ties a
// moving verb to the ranks themselves, so "swap fees" or "token swaps" near a real rank changes nothing.
// Every gap is bounded, which keeps this linear on long input.
const SP = '\\s{1,3}';
const POSN = '(?:spots?|places?|positions?|ranks?|rankings?|slots?)';
const RANK_NO = `(?:(?:${POSN}${SP}|ranked${SP})?(?:#\\s?|no\\.\\s?|number\\s)\\d{1,4}|(?:${POSN}|ranked)${SP}\\d{1,4}|\\d{1,4}(?:st|nd|rd|th)|${Object.keys(ORDINALS).join('|')})(?!\\d)(?:[- ]?(?:largest|biggest)|-(?=\\s))?(?:${SP}${POSN}\\b)?`;
const RANK_SEP = '\\s{0,3}(?:,\\s{0,3}(?:(?:and|or)\\s)?|(?:and|or|to)\\s|[&/–—-])\\s{0,3}(?:the\\s{1,3})?';
const RANK_NEXT = `${RANK_SEP}(?:${RANK_NO}|\\d{1,4}(?![\\d%]|[.,]\\d))`;
const RANK_MORE = `(?:${RANK_NEXT}(?!\\s+(?:is|goes)\\b)){0,4}`; // "..., #5 is Solana" starts a new claim
const RANKS = `(?:the${SP})?${RANK_NO}(?:${RANK_NEXT})?${RANK_MORE}`, RANKS2 = `(?:the${SP})?${RANK_NO}${RANK_NEXT}${RANK_MORE}`;
const OFTEN = '(?:\\w{2,12}ly|often|sometimes|always|also|still|now|then|can|may|might|could|will|do|does|are|is|have|has|been|being|tend|tends|to|keep|keeps)';
const WITH = `(?:${SP}(?:with|against)${SP}[^#;:.!?()\\n]{1,40}?)?`;
const PLACES = '(?:swap|switch|trad|exchang|flip|chang|shuffl)\\w{0,4}\\s{1,3}(?:(?:the|their|its)\\s)?(?:places?|spots|positions|ranks|rankings|slots)\\b';
const SWAP = '(?:tak(?:e|es|ing) turns|(?:swap|switch|alternat|flip|rotat|shuffl)\\w{0,4}(?:[- ]flop\\w{0,4})?)';
const MOVE = '(?:shift|mov|chang|vary|vari|fluctuat|oscillat)\\w{0,4}';
const SETTLES = `(?=\\s*(?:[.,;:!?)]|$)|${SP}(?:${OFTEN}|between|among|around|hands|places|spots|positions|back|depending|based|every|all the time)\\b)`;
const SHUFFLE = new RegExp('\\b(?:' + [
  // "trade places with XRP at #3 and #4"
  `${PLACES}(?:${SP}${OFTEN}){0,2}${WITH}(?:${SP}(?:at|for|in|between|among|over)${SP}|\\s{0,3}\\()${RANKS}`,
  // "alternate between #3 and #4", "moves in and out of #3"
  `(?:${SWAP}|${MOVE}|(?:trad|bounc|toggl|jump|hop|hover|drift|cycl|rang|see-?saw)\\w{0,4}|back and forth)(?:${SP}(?:${OFTEN}|back and forth)){0,2}${WITH}${SP}(?:between|among|in and out of)${SP}${RANKS}`,
  `jockey\\w{0,4}${SP}for${SP}positions?${SP}(?:at|in)${SP}${RANKS}`,
  // "flips with XRP for #3", "compete for the #3 spot", "swap at #3 and #4", "swap the #3 and #4 spots"
  `(?:${SWAP}|(?:compet|vie|vying|battl|fight|fought|contend|jockey|jostl|tussl|rac)\\w{0,4})(?:${SP}${OFTEN}){0,2}${WITH}${SP}(?:for|over)${SP}${RANKS}`,
  `flip(?:s|ping)?${SP}[^#;:.!?()\\n]{1,30}?${SP}for${SP}${RANKS}`,
  `${SWAP}(?:${SP}${OFTEN}){0,2}${WITH}${SP}(?:(?:at|in|as)${SP})?${RANKS2}`,
].join('|') + ')|(?<![\\w#])(?:' + [
  // "the #3 and #4 spots shift between USDT and XRP", "Ranks 3-5 shift frequently"
  `(?:${RANKS2}|${RANKS}(?<=${POSN}))(?:${SP}${OFTEN}){0,4}${SP}(?:(?:${SWAP}|${MOVE})${SETTLES}|${SWAP}${SP}with\\b|${PLACES}|(?:up for grabs|contested|interchangeable)\\b)`,
].join('|') + ')', 'gi');
// "Tether (#3) and XRP (#4) often swap places": the ranks sit in the subject, with no verb of their own.
const SWAP_PLACES = /\b(?:swap|switch|trad)\w{0,4}\s{1,3}(?:places|spots|positions)\b/gi;
const SUBJECT_RANKS = new RegExp(`(?:(?:at|for|in)${SP}${RANKS},\\s{0,3})?[^.,;:!?\\n]*$`, 'i');
const HAS_VERB = /\b(?:is|are|was|were|ranks?|ranked|sits?|holds?|stays?|remains?|stands?|comes?|takes?|has|have|while|but|though|although|whereas)\b|['’]s\s+(?:#|at|in|now|currently)/i;
function shuffledSpans(sentence) {
  const s = sentence.replace(/[*_]/g, ' '), spans = [];
  for (const m of s.matchAll(SHUFFLE)) spans.push([m.index, m.index + m[0].length]);
  for (const m of s.matchAll(SWAP_PLACES)) {
    const subject = SUBJECT_RANKS.exec(s.slice(Math.max(0, m.index - 120), m.index))[0];
    if (!HAS_VERB.test(subject)) spans.push([m.index - subject.length, m.index]);
  }
  return spans;
}

function extractClaims(text, index) {
  const mentions = findMentions(text, index);
  const sentences = sentenceBounds(text);
  const claims = [];
  const used = [];
  const overlaps = (s, e) => used.some(([a, b]) => s < b && e > a);
  const push = (c) => { if (overlaps(c.start, c.end)) return; used.push([c.start, c.end]); claims.push(c); };

  let carry = null; // last coin mentioned, for "It trades at $X"
  for (const [ss, se] of sentences) {
    const sentence = text.slice(ss, se);
    const inS = mentions.filter(mn => mn.start >= ss && mn.end <= se);
    const lower = sentence.toLowerCase();
    const dated = sentence.search(AS_OF) >= 0;
    // Text up to `pos` with each coin as one symbol and markdown emphasis gone.
    const plainBefore = (pos) => {
      let out = '', at = Math.max(ss, pos - 400);
      for (const mn of inS) if (mn.start >= at && mn.end <= pos) { out += text.slice(at, mn.start) + '\u0001'; at = mn.end; }
      return (out + text.slice(at, pos)).replace(/[*_]/g, '');
    };
    // "not bitcoin" global sentences: total market cap, dominance, fear & greed
    const isGlobal = /total crypto(currency)? market|the total market|entire (crypto )?market|whole (crypto )?market|global (crypto )?market/.test(lower);

    // Uppercase words that are not known coins ("AI is $0.50") mark a new, unknown subject.
    const unknownSubject = (from, to) => {
      const seg = text.slice(from, to);
      const re = /(?<![\w$])\$?([A-Z][A-Z0-9]{1,9})(?![\w])/g; let u;
      while ((u = re.exec(seg))) {
        const abs = from + u.index;
        if (mentions.some(mn => abs >= mn.start && abs < mn.end)) continue;
        if (index.bySymbol.has(u[1]) && !SYMBOL_STOP.has(u[1])) continue; // a known ticker, e.g. a bracketed restatement
        if (/^(USD|US|USDS|EUR|INR|GBP|ATH|ETF|CMC|I|A)$/.test(u[1])) continue;
        return true;
      }
      return false;
    };
    const coinFor = (pos) => {
      let best = null;
      for (const mn of inS) if (mn.start <= pos) best = mn;
      if (best && unknownSubject(best.end, pos)) return null;
      if (!best) { best = inS.find(mn => mn.start > pos) || null; if (best && (unknownSubject(pos, best.start) || unknownSubject(ss, pos))) best = null; }
      if (!best && carry && unknownSubject(ss, pos)) return null;
      return best ? best : (carry ? { ...carry, carried: true } : null);
    };
    // "#2 Ethereum": a rank token directly before a coin belongs to that coin.
    const coinRight = (end) => inS.find(mn => mn.start >= end && /^[\s:\-–—]*$/.test(text.slice(end, mn.start)) && mn.start - end <= 3) || null;
    const coinLeft = (start) => { let b = null; for (const mn of inS) if (mn.end <= start && start - mn.end <= 25 && /^\s*(\([^)]*\)\s*)?(is|was|sits|ranks?|ranked|holds|at|now|currently|remains|stays|still|the|:|,|\s)*$/i.test(text.slice(mn.end, start))) b = mn; return b; };

    // 1. Fear & Greed index value
    const fgRe = /fear\s*(?:&|and)\s*greed(?: index)?[^.\d]{0,40}?(\d{1,3})(?!\s*%|\d)/i;
    const fg = fgRe.exec(sentence);
    if (fg) {
      const s = ss + fg.index + fg[0].lastIndexOf(fg[1]);
      const tail = text.slice(s + fg[1].length, s + fg[1].length + 12);
      if (!/^\s*(?:–|—|-|to|\/|out of)\s*100|^\s*=/.test(tail) && !SOFT.test(ctx(text, s, s + 2, 50, 20)))
        push({ kind: 'fear_greed', value: Number(fg[1]), start: s, end: s + fg[1].length, raw: fg[1] });
    }

    // 2. Percentages: dominance or % change
    const pctRe = /([+-]?\d+(?:\.\d+)?)\s?%/g;
    let pm;
    while ((pm = pctRe.exec(sentence))) {
      const s = ss + pm.index, e = s + pm[0].length;
      const c = ctx(text, s, e, 70, 50);
      const val = Number(pm[1]);
      if (/dominance|share of the (total )?market|of the total (crypto )?market/.test(c)) {
        if (SOFT.test(ctx(text, s, e, 60, 20))) continue;
        if (/\d\s?%?\s*(?:–|—|-|to|and)\s*$/.test(text.slice(Math.max(0, s - 12), s))) continue; // second half of "40% and 60%"
        const ra = /^\s*(?:–|—|-|to|and)\s*(\d+(?:\.\d+)?)\s?%/.exec(text.slice(e, e + 15)) || /^\s*(?:–|—|-|to|and)\s*(\d+(?:\.\d+)?)/.exec(text.slice(e - 1, e + 12));
        const mn = coinFor(s - ss + ss);
        const coin = mn && mn.coin;
        if (ra) continue; // ranges of dominance are not a claim about now
        if (!coin || coin.symbol === 'BTC' || /bitcoin dominance|btc dominance/.test(c)) push({ kind: 'btc_dominance', value: val, start: s, end: e, raw: pm[0] });
        else if (coin.symbol === 'ETH') push({ kind: 'eth_dominance', value: val, start: s, end: e, raw: pm[0] });
        continue;
      }
      let window = null;
      if (/24[- ]?h(ou)?rs?|today|past day|last day|daily/.test(c)) window = '24h';
      else if (/(7|seven)[- ]?days?|this week|past week|last week|weekly/.test(c)) window = '7d';
      else if (/(30|thirty)[- ]?days?|this month|past month|last month/.test(c)) window = '30d';
      if (!window) continue;
      if (!/(up|down|gain|lost|fell|drop|rose|rise|surge|jump|declin|increas|decreas|change|climb|slid|plung|rall)/.test(c)) continue;
      const mn = coinFor(s - ss + ss);
      if (!mn) continue;
      let v = val;
      if (/(down|lost|fell|drop|declin|decreas|slid|plung)/.test(ctx(text, s, e, 30, 5)) && v > 0) v = -v;
      push({ kind: `change_${window}`, value: v, start: s, end: e, raw: pm[0], mention: mn });
    }

    // 3. Ranks
    const rankRe = /(?:#\s?(\d{1,4})\b|\bno\.\s?(\d{1,4})\b|\bnumber\s(\d{1,4})\b|\b(\d{1,4})(?:st|nd|rd|th)[- ](?:largest|biggest)|\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[- ](?:largest|biggest))|\branked\s(\d{1,4})\b/gi;
    let rm, shuffled = null;
    while ((rm = rankRe.exec(sentence))) {
      const s = ss + rm.index, e = s + rm[0].length;
      shuffled = shuffled || shuffledSpans(sentence);
      if (shuffled.some(([a, b]) => rm.index >= a && rm.index < b) &&
        !mentions.some(mn => mn.start >= e && mn.start - e <= 3 && !text.slice(e, mn.start).trim())) continue; // "#4 XRP" is still a claim
      const c = ctx(text, s, e, 60, 60);
      const isLargest = /largest|biggest/.test(rm[0].toLowerCase());
      const v = rm[1] || rm[2] || rm[3] || rm[4] || rm[6] || ORDINALS[(rm[5] || '').toLowerCase()];
      const right = rm[1] ? coinRight(e) : null;
      const left = !right && rm[1] ? coinLeft(s) : null;
      let mn = right || left;
      if (!mn) {
        if (!isLargest && !/rank|market cap|by market|largest|biggest|position|spot|place|top (five|ten|\d)/.test(c)) continue;
        if (isLargest && /(exchange|blockchain by|chain by tvl|stablecoin|meme|defi|layer)/.test(c)) continue;
        mn = coinFor(s);
      }
      if (!mn) continue;
      const rr = /^\s*(?:–|—|-|to|or)\s*#?\s?(\d{1,4})\b/.exec(text.slice(e, e + 10));
      if (/#?\d{1,4}\s*(?:–|—|-|to|or)\s*$/.test(text.slice(Math.max(0, s - 8), s)) && rm[1]) continue; // second half of "#6–#7"
      if (rr && rm[1] && Number(rr[1]) > Number(v)) { const re2 = e + rr[0].length; push({ kind: 'rank', value: Number(v), low: Number(v), high: Number(rr[1]), start: s, end: re2, raw: text.slice(s, re2), mention: mn }); continue; }
      push({ kind: 'rank', value: Number(v), start: s, end: e, raw: rm[0], mention: mn });
    }

    // 4. Dollar amounts: price, market cap, volume, total market cap
    const usdRe = /(?:\$|US\$|USD\s?)\s?(\d[\d,]*(?:\.\d+)?)\s*(trillion|billion|million|thousand|tn|bn|mn|[TBMKtbmk])?\b|(\d+(?:\.\d+)?)\s?(cents?\b|¢)/g;
    let um;
    while ((um = usdRe.exec(sentence))) {
      const s = ss + um.index, e = s + um[0].replace(/[\s,.]+$/, '').length;
      const value = um[3] ? parseFloat(um[3]) / 100 : parseAmount(um[1], um[2]);
      if (value == null || !isFinite(value)) continue;
      const before = text.slice(Math.max(ss, s - 90), s).toLowerCase();
      const after = text.slice(e, e + 25).toLowerCase();
      if (rangeBefore(text, s)) continue; // second half of a range, handled with the first
      let low = null, high = null, rEnd = e;
      const ra = rangeAfter(text, e);
      if (ra) {
        const sc = um[2] || ra.scale;
        low = parseAmount(um[1] || '0', sc); high = parseAmount(ra.num, ra.scale || um[2]);
        if (um[3]) { low = value; high = parseFloat(ra.num) / 100; }
        if (high != null && low != null && high > low) rEnd = ra.end; else { low = high = null; }
      }
      const left = sentence.slice(0, s - ss), right = text.slice(rEnd, se), tail = text.slice(e, rEnd);
      if (hedged(left, text.slice(s, e), right, tail)) {
        // Only an "as of <date>" may be overruled, and only for one number stated as current. Ranges stay skipped.
        if (!dated || low != null) continue;
        const undated = right.slice(0, 200).replace(AS_OF, ' ');
        if (hedged(left.slice(-400).replace(AS_OF, ' '), text.slice(s, e), undated, '') || !statedAsCurrent(plainBefore(s), undated)) continue;
      }
      const lastKey = (str) => {
        const keys = [
          ['volume_24h', /volume/g],
          ['price', /price|trad(es|ing)( at| near| around)?|priced|costs?|sells? for|changing hands|per coin|per token|at around|sits at|hovering|peg/g],
          ['market_cap', /market cap(italization)?|market capitali[sz]ation|valued at|valuation|capitali[sz]ation/g],
          ['fdv', /fully[- ]diluted( valuation| market cap)?|fdv/g],
          ['total_market_cap', /(?<!\ba |its |their )total crypto(currency)? market( cap(italization)?)?|the total market( cap(italization)?)?|entire (crypto(currency)? )?market( cap)?|whole (crypto )?market|global (crypto )?market( cap)?|overall (crypto )?market( cap)?/g]];
        let best = null, pos = -1;
        for (const [k, re] of keys) { let mm; while ((mm = re.exec(str))) { const end = mm.index + mm[0].length; if (end >= pos) { pos = end; best = k; } } }
        return best;
      };
      let kind = null;
      if (/^\s*(in )?(market cap|market capitali[sz]ation|valuation)/.test(after)) kind = 'market_cap';
      else if (/^\s*(in )?(24[- ]?h(our)?|daily)? ?(trading )?volume/.test(after)) kind = 'volume_24h';
      else if (/^\s*(per|each|a coin|a token)\b/.test(after)) kind = 'price';
      if (!kind) kind = lastKey(before);
      if (!kind) kind = value >= 1e9 ? 'market_cap' : 'price';
      if (kind === 'price' && value >= 1e9) kind = 'market_cap';      // no coin trades above $1B
      if ((kind === 'market_cap' || kind === 'fdv') && value < 1e6) kind = 'price';
      if (/^\s*(peg|per\b)/.test(after)) kind = 'price';
      if (kind === 'total_market_cap' && /its market cap|market cap of (around|about|roughly)?\s*$/.test(before) && inS.length && !/total|entire|whole|global|overall/.test(before.slice(-25))) kind = 'market_cap';
      const rng = low != null ? { low, high, value: (low + high) / 2, end: rEnd } : { value, end: e };
      if (rng.low != null && kind === 'price' && rng.high >= 1e9) kind = 'market_cap';
      if (kind === 'total_market_cap') { push({ kind, value: rng.value, low: rng.low, high: rng.high, start: s, end: rng.end, raw: text.slice(s, rng.end) }); continue; }
      if (isGlobal && kind === 'market_cap' && !inS.length) { push({ kind: 'total_market_cap', value: rng.value, low: rng.low, high: rng.high, start: s, end: rng.end, raw: text.slice(s, rng.end) }); continue; }
      const mn = coinFor(s - ss + ss);
      if (!mn) continue;
      push({ kind, value: rng.value, low: rng.low, high: rng.high, start: s, end: rng.end, raw: text.slice(s, rng.end), mention: mn });
    }

    // 5. Supply: "19.8 million BTC", "circulating supply of 120 million", "max supply of 21 million"
    const supRe = /(\d[\d,]*(?:\.\d+)?)\s*(trillion|billion|million|thousand|tn|bn|mn|[BMK])?\b(?:\s+(?:coins|tokens|([A-Z]{2,10})\b))?/g;
    let sm;
    while ((sm = supRe.exec(sentence))) {
      const s = ss + sm.index, e = s + sm[0].trimEnd().length;
      if (text[s - 1] === '$' || /\$\s?$/.test(text.slice(Math.max(0, s - 4), s))) continue;
      if (/%/.test(text.slice(e, e + 2))) continue;
      const near = ctx(text, s, e, 50, 25);
      const sBefore = text.slice(Math.max(0, s - 50), s).toLowerCase();
      const sAfter = text.slice(e, e + 30).toLowerCase();
      const maxRe = /(max(imum)? supply|hard[- ]?cap(ped)?|capped at|will ever exist|fixed supply|total of)/g;
      const circRe = /(circulating|in circulation|currently .{0,20}supply|have been mined|mined so far|already)/g;
      const lastPos = (re, str) => { let p = -1, mm; while ((mm = re.exec(str))) p = mm.index + mm[0].length; return p; };
      let isMax, isCirc;
      if (/^\s*(are |is |have been |has been )?(already |currently )?(in circulation|in circulating|circulating|mined|issued)/.test(sAfter)) { isCirc = true; isMax = false; }
      else if (/^\s*(will ever exist|max(imum)?|cap\b|hard[- ]?cap|total supply|supply cap)/.test(sAfter)) { isMax = true; isCirc = false; }
      else { const pm = lastPos(maxRe, sBefore), pc = lastPos(circRe, sBefore); isMax = pm > pc; isCirc = pc > pm || (!isMax && /supply/.test(near)); }
      if (!isMax && !isCirc && !sm[3]) continue;
      if (!sm[2] && !sm[3] && !/supply/.test(near)) continue;
      if (!sm[2] && !sm[3] && /^20\d\d,?$/.test(sm[1])) continue; // the year in "As of mid-2025, Bitcoin has a supply of..."
      let value = parseAmount(sm[1], sm[2]);
      let low = null, high = null;
      const rb = rangeBefore(text, s);
      if (rb) { low = parseAmount(rb.num, rb.scale || sm[2]); high = value; if (!(low < high)) { low = high = null; } else value = (low + high) / 2; }
      if (!sm[2] && !sm[3] && rangeAfter(text, s + sm[1].length)) continue; // first half of "59-60 billion"
      if (value == null || value < 1000) continue;
      let mn = coinFor(s - ss + ss);
      if (sm[3]) { const c2 = index.bySymbol.get(sm[3]); if (c2) mn = { coin: c2, text: sm[3], via: 'ticker' }; }
      if (!mn) continue;
      const st = low != null ? rb.start : s;
      push({ kind: isMax ? 'max_supply' : 'circulating_supply', value, low, high, start: st, end: e, raw: text.slice(st, e).trim(), mention: mn });
    }

    if (inS.length) carry = inS[inS.length - 1];
  }
  return { claims: claims.sort((a, b) => a.start - b.start), mentions };
}

module.exports = { extractClaims, buildIndex, findMentions, parseAmount, PAST };

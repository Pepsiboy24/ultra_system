/**
 * Typo-tolerant menu matching (deterministic safety net).
 *
 * The AI parser is the primary matcher. This module runs AFTER it to rescue
 * what it missed: misspellings ("chiken shwarma"), spacing ("chickenshawarma"),
 * plurals, and filler words ("abeg i wan 2 coke"). It never guesses silently:
 *   - one clear winner  -> 'matched'   (customer still sees the order summary
 *                                       and must press Confirm)
 *   - a few close ones  -> 'ambiguous' (bot asks "which one?", existing flow)
 *   - nothing close     -> left as 'no_match'
 */

const NUMBER_WORDS = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10
};

// Polite/Pidgin filler that is not part of a dish name.
const FILLER_RE = new RegExp(
  '\\b(' + [
    'hi', 'hello', 'hey', 'good morning', 'good afternoon', 'good evening',
    'abeg', 'pls', 'plz', 'please', 'kindly', 'thanks', 'thank you', 'thx',
    "i'd like to", 'i would like to', 'i will like to', "i'll like to",
    'i would love to', "i'd love to", 'i will love to',
    'i want to', 'i will want to', 'i want', 'i wan',
    'i would like', 'i will like', "i'd like", "i'll like",
    'i need', 'make i get',
    'can i get', 'can i have', 'could i get', 'could i have', 'let me get',
    'give me', 'get me', 'bring', 'send', 'i dey want', 'na',
    'orde+r', 'ordr', 'order'
  ].join('|') + ')\\b', 'gi'
);

const QUESTION_RE = /\?|\b(how much|price|cost|open|close|closing|deliver|delivery|available|do you|are you|what|when|where|which|why|how long)\b/i;

function normalize(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Damerau-Levenshtein (optimal string alignment) edit distance. */
function distance(a, b) {
  const al = a.length, bl = b.length;
  if (!al) return bl;
  if (!bl) return al;
  const d = Array.from({ length: al + 1 }, () => new Array(bl + 1).fill(0));
  for (let i = 0; i <= al; i++) d[i][0] = i;
  for (let j = 0; j <= bl; j++) d[0][j] = j;
  for (let i = 1; i <= al; i++) {
    for (let j = 1; j <= bl; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[al][bl];
}

function similarity(a, b) {
  if (a === b) return 1;
  return 1 - distance(a, b) / Math.max(a.length, b.length);
}

/** Word-level similarity. Very short words must match exactly (no wild guesses). */
function tokenSim(a, b) {
  if (a === b) return 1;
  if (a.length <= 3 || b.length <= 3) return 0;
  const s = similarity(a, b);
  return s >= 0.7 ? s : 0;
}

function bestSim(token, others) {
  let best = 0;
  for (const o of others) best = Math.max(best, tokenSim(token, o));
  return best;
}

function scoreItem(termTokens, itemName) {
  const itemTokens = normalize(itemName).split(' ').filter(Boolean);
  if (!itemTokens.length || !termTokens.length) return 0;
  const termScore = termTokens.reduce((s, t) => s + bestSim(t, itemTokens), 0) / termTokens.length;
  const itemCover = itemTokens.reduce((s, t) => s + bestSim(t, termTokens), 0) / itemTokens.length;
  let score = 0.65 * termScore + 0.35 * itemCover;
  // Handles missing/extra spaces: "chickenshawarma" vs "chicken shawarma".
  const full = similarity(termTokens.join(''), itemTokens.join(''));
  if (full >= 0.85) score = Math.max(score, full);
  return score;
}

/**
 * Match one free-text term against the menu.
 * @returns {{outcome:'matched',product:Object}|{outcome:'ambiguous',candidates:Object[]}|{outcome:'no_match'}}
 */
function matchTerm(term, menu) {
  const termTokens = normalize(term).split(' ').filter(Boolean);
  const pool = (Array.isArray(menu) ? menu : []).filter(m => m && m.is_available !== false);
  if (!termTokens.length || !pool.length) return { outcome: 'no_match' };

  const scored = pool
    .map(m => ({ m, score: scoreItem(termTokens, m.name) }))
    .sort((x, y) => y.score - x.score);
  const best = scored[0];
  const second = scored[1];
  if (!best || best.score < 0.6) return { outcome: 'no_match' };

  if (best.score >= 0.8 && (!second || best.score - second.score >= 0.08)) {
    return { outcome: 'matched', product: best.m };
  }
  const close = scored.filter(s => s.score >= 0.6 && best.score - s.score <= 0.12).slice(0, 3);
  if (close.length >= 2) return { outcome: 'ambiguous', candidates: close.map(s => s.m) };
  if (best.score >= 0.7) return { outcome: 'matched', product: best.m };
  return { outcome: 'no_match' };
}

/** Split a message into [{term, quantity}] clauses. */
function extractClauses(message) {
  const clauses = String(message || '')
    .toLowerCase()
    .split(/[,;\n+&]|\band\b|\bplus\b|\bwith\b/)
    .map(c => c.replace(FILLER_RE, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const out = [];
  for (let clause of clauses) {
    let quantity = 1;
    let m = clause.match(/^(\d{1,2})\s*(?:x|pcs|pc|pieces?|plates?|portions?|packs?|bottles?|cups?)?\s+(.*)$/);
    if (m) { quantity = parseInt(m[1], 10); clause = m[2]; }
    else if ((m = clause.match(/^x\s*(\d{1,2})\s+(.*)$/))) { quantity = parseInt(m[1], 10); clause = m[2]; }
    else if ((m = clause.match(/^(.*?)\s+x\s*(\d{1,2})$/))) { quantity = parseInt(m[2], 10); clause = m[1]; }
    else if ((m = clause.match(/^(one|two|three|four|five|six|seven|eight|nine|ten)\s+(.*)$/))) { quantity = NUMBER_WORDS[m[1]]; clause = m[2]; }
    else if ((m = clause.match(/^(?:a|an)\s+(.*)$/))) { clause = m[1]; }
    clause = clause.replace(/^(?:to|of|the|some|my)\s+/i, ' ');
    clause = clause.replace(/\b(of|the|some|my)\b/g, ' ').replace(/\s+/g, ' ').trim();
    if (clause.length >= 3 && quantity >= 1 && quantity <= 50) out.push({ term: clause, quantity });
  }
  return out;
}

function applyMatch(base, res) {
  if (res.outcome === 'matched') {
    return { ...base, outcome: 'matched', product_id: res.product.id, candidates: [] };
  }
  if (res.outcome === 'ambiguous') {
    return { ...base, outcome: 'ambiguous', product_id: null, candidates: res.candidates.map(c => c.id) };
  }
  return base;
}


/** Re-try one 'no_match' item: as given, then with filler/quantity stripped. */
function rescueTerm(item, menu) {
  let res = matchTerm(item.term, menu);
  let base = item;
  if (res.outcome === 'no_match') {
    const cleaned = extractClauses(item.term);
    if (cleaned.length === 1) {
      res = matchTerm(cleaned[0].term, menu);
      if (cleaned[0].quantity > 1 && (!item.quantity || item.quantity === 1)) {
        base = { ...item, quantity: cleaned[0].quantity };
      }
    }
  }
  return applyMatch(base, res);
}

/**
 * Rescue pass over a normalized parse ({ items }).
 *  1. Any 'no_match' term the AI gave up on is re-tried with fuzzy matching.
 *  2. If the AI found nothing at all and the message does not look like a
 *     question, the message itself is split into clauses and fuzzy-matched.
 */
/** Return top candidate scores for safe, opt-in diagnostics (0..1). */
function diagnose(message, menu, limit = 5) {
  const clauses = extractClauses(message);
  return clauses.map(clause => ({
    term: clause.term,
    quantity: clause.quantity,
    candidates: (Array.isArray(menu) ? menu : [])
      .filter(item => item && item.is_available !== false)
      .map(item => ({ product_id: item.id, name: item.name, score: Number(scoreItem(normalize(clause.term).split(' ').filter(Boolean), item.name).toFixed(3)) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  }));
}

function rescue(result, message, menu) {
  const items = (result && Array.isArray(result.items)) ? result.items : [];
  const rescued = items.map(it => (it.outcome === 'no_match' ? rescueTerm(it, menu) : it));

  if (rescued.length > 0) return { items: rescued };
  if (QUESTION_RE.test(String(message || ''))) return { items: rescued };

  const fromText = extractClauses(message).map(c => {
    const base = { term: c.term, outcome: 'no_match', quantity: c.quantity, modifiers: [], product_id: null, candidates: [], suggested_category: null };
    return applyMatch(base, matchTerm(c.term, menu));
  });
  // Only trust the text pass if at least one clause really matched; otherwise
  // it was chit-chat and the normal "couldn't match" / Q&A path should run.
  if (!fromText.some(i => i.outcome === 'matched' || i.outcome === 'ambiguous')) return { items: rescued };
  return { items: fromText };
}

module.exports = { normalize, distance, matchTerm, extractClauses, diagnose, rescue };

// Answer checking for open questions. Shared by the server (Node) and the browser.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BrainyAnswer = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const NUMBER_WORDS = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
    seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, hundred: 100,
  };

  function normalize(text) {
    let s = String(text || '')
      .normalize('NFD').replace(/[̀-ͯ]/g, '') // strip accents
      .toLowerCase()
      .replace(/(\d),(?=\d{3}\b)/g, '$1')                // 3,600 -> 3600
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9. ]+/g, ' ')
      .replace(/\.(?!\d)/g, ' ')                         // keep decimal points only
      .replace(/\s+/g, ' ')
      .trim();
    s = s.replace(/^(the|a|an) /, '');
    if (Object.prototype.hasOwnProperty.call(NUMBER_WORDS, s)) s = String(NUMBER_WORDS[s]);
    return s;
  }

  function levenshtein(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  }

  // How many typos we forgive, based on the length of the accepted answer.
  function tolerance(target) {
    if (/\d/.test(target)) return 0;  // numbers must be exact
    if (target.length <= 4) return 0;  // short answers (Ag, Ra, Lima) must be exact
    if (target.length <= 8) return 1;
    return 2;
  }

  function isCorrect(guess, question) {
    const g = normalize(guess);
    if (!g) return false;
    const accepted = [question.answer].concat(question.accept || []).map(normalize).filter(Boolean);
    for (const t of accepted) {
      if (g === t) return true;
      const gc = g.replace(/ /g, ''), tc = t.replace(/ /g, '');
      if (gc === tc) return true;
      if (levenshtein(gc, tc) <= tolerance(tc)) return true;
    }
    return false;
  }

  return { normalize, isCorrect, levenshtein };
});

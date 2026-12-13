const fs = require('fs');
const path = require('path');

const BANK_PATH = path.join(__dirname, '..', 'data', 'questions.json');
const bank = JSON.parse(fs.readFileSync(BANK_PATH, 'utf8')).questions;
const choiceQs = bank.filter((q) => q.type === 'choice');
const openQs = bank.filter((q) => q.type === 'open');

const QUIZ_LENGTH = 10;
const OPEN_PER_QUIZ = 3; // the other 7 are multiple choice

// Seeded random so everyone gets the same daily questions.
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function shuffle(arr, rand = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Turns a bank entry into a playable question with its options shuffled.
function prepare(q, rand) {
  const out = { id: q.id, type: q.type, category: q.category, question: q.question, answer: q.answer };
  if (q.type === 'choice') {
    out.options = shuffle(q.options, rand);
    out.correctIndex = out.options.indexOf(q.answer);
  } else {
    out.accept = q.accept || [];
  }
  return out;
}

function pickFrom(pool, n, exclude, rand) {
  let candidates = pool.filter((q) => !exclude.has(q.id));
  if (candidates.length < n) candidates = pool; // bank exhausted for this room: allow repeats
  return shuffle(candidates, rand).slice(0, n);
}

// 10 random questions for a live match. `used` is a Set of ids already seen in this room.
function pickMatchQuestions(used = new Set()) {
  const picked = [
    ...pickFrom(choiceQs, QUIZ_LENGTH - OPEN_PER_QUIZ, used),
    ...pickFrom(openQs, OPEN_PER_QUIZ, used),
  ];
  picked.forEach((q) => used.add(q.id));
  return shuffle(picked).map((q) => prepare(q));
}

// Same 10 questions for everyone on a given date (YYYY-MM-DD).
function dailyQuestions(dateStr) {
  const rand = mulberry32(hashString('brainy-daily-' + dateStr));
  const picked = [
    ...shuffle(choiceQs, rand).slice(0, QUIZ_LENGTH - OPEN_PER_QUIZ),
    ...shuffle(openQs, rand).slice(0, OPEN_PER_QUIZ),
  ];
  return shuffle(picked, rand).map((q) => prepare(q, rand));
}

module.exports = { bank, pickMatchQuestions, dailyQuestions, QUIZ_LENGTH };

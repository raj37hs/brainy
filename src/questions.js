const fs = require('fs');
const path = require('path');

const BANK_PATH = path.join(__dirname, '..', 'data', 'questions.json');
const bank = JSON.parse(fs.readFileSync(BANK_PATH, 'utf8')).questions;
const QUIZ_LENGTH = 10;
const OPEN_PER_QUIZ = 3; // the other 7 are multiple choice
// Difficulty mix for every 10-question quiz: mostly medium and hard, with an occasional easy one.
const DIFFICULTY_MIX = { easy: 1, medium: 5, hard: 4 };

// Pools by type and difficulty, e.g. pools.choice.hard
const pools = { choice: { easy: [], medium: [], hard: [] }, open: { easy: [], medium: [], hard: [] } };
for (const q of bank) pools[q.type][q.difficulty || 'medium'].push(q);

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
  const out = { id: q.id, type: q.type, difficulty: q.difficulty, category: q.category, question: q.question, answer: q.answer };
  if (q.type === 'choice') {
    out.options = shuffle(q.options, rand);
    out.correctIndex = out.options.indexOf(q.answer);
  } else {
    out.accept = q.accept || [];
  }
  return out;
}

// Builds the 10 "slots" of a quiz: which type and difficulty each question should be.
function quizPlan(rand) {
  const diffs = shuffle(Object.entries(DIFFICULTY_MIX).flatMap(([d, n]) => Array(n).fill(d)), rand);
  const types = shuffle([...Array(QUIZ_LENGTH - OPEN_PER_QUIZ).fill('choice'), ...Array(OPEN_PER_QUIZ).fill('open')], rand);
  return types.map((type, i) => ({ type, difficulty: diffs[i] }));
}

// Picks one question for a slot, avoiding ids in `exclude`. Falls back to neighbouring
// difficulties if a pool runs dry, and finally allows repeats.
function pickOne(slot, exclude, rand) {
  const order = { easy: ['easy', 'medium', 'hard'], medium: ['medium', 'hard', 'easy'], hard: ['hard', 'medium', 'easy'] }[slot.difficulty];
  for (const d of order) {
    const options = pools[slot.type][d].filter((q) => !exclude.has(q.id));
    if (options.length) return options[Math.floor(rand() * options.length)];
  }
  const all = pools[slot.type][slot.difficulty];
  return all[Math.floor(rand() * all.length)];
}

function buildQuiz(used, rand = Math.random) {
  const picked = [];
  const taken = new Set(used);
  for (const slot of quizPlan(rand)) {
    const q = pickOne(slot, taken, rand);
    taken.add(q.id);
    picked.push(q);
  }
  return picked;
}

// 10 questions for a live match. `used` is a Set of ids already seen in this room.
function pickMatchQuestions(used = new Set()) {
  if (used.size > bank.length * 0.8) used.clear(); // played almost everything: start over
  const picked = buildQuiz(used);
  picked.forEach((q) => used.add(q.id));
  return picked.map((q) => prepare(q));
}

// Same 10 questions for everyone on a given date (YYYY-MM-DD).
function dailyQuestions(dateStr) {
  const rand = mulberry32(hashString('brainy-daily-' + dateStr));
  return buildQuiz(new Set(), rand).map((q) => prepare(q, rand));
}

module.exports = { bank, pickMatchQuestions, dailyQuestions, QUIZ_LENGTH };

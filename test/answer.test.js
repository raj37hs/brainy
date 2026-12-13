const assert = require('assert');
const { isCorrect } = require('../shared/answer');
const { bank } = require('../src/questions');

const q = (answer, accept = []) => ({ answer, accept });
const cases = [
  ['paris', q('Paris'), true],
  ['  PARIS ', q('Paris'), true],
  ['Pariss', q('Paris'), true],              // one typo on a 5-letter word
  ['Londn', q('Paris'), false],
  ['the beatles', q('The Beatles', ['Beatles']), true],
  ['Beetles', q('The Beatles', ['Beatles']), true],
  ['Mount Everest', q('Mount Everest', ['Everest']), true],
  ['everest', q('Mount Everest', ['Everest']), true],
  ['brasilia', q('Brasília'), true],         // accents ignored
  ['shakespear', q('William Shakespeare', ['Shakespeare']), true],
  ['six', q('6', ['Six']), true],
  ['6', q('6', ['Six']), true],
  ['7', q('6', ['Six']), false],             // numbers must be exact
  ['3,600', q('3600'), true],
  ['3500', q('3600'), false],
  ['Au', q('Ag'), false],                    // short answers must be exact
  ['ag', q('Ag'), true],
  ['', q('Paris'), false],
  ['J.R.R. Tolkien', q('J. R. R. Tolkien', ['Tolkien']), true],
  ['jrr tolkien', q('J. R. R. Tolkien', ['Tolkien', 'JRR Tolkien']), true],
  ['spongebob', q('SpongeBob SquarePants', ['SpongeBob']), true],
  ['Mars', q('Venus'), false],
];
for (const [guess, question, expected] of cases) {
  assert.strictEqual(isCorrect(guess, question), expected, `${JSON.stringify(guess)} vs ${question.answer}`);
}

// Every open question must accept its own answer and aliases.
for (const item of bank.filter((x) => x.type === 'open')) {
  for (const a of [item.answer, ...item.accept]) assert.ok(isCorrect(a, item), `${item.id} rejects ${a}`);
}
// Every choice question has 4 distinct options including the answer.
for (const item of bank.filter((x) => x.type === 'choice')) {
  assert.strictEqual(new Set(item.options).size, 4, item.id);
  assert.ok(item.options.includes(item.answer), item.id);
}
assert.ok(bank.length > 1000, 'bank should have 1000+ questions');
for (const item of bank) assert.ok(['easy', 'medium', 'hard'].includes(item.difficulty), item.id + ' needs a difficulty');
// Every quiz follows the 1 easy / 5 medium / 4 hard mix.
const { pickMatchQuestions, dailyQuestions } = require('../src/questions');
for (let i = 0; i < 50; i++) {
  const quiz = pickMatchQuestions();
  const n = (d) => quiz.filter((q) => q.difficulty === d).length;
  assert.deepStrictEqual([n('easy'), n('medium'), n('hard')], [1, 5, 4]);
  assert.strictEqual(new Set(quiz.map((q) => q.id)).size, 10, 'no repeats within a quiz');
}
for (const [level, mix] of Object.entries(require('../src/questions').MIXES)) {
  for (let i = 0; i < 30; i++) {
    const quiz = pickMatchQuestions(new Set(), level);
    const n = (d) => quiz.filter((q) => q.difficulty === d).length;
    assert.deepStrictEqual([n('easy'), n('medium'), n('hard')], [mix.easy, mix.medium, mix.hard], level);
  }
}
assert.deepStrictEqual(dailyQuestions('2026-12-13').map((q) => q.id), dailyQuestions('2026-12-13').map((q) => q.id), 'daily is stable');
console.log(`answer tests passed (${cases.length} cases, ${bank.length} questions checked)`);

// End-to-end: private lobby, full 10-question match, rematch, matchmaking, forfeit.
process.env.BRAINY_FAST = '1';
const assert = require('assert');
const { io: Client } = require('socket.io-client');
const { server } = require('../server');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const once = (s, ev) => new Promise((r) => s.once(ev, r));
const emitAck = (s, ev, data) => new Promise((r) => s.emit(ev, data, r));

function bot(url, behavior) {
  const s = Client(url, { forceNew: true, transports: ['websocket'] });
  s.on('game:question', (q) => {
    // default bot picks the first option or types "paris"; 'silent' never answers
    if (behavior === 'silent') return;
    setTimeout(() => s.emit('answer', { index: q.index, answer: q.type === 'choice' ? 0 : 'paris' }), 50);
  });
  return s;
}

(async () => {
  await new Promise((r) => server.listen(0, r));
  const url = `http://localhost:${server.address().port}`;

  // ---- Private lobby ----
  const host = bot(url), guest = bot(url);
  await Promise.all([once(host, 'connect'), once(guest, 'connect')]);
  const created = await emitAck(host, 'lobby:create', { name: 'Hosty' });
  assert.ok(created.ok && /^[A-Z0-9]{6}$/.test(created.code));
  const badStart = await emitAck(host, 'lobby:start', {});
  assert.strictEqual(badStart.ok, false, 'cannot start alone');
  const joined = await emitAck(guest, 'lobby:join', { code: created.code.toLowerCase(), name: 'Guesty' });
  assert.ok(joined.ok, 'guest joins with lowercase code');
  const third = bot(url); await once(third, 'connect');
  assert.strictEqual((await emitAck(third, 'lobby:join', { code: created.code, name: 'X' })).ok, false, 'lobby full');
  assert.strictEqual((await emitAck(guest, 'lobby:start', {})).ok, false, 'guest cannot start');

  const questionsSeen = [];
  let revealSawNoAnswerEarly = true;
  host.on('game:question', (q) => { questionsSeen.push(q); if ('answer' in q || 'correctIndex' in q) revealSawNoAnswerEarly = false; });
  const over = once(host, 'game:over');
  const guestSawQs = [];
  guest.on('game:question', (q) => guestSawQs.push(q.question));
  assert.ok((await emitAck(host, 'lobby:start', {})).ok);
  const result = await over;
  assert.strictEqual(questionsSeen.length, 10, '10 questions');
  assert.deepStrictEqual(questionsSeen.map((q) => q.question), guestSawQs, 'both players get the same quiz');
  assert.ok(revealSawNoAnswerEarly, 'answers never sent with the question');
  assert.strictEqual(questionsSeen.filter((q) => q.type === 'open').length, 3);
  assert.ok(questionsSeen.filter((q) => q.type === 'choice').every((q) => q.options.length === 4 && q.durationMs === 1500));
  assert.strictEqual(result.players.length, 2);
  console.log('private match ok:', result.players.map((p) => `${p.name}=${p.score}`).join(' '), 'winner', result.winnerId ? 'decided' : 'draw');

  // ---- Rematch ----
  const secondStart = once(host, 'game:countdown');
  host.emit('rematch'); await wait(50); guest.emit('rematch');
  await secondStart;
  await once(host, 'game:question');
  // ---- Forfeit: guest disconnects mid-game ----
  const forfeit = once(host, 'game:over');
  guest.disconnect();
  const f = await forfeit;
  assert.ok(f.forfeit && f.winnerId === host.id, 'host wins by forfeit');
  console.log('rematch + forfeit ok');

  // ---- Online matchmaking ----
  const a = bot(url), b = bot(url, 'silent');
  await Promise.all([once(a, 'connect'), once(b, 'connect')]);
  const matched = Promise.all([once(a, 'queue:matched'), once(b, 'queue:matched')]);
  await emitAck(a, 'queue:join', { name: 'Ann' });
  await emitAck(b, 'queue:join', { name: 'Ben' });
  const [ma, mb] = await matched;
  assert.strictEqual(ma.code, mb.code, 'matched into same room');
  const reveal = await once(a, 'game:reveal');
  assert.strictEqual(reveal.results[b.id].answer, null, 'silent player times out');
  assert.strictEqual(reveal.results[b.id].points, 0);
  console.log('matchmaking + timeout ok');

  for (const s of [host, third, a, b]) s.disconnect();
  server.close();
  io_exit();
})().catch((e) => { console.error(e); process.exit(1); });

function io_exit() { console.log('match tests passed'); process.exit(0); }

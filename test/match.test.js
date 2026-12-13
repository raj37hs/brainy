// End-to-end: private lobby, full 10-question match, rematch, matchmaking, forfeit.
process.env.BRAINY_FAST = '1';
const assert = require('assert');
const { io: Client } = require('socket.io-client');
const { server } = require('../server');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const once = (s, ev) => new Promise((r) => s.once(ev, r));
const emitAck = (s, ev, data) => new Promise((r) => s.emit(ev, data, r));

let botN = 0;
function bot(url, behavior, sessionId = 'testbot' + (++botN) + Date.now()) {
  const s = Client(url, { forceNew: true, transports: ['websocket'], auth: { sessionId } });
  s.sid = sessionId;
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
  // (capacity limits are covered by the group lobby test below)
  assert.strictEqual((await emitAck(guest, 'lobby:start', {})).ok, false, 'guest cannot start');
  assert.strictEqual((await emitAck(guest, 'lobby:level', { level: 'easy' })).ok, false, 'guest cannot pick difficulty');
  assert.strictEqual((await emitAck(host, 'lobby:level', { level: 'silly' })).ok, false, 'unknown difficulty rejected');
  assert.ok((await emitAck(host, 'lobby:level', { level: 'hard' })).ok, 'host picks Brainy mode');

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
  assert.strictEqual(questionsSeen.filter((q) => q.difficulty === 'hard').length, 7, 'Brainy mode has 7 hard questions');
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
  assert.ok(f.forfeit && f.winnerId === host.sid, 'host wins by forfeit');
  console.log('rematch + forfeit ok');

  // ---- Group lobby: up to 6 players ----
  const g = [];
  for (let i = 0; i < 7; i++) { const b = bot(url); await once(b, 'connect'); g.push(b); }
  const glob = await emitAck(g[0], 'lobby:create', { name: 'P0' });
  for (let i = 1; i < 6; i++) assert.ok((await emitAck(g[i], 'lobby:join', { code: glob.code, name: 'P' + i })).ok, 'player ' + i + ' joins');
  const seventh = await emitAck(g[6], 'lobby:join', { code: glob.code, name: 'P6' });
  assert.ok(!seventh.ok && /full/.test(seventh.error), '7th player is turned away');
  const seen = g.slice(0, 6).map(() => []);
  g.slice(0, 6).forEach((b, i) => b.on('game:question', (q) => seen[i].push(q.question)));
  const groupOver = once(g[0], 'game:over');
  assert.ok((await emitAck(g[0], 'lobby:start', {})).ok, 'host starts 6-player game');
  await once(g[5], 'game:question');
  g[5].emit('room:leave'); // someone leaves mid-game; the rest carry on
  const go = await groupOver;
  assert.strictEqual(seen[0].length, 10, 'group game runs all 10 questions');
  for (let i = 1; i < 5; i++) assert.deepStrictEqual(seen[i], seen[0], 'everyone gets the same questions');
  assert.strictEqual(go.ranking.length, 5, 'ranking covers the 5 remaining players');
  assert.ok(go.winnerIds.length >= 1 && !go.forfeit);
  // Host leaves after the game: someone else becomes host and can start again; late joiner can come in.
  const stateAfter = new Promise((r) => g[1].on('room:state', (x) => { if (!x.players.some((p) => p.id === g[0].sid)) r(x); }));
  await wait(100);
  g[0].emit('room:leave');
  const st = await stateAfter;
  assert.ok(st.players.some((p) => p.isHost), 'a new host is chosen');
  assert.ok((await emitAck(g[6], 'lobby:join', { code: glob.code, name: 'Late' })).ok, 'late friend joins between games');
  const newHost = g.slice(1, 5).find((b) => st.players.find((p) => p.isHost && p.id === b.sid));
  const again = once(g[6], 'game:countdown');
  assert.ok((await emitAck(newHost, 'lobby:start', {})).ok, 'new host starts the next game');
  await again;
  g.forEach((b) => b.disconnect());
  console.log('group lobby ok');

  // ---- Host switches apps (connection drops) and comes back: lobby survives ----
  const h2 = bot(url, undefined, 'host-away-test-1');
  await once(h2, 'connect');
  const lob = await emitAck(h2, 'lobby:create', { name: 'Away' });
  h2.disconnect();
  await wait(300);
  const friend = bot(url); await once(friend, 'connect');
  assert.ok((await emitAck(friend, 'lobby:join', { code: lob.code, name: 'Pal' })).ok, 'friend can join while host is away');
  const h2b = bot(url, undefined, 'host-away-test-1');
  const sess = await once(h2b, 'session');
  assert.strictEqual(sess.roomCode, lob.code, 'host is put back in the same lobby');
  // mid-game drop + return gets the current question again
  assert.ok((await emitAck(h2b, 'lobby:start', {})).ok);
  await once(friend, 'game:question');
  friend.disconnect();
  await wait(200);
  const friendBack = bot(url, 'silent', friend.sid);
  const resumed = await once(friendBack, 'game:question');
  assert.ok(resumed.resumed && resumed.durationMs <= 1500, 'returning player resumes the current question');
  h2b.disconnect(); friendBack.disconnect();
  // Seat expires if they never come back
  const h3 = bot(url); await once(h3, 'connect');
  const lob3 = await emitAck(h3, 'lobby:create', { name: 'Gone' });
  h3.disconnect();
  await wait(1900);
  const late = bot(url); await once(late, 'connect');
  assert.strictEqual((await emitAck(late, 'lobby:join', { code: lob3.code, name: 'Late' })).ok, false, 'abandoned lobby closes');
  late.disconnect();
  console.log('reconnect ok');

  // ---- Online matchmaking ----
  const a = bot(url), b = bot(url, 'silent');
  await Promise.all([once(a, 'connect'), once(b, 'connect')]);
  const matched = Promise.all([once(a, 'queue:matched'), once(b, 'queue:matched')]);
  await emitAck(a, 'queue:join', { name: 'Ann' });
  await emitAck(b, 'queue:join', { name: 'Ben' });
  const [ma, mb] = await matched;
  assert.strictEqual(ma.code, mb.code, 'matched into same room');
  const reveal = await once(a, 'game:reveal');
  assert.strictEqual(reveal.results[b.sid].answer, null, 'silent player times out');
  assert.strictEqual(reveal.results[b.sid].points, 0);
  console.log('matchmaking + timeout ok');

  for (const s of [host, third, a, b]) s.disconnect();
  server.close();
  io_exit();
})().catch((e) => { console.error(e); process.exit(1); });

function io_exit() { console.log('match tests passed'); process.exit(0); }

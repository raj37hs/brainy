const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');
const { Room, rooms, cleanName, findRoomFor } = require('./src/rooms');
const { bank, dailyQuestions } = require('./src/questions');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  // Mobile browsers pause background tabs; give them a little longer before
  // the connection is considered dead. Seats are also held (see rooms.js).
  pingInterval: 20000,
  pingTimeout: 30000,
});

app.use(express.static(path.join(__dirname, 'public')));
app.use('/shared', express.static(path.join(__dirname, 'shared')));

// Invite links look like /join/ABC123 and load the same single-page app.
app.get('/join/:code', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.get('/api/ergadx-config', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(require('./src/ergadx-config')());
});

app.get('/api/daily', (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '')
    ? req.query.date
    : new Date().toISOString().slice(0, 10);
  res.json({ date, questions: dailyQuestions(date) });
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, questions: bank.length, rooms: rooms.size, waiting: queue.length });
});

// ---- Matchmaking queue for "Challenge online" ----
let queue = []; // [{ socket, name }]

function leaveQueue(socket) {
  queue = queue.filter((entry) => entry.socket.data.sid !== socket.data.sid);
}

function tryMatch() {
  queue = queue.filter((e) => e.socket.connected);
  while (queue.length >= 2) {
    const a = queue.shift();
    const b = queue.shift();
    const room = new Room(io, 'online');
    room.addPlayer(a.socket, a.name, true);
    room.addPlayer(b.socket, b.name, false);
    io.to(room.channel).emit('queue:matched', { code: room.code });
    room.startGame();
  }
}

function leaveEverything(socket) {
  leaveQueue(socket);
  const room = findRoomFor(socket.data.sid);
  if (room) room.removePlayer(socket.data.sid, 'left');
}

// Each browser tab sends a session id it keeps for its lifetime, so a player who
// switches apps and comes back is recognised and put back in their lobby or game.
io.use((socket, next) => {
  const sid = socket.handshake.auth && socket.handshake.auth.sessionId;
  socket.data.sid = typeof sid === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(sid) ? sid : crypto.randomUUID();
  next();
});

io.on('connection', (socket) => {
  const sid = socket.data.sid;
  const existing = findRoomFor(sid);
  if (existing) existing.reattach(sid, socket);
  socket.emit('session', { id: sid, roomCode: existing ? existing.code : null });

  socket.on('lobby:create', ({ name } = {}, ack = () => {}) => {
    leaveEverything(socket);
    const room = new Room(io, 'private');
    room.addPlayer(socket, name, true);
    ack({ ok: true, code: room.code, you: sid });
  });

  socket.on('lobby:join', ({ code, name } = {}, ack = () => {}) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room || room.mode !== 'private') return ack({ ok: false, error: 'That lobby does not exist or has closed.' });
    if (room.players.some((p) => p.id === sid)) return ack({ ok: true, code: room.code, you: sid });
    if (room.players.length >= room.maxPlayers) return ack({ ok: false, error: `That lobby is full (${room.maxPlayers} players max).` });
    if (room.status !== 'lobby' && room.status !== 'over') return ack({ ok: false, error: 'A game is in progress. Try the link again when it ends.' });
    leaveEverything(socket);
    room.addPlayer(socket, name, false);
    ack({ ok: true, code: room.code, you: sid });
  });

  socket.on('lobby:start', (_ = {}, ack = () => {}) => {
    const room = findRoomFor(sid);
    if (!room) return ack({ ok: false, error: 'You are not in a lobby.' });
    const me = room.players.find((p) => p.id === sid);
    if (!me || !me.isHost) return ack({ ok: false, error: 'Only the host can start.' });
    if (room.status !== 'lobby' && room.status !== 'over') return ack({ ok: false, error: 'Game already started.' });
    if (room.players.length < 2) return ack({ ok: false, error: 'You need at least 2 players.' });
    const away = room.players.find((p) => !p.connected);
    if (away) return ack({ ok: false, error: `Waiting for ${away.name} to come back.` });
    room.startGame();
    ack({ ok: true });
  });

  socket.on('lobby:level', ({ level } = {}, ack = () => {}) => {
    const room = findRoomFor(sid);
    if (!room) return ack({ ok: false, error: 'You are not in a lobby.' });
    const error = room.setLevel(sid, level);
    ack(error ? { ok: false, error } : { ok: true });
  });

  socket.on('queue:join', ({ name } = {}, ack = () => {}) => {
    leaveEverything(socket);
    queue.push({ socket, name: cleanName(name) });
    ack({ ok: true, you: sid });
    tryMatch();
  });

  socket.on('queue:leave', () => leaveQueue(socket));

  socket.on('answer', (payload) => {
    const room = findRoomFor(sid);
    if (room) room.submitAnswer(sid, payload);
  });

  socket.on('rematch', () => {
    const room = findRoomFor(sid);
    if (room) room.voteRematch(sid);
  });

  socket.on('room:leave', () => leaveEverything(socket));

  socket.on('disconnect', () => {
    queue = queue.filter((e) => e.socket !== socket);
    const room = findRoomFor(sid);
    if (room) room.playerDisconnected(sid, socket);
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Brainy running at http://localhost:${PORT} (${bank.length} questions)`));
}

module.exports = { server, io };

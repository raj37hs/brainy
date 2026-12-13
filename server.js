const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Room, rooms, cleanName } = require('./src/rooms');
const { bank, dailyQuestions } = require('./src/questions');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.use('/shared', express.static(path.join(__dirname, 'shared')));

// Invite links look like /join/ABC123 and load the same single-page app.
app.get('/join/:code', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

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
  queue = queue.filter((entry) => entry.socket.id !== socket.id);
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

function currentRoom(socket) {
  const code = socket.data.roomCode;
  return code ? rooms.get(code) : null;
}

function leaveEverything(socket, reason) {
  leaveQueue(socket);
  const room = currentRoom(socket);
  if (room) room.removePlayer(socket.id, reason);
}

io.on('connection', (socket) => {
  socket.on('lobby:create', ({ name } = {}, ack = () => {}) => {
    leaveEverything(socket, 'left');
    const room = new Room(io, 'private');
    room.addPlayer(socket, name, true);
    ack({ ok: true, code: room.code, you: socket.id });
  });

  socket.on('lobby:join', ({ code, name } = {}, ack = () => {}) => {
    const room = rooms.get(String(code || '').toUpperCase().trim());
    if (!room || room.mode !== 'private') return ack({ ok: false, error: 'That lobby does not exist or has closed.' });
    if (room.players.some((p) => p.id === socket.id)) return ack({ ok: true, code: room.code, you: socket.id });
    if (room.players.length >= 2) return ack({ ok: false, error: 'That lobby is already full.' });
    if (room.status !== 'lobby') return ack({ ok: false, error: 'That game has already started.' });
    leaveEverything(socket, 'left');
    room.addPlayer(socket, name, false);
    ack({ ok: true, code: room.code, you: socket.id });
  });

  socket.on('lobby:start', (_ = {}, ack = () => {}) => {
    const room = currentRoom(socket);
    if (!room) return ack({ ok: false, error: 'You are not in a lobby.' });
    const me = room.players.find((p) => p.id === socket.id);
    if (!me || !me.isHost) return ack({ ok: false, error: 'Only the host can start.' });
    if (room.status !== 'lobby') return ack({ ok: false, error: 'Game already started.' });
    if (room.players.length !== 2) return ack({ ok: false, error: 'Waiting for your friend to join.' });
    room.startGame();
    ack({ ok: true });
  });

  socket.on('queue:join', ({ name } = {}, ack = () => {}) => {
    leaveEverything(socket, 'left');
    queue.push({ socket, name: cleanName(name) });
    ack({ ok: true, you: socket.id });
    tryMatch();
  });

  socket.on('queue:leave', () => leaveQueue(socket));

  socket.on('answer', (payload) => {
    const room = currentRoom(socket);
    if (room) room.submitAnswer(socket.id, payload);
  });

  socket.on('rematch', () => {
    const room = currentRoom(socket);
    if (room) room.voteRematch(socket.id);
  });

  socket.on('room:leave', () => leaveEverything(socket, 'left'));
  socket.on('disconnect', () => leaveEverything(socket, 'disconnected'));
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Brainy running at http://localhost:${PORT} (${bank.length} questions)`));
}

module.exports = { server, io };

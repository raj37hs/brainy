const { pickMatchQuestions } = require('./questions');
const LEVELS = ['easy', 'medium', 'hard'];
const { isCorrect } = require('../shared/answer');

const TIMING = {
  countdownMs: 3000,
  choiceMs: 10000,
  openMs: 20000,
  revealMs: 3500,
  graceMs: 400, // allows for network delay on last-second answers
  // How long we hold a player's place after their connection drops
  // (e.g. they switched apps to send the invite link, or their phone locked).
  awayLobbyMs: 10 * 60 * 1000,
  awayGameMs: 45 * 1000,
};
if (process.env.BRAINY_FAST) { // used by the automated tests
  Object.assign(TIMING, { countdownMs: 100, revealMs: 100, choiceMs: 1500, openMs: 1500, awayLobbyMs: 1500, awayGameMs: 1500 });
}
const BASE_POINTS = 100;
const SPEED_BONUS = 50;

const rooms = new Map(); // code -> Room
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 16);
  return n || 'Player';
}

// Player ids are the browser tab's session id, so a player keeps the same id across reconnects.
function findRoomFor(playerId) {
  for (const room of rooms.values()) {
    if (room.players.some((p) => p.id === playerId)) return room;
  }
  return null;
}

class Room {
  constructor(io, mode) {
    this.io = io;
    this.mode = mode; // 'private' | 'online'
    // Difficulty: hosts of private lobbies choose easy / medium / hard; online games use the standard mix.
    this.level = mode === 'private' ? 'medium' : 'standard';
    // Private lobbies hold 2-6 players; online matchmaking is always 1v1.
    this.maxPlayers = mode === 'private' ? 6 : 2;
    this.code = newCode();
    this.players = []; // { id, name, isHost, socket, connected, awayTimer, score, correct }
    this.status = 'lobby'; // lobby | countdown | playing | over | closed
    this.usedIds = new Set();
    this.rematchVotes = new Set();
    this.timer = null;
    this.lastQuestion = null;
    this.lastReveal = null;
    this.lastOver = null;
    rooms.set(this.code, this);
  }

  get channel() { return 'room:' + this.code; }

  addPlayer(socket, name, isHost = false) {
    // Each player gets a seat (0-5) that decides their avatar style for the whole session.
    const taken = new Set(this.players.map((p) => p.seat));
    let seat = 0; while (taken.has(seat)) seat += 1;
    const player = {
      id: socket.data.sid, name: cleanName(name), isHost, socket, seat,
      connected: true, awayTimer: null, score: 0, correct: 0,
    };
    this.players.push(player);
    socket.join(this.channel);
    this.broadcastState();
    return player;
  }

  opponentOf(id) { return this.players.find((p) => p.id !== id); }

  publicPlayers() {
    return this.players.map((p) => ({
      id: p.id, name: p.name, isHost: p.isHost, seat: p.seat, connected: p.connected, score: p.score, correct: p.correct,
    }));
  }

  broadcastState() {
    this.io.to(this.channel).emit('room:state', {
      code: this.code,
      mode: this.mode,
      level: this.level,
      maxPlayers: this.maxPlayers,
      status: this.status,
      players: this.publicPlayers(),
      rematchVotes: [...this.rematchVotes],
    });
  }

  clearTimer() { if (this.timer) { clearTimeout(this.timer); this.timer = null; } }

  startGame() {
    if (this.players.length < 2) return false;
    this.clearTimer();
    this.questions = pickMatchQuestions(this.usedIds, this.level);
    this.index = -1;
    this.rematchVotes.clear();
    this.history = [];
    this.lastQuestion = this.lastReveal = this.lastOver = null;
    for (const p of this.players) { p.score = 0; p.correct = 0; }
    this.status = 'countdown';
    this.countdownEndsAt = Date.now() + TIMING.countdownMs;
    this.broadcastState();
    this.io.to(this.channel).emit('game:countdown', { ms: TIMING.countdownMs });
    this.timer = setTimeout(() => this.nextQuestion(), TIMING.countdownMs);
    return true;
  }

  nextQuestion() {
    this.clearTimer();
    this.index += 1;
    if (this.index >= this.questions.length) return this.finish();
    this.status = 'playing';
    const q = this.questions[this.index];
    const durationMs = q.type === 'choice' ? TIMING.choiceMs : TIMING.openMs;
    this.current = { q, durationMs, startedAt: Date.now(), answers: new Map() };
    this.lastReveal = null;
    // Never send the correct answer before the reveal.
    this.lastQuestion = {
      index: this.index,
      total: this.questions.length,
      type: q.type,
      category: q.category,
      difficulty: q.difficulty,
      question: q.question,
      options: q.type === 'choice' ? q.options : undefined,
      durationMs,
    };
    this.io.to(this.channel).emit('game:question', this.lastQuestion);
    this.timer = setTimeout(() => this.reveal(), durationMs + TIMING.graceMs);
  }

  submitAnswer(playerId, payload) {
    if (this.status !== 'playing' || !this.current) return;
    if (!payload || payload.index !== this.index) return;
    if (this.current.answers.has(playerId)) return; // answers are final
    const { q, durationMs, startedAt } = this.current;
    const elapsed = Date.now() - startedAt;
    if (elapsed > durationMs + TIMING.graceMs) return;

    let correct = false;
    let shown;
    if (q.type === 'choice') {
      const choice = Number(payload.answer);
      if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return;
      correct = choice === q.correctIndex;
      shown = q.options[choice];
      this.current.answers.set(playerId, { choice, shown, correct, elapsed });
    } else {
      shown = String(payload.answer || '').slice(0, 80).trim();
      correct = isCorrect(shown, q);
      this.current.answers.set(playerId, { shown, correct, elapsed });
    }
    const remaining = Math.max(0, durationMs - elapsed) / durationMs;
    this.current.answers.get(playerId).points = correct ? BASE_POINTS + Math.round(SPEED_BONUS * remaining) : 0;

    this.io.to(this.channel).emit('game:answered', { playerId });
    this.revealIfEveryoneAnswered();
  }

  // Players who are away (connection dropped) don't hold everyone else up.
  revealIfEveryoneAnswered() {
    if (this.status !== 'playing' || !this.current) return;
    const waitingOn = this.players.filter((p) => p.connected && !this.current.answers.has(p.id));
    if (waitingOn.length === 0 && this.current.answers.size > 0) {
      this.clearTimer();
      this.timer = setTimeout(() => this.reveal(), 300);
    }
  }

  reveal() {
    this.clearTimer();
    if (!this.current) return;
    const { q, answers } = this.current;
    const results = {};
    for (const p of this.players) {
      const a = answers.get(p.id);
      const points = a ? a.points : 0;
      p.score += points;
      if (a && a.correct) p.correct += 1;
      results[p.id] = { answer: a ? a.shown : null, choice: a ? a.choice : null, correct: !!(a && a.correct), points };
    }
    this.history.push({ question: q.question, answer: q.answer, results });
    this.lastReveal = {
      index: this.index,
      answer: q.answer,
      correctIndex: q.type === 'choice' ? q.correctIndex : undefined,
      results,
      players: this.publicPlayers(),
    };
    this.io.to(this.channel).emit('game:reveal', this.lastReveal);
    this.current = null;
    this.timer = setTimeout(() => this.nextQuestion(), TIMING.revealMs);
  }

  // Ends the game. `forfeitBy` is set when a player leaves and only one player remains.
  finish(forfeitBy = null) {
    this.clearTimer();
    this.current = null;
    this.status = 'over';
    const contenders = forfeitBy ? this.players.filter((p) => p.id !== forfeitBy) : this.players;
    const ranked = [...contenders].sort((a, b) => b.score - a.score || b.correct - a.correct);
    // Equal score and equal correct answers share a rank.
    const ranking = [];
    ranked.forEach((p, i) => {
      const prev = ranked[i - 1];
      const rank = prev && prev.score === p.score && prev.correct === p.correct ? ranking[i - 1].rank : i + 1;
      ranking.push({ id: p.id, rank });
    });
    const winnerIds = ranking.filter((r) => r.rank === 1).map((r) => r.id);
    this.lastOver = {
      winnerId: winnerIds.length === 1 ? winnerIds[0] : null,
      winnerIds,
      ranking,
      forfeit: !!forfeitBy,
      players: this.publicPlayers(),
    };
    this.io.to(this.channel).emit('game:over', this.lastOver);
    this.broadcastState();
  }

  setLevel(playerId, level) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !player.isHost) return 'Only the host can choose the difficulty.';
    if (this.mode !== 'private') return 'Difficulty is fixed for online games.';
    if (this.status !== 'lobby' && this.status !== 'over') return 'You can change difficulty between games.';
    if (!LEVELS.includes(level)) return 'Unknown difficulty.';
    this.level = level;
    this.broadcastState();
    return null;
  }

  voteRematch(playerId) {
    if (this.status !== 'over' || this.players.length < 2) return;
    this.rematchVotes.add(playerId);
    this.broadcastState();
    if (this.players.every((p) => this.rematchVotes.has(p.id))) this.startGame();
  }

  // Connection dropped: keep the seat for a while instead of leaving straight away.
  playerDisconnected(playerId, socket) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player || player.socket !== socket) return; // an older tab/connection; ignore
    player.connected = false;
    const inGame = this.status === 'countdown' || this.status === 'playing';
    const wait = inGame ? TIMING.awayGameMs : TIMING.awayLobbyMs;
    clearTimeout(player.awayTimer);
    player.awayTimer = setTimeout(() => this.removePlayer(playerId, 'disconnected'), wait);
    this.broadcastState();
  }

  // Same player is back (new socket, same session id): put them back where they were.
  reattach(playerId, socket) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return false;
    clearTimeout(player.awayTimer);
    player.awayTimer = null;
    if (player.socket && player.socket !== socket) player.socket.leave(this.channel);
    player.socket = socket;
    player.connected = true;
    socket.join(this.channel);
    this.broadcastState();

    // Catch the returning player up on the game.
    if (this.status === 'countdown') {
      socket.emit('game:countdown', { ms: Math.max(0, this.countdownEndsAt - Date.now()) });
    } else if (this.status === 'playing' && this.lastQuestion) {
      if (this.current) {
        const left = this.current.durationMs - (Date.now() - this.current.startedAt);
        socket.emit('game:question', { ...this.lastQuestion, durationMs: Math.max(0, left), resumed: true });
        for (const id of this.current.answers.keys()) socket.emit('game:answered', { playerId: id });
      } else if (this.lastReveal) {
        socket.emit('game:question', { ...this.lastQuestion, durationMs: 0, resumed: true });
        socket.emit('game:reveal', this.lastReveal);
      }
    } else if (this.status === 'over' && this.lastOver) {
      socket.emit('game:over', { ...this.lastOver, players: this.publicPlayers() });
      if (this.players.length < 2) socket.emit('player:left', { name: 'Everyone else', reason: 'left', remaining: this.players.length });
    }
    return true;
  }

  removePlayer(playerId, reason = 'left') {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return;
    clearTimeout(player.awayTimer);
    player.socket.leave(this.channel);

    const inGame = this.status === 'countdown' || this.status === 'playing';
    if (inGame && this.players.length - 1 < 2) {
      this.finish(playerId); // last opponent standing wins by forfeit
    }
    this.players = this.players.filter((p) => p.id !== playerId);
    this.rematchVotes.delete(playerId);

    if (this.players.length === 0) return this.close();
    // Hand the host role to the longest-serving player so the lobby carries on.
    if (player.isHost && !this.players.some((p) => p.isHost)) this.players[0].isHost = true;

    this.io.to(this.channel).emit('player:left', { name: player.name, reason, remaining: this.players.length });
    this.broadcastState();
    if (this.status === 'playing') this.revealIfEveryoneAnswered();
    if (this.status === 'over' && this.mode === 'online') return;
    if (this.status === 'over' && this.players.length >= 2 && this.players.every((p) => this.rematchVotes.has(p.id))) this.startGame();
  }

  close() {
    this.clearTimer();
    this.status = 'closed';
    for (const p of this.players) { clearTimeout(p.awayTimer); p.socket.leave(this.channel); }
    this.players = [];
    rooms.delete(this.code);
  }
}

module.exports = { Room, rooms, cleanName, findRoomFor, TIMING };

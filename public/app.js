/* Brainy client */
(() => {
  const $ = (id) => document.getElementById(id);
  // A per-tab session id lets the server recognise us after the connection drops
  // (switching apps to send the invite, phone locking, flaky network).
  const MY_ID = (() => {
    let id = null;
    try { id = sessionStorage.getItem('brainy.sid'); } catch {}
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      id = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/[^A-Za-z0-9_-]/g, '');
      try { sessionStorage.setItem('brainy.sid', id); } catch {}
    }
    return id;
  })();
  const socket = io({ auth: { sessionId: MY_ID } });
  const KEYS = ['A', 'B', 'C', 'D'];

  const S = {
    room: null,        // last room:state
    q: null,           // current question
    answered: false,
    myChoice: null,
    timer: null,
    searchTimer: null,
    inMatch: false,
    rematchRequested: false,
    opponentGone: false,
  };

  // ---------- helpers ----------
  function show(id) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + id));
    window.scrollTo(0, 0);
  }
  let toastT;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2800);
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function avatar(name, alt) {
    const a = el('div', 'avatar' + (alt ? ' alt' : ''), (name || '?').trim().charAt(0).toUpperCase() || '?');
    return a;
  }
  const me = () => S.room && S.room.players.find((p) => p.id === MY_ID);
  const opp = () => S.room && S.room.players.find((p) => p.id !== MY_ID);

  function getName(inputId = 'name-input') {
    const input = $(inputId);
    const name = input.value.trim();
    if (!name) { input.focus(); toast('Enter your name first'); return null; }
    localStorage.setItem('brainy.name', name);
    $('name-input').value = name; $('join-name').value = name;
    return name;
  }

  // ---------- timer ----------
  function startTimer(fillId, numId, durationMs, onEnd) {
    stopTimer();
    const fill = $(fillId), num = $(numId), bar = fill.parentElement;
    const end = performance.now() + durationMs;
    const tick = () => {
      const left = Math.max(0, end - performance.now());
      fill.style.transform = `scaleX(${left / durationMs})`;
      num.textContent = Math.ceil(left / 1000) + 's';
      bar.classList.toggle('low', left < 3000);
      if (left <= 0) { S.timer = null; if (onEnd) onEnd(); return; }
      S.timer = requestAnimationFrame(tick);
    };
    tick();
  }
  function stopTimer() { if (S.timer) cancelAnimationFrame(S.timer); S.timer = null; }

  // ---------- home ----------
  $('name-input').value = localStorage.getItem('brainy.name') || '';
  $('join-name').value = localStorage.getItem('brainy.name') || '';

  function goHome() {
    stopTimer(); stopConfetti();
    clearInterval(S.searchTimer);
    socket.emit('room:leave'); socket.emit('queue:leave');
    S.room = null; S.inMatch = false;
    if (location.pathname !== '/') history.replaceState(null, '', '/');
    refreshDailyBadge();
    show('home');
  }
  document.querySelectorAll('[data-home], [data-leave]').forEach((b) => b.addEventListener('click', goHome));

  $('btn-friend').addEventListener('click', () => {
    const name = getName(); if (!name) return;
    socket.emit('lobby:create', { name }, (res) => {
      if (!res || !res.ok) return toast('Could not create a lobby. Try again.');
      show('lobby');
    });
  });

  $('btn-online').addEventListener('click', () => {
    const name = getName(); if (!name) return;
    socket.emit('queue:join', { name }, () => {
      show('search');
      const started = Date.now();
      clearInterval(S.searchTimer);
      const upd = () => { const s = Math.floor((Date.now() - started) / 1000); $('search-time').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
      upd(); S.searchTimer = setInterval(upd, 1000);
    });
  });
  $('btn-cancel-search').addEventListener('click', () => { socket.emit('queue:leave'); clearInterval(S.searchTimer); show('home'); });

  // ---------- invite / join ----------
  const joinMatch = location.pathname.match(/^\/join\/([A-Za-z0-9]{6})$/);
  if (joinMatch) {
    $('join-code').textContent = joinMatch[1].toUpperCase();
    show('join');
  } else {
    show('home');
  }
  $('btn-join').addEventListener('click', doJoin);
  $('join-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
  function doJoin() {
    const name = getName('join-name'); if (!name) return;
    const code = $('join-code').textContent;
    socket.emit('lobby:join', { code, name }, (res) => {
      if (!res || !res.ok) { toast((res && res.error) || 'Could not join'); return; }
      history.replaceState(null, '', '/');
      show('lobby');
    });
  }

  // ---------- difficulty modes ----------
  const LEVELS = {
    easy: { name: 'Casual', blurb: 'Warm-up questions. Great for all ages.', bulbs: 1 },
    medium: { name: 'Knowledgeable', blurb: 'A proper challenge with a few gimmes.', bulbs: 2 },
    hard: { name: 'Brainy', blurb: 'Seven tough questions. No mercy.', bulbs: 3 },
  };
  const levelName = (lv) => (LEVELS[lv] ? LEVELS[lv].name : 'Classic mix');

  function renderLevels(containerId) {
    const r = S.room; const box = $(containerId);
    if (!r || r.mode !== 'private') { box.hidden = true; return; }
    box.hidden = false;
    const m = me(); const isHost = !!(m && m.isHost);
    const list = box.querySelector('.levels'); list.textContent = '';
    Object.entries(LEVELS).forEach(([key, lv]) => {
      const b = el('button', 'level' + (r.level === key ? ' selected' : '')); b.type = 'button';
      b.setAttribute('aria-pressed', r.level === key ? 'true' : 'false');
      const meter = el('span', 'meter');
      for (let i = 1; i <= 3; i++) meter.append(el('i', i <= lv.bulbs ? 'on' : ''));
      b.append(meter, el('strong', null, lv.name), el('small', null, lv.blurb));
      b.disabled = !isHost;
      if (isHost) b.addEventListener('click', () => {
        if (r.level === key) return;
        socket.emit('lobby:level', { level: key }, (res) => { if (res && !res.ok) toast(res.error); });
      });
      list.append(b);
    });
    box.querySelector('.level-note').textContent = isHost ? '' : `${(r.players.find((p) => p.isHost) || {}).name || 'The host'} picks the difficulty.`;
  }

  // ---------- lobby ----------
  function renderLobby() {
    const r = S.room; if (!r) return;
    const m = me(); const isHost = m && m.isHost;
    $('lobby-title').textContent = isHost ? 'Invite a friend' : 'You\'re in!';
    $('invite-box').hidden = !isHost;
    $('invite-link').value = `${location.origin}/join/${r.code}`;
    const list = $('lobby-players'); list.textContent = '';
    r.players.forEach((p, i) => {
      const li = el('li'); li.append(avatar(p.name, i === 1), el('span', null, p.name + (p.id === MY_ID ? ' (you)' : '') + (p.connected === false ? ' (away…)' : '')));
      if (p.isHost) li.append(el('span', 'tag', 'Host'));
      list.append(li);
    });
    if (r.players.length < 2) list.append(el('li', 'empty', 'Waiting for your friend to join…'));
    renderLevels('lobby-levels');
    const play = $('btn-play');
    if (isHost) {
      const away = r.players.find((p) => p.connected === false && p.id !== MY_ID);
      play.disabled = r.players.length < 2 || !!away;
      play.textContent = r.players.length < 2 ? 'Waiting for friend…' : away ? `Waiting for ${away.name} to come back…` : 'Play!';
      $('lobby-hint').textContent = r.players.length < 2 ? 'It\'s fine to switch apps to send the link. Your lobby stays open for 10 minutes.' : 'Everyone\'s here. Start when ready!';
    } else {
      play.disabled = true; play.textContent = 'Waiting for host to start…';
      $('lobby-hint').textContent = '';
    }
  }
  if (navigator.share) {
    $('btn-share').hidden = false;
    $('btn-share').addEventListener('click', () => {
      // The share sheet opens on top of Brainy, so the lobby stays connected.
      navigator.share({ title: 'Brainy', text: 'Think you can beat me at Brainy? Join my trivia game:', url: $('invite-link').value }).catch(() => {});
    });
  }
  $('btn-copy').addEventListener('click', async () => {
    const link = $('invite-link').value;
    try { await navigator.clipboard.writeText(link); toast('Invite link copied!'); }
    catch { $('invite-link').select(); document.execCommand('copy'); toast('Invite link copied!'); }
  });
  $('btn-play').addEventListener('click', () => {
    socket.emit('lobby:start', {}, (res) => { if (res && !res.ok) toast(res.error); });
  });

  // ---------- socket events ----------
  socket.on('room:state', (state) => {
    S.room = state;
    if (state.status === 'lobby') {
      // e.g. the browser reloaded the tab while we were in another app
      if (!$('screen-lobby').classList.contains('active')) show('lobby');
      renderLobby();
    }
    if (state.status === 'over') { renderRematch(); renderLevels('results-levels'); }
    updateScoreboard();
  });

  socket.on('queue:matched', () => { clearInterval(S.searchTimer); toast('Opponent found!'); });

  socket.on('room:closed', ({ reason }) => { toast(reason || 'Lobby closed'); goHome(); });

  socket.on('game:countdown', ({ ms }) => {
    S.inMatch = true; S.rematchRequested = false; S.opponentGone = false;
    stopConfetti();
    show('game');
    setupScoreboard();
    $('q-text').textContent = ''; $('q-options').textContent = ''; $('q-reveal').textContent = '';
    $('q-open').hidden = true; $('q-category').textContent = 'Get ready'; $('q-type').textContent = '';
    $('q-progress').textContent = '— / 10';
    const cd = $('countdown'), num = $('countdown-num');
    $('countdown-mode').textContent = S.room && S.room.mode === 'private' ? levelName(S.room.level) : '';
    cd.hidden = false;
    let n = Math.max(1, Math.round(ms / 1000));
    num.textContent = n;
    const iv = setInterval(() => {
      n -= 1;
      if (n <= 0) { clearInterval(iv); cd.hidden = true; return; }
      num.textContent = n; num.style.animation = 'none'; void num.offsetWidth; num.style.animation = '';
    }, 1000);
  });

  socket.on('game:question', (q) => {
    $('countdown').hidden = true;
    if (!$('screen-game').classList.contains('active')) { S.inMatch = true; show('game'); setupScoreboard(); updateScoreboard(); }
    q.durationMs = Math.max(1, q.durationMs);
    S.q = q; S.answered = false; S.myChoice = null;
    $('sb-me-lock').classList.remove('on'); $('sb-opp-lock').classList.remove('on');
    $('q-progress').textContent = `${q.index + 1} / ${q.total}`;
    $('q-category').textContent = q.category;
    $('q-type').textContent = (q.type === 'choice' ? 'Multiple choice' : 'Open answer') + (q.difficulty ? ' · ' + q.difficulty[0].toUpperCase() + q.difficulty.slice(1) : '');
    $('q-text').textContent = q.question;
    $('q-reveal').textContent = '';
    const opts = $('q-options'); opts.textContent = '';
    const form = $('q-open'), input = $('open-input');
    if (q.type === 'choice') {
      form.hidden = true; opts.hidden = false;
      q.options.forEach((text, i) => {
        const b = el('button', 'option'); b.type = 'button';
        b.append(el('span', 'key', KEYS[i]), document.createTextNode(text));
        b.addEventListener('click', () => answerChoice(i));
        opts.append(b);
      });
    } else {
      opts.hidden = true; form.hidden = false;
      input.value = ''; input.readOnly = false; input.classList.remove('locked');
      form.querySelector('button').disabled = false;
      setTimeout(() => input.focus(), 50);
    }
    const card = $('question-card'); card.style.animation = 'none'; void card.offsetWidth; card.style.animation = 'enter .35s ease';
    startTimer('timer-fill', 'timer-num', q.durationMs, lockInputs);
  });

  function answerChoice(i) {
    if (S.answered || !S.q) return;
    S.answered = true; S.myChoice = i;
    socket.emit('answer', { index: S.q.index, answer: i });
    [...$('q-options').children].forEach((b, j) => { b.disabled = true; if (j === i) b.classList.add('selected'); });
  }
  $('q-open').addEventListener('submit', (e) => {
    e.preventDefault();
    if (S.answered || !S.q) return;
    const val = $('open-input').value.trim();
    if (!val) return;
    S.answered = true;
    socket.emit('answer', { index: S.q.index, answer: val });
    lockInputs();
  });
  function lockInputs() {
    [...$('q-options').children].forEach((b) => (b.disabled = true));
    const input = $('open-input'); input.readOnly = true; if (S.answered) input.classList.add('locked');
    $('q-open').querySelector('button').disabled = true;
  }
  document.addEventListener('keydown', (e) => {
    if (!$('screen-game').classList.contains('active') || !S.q || S.q.type !== 'choice') return;
    const idx = { 1: 0, 2: 1, 3: 2, 4: 3, a: 0, b: 1, c: 2, d: 3 }[e.key.toLowerCase()];
    if (idx != null) answerChoice(idx);
  });

  socket.on('game:answered', ({ playerId }) => {
    $(playerId === MY_ID ? 'sb-me-lock' : 'sb-opp-lock').classList.add('on');
  });

  socket.on('game:reveal', (rev) => {
    stopTimer(); lockInputs();
    const q = S.q; if (!q) return;
    const mine = rev.results[MY_ID] || {};
    const o = opp(); const theirs = (o && rev.results[o.id]) || {};
    if (q.type === 'choice') {
      [...$('q-options').children].forEach((b, i) => {
        b.classList.remove('selected');
        if (i === rev.correctIndex) b.classList.add('correct');
        else if (i === mine.choice) b.classList.add('wrong');
        if (o && theirs.choice === i) { const a = avatar(o.name, true); a.classList.add('opp-pick'); a.title = o.name; b.append(a); }
      });
    }
    const box = $('q-reveal'); box.textContent = '';
    if (q.type === 'open') {
      const ans = el('div', 'answer-box'); ans.append(el('small', null, 'Correct answer'), document.createTextNode(rev.answer));
      box.append(ans);
    }
    const who = el('div', 'who');
    who.append(resultTile('You', mine), resultTile(o ? o.name : 'Opponent', theirs));
    box.append(who);
    S.room && (S.room.players = rev.players);
    updateScoreboard(true);
  });

  function resultTile(label, r) {
    const d = el('div');
    d.append(document.createTextNode(label + ' '));
    const s = el('span', r.correct ? 'ok' : 'bad', r.correct ? '✓' : '✗'); d.append(s);
    d.append(el('b', null, r.answer == null ? 'No answer' : r.answer));
    if (r.points) d.append(el('span', 'points-float', `+${r.points}`));
    return d;
  }

  // ---------- scoreboard ----------
  function setupScoreboard() {
    const m = me(), o = opp();
    $('sb-me-name').textContent = m ? m.name : 'You';
    $('sb-opp-name').textContent = o ? o.name : 'Opponent';
    $('sb-me-av').textContent = (m ? m.name : 'Y').charAt(0).toUpperCase();
    $('sb-opp-av').textContent = (o ? o.name : 'O').charAt(0).toUpperCase();
    $('sb-opp-av').classList.add('alt');
    $('sb-me-score').textContent = '0'; $('sb-opp-score').textContent = '0';
  }
  function updateScoreboard(bump) {
    const m = me(), o = opp();
    const set = (id, v) => {
      const e = $(id); const old = e.textContent; e.textContent = v;
      if (bump && String(v) !== old) { e.classList.remove('bump'); void e.offsetWidth; e.classList.add('bump'); }
    };
    if (m) set('sb-me-score', m.score);
    if (o) set('sb-opp-score', o.score);
    const oppBox = document.querySelector('.sb-player.opp');
    if (oppBox) oppBox.classList.toggle('away', !!(o && o.connected === false));
  }

  // ---------- results ----------
  const CROWN_SVG = '<svg class="crown" viewBox="0 0 84 66" aria-hidden="true" fill="#fff" stroke="#111" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"><path d="M8 54 L4 16 L24 33 L42 6 L60 33 L80 16 L76 54 Z"/><rect x="7" y="52" width="70" height="11" rx="4" fill="#111"/><circle cx="42" cy="37" r="6" fill="#111"/><circle cx="23" cy="42" r="4"/><circle cx="61" cy="42" r="4"/><circle cx="4" cy="16" r="4"/><circle cx="42" cy="6" r="4"/><circle cx="80" cy="16" r="4"/><path d="M16 28 l-3 -5 M14 34 l-6 0" stroke-width="3"/><path class="shine" d="M68 4 l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2z" fill="#111" stroke-width="1.5"/></svg>';

  socket.on('game:over', ({ winnerId, forfeit, players }) => {
    stopTimer();
    $('countdown').hidden = true;
    if (S.room) S.room.players = players;
    const m = players.find((p) => p.id === MY_ID);
    const o = players.find((p) => p.id !== MY_ID);
    const podium = $('podium'); podium.textContent = '';
    [m, o].filter(Boolean).forEach((p, i) => {
      const pod = el('div', 'pod');
      if (winnerId) pod.classList.add(p.id === winnerId ? 'winner' : 'loser');
      if (p.id === winnerId) pod.insertAdjacentHTML('beforeend', CROWN_SVG);
      pod.append(avatar(p.name, i === 1), el('div', 'pname', p.id === MY_ID ? `${p.name} (you)` : p.name), el('div', 'pscore', p.score), el('div', 'pcorrect', `${p.correct}/10 correct`));
      podium.append(pod);
    });
    let title, sub = '';
    if (!winnerId) { title = 'It\'s a draw!'; sub = 'Dead even. Rematch to settle it.'; }
    else if (winnerId === MY_ID) { title = 'You win!'; sub = forfeit ? `${o ? o.name : 'Your opponent'} left the match.` : 'Long live the Brainy champion.'; }
    else { title = `${o ? o.name : 'Opponent'} wins!`; sub = 'So close. Fancy a rematch?'; }
    $('result-title').textContent = title; $('result-sub').textContent = sub;
    S.opponentGone = !!forfeit; S.rematchRequested = false;
    renderRematch();
    renderLevels('results-levels');
    show('results');
    if (winnerId === MY_ID) setTimeout(() => confetti(220), 900);
    else if (!winnerId) setTimeout(() => confetti(90), 600);
  });

  function renderRematch() {
    const btn = $('btn-rematch'), status = $('rematch-status');
    const o = opp();
    if (S.opponentGone || !o) {
      btn.disabled = true; btn.textContent = 'Rematch';
      status.textContent = 'Your opponent has left.';
      return;
    }
    const votes = (S.room && S.room.rematchVotes) || [];
    const iVoted = votes.includes(MY_ID), theyVoted = votes.includes(o.id);
    btn.disabled = iVoted;
    btn.textContent = iVoted ? 'Rematch requested' : theyVoted ? 'Accept rematch' : 'Rematch';
    status.textContent = iVoted ? `Waiting for ${o.name}…` : theyVoted ? `${o.name} wants a rematch!` : '';
    if (S.room && S.room.mode === 'private' && status.textContent) status.textContent += ` (${levelName(S.room.level)})`;
  }
  $('btn-rematch').addEventListener('click', () => { socket.emit('rematch'); S.rematchRequested = true; });
  socket.on('opponent:left', ({ name }) => { S.opponentGone = true; renderRematch(); toast(`${name} left`); });

  // Connection dropped: don't kick the player out; the server holds their place.
  let wasConnected = false;
  socket.on('disconnect', () => {
    if (S.room || $('screen-search').classList.contains('active')) toast('Reconnecting…');
  });
  socket.on('session', ({ roomCode }) => {
    const reconnect = wasConnected; wasConnected = true;
    if (!reconnect) return;
    if (S.room && !roomCode) {
      // Our seat expired while we were away.
      toast(S.room.status === 'lobby' ? 'That lobby closed while you were away.' : 'The match ended while you were away.');
      S.room = null; S.inMatch = false; stopTimer(); show('home');
    } else if (roomCode) {
      toast('Back in the game!');
    } else if ($('screen-search').classList.contains('active')) {
      socket.emit('queue:join', { name: localStorage.getItem('brainy.name') || 'Player' });
    }
  });
  // Coming back to the tab: reconnect right away instead of waiting for the retry timer.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !socket.connected) socket.connect();
  });
  window.addEventListener('pageshow', () => { if (!socket.connected) socket.connect(); });

  // ---------- confetti ----------
  let confettiRAF = null;
  function confetti(count) {
    const c = $('confetti'), ctx = c.getContext('2d');
    c.width = innerWidth * devicePixelRatio; c.height = innerHeight * devicePixelRatio;
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    const colors = ['#111111', '#111111', '#ffffff'];
    const parts = Array.from({ length: count }, () => ({
      x: innerWidth / 2 + (Math.random() - 0.5) * 120, y: innerHeight * 0.35,
      vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 14 - 4,
      w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3,
      color: colors[(Math.random() * colors.length) | 0],
    }));
    const start = performance.now();
    const frame = (t) => {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      for (const p of parts) {
        p.vy += 0.32; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.color;
        const hh = p.h * Math.cos(p.r * 2); ctx.fillRect(-p.w / 2, -p.h / 2, p.w, hh); if (p.color === '#ffffff') { ctx.strokeStyle = '#111'; ctx.lineWidth = 2; ctx.strokeRect(-p.w / 2, -p.h / 2, p.w, hh); } ctx.restore();
      }
      if (t - start < 4500) confettiRAF = requestAnimationFrame(frame); else stopConfetti();
    };
    stopConfetti(); confettiRAF = requestAnimationFrame(frame);
  }
  function stopConfetti() {
    if (confettiRAF) cancelAnimationFrame(confettiRAF); confettiRAF = null;
    const c = $('confetti'); c.getContext('2d').clearRect(0, 0, c.width, c.height);
  }

  // ---------- daily training ----------
  const DKEY = 'brainy.daily.v1';
  const D = { date: null, questions: [], i: 0, results: [], points: 0, practice: false, answered: false };
  const localDate = (d = new Date()) => d.toLocaleDateString('en-CA'); // YYYY-MM-DD
  const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return localDate(d); };
  function loadDaily() { try { return JSON.parse(localStorage.getItem(DKEY)) || { days: {} }; } catch { return { days: {} }; } }
  function saveDaily(v) { localStorage.setItem(DKEY, JSON.stringify(v)); }
  function currentStreak(store) {
    const today = localDate();
    return store.lastDate === today || store.lastDate === yesterday() ? store.streak || 0 : 0;
  }
  function refreshDailyBadge() {
    const store = loadDaily(); const streak = currentStreak(store);
    const done = store.days[localDate()];
    $('daily-sub').textContent = done
      ? `Done today: ${done.correct}/10${streak ? ` · ${streak}-day streak` : ''}`
      : streak ? `${streak}-day streak. Keep it going!` : '10 flash cards, new every day';
  }
  refreshDailyBadge();

  $('btn-daily').addEventListener('click', openDaily);
  async function openDaily() {
    show('daily');
    D.date = localDate();
    const store = loadDaily();
    $('daily-date').textContent = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    $('daily-streak').textContent = currentStreak(store);
    $('daily-score').textContent = '0';
    $('flash-wrap').hidden = true; $('daily-done').hidden = true; $('daily-intro').hidden = false;
    try {
      const res = await fetch(`/api/daily?date=${D.date}`);
      D.questions = (await res.json()).questions;
    } catch { toast('Could not load today\'s cards'); return; }
    const done = store.days[D.date];
    if (done) { showDailyDone(done, false); return; }
    $('daily-intro-status').textContent = `${D.questions.length} cards · multiple choice 10s · open answer 20s`;
  }
  $('btn-daily-start').addEventListener('click', () => startDaily(false));
  $('btn-daily-again').addEventListener('click', () => startDaily(true));

  function startDaily(practice) {
    Object.assign(D, { i: 0, results: [], points: 0, practice });
    $('daily-intro').hidden = true; $('daily-done').hidden = true; $('flash-wrap').hidden = false;
    $('daily-score').textContent = '0';
    renderCard();
  }

  function renderProgress() {
    const bar = $('flash-progress'); bar.textContent = '';
    D.questions.forEach((_, i) => {
      const dot = el('i');
      if (i < D.results.length) dot.className = D.results[i] ? 'ok' : 'bad';
      else if (i === D.i) dot.className = 'now';
      bar.append(dot);
    });
  }

  function renderCard() {
    const q = D.questions[D.i];
    D.answered = false;
    renderProgress();
    $('d-category').textContent = q.category;
    $('d-type').textContent = (q.type === 'choice' ? 'Multiple choice' : 'Open answer') + (q.difficulty ? ' · ' + q.difficulty[0].toUpperCase() + q.difficulty.slice(1) : '');
    $('d-text').textContent = q.question;
    const opts = $('d-options'); opts.textContent = '';
    const form = $('d-open'), input = $('d-open-input');
    if (q.type === 'choice') {
      form.hidden = true; opts.hidden = false;
      q.options.forEach((text, i) => {
        const b = el('button', 'option'); b.type = 'button';
        b.append(el('span', 'key', KEYS[i]), document.createTextNode(text));
        b.addEventListener('click', () => dailyAnswer(i));
        opts.append(b);
      });
    } else {
      opts.hidden = true; form.hidden = false; input.value = ''; input.readOnly = false;
      form.querySelector('button').disabled = false;
    }
    $('flash').classList.remove('flipped');
    if (q.type === 'open') setTimeout(() => input.focus(), 350);
    const duration = q.type === 'choice' ? 10000 : 20000;
    D.startedAt = performance.now(); D.duration = duration;
    startTimer('d-timer-fill', 'd-timer-num', duration, () => dailyAnswer(null));
  }

  $('d-open').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('d-open-input').value.trim();
    if (v) dailyAnswer(v);
  });

  function dailyAnswer(value) {
    if (D.answered) return;
    D.answered = true; stopTimer();
    const q = D.questions[D.i];
    let correct = false, yours = null;
    if (q.type === 'choice') {
      if (value != null) { correct = value === q.correctIndex; yours = q.options[value]; }
      [...$('d-options').children].forEach((b, i) => { b.disabled = true; if (i === value) b.classList.add('selected'); });
    } else {
      if (value != null) { correct = BrainyAnswer.isCorrect(value, q); yours = value; }
      $('d-open-input').readOnly = true;
    }
    const left = Math.max(0, D.duration - (performance.now() - D.startedAt)) / D.duration;
    if (correct) D.points += 100 + Math.round(50 * left);
    D.results.push(correct);
    $('daily-score').textContent = D.points;
    const verdict = $('d-verdict');
    verdict.className = 'verdict ' + (correct ? 'ok' : value == null ? 'time' : 'bad');
    verdict.textContent = '';
    verdict.append(el('span', null, correct ? 'RIGHT!' : value == null ? 'TIME!' : 'NOPE!'));
    $('d-answer').textContent = q.answer;
    $('d-yours').textContent = value == null ? 'Time\'s up!' : correct ? `Nice! You said "${yours}"` : `You said "${yours}"`;
    $('btn-d-next').textContent = D.i === D.questions.length - 1 ? 'See results' : 'Next card →';
    renderProgress();
    setTimeout(() => $('flash').classList.add('flipped'), 250);
  }

  $('btn-d-next').addEventListener('click', () => {
    D.i += 1;
    if (D.i >= D.questions.length) return finishDaily();
    renderCard();
  });

  function finishDaily() {
    stopTimer();
    const result = { correct: D.results.filter(Boolean).length, points: D.points, results: D.results };
    if (!D.practice) {
      const store = loadDaily();
      if (!store.days[D.date]) {
        store.streak = store.lastDate === yesterday() ? (store.streak || 0) + 1 : store.lastDate === D.date ? store.streak : 1;
        store.lastDate = D.date;
        store.best = Math.max(store.best || 0, result.points);
        store.days[D.date] = result;
        saveDaily(store);
      }
    }
    showDailyDone(result, D.practice);
  }

  function showDailyDone(result, practice) {
    const store = loadDaily();
    $('flash-wrap').hidden = true; $('daily-intro').hidden = true; $('daily-done').hidden = false;
    $('daily-streak').textContent = currentStreak(store);
    $('daily-score').textContent = result.points;
    $('daily-done-title').textContent = `${result.correct}/10 correct · ${result.points} pts`;
    const dots = $('daily-dots'); dots.textContent = '';
    result.results.forEach((ok, i) => dots.append(el('span', ok ? 'ok' : 'bad', i + 1)));
    const streak = currentStreak(store);
    $('daily-done-sub').textContent = practice
      ? 'Practice round. Your official score for today is unchanged.'
      : `${streak}-day streak${store.best ? ` · Best score ${store.best}` : ''}. New cards tomorrow!`;
    if (!practice && result.correct >= 8) confetti(120);
    refreshDailyBadge();
  }
})();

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
  };

  // ---------- music ----------
  // Groovy lobby loop on the home screen and pre-game lobbies, the theme during games, a stinger
  // when a game ends, then the chill lounge loop while everyone decides on the next game.
  // Loops play from a decoded buffer with exact loop points, so they repeat without a gap.
  const Music = (() => {
    const VOL = { lobby: 0.42, lounge: 0.42, game: 0.4, win: 0.7, lose: 0.62, draw: 0.62 };
    let loops = {lobby: {loopStart: 1.0, loopLength: 35.555556}, lounge: {loopStart: 1.0, loopLength: 41.739138}, game: {loopStart: 1.0, loopLength: 25.6}};
    fetch('/audio/loops.json').then((r) => r.json()).then((j) => { loops = j; }).catch(() => {});
    let ctx = null, master = null, current = null, wanted = null;
    let enabled = localStorage.getItem('brainy.music') !== 'off';
    const buffers = {}, loading = {};

    function ensureCtx() {
      if (!ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = enabled ? 1 : 0;
        master.connect(ctx.destination);
      }
      if (enabled && ctx.state === 'suspended' && document.visibilityState === 'visible') ctx.resume();
      return ctx;
    }
    function load(name) {
      if (buffers[name]) return Promise.resolve(buffers[name]);
      if (!loading[name]) {
        loading[name] = fetch(`/audio/${name}.mp3`).then((r) => r.arrayBuffer())
          .then((ab) => new Promise((res, rej) => ctx.decodeAudioData(ab, res, rej)))
          .then((b) => (buffers[name] = b))
          .catch((e) => { delete loading[name]; throw e; });
      }
      return loading[name];
    }
    function stopCurrent(fade) {
      if (!current) return;
      const { src, gain } = current; current = null;
      const t = ctx.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setValueAtTime(gain.gain.value, t);
      gain.gain.linearRampToValueAtTime(0, t + fade);
      try { src.stop(t + fade + 0.05); } catch {}
    }
    function start(name, { loop = true, fadeIn = 0.6, then = null } = {}) {
      if (!ensureCtx()) return;
      load(name).then((buf) => {
        if (wanted !== name) return; // something else was asked for meanwhile
        if (current && current.name === name) return;
        stopCurrent(loop ? 0.6 : 0.2);
        const src = ctx.createBufferSource();
        src.buffer = buf;
        if (loop && loops[name]) {
          src.loop = true;
          src.loopStart = loops[name].loopStart;
          src.loopEnd = loops[name].loopStart + loops[name].loopLength;
        }
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(VOL[name], ctx.currentTime + fadeIn);
        src.connect(gain); gain.connect(master);
        src.start();
        current = { name, src, gain };
        if (then) src.onended = () => {
          if (current && current.src === src) { current = null; if (wanted === name) { wanted = then; start(then, { fadeIn: 1.5 }); } }
        };
      }).catch(() => {});
    }
    return {
      // Loop a track ('lobby' or 'game'). Keeps playing if it's already on.
      play(name) {
        if (wanted === name && current && current.name === name) return;
        wanted = name;
        if (ctx) start(name);
      },
      // One-shot ending music, then back to `then` (the lobby loop).
      stinger(name, then = 'lobby') {
        wanted = name;
        if (ctx) start(name, { loop: false, fadeIn: 0.02, then });
        else wanted = then;
      },
      // Browsers only allow sound after the player taps something.
      unlock() {
        if (!ensureCtx()) return;
        if (wanted && (!current || current.name !== wanted)) start(wanted, { loop: !['win', 'lose', 'draw'].includes(wanted) });
        ['lobby', 'game', 'win', 'lose', 'draw', 'lounge'].forEach((n) => load(n).catch(() => {}));
      },
      toggle() {
        enabled = !enabled;
        localStorage.setItem('brainy.music', enabled ? 'on' : 'off');
        if (ensureCtx()) {
          const t = ctx.currentTime;
          master.gain.cancelScheduledValues(t);
          master.gain.setValueAtTime(master.gain.value, t);
          master.gain.linearRampToValueAtTime(enabled ? 1 : 0, t + 0.3);
          if (enabled) { ctx.resume(); if (wanted && !current) start(wanted); }
        }
        return enabled;
      },
      get enabled() { return enabled; },
      get state() { return { wanted, playing: current && current.name, context: ctx && ctx.state }; },
      // Pause everything while the app is in the background (e.g. sending an invite).
      setVisible(visible) {
        if (!ctx) return;
        if (!visible) ctx.suspend();
        else if (enabled) ctx.resume();
      },
    };
  })();
  window.BrainyMusic = Music; // handy for debugging in the browser console
  ['pointerdown', 'keydown', 'touchend'].forEach((ev) => document.addEventListener(ev, () => Music.unlock(), { passive: true }));
  document.addEventListener('visibilitychange', () => Music.setVisible(document.visibilityState === 'visible'));

  const SOUND_ON = '<svg viewBox="0 0 32 32" fill="none" stroke="#111" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h5l7-6v20l-7-6H5z" fill="#fff"/><path d="M21 11.5c1.8 1.4 1.8 7.6 0 9M24.5 8.5c3.6 3.2 3.6 11.8 0 15"/></svg>';
  const SOUND_OFF = '<svg viewBox="0 0 32 32" fill="none" stroke="#111" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h5l7-6v20l-7-6H5z" fill="#fff"/><path d="M21 12.5l7 7M28 12.5l-7 7"/></svg>';
  function renderSoundBtn() {
    const b = $('btn-sound');
    b.innerHTML = Music.enabled ? SOUND_ON : SOUND_OFF;
    b.setAttribute('aria-label', Music.enabled ? 'Turn music off' : 'Turn music on');
    b.title = Music.enabled ? 'Music on' : 'Music off';
    b.classList.toggle('off', !Music.enabled);
  }
  renderSoundBtn();
  $('btn-sound').addEventListener('click', () => { Music.toggle(); renderSoundBtn(); });

  // ---------- helpers ----------
  // Which music goes with each screen (results picks its own stinger).
  const SCENE = { home: 'lobby', join: 'lobby', lobby: 'lobby', search: 'lobby', daily: 'lobby', game: 'game' };
  function show(id) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + id));
    window.scrollTo(0, 0);
    if (SCENE[id]) Music.play(SCENE[id]);
    document.dispatchEvent(new Event('ergadx:screen'));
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
  // Avatars are black & white; each seat (0-5) has its own pattern so players are easy to tell apart.
  function avatar(name, seat = 0) {
    return el('div', 'avatar v' + ((seat || 0) % 6), (name || '?').trim().charAt(0).toUpperCase() || '?');
  }
  const players = () => (S.room ? S.room.players : []);
  const me = () => players().find((p) => p.id === MY_ID);
  const others = () => players().filter((p) => p.id !== MY_ID);
  const opp = () => others()[0];
  const byId = (id) => players().find((p) => p.id === id) || (S.lastPlayers || []).find((p) => p.id === id);
  const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');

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
    hard: { name: 'Brainy', blurb: 'For only the brainy. No mercy.', bulbs: 3 },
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
    const n = r.players.length, max = r.maxPlayers || 6;
    $('lobby-title').textContent = isHost ? 'Invite your friends' : 'You\'re in!';
    $('invite-box').hidden = !isHost;
    $('invite-link').value = `${location.origin}/join/${r.code}`;
    const list = $('lobby-players'); list.textContent = '';
    r.players.forEach((p) => {
      const li = el('li'); li.append(avatar(p.name, p.seat), el('span', null, p.name + (p.id === MY_ID ? ' (you)' : '') + (p.connected === false ? ' (away…)' : '')));
      if (p.isHost) li.append(el('span', 'tag', 'Host'));
      list.append(li);
    });
    if (n < max) list.append(el('li', 'empty', n < 2 ? 'Waiting for friends to join…' : `Room for ${max - n} more`));
    $('lobby-count').textContent = `${n} / ${max} players`;
    renderLevels('lobby-levels');
    const play = $('btn-play');
    if (isHost) {
      const away = r.players.find((p) => p.connected === false && p.id !== MY_ID);
      play.disabled = n < 2 || !!away;
      play.textContent = n < 2 ? 'Waiting for friends…' : away ? `Waiting for ${away.name} to come back…` : `Play with ${n} players!`;
      $('lobby-hint').textContent = n < 2
        ? 'Send the link to 1 to 5 friends. It\'s fine to switch apps; your lobby stays open for 10 minutes.'
        : n < max ? 'Start now, or wait for more friends to join.' : 'The lobby is full. Start when ready!';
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
    const prevIds = players().map((p) => p.id).join();
    S.room = state;
    const inLastGame = (S.lastPlayers || []).some((p) => p.id === MY_ID);
    if (state.status === 'lobby' || (state.status === 'over' && !inLastGame)) {
      // New lobby, a reloaded tab, or someone who joined between games.
      if (!$('screen-lobby').classList.contains('active')) show('lobby');
      renderLobby();
    }
    if (state.status === 'over' && inLastGame) { renderRematch(); renderLevels('results-levels'); }
    if ((state.status === 'playing' || state.status === 'countdown') && prevIds !== state.players.map((p) => p.id).join()) setupScoreboard();
    updateScoreboard();
  });

  socket.on('queue:matched', () => { clearInterval(S.searchTimer); toast('Opponent found!'); });

  socket.on('room:closed', ({ reason }) => { toast(reason || 'Lobby closed'); goHome(); });

  socket.on('game:countdown', ({ ms }) => {
    S.inMatch = true; S.lastPlayers = null;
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
    document.querySelectorAll('#scoreboard .lock').forEach((l) => l.classList.remove('on'));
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
    const chip = document.querySelector(`#scoreboard [data-id="${CSS.escape(playerId)}"] .lock`);
    if (chip) chip.classList.add('on');
  });

  socket.on('game:reveal', (rev) => {
    stopTimer(); lockInputs();
    const q = S.q; if (!q) return;
    if (S.room) S.room.players = rev.players;
    const mine = rev.results[MY_ID] || {};
    const rest = rev.players.filter((p) => p.id !== MY_ID);
    if (q.type === 'choice') {
      [...$('q-options').children].forEach((b, i) => {
        b.classList.remove('selected');
        if (i === rev.correctIndex) b.classList.add('correct');
        else if (i === mine.choice) b.classList.add('wrong');
        // Small avatars show which option everyone else picked.
        const pickers = rest.filter((p) => rev.results[p.id] && rev.results[p.id].choice === i);
        if (pickers.length) {
          const wrap = el('span', 'picks');
          pickers.forEach((p) => { const a = avatar(p.name, p.seat); a.title = p.name; wrap.append(a); });
          b.append(wrap);
        }
      });
    }
    const box = $('q-reveal'); box.textContent = '';
    if (q.type === 'open') {
      const ans = el('div', 'answer-box'); ans.append(el('small', null, 'Correct answer'), document.createTextNode(rev.answer));
      box.append(ans);
    }
    const who = el('div', 'who' + (rev.players.length > 2 ? ' group' : ''));
    const m = rev.players.find((p) => p.id === MY_ID);
    if (m) who.append(resultTile('You', m, mine));
    rest.forEach((p) => who.append(resultTile(p.name, p, rev.results[p.id] || {})));
    box.append(who);
    updateScoreboard(true);
  });

  function resultTile(label, player, r) {
    const d = el('div', 'tile');
    const head = el('div', 'tile-head');
    head.append(avatar(player.name, player.seat), el('span', 'tile-name', label), el('span', r.correct ? 'ok' : 'bad', r.correct ? '✓' : '✗'));
    d.append(head, el('b', null, r.answer == null ? 'No answer' : r.answer));
    if (r.points) d.append(el('span', 'points-float', `+${r.points}`));
    return d;
  }

  // ---------- scoreboard ----------
  // 2 players: face-off layout (you vs them). 3-6 players: a grid of score chips.
  function setupScoreboard() {
    const board = $('scoreboard'); board.textContent = '';
    const list = players();
    const duo = list.length <= 2;
    board.className = 'scoreboard ' + (duo ? 'duo' : 'group');
    const m = me();
    const ordered = [m, ...others()].filter(Boolean);
    ordered.forEach((p, i) => {
      const chip = el('div', 'sb-player' + (p.id === MY_ID ? ' me' : '') + (duo && i === 1 ? ' opp' : ''));
      chip.dataset.id = p.id;
      const text = el('div', 'sb-text');
      text.append(el('div', 'sb-name', p.id === MY_ID && !duo ? 'You' : p.name), el('div', 'sb-score', String(p.score || 0)));
      const lock = el('span', 'lock', '✓');
      if (duo && i === 1) chip.append(lock, text, avatar(p.name, p.seat));
      else chip.append(avatar(p.name, p.seat), text, lock);
      board.append(chip);
    });
  }
  function updateScoreboard(bump) {
    for (const p of players()) {
      const chip = document.querySelector(`#scoreboard [data-id="${CSS.escape(p.id)}"]`);
      if (!chip) continue;
      const sc = chip.querySelector('.sb-score');
      const old = sc.textContent; sc.textContent = p.score;
      if (bump && String(p.score) !== old) { sc.classList.remove('bump'); void sc.offsetWidth; sc.classList.add('bump'); }
      chip.classList.toggle('away', p.connected === false);
    }
  }

  // ---------- results ----------
  const CROWN_SVG = '<svg class="crown" viewBox="0 0 84 66" aria-hidden="true" fill="#fff" stroke="#111" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"><path d="M8 54 L4 16 L24 33 L42 6 L60 33 L80 16 L76 54 Z"/><rect x="7" y="52" width="70" height="11" rx="4" fill="#111"/><circle cx="42" cy="37" r="6" fill="#111"/><circle cx="23" cy="42" r="4"/><circle cx="61" cy="42" r="4"/><circle cx="4" cy="16" r="4"/><circle cx="42" cy="6" r="4"/><circle cx="80" cy="16" r="4"/><path d="M16 28 l-3 -5 M14 34 l-6 0" stroke-width="3"/><path class="shine" d="M68 4 l2 6 6 2 -6 2 -2 6 -2 -6 -6 -2 6 -2z" fill="#111" stroke-width="1.5"/></svg>';

  function podiumEntry(p, isWinner, hasWinner) {
    const pod = el('div', 'pod');
    if (hasWinner) pod.classList.add(isWinner ? 'winner' : 'loser');
    if (isWinner) pod.insertAdjacentHTML('beforeend', CROWN_SVG);
    pod.append(avatar(p.name, p.seat), el('div', 'pname', p.id === MY_ID ? `${p.name} (you)` : p.name), el('div', 'pscore', p.score), el('div', 'pcorrect', `${p.correct}/10 correct`));
    return pod;
  }

  socket.on('game:over', (over) => {
    const { forfeit, players: all } = over;
    const winnerIds = over.winnerIds || (over.winnerId ? [over.winnerId] : []);
    const ranking = over.ranking || [];
    stopTimer();
    $('countdown').hidden = true;
    S.lastPlayers = all;
    const rankOf = (id) => (ranking.find((r) => r.id === id) || {}).rank;
    const ranked = ranking.map((r) => all.find((p) => p.id === r.id)).filter(Boolean);
    const group = all.length > 2;
    const iWon = winnerIds.includes(MY_ID);
    const soleWinner = winnerIds.length === 1;

    const podium = $('podium'); podium.textContent = '';
    const board = $('leaderboard'); board.textContent = ''; board.hidden = !group;
    if (!group) {
      // 1v1: both players side by side, crown on the winner.
      const m = all.find((p) => p.id === MY_ID), o = all.find((p) => p.id !== MY_ID);
      [m, o].filter(Boolean).forEach((p) => podium.append(podiumEntry(p, soleWinner && winnerIds[0] === p.id, soleWinner)));
    } else {
      // Group: crowned winner(s) on the podium, everyone ranked below.
      ranked.filter((p) => winnerIds.includes(p.id)).forEach((p) => podium.append(podiumEntry(p, true, true)));
      ranked.forEach((p) => {
        const li = el('li', (p.id === MY_ID ? 'me ' : '') + (winnerIds.includes(p.id) ? 'first' : ''));
        li.append(el('span', 'rank', ordinal(rankOf(p.id))), avatar(p.name, p.seat),
          el('span', 'lb-name', p.id === MY_ID ? `${p.name} (you)` : p.name),
          el('span', 'lb-correct', `${p.correct}/10`), el('span', 'lb-score', p.score));
        board.append(li);
      });
    }

    const names = (ids) => ids.map((id) => (all.find((p) => p.id === id) || {}).name).filter(Boolean);
    let title, sub = '';
    if (!group && !soleWinner) { title = 'It\'s a draw!'; sub = 'Dead even. Rematch to settle it.'; }
    else if (soleWinner && iWon) {
      title = 'You win!';
      sub = forfeit ? 'Everyone else left the game.' : group ? `Top of the table out of ${all.length} players.` : 'Long live the Brainy champion.';
    } else if (iWon) { title = 'It\'s a tie for first!'; sub = `You share the crown with ${names(winnerIds.filter((id) => id !== MY_ID)).join(' and ')}.`; }
    else if (soleWinner) {
      title = `${names(winnerIds)[0]} wins!`;
      sub = group && rankOf(MY_ID) ? `You finished ${ordinal(rankOf(MY_ID))} of ${all.length}.` : 'So close. Fancy a rematch?';
    } else { title = `${names(winnerIds).join(' & ')} tie for first!`; sub = rankOf(MY_ID) ? `You finished ${ordinal(rankOf(MY_ID))} of ${all.length}.` : ''; }
    $('result-title').textContent = title; $('result-sub').textContent = sub;
    renderRematch();
    renderLevels('results-levels');
    show('results');
    // Celebration for the winner(s), a comic "wah-wah" for everyone else, a "huh?" for a 1v1 draw.
    Music.stinger(iWon ? 'win' : (!group && !soleWinner) ? 'draw' : 'lose', 'lounge');
    if (iWon) setTimeout(() => confetti(soleWinner ? 220 : 120), 900);
  });

  // Online 1v1: both players vote for a rematch. Private lobbies: the host starts the next game.
  function renderRematch() {
    const btn = $('btn-rematch'), status = $('rematch-status'), invite = $('btn-results-invite');
    const r = S.room; const m = me();
    const list = players();
    invite.hidden = !(r && r.mode === 'private');
    if (!r || list.length < 2) {
      btn.disabled = true; btn.textContent = r && r.mode === 'private' ? 'Play again' : 'Rematch';
      status.textContent = r && r.mode === 'private' ? 'Everyone else has left. Invite more friends to play again.' : 'Your opponent has left.';
      return;
    }
    if (r.mode === 'private') {
      const away = list.find((p) => p.connected === false);
      if (m && m.isHost) {
        btn.disabled = !!away;
        btn.textContent = away ? `Waiting for ${away.name}…` : `Play again (${list.length} players)`;
        status.textContent = `${levelName(r.level)} mode. New friends can join with the invite link.`;
      } else {
        const host = list.find((p) => p.isHost);
        btn.disabled = true; btn.textContent = `Waiting for ${host ? host.name : 'the host'} to start…`;
        status.textContent = `Next game: ${levelName(r.level)} mode.`;
      }
      return;
    }
    const o = opp();
    const votes = r.rematchVotes || [];
    const iVoted = votes.includes(MY_ID), theyVoted = o && votes.includes(o.id);
    btn.disabled = iVoted;
    btn.textContent = iVoted ? 'Rematch requested' : theyVoted ? 'Accept rematch' : 'Rematch';
    status.textContent = iVoted ? `Waiting for ${o.name}…` : theyVoted ? `${o.name} wants a rematch!` : '';
  }
  $('btn-rematch').addEventListener('click', () => {
    if (S.room && S.room.mode === 'private') socket.emit('lobby:start', {}, (res) => { if (res && !res.ok) toast(res.error); });
    else socket.emit('rematch');
  });
  $('btn-results-invite').addEventListener('click', async () => {
    const link = `${location.origin}/join/${S.room.code}`;
    if (navigator.share) { navigator.share({ title: 'Brainy', text: 'Join our Brainy trivia game:', url: link }).catch(() => {}); return; }
    try { await navigator.clipboard.writeText(link); toast('Invite link copied!'); } catch { toast(link); }
  });
  socket.on('player:left', ({ name }) => { toast(`${name} left`); renderRematch(); });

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
    Music.play('game');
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
    showDailyDone(result, D.practice, true);
  }

  function showDailyDone(result, practice, fresh = false) {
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
    if (fresh && result.correct >= 8) { confetti(120); Music.stinger('win'); }
    else Music.play('lobby');
    refreshDailyBadge();
  }
})();

# Brainy

Live general knowledge trivia for the browser.

- **Challenge friend**: create a private lobby for 2–6 players, share the invite link, and the host presses **Play** once at least one friend has joined. The host picks the difficulty (Casual, Knowledgeable or Brainy).
- **Challenge online**: join the matchmaking queue and get paired with the next player who's waiting.
- **Daily training**: 10 timed flash cards a day. Everyone gets the same cards on the same date. Streaks are saved in the browser.

In a match, both players get the same 10 random questions at the same time: 7 multiple choice (4 options, 10 seconds) and 3 open answer (20 seconds). The correct answer is shown after each question. A correct answer scores 100 points plus up to 50 bonus points for speed. If scores are tied, the player with more correct answers wins. If that's tied too, it's a draw. At the end, a crown animation marks the winner and both players can choose to rematch.

## Run it

```bash
npm install
npm start            # http://localhost:3000  (set PORT to change)
npm test             # answer-matching + full 2-player match tests
```

To play across devices, deploy to any Node host that supports WebSockets (Render, Railway, Fly.io, a VPS). Invite links use the domain the game is served from.

## How it's built

| Path | What it does |
|---|---|
| `server.js` | Express + Socket.io: lobbies, invite links (`/join/CODE`), matchmaking queue, `/api/daily` |
| `src/rooms.js` | Match logic run on the server: timers, scoring, reveal, forfeit, rematch |
| `src/questions.js` | Loads the bank, picks 10 questions per match (avoiding repeats within a room), seeded daily set |
| `shared/answer.js` | Checks open answers on both server and browser: ignores case, accents, and "the"; allows small typos; numbers must match exactly |
| `public/` | Single-page client (HTML/CSS/JS, no build step) |
| `data/questions.json` | The question bank |

The server controls the game. Correct answers are sent only at reveal time, answers are checked and scored on the server, and late answers are rejected.

## Question bank format

```json
{ "id": "c001", "type": "choice", "category": "Geography",
  "question": "What is the capital of Australia?", "answer": "Canberra",
  "options": ["Canberra", "Sydney", "Melbourne", "Perth"] }

{ "id": "o001", "type": "open", "category": "Geography",
  "question": "What is the capital of Italy?", "answer": "Rome", "accept": ["Roma"] }
```

For choice questions, put the correct answer anywhere in `options`; options are shuffled for each match. For open questions, list other acceptable spellings in `accept`. `npm test` checks every question in the bank.

## Next steps worth considering
- Accounts and a server-side daily leaderboard (daily progress is currently stored in the browser)
- Reconnecting to a match after a brief network drop (a disconnect currently counts as a forfeit)
- Redis for room state if you run more than one server instance

# Generals Online

A two-player online strategy game with hidden ranks. You and a friend each command 21 pieces whose ranks the other
player can't see. Move, challenge, bluff, and capture the enemy Flag.

## Play with friends

1. One player opens the site, types a callsign, picks a time control and clicks **Create game**.
2. Click **Copy invite link** and send it to your friend. They open it, type a callsign and click **Join**.
3. Both set up their armies (or click **Random setup**) and click **Ready**.

Your callsign is your name on the all-time **leaderboard** (header button, and the Hall of fame in the lobby), so use
the same one every time. The **Who beats whom** chart beside the board shows what every rank beats; hover a rank or
select one of your pieces to highlight what it beats (green) and what beats it (red).

If you refresh or lose connection, open the same link again and you get your seat back. After a game, click **Rematch**:
the score carries over and the first move alternates.

The game has sound effects. Use the speaker button in the top-right corner to mute them; the setting is remembered.
The visual and audio design is described in [docs/DESIGN.md](docs/DESIGN.md).

## Rules

**Board:** 9 columns × 8 rows. Each player sets up on their own first 3 rows (27 squares, 6 stay empty).

**Pieces (21 each), highest to lowest:** 5★, 4★, 3★, 2★ and 1★ General, Colonel, Lt. Colonel, Major, Captain,
1st Lieutenant, 2nd Lieutenant, Sergeant, Private ×6, plus Spy ×2 and the Flag.

**Moving:** players take turns moving one piece one square forward, back, left or right. Diagonal moves are not allowed.
The first player is random in the first game and then alternates.

**Challenges:** moving onto an enemy piece challenges it. The server acts as the arbiter:

| Matchup | Result |
|---|---|
| Higher rank vs lower rank | Higher rank wins |
| Same rank | Both are removed |
| Spy vs any officer (Sergeant to 5★ General) | Spy wins, whoever attacks |
| Private vs Spy | Private wins, whoever attacks |
| Anything vs Flag | The Flag loses (a Flag attacking the enemy Flag wins) |

Each player only learns whether their own piece won or lost. Enemy ranks are never sent to your browser until the
game ends, so they can't be seen with the browser's developer tools.

**Winning:**
- Eliminate the enemy Flag.
- Get your Flag to the opponent's back row. If no enemy piece is directly beside it (left, right, front or back;
  diagonals don't count) it wins at once. Otherwise the opponent gets one turn to challenge it, and if it survives, it wins.
- The opponent resigns, or has no legal move.

**Draws:**
- 50 moves each without any challenge is a draw.
- You can't make a move that repeats the same position a third time. Pick a different move.
- Draw by agreement: one player offers, the other accepts.

**Clocks:** the player who creates the game picks a time control:

| Time control | Clock each | Added per move | Setup time |
|---|---|---|---|
| Blitz | 5 min | 3 s | 90 s |
| Standard (default) | 10 min | 5 s | 2 min |
| Long | 20 min | 10 s | 3 min |
| No clock | none | none | none |

Your clock runs only on your turn. If it reaches zero you lose, even if a move was on its way. The clock keeps running
if you disconnect. The setup timer starts once both players are in; when it runs out, anyone not ready gets their
remaining pieces placed at random and is made ready. A rematch keeps the same time control.

**Leaderboard:** every finished game counts for both callsigns (case doesn't matter): win 3 points, draw 1, loss 0.
Ranking is by points, then wins, then fewest losses. It also shows win rate and the current and best win streak.
Games that end during setup don't count, and neither does a game where both players use the same callsign.

## Run it locally

```
npm install
npm start
```

Then open http://localhost:3000. To try both sides yourself, open the invite link in a second tab.

Run the tests with `npm test`.

Locally, the leaderboard is saved to `data/leaderboard.json` (ignored by git; set `DATA_DIR` to put it elsewhere).
Set `DATABASE_URL` to a Postgres connection string to use a database instead.

## Put it online (free)

The server keeps games in memory and uses WebSockets, so it needs a Node host rather than a static site host.
[Render](https://render.com) works on its free plan:

1. Push this repo to GitHub.
2. On Render: **New → Blueprint**, choose this repository. It reads `render.yaml` and deploys it.
3. For a leaderboard that lasts, create a free Postgres database (for example on [Neon](https://neon.tech)), copy its
   connection string, and paste it into the service's `DATABASE_URL` environment variable on Render. The `players`
   table is created automatically.
4. Share the `https://….onrender.com` address with your friends.

On the free plan the server sleeps after about 15 minutes with no visitors. The first visit after that takes
up to a minute to load, and any unfinished games are lost when it sleeps or redeploys. Render's free disk is also
wiped then, which is why the leaderboard needs `DATABASE_URL`; without it the leaderboard starts empty after each restart.

## Code layout

| File | What it does |
|---|---|
| `game.js` | The rules engine: setup, moves, challenges, win and draw rules, clocks and the setup timer. It has no networking. |
| `server.js` | Express and Socket.io: rooms, seats, rejoining, time controls and timers, and building each player's view (with enemy ranks hidden). Also serves `/api/leaderboard` and `/api/rules` (the "who beats whom" chart, computed from `game.js`). |
| `store.js` | The all-time leaderboard: a JSON file locally, or Postgres when `DATABASE_URL` is set. |
| `public/` | The browser client: lobby, board, setup tray, log and chat. `fx.js` does the animations and particles; `sound.js` synthesises the sound effects. |
| `test/game.test.js` | Unit tests for the rules and clocks (`npm test`). |
| `test/store.test.js` | Leaderboard tests for the file store and for Postgres (via the in-memory `pg-mem`). |

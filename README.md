# Generals Online

A two-player online strategy game with hidden ranks. You and a friend each command 21 pieces whose ranks the other
player can't see. Move, challenge, bluff, and capture the enemy Flag.

## Play with friends

1. One player opens the site, types a name and clicks **Create game**.
2. Click **Copy invite link** and send it to your friend. They open it, type a name and click **Join**.
3. Both set up their armies (or click **Random setup**) and click **Ready**.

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

## Run it locally

```
npm install
npm start
```

Then open http://localhost:3000. To try both sides yourself, open the invite link in a second tab.

Run the rules tests with `npm test`.

## Put it online (free)

The server keeps games in memory and uses WebSockets, so it needs a Node host rather than a static site host.
[Render](https://render.com) works on its free plan:

1. Push this repo to GitHub.
2. On Render: **New → Blueprint**, choose this repository. It reads `render.yaml` and deploys it.
3. Share the `https://….onrender.com` address with your friends.

On the free plan the server sleeps after about 15 minutes with no visitors. The first visit after that takes
up to a minute to load, and any unfinished games are lost when it sleeps or redeploys.

## Code layout

| File | What it does |
|---|---|
| `game.js` | The rules engine: setup, moves, challenges, win and draw rules. It has no networking. |
| `server.js` | Express and Socket.io: rooms, seats, rejoining, and building each player's view (with enemy ranks hidden). |
| `public/` | The browser client: lobby, board, setup tray, log and chat. `fx.js` does the animations and particles; `sound.js` synthesises the sound effects. |
| `test/game.test.js` | Unit tests for the rules (`npm test`). |

# Generals: The Strategy Game

A two-player online strategy game with hidden ranks. You and a friend each command 21 pieces whose ranks the other
player can't see. Move, challenge, bluff, and capture the enemy Flag.

## Play with friends

1. Sign in first: create an account (username and password) or play as a guest (just a name).
2. One player picks a time control and clicks **Create room**. They sit in blue.
3. Click **Copy invite link** and send it to your friend, or tell them the room code. They open the link (or type the
   code in the lobby), sign in the same way and click **Join**: the first to join takes the open seat. Anyone else who
   joins watches.
4. Both set up their armies (or click **Random setup**, or **Load** a saved layout) and click **Ready**. After you place a piece the next rank is held for you; click a placed
piece to move it instead and the hold comes back after the move.

Your username is your name on the all-time **leaderboard** (header button, and the Hall of fame in the lobby). The **Who beats whom** chart beside the board shows what every rank beats; hover a rank or
select one of your pieces to highlight what it beats (green) and what beats it (red).

If you refresh or lose connection, open the same link again and you get your seat back, even on another device where you
are signed in as the same user. After a game, click **Rematch**:
the score carries over and the first move alternates.

The game has sound effects. Use the speaker button in the top-right corner to mute them; the setting is remembered.
The visual and audio design is described in [docs/DESIGN.md](docs/DESIGN.md).

## Accounts, guests and layouts

- **Usernames** are 3 to 20 characters: ASCII letters, numbers, `_` and `-`, unique ignoring case. **Passwords** need at
  least 8 characters. Passwords are hashed with scrypt; you stay signed in for 30 days through an HttpOnly cookie.
  You can change your username once (Change username in the header); your record and layouts stay with you.
- **Guests** pick a name only. A guest name is released after 30 days without a game (never while the guest is seated in
  a room). **Add password** in the header turns a guest into a full account and keeps the name, record and layouts.
  Signing out as a guest asks for confirmation, because the guest can't sign back in.
- **Rate limits:** 10 failed sign-ins per 15 minutes per IP and per username; 10 new accounts per IP per hour.
- **Saved layouts:** up to 5 per user, with names of 1 to 24 characters. One can be your default. It is placed for you
  when setup begins and after a rematch. In the setup panel, **Load** puts a layout on the board and **Save** stores
  the current one (all 21 pieces must be placed); both are disabled once you are Ready.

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

**Clocks:** the player who creates a room picks its time control; in a quick match, each player picks the time control
they queue for and is paired with someone who picked the same one:

| Time control | Clock each | Added per move | Setup time |
|---|---|---|---|
| Blitz | 5 min | 3 s | 90 s |
| Standard (default) | 10 min | 5 s | 2 min |
| Long | 20 min | 10 s | 3 min |
| No clock | none | none | none |

Your clock runs only on your turn. If it reaches zero you lose, even if a move was on its way. The clock keeps running
if you disconnect. The setup timer starts once both players are in; when it runs out, anyone not ready gets their
default layout placed first (only on free squares, for pieces not yet placed), then any pieces still left placed at
random, and is made ready. A rematch keeps the same time control.

**Leaderboard:** every finished game between two players counts for both users: win 3 points, draw 1, loss 0. Guests appear too, tagged as guests.
Ranking is by points, then wins, then fewest losses. It also shows win rate and the current and best win streak.
Games that end during setup don't count, nor does a game where both seats are the same user, nor a solo game
against a bot.

## Quick match, solo play, private rooms and spectators

- **Play solo:** pick a bot (**Easy**, **Medium** or **Hard**) and a time control, then click **Play the bot**. The
  bot deploys at once and moves after a short pause. It knows only what a player in its seat would know: its own
  ranks, where your pieces stand, which have moved and the result of each challenge, never your ranks. Easy moves at
  random; Medium weighs each challenge against the army's makeup; Hard also remembers what every challenge showed,
  guesses where your Flag hides, guards its own and runs its Flag home when the way is clear. A bot always accepts a
  **Rematch** and declines draws. Solo games have no spectators and never count on the leaderboard.
- **Quick match:** pick a time control in the lobby and click **Find a match**. You are paired with the next player
  waiting for the same time control, never with yourself. **Cancel** leaves the queue. A quick match has no spectators
  and no invitations; afterwards you can **Rematch**, **Find new match** or go back to the **Lobby**. Leaving the
  table or going to the **Lobby** takes you out of the room.
- **Private room:** the creator sits in blue. The first person to join takes the open seat, unless they tick **Just
  watch**; everyone else watches. Until both seats have been filled, a spectator can also click **Take a seat**. After
  that, a free seat is filled only by an invitation from a seated player (it expires after 60 seconds, one at a time),
  or by **Take a seat** when nobody is seated. A room holds up to 30 people.
- **Leave table** works during setup or after the game ends (otherwise: "Finish or resign the game before leaving the
  table."). The leaver becomes a spectator, the other player stays seated with their default layout placed again, and
  the score starts again for each pair of players.
- **Leave room** takes you back to the lobby. Spectators can leave at any time, players whenever **Leave table** is
  allowed.
- **Spectators** see no pieces during setup, only how many each side has placed. During play they see both armies as
  blank backs, and they get no ranks until the game ends. Their chat lines are tagged "spectator". The server enforces
  this: it never sends them a rank.

## Fullscreen, auto-hold and skins

- **Fullscreen:** press **F** or click **Fullscreen** for a big board with a **Who eats whom** feed of battle results.
  It shows only your own ranks (the enemy's stay "?"). **Esc** leaves.
- **Setup auto-hold:** after you place a piece, the next rank is held for you. Clicking a placed piece pauses the hold
  so you can move or swap it; it resumes after the move.
- **Skins:** Command (default), Field Manual and Keep, from the **Skin** menu. Only you see your skin, and it is saved
  on your account (guests too).

## Run it locally

```
npm install
npm start
```

Then open http://localhost:3000. To try both sides yourself, open the invite link in a private window and play as a guest for the second seat: two
tabs of one browser share the same sign-in, so they would be the same user.

Run the tests with `npm test`.

Locally, accounts, layouts and the leaderboard are saved to `data/store.json` (ignored by git; set `DATA_DIR` to put it
elsewhere), guarded by a `server.lock` file so only one server uses it. Set `DATABASE_URL` to a Postgres connection
string to use a database instead.

**Forgot a password?** Run `npm run reset-password -- <username>`. It sets a random 12-character password, signs that
user out everywhere and prints the password once. It refuses guests. With the file store it refuses while the server
is running ("Stop the server first"). For production, run it on your own computer with `DATABASE_URL` set to the
production connection string (Render's free plan has no shell).

## Put it online (free)

The server keeps games in memory and uses WebSockets, so it needs a Node host rather than a static site host.
[Render](https://render.com) works on its free plan:

1. Push this repo to GitHub.
2. On Render: **New → Blueprint**, choose this repository. It reads `render.yaml` and deploys it.
3. Create a free Postgres database (for example on [Neon](https://neon.tech)), copy its connection string, and paste it
   into the service's `DATABASE_URL` environment variable on Render. It is required: on Render the server refuses to
   start without it (it exits with an error), and it also exits if the database can't be reached at startup. The tables
   are created automatically.
4. Share the `https://….onrender.com` address with your friends.

On the free plan the server sleeps after about 15 minutes with no visitors. The first visit after that takes
up to a minute to load, and any unfinished games are lost when it sleeps or redeploys. Render's free disk is also
wiped then, which is why accounts, layouts and the leaderboard need `DATABASE_URL`.

## Code layout

| File | What it does |
|---|---|
| `game.js` | The rules engine: setup, moves, challenges, win and draw rules, clocks and the setup timer. It has no networking. |
| `bot.js` | The computer opponents for solo play (easy, medium, hard): layouts and moves, from the bot's own view only. |
| `server.js` | Express and Socket.io: rooms, seats, rejoining, time controls and timers, and building each player's view (with enemy ranks hidden). Also serves `/api/leaderboard` and `/api/rules` (the "who beats whom" chart, computed from `game.js`). |
| `store.js` | Storage for accounts, sessions, layouts and the leaderboard: a JSON file locally, or Postgres when `DATABASE_URL` is set. |
| `auth.js` | Password hashing (scrypt), sign-in sessions and rate limits. |
| `accounts.js` | The sign-in routes under `/api/auth`: create account, sign in, guest, add password, change username, sign out, who am I. (Saved layouts go over the socket in `server.js`.) |
| `scripts/reset-password.js` | `npm run reset-password -- <username>`: sets a new random password. |
| `public/` | The browser client: lobby, board, setup tray, log and chat. `account.js` does the sign-in card and header account controls; the layouts panel is in `client.js`. `fx.js` does the animations and particles; `sound.js` synthesises the sound effects. |
| `test/game.test.js` | Unit tests for the rules and clocks (`npm test`). |
| `test/store.test.js` | Leaderboard tests for the file store and for Postgres (via the in-memory `pg-mem`). |
| `test/auth.test.js` | Tests for password hashing, sessions and rate limits. |
| `test/server.test.js` | End-to-end tests for accounts, seats, layouts and the setup timeout. |
| `test/reset-password.test.js` | Tests for the reset-password script. |

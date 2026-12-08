# Accounts, guests and saved layouts: design

Date: 2026-12-08 · Status: draft for the owner's approval · Branch: `accounts-layouts`

## Why

Today a player is whatever callsign they type in the lobby. Nothing stops someone playing under a friend's name, and
the all-time leaderboard (v0.3) counts results by that typed name. The owner wants each player's data kept under an
identity only they can use: either a real account (username + password) or a guest with a unique username.

Second, setting up 21 pieces by hand every game is slow. Each player should be able to save board layouts and load
one in a click (or have it placed automatically) before the game starts. This is R1.3 "saved formations" from the
improved ruleset.

The game is played by the owner and friends. It is not deployed yet, so there is no leaderboard data to migrate.

## Goals

1. Sign in with **username + password**, or play as a **guest** with a username. You must be one or the other to
   create or join a game. The lobby's free-text "Callsign" box goes away.
2. Usernames are unique across accounts and guests, ignoring case.
3. Stay signed in on a device for 30 days; a Sign out button.
4. A guest can add a password at any time and become a full account with the same name and record.
5. The leaderboard counts results per user. Guests appear on it, marked "guest".
6. A guest name with no games for 30 days is released, along with its record and layouts.
7. Up to 5 named saved layouts per player (guests too), stored on the server, usable from any device you sign in on.
8. Save the current setup, load a layout in one click, rename, delete, overwrite, and star one as the default.
9. The starred default is placed automatically when setup begins; if the setup timer runs out, unplaced pieces go
   where the default puts them before the rest go at random.

## Non-goals

- Email addresses, email password reset, "Sign in with Google" or any other outside sign-in service.
- Profiles, avatars, friends lists, match history pages.
- Keeping unfinished games across server restarts (games stay in memory).
- Sharing layouts between players.

## Anti-goals (a failure even if it works)

- Passwords stored, logged or sent anywhere in readable form.
- Any leak of enemy ranks. The server stays the arbiter: `viewFor` is unchanged in what it hides, and a layout only
  ever describes your own pieces.
- A layout that lets a player place an illegal army (wrong piece counts, outside the three setup rows). The server
  validates every layout it saves and every placement it makes.
- Losing the "rejoin after refresh" behaviour players have now.

## Constraints

- Node ≥18, Express 4, Socket.io 4, existing code style (plain JS, no build step, no frameworks in the browser).
- Storage keeps the v0.3 pattern in `store.js`: a JSON file locally (`DATA_DIR`, default `data/`), Postgres when
  `DATABASE_URL` is set. On Render the database is now essential: accounts live there.
- Render free plan: no shell access on the server, disk wiped on restart, HTTPS in front of the app (proxy).
- No new runtime dependency for sign-in: password hashing uses Node's built-in `crypto.scrypt`.
- `npm test` must pass; tests use `node:test`, and Postgres code is tested with `pg-mem` (dev dependency).
- Owner's rules: work on a branch, open a PR, merge only on the owner's word; rules text changes go to all four places
  (`game.js`/`server.js`, How to Play dialog, `README.md`, vault `01 Game/Rules.md`); visual rules in `docs/DESIGN.md`.

## Approaches considered

1. **Built into the game's own code (chosen).** scrypt password hashes; on sign-in the server creates a random
   session token, stores its hash, and sends the token as an HttpOnly cookie. Sockets read the same cookie on
   connect. Sign out deletes the session. Fits the existing file/Postgres store; least code; no new packages.
2. **A login library** (Passport + express-session + a session-store package). Well known, but 3–4 new packages and
   mostly features for outside sign-in services we won't use.
3. **Self-contained tokens in the browser (JWT).** No server-side sessions, but a stolen token can't be revoked before
   it expires, sign-out isn't real, and keeping it in script-readable storage is riskier.

The owner chose username + password over Google sign-in and email codes, then left the implementation approach to
Claude ("proceed on what you think is best"); approach 1 is Claude's pick.

## Decided with the owner

- **Sign-in method:** username + password, built into the game. No email; a forgotten password is reset by the owner
  with a command (below).
- **Lobby:** a sign-in card comes first:

  ```
  ┌ Sign in ─────────────────────────────┐
  │ Username [________]  Password [____] │
  │ [Sign in]  [Create account]          │
  │ ─────────── or ───────────           │
  │ Guest name [________]  [Play as guest] │
  └──────────────────────────────────────┘
  ```

  Once signed in, the card is replaced by "Signed in as **Alex**" (with a "guest" tag for guests) and Create/Join
  work as now.
- **Usernames:** 3–20 characters from letters, digits, `_` and `-`; unique ignoring case across accounts and guests.
  The spelling the player typed is kept for display.
- **Passwords:** at least 8 characters (cap at 200 to bound hashing cost).
- **Staying signed in:** 30 days per device, with Sign out in the header.
- **Guests:** identity lives only in that browser's cookie. Guests are on the leaderboard marked "guest". A guest can
  add a password at any time to become a full account (same user, same record, same layouts). A guest with no games
  for 30 days is released: the name becomes free and its record and layouts are deleted.
- **Layouts:** up to 5 named layouts per player, guests included, stored on the server. Panel above the piece tray in
  setup:

  ```
  ┌ Your layouts ───────────────────┐
  │ ★ Flag fortress      [Load] [⋯] │
  │   Spy rush           [Load] [⋯] │
  │   Balanced           [Load] [⋯] │
  │ [Save current layout]  (3 of 5) │
  ├ Your army ──────────────────────┤
  │ (piece tray as now)             │
  ```

  - **Save current layout** is enabled once all 21 pieces are placed; it asks for a name or which layout to overwrite.
  - **Load** replaces the whole current setup with the layout. The player can still change it, then clicks Ready.
  - The `⋯` menu: rename, set/unset default (star), delete. At most one default.
  - **Default:** when a player's setup begins (on taking a seat in a new game, and on each rematch) and none of their
    pieces is placed yet, the default layout is placed automatically. They still click Ready.
  - **Setup timer:** when it runs out, a late player's unplaced pieces first go to the squares their default layout
    gives them (if those squares are free); anything still unplaced goes at random, as now.

## Claude's calls (the builder may refine, not reverse, without asking the owner)

### Identity and sessions
- **Hashing:** `crypto.scrypt` with N=16384, r=8, p=1, 16-byte random salt, 64-byte key, stored as
  `scrypt$16384$8$1$<salt b64>$<hash b64>`; compare with `crypto.timingSafeEqual`.
- **Sessions:** 32 random bytes, sent to the browser as cookie `gsid` (base64url). The store keeps only its SHA-256
  hash, the user id and an expiry. Cookie flags: `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age` 30 days, `Secure` when
  the request came over HTTPS (`app.set('trust proxy', 1)` for Render). Sliding expiry: a session used more than a day
  after its last renewal is extended to 30 days from now and the cookie re-sent. Expired sessions are purged by the
  same periodic job as guests.
- **HTTP endpoints** (JSON bodies, `express.json()` with a small size limit; reject non-JSON):
  - `POST /api/auth/register {username, password}` → creates account, signs in.
  - `POST /api/auth/login {username, password}` → signs in. Failure text is always "Wrong username or password."
  - `POST /api/auth/guest {username}` → creates guest, signs in.
  - `POST /api/auth/upgrade {password}` → current guest becomes an account.
  - `POST /api/auth/logout` → deletes the session, clears the cookie.
  - `GET /api/auth/me` → `{username, guest}` or 401.
  - All return `{user: {username, guest}}` on success and `{error}` with 400/401/409/429 otherwise.
- **CSRF:** `SameSite=Lax` plus JSON-only bodies is enough for this app (cross-site forms can't send JSON with the
  cookie).
- **Rate limits (in memory):** max 10 failed logins per IP and per username in 15 minutes (429 "Too many attempts, try
  again in N minutes"); max 10 new guests/accounts per IP per hour, to stop name squatting.
- **Sockets:** an `io.use` middleware parses the `cookie` header on connect and attaches the user (or none).
  `create` and `join` without a user fail with "Sign in or play as a guest first." After sign-in, sign-out or upgrade
  the browser reconnects its socket so the server sees the new cookie.

### Seats and rejoining
- A seat belongs to a **user id**, replacing the per-room seat token in localStorage/sessionStorage. Joining a room
  where you already hold a seat gives that seat back (this is the new rejoin path). If that seat is open in another
  tab, the older tab is told "This game was opened in another tab." and disconnected (as now).
- One user can't hold both seats ("You're already in this game."). Consequence: testing both sides alone now needs two
  identities, e.g. a private window as a guest (README to say so).
- The seat's display name is the username. The old `name` payload on `create`/`join` is dropped.

### Leaderboard
- Results are recorded per user id when the game ends (same conditions as v0.3: only if play had started). The
  "same callsign on both sides" rule disappears because one user can't take both seats.
- Rows show the username and a "guest" tag for guests. Ranking, points and columns stay as v0.3.
- The v0.3 `players` table/file (keyed by typed name) is not migrated; nothing has been deployed. The new store
  ignores it.

### Layouts
- **Format:** a layout is 21 entries `{type, row, col}` in the player's own view: `row` 0 = your back row, 2 = your
  front row; `col` 0 = leftmost column as you look at the board. Board squares: blue `r = row, c = col`; red
  `r = 7 - row, c = 8 - col` (a 180° turn, matching how the client already draws each side).
- **Validation (server):** exactly the army's counts per type (`PIECES` in `game.js`), 21 distinct squares, rows 0–2,
  cols 0–8. Names 1–24 characters, trimmed, unique per user ignoring case. At most 5 per user.
- **Saving** reads the player's current placement from the game state on the server (the client never sends
  positions), so a saved layout is always a legal army.
- **Socket events:** `layouts:save {name, replaceId?}`, `layouts:load {id}`, `layouts:rename {id, name}`,
  `layouts:delete {id}`, `layouts:default {id | null}`. The server answers each with `layouts` (the player's full
  list: `[{id, name, isDefault, cells}]`), and also sends `layouts` right after a signed-in socket connects. Loading is
  a setup action like `randomize` (only during setup, only when not ready) and goes through the engine.
- **Engine additions (`game.js`):** `setupApply(state, color, layout)` places a whole army from a layout (clears
  first); `setupTimeout(state, now, defaults)` takes an optional per-colour default layout and uses it for unplaced
  pieces before randomising. Both validate and stay pure (no I/O).

### Storage (`store.js`)
- One interface, both back ends: users (`id`, `username`, `username_key` unique, `password_hash` null for guests,
  `guest`, `created_at`, `last_played`), stats per user (the v0.3 columns), sessions (`token_hash`, `user_id`,
  `expires_at`, `renewed_at`), layouts (`id`, `user_id`, `name`, `cells` JSON, `is_default`, `updated_at`).
- Postgres: tables created on start (`CREATE TABLE IF NOT EXISTS`), foreign keys with `ON DELETE CASCADE` from user.
- File store: one JSON file, written atomically as now.
- **Guest release job:** runs at start and hourly; deletes guests whose `last_played` (or `created_at` if they never
  finished a game) is older than 30 days, with their sessions, stats and layouts. Also purges expired sessions.

### Password reset command
- `npm run reset-password -- <username>`: sets a new random 12-character password, deletes that user's sessions,
  prints the new password once. Uses `DATABASE_URL` if set, else the local file. Render's free plan has no server
  shell, so the owner runs it on their own computer with `DATABASE_URL` set to the production database's connection
  string. Refuses guests ("guests have no password; they can add one in the game").

### UI
- Lobby: sign-in card first (sketch above); after sign-in, "Signed in as …" with Sign out and, for guests,
  **Add password** (a small dialog). Errors appear in the card.
- Header: the signed-in name and a Sign out button, visible in the lobby and in games.
- Setup: the layouts panel above the tray (sketch above). Save asks for a name in a small dialog that also lists
  existing layouts to overwrite; at 5 layouts, saving requires overwriting.
- Leaderboard: "guest" tag on guest rows; "you" highlight now uses the signed-in user, not the typed name.
- Visual rules from `docs/DESIGN.md` apply (brass accent for UI, team colours only for team things).

### Edge cases (settled after the builder check)
- **Ended sessions on open connections:** sign-out elsewhere and `reset-password` delete sessions, so the server
  re-checks a socket's session on every `create`, `join` and layout action, and once a minute for connected sockets.
  A socket whose session is gone is told "You've been signed out." and disconnected.
- **Guest release vs. live games:** the release job skips guests who hold a seat in any room in memory. Recording a
  result for a user that no longer exists is skipped quietly.
- **Storage at start:** if `DATABASE_URL` is set and the database can't be reached, the server exits with an error
  (Render then shows the failed deploy). If the `RENDER` environment variable is set but `DATABASE_URL` isn't, the
  server refuses to start with a message saying to set it, instead of quietly using a disk that is wiped. Locally the
  file store is used as now.
- **Opening a game link:** loading the page with `?game=CODE` sends a join that only gives back a seat you already
  hold (`rejoinOnly`). If you have none, the lobby shows "You've been invited to game CODE" and you click Join, as now.
- **Stats table name:** per-user stats use a new table (`user_stats`), since a v0.3 `players` table may exist.
- **Guest sign-out:** asks for confirmation first ("You're a guest: signing out loses this name and its record unless
  you add a password first.").
- **`reset-password` on the file store:** refuses to run while the server holds the file (a lock file written at
  start); it says to stop the server first. Against Postgres it runs any time.
- **Username letters:** plain ASCII only (`A–Z a–z 0–9 _ -`), so lookalike letters can't impersonate.

### Rules text (all four places)
- Lobby/How to Play/README/vault Rules: "callsign" becomes "username"; how accounts and guests work; guest release
  after 30 days; saved layouts, the default layout, and the setup-timeout behaviour with a default.

## Testing

- Unit (`node:test`): username/password validation, hash/verify, session token hash and expiry; layout transform for
  both colours; layout validation; `setupApply`; `setupTimeout` with and without a default (default squares taken by
  already-placed pieces → those pieces go at random).
- Store tests on both back ends: create account/guest, uniqueness ignoring case, upgrade guest, sessions (create,
  look up, renew, expire, delete), layouts (save, cap of 5, unique names, one default, cascade delete), guest release.
- Server integration test (new): start the server on a random port and drive two players with `socket.io-client`
  (dev dependency) and `fetch` with cookies: register, guest, create, join, rejoin, layout save/load, a finished game
  reaching the leaderboard. This replaces the "two tabs in one browser" trick, which no longer works because tabs share
  the sign-in cookie.
- Browser check in the preview pane: lobby sign-in flows, layouts panel, phone layout.

## Left to the builder

- File layout (e.g. an `auth.js` beside `store.js`), refactoring `server.js` so tests can start it, exact error
  messages, CSS details within `docs/DESIGN.md`, the order of the implementation steps.

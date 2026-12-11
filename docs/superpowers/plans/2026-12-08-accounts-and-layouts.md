# Accounts, guests and saved layouts: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Players sign in (username + password) or play as a guest with a unique username; results and up to 5 saved board layouts are kept per user.

**Architecture:** Pure helpers in `auth.js` (hashing, tokens, cookies, rate limits) and pure layout rules in `game.js`. `store.js` keeps its two back ends (JSON file / Postgres) behind one async interface, now holding users, sessions, stats and layouts. `server.js` becomes `createServer({store, env})` so tests can start it; HTTP routes in `accounts.js` handle sign-in, and sockets read the same HttpOnly cookie.

**Tech Stack:** Node ≥18, Express 4, Socket.io 4, `pg` 8; tests with `node:test`, `pg-mem`, and `socket.io-client` (new dev dependency).

**Spec:** `docs/superpowers/specs/2026-12-08-accounts-and-layouts-design.md`

## Global Constraints

- No new runtime dependencies. New dev dependency allowed: `socket.io-client@4`.
- Usernames: trim, then `/^[A-Za-z0-9_-]{3,20}$/`; unique by `toLowerCase()` across accounts and guests; display spelling kept.
- Passwords: string, length 8–200. Hash: `crypto.scrypt`, N=16384, r=8, p=1, 16-byte salt, 64-byte key, stored `scrypt$16384$8$1$<salt b64>$<hash b64>`, compared with `timingSafeEqual`.
- Session cookie `gsid`: 32 random bytes base64url; store keeps only SHA-256 hex; `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` (30 days), `Secure` when `req.secure`; `app.set('trust proxy', 1)`. Renew when last renewal > 1 day ago.
- Rate limits (in memory): 10 failed logins per IP and per username key per 15 min → 429; 10 new users (accounts + guests) per IP per hour → 429.
- Login failure text is always exactly: `Wrong username or password.`
- Layouts: max 5 per user; names trimmed, 1–24 chars, unique per user ignoring case; at most one default. Cells `{type,row,col}`, row 0 = own back row, col 0 = own leftmost. Blue `[row, col]`, red `[7-row, 8-col]`.
- Guests released when `lastPlayed ?? createdAt` is older than 30 days, unless seated in a room in memory.
- Server is the arbiter: `viewFor` hides exactly what it hides today.
- Startup: `RENDER` set without `DATABASE_URL` → exit 1 with message; `DATABASE_URL` set but unreachable → exit 1.
- Commits on branch `accounts-layouts` only; no push without the owner's OK. `npm test` passes after every task.
- Rules text changes go to the How to Play dialog, `README.md` and the vault note together (Task 9).

## Review Focus

1. **Username typed with spaces or another case** ("alex " / "ALEX" when "Alex" exists): trimmed, then refused as taken (409), and `login` with "ALEX" signs into "Alex". → Task 3 + Task 4 tests.
2. **Same user opens the same game in a second tab or on a phone:** gets their own seat back, the old tab is told "This game was opened in another tab."; never takes the second seat. → Task 4 test `same user second socket takes own seat back`.
3. **Expired or deleted session cookie** (guest released, password reset, signed out elsewhere): HTTP `me` returns 401 and clears the cookie; a connected socket is disconnected with "You've been signed out." on its next action. → Task 4 tests.
4. **Layout actions at the wrong moment:** load while ready or during play, save with pieces unplaced, a 6th layout without `replaceId`, a layout id belonging to another user → each refused with a message, state unchanged. → Task 5 tests.
5. **Setup timeout with a default whose squares are already taken** by the player's own manually placed pieces: placed pieces stay, the default fills only free squares for still-unplaced types, the rest go random; army is complete and legal. → Task 1 test.

---

### Task 1: Layout rules in the engine

**Files:**
- Modify: `game.js` (add functions; change `setupTimeout`)
- Test: `test/game.test.js`

**Interfaces:**
- Produces:
  - `squareFor(color: 'blue'|'red', row: number, col: number) -> [r, c]`
  - `validateLayout(cells: Array<{type,row,col}>) -> string|null` (error text or null)
  - `layoutFromState(state, color) -> cells|null` (null if any own piece unplaced; cells sorted by `PIECE_TYPES` order, then row, col)
  - `setupApply(state, color, cells) -> {ok:true}|{ok:false,error}` (setup phase and not ready; clears own pieces then places)
  - `setupTimeout(state, now, defaults = {}) -> boolean` where `defaults = {blue?: cells, red?: cells}`

- [ ] **Step 1: Write the failing tests** in `test/game.test.js`:
  - `squareFor maps own view to board`: `squareFor('blue',0,0)` → `[0,0]`; `squareFor('red',0,0)` → `[7,8]`; `squareFor('red',2,8)` → `[5,0]`.
  - `layout round trip for both colours`: randomize blue, `cells = layoutFromState(s,'blue')`; on a fresh game `setupApply(s2,'red',cells)` ok; `layoutFromState(s2,'red')` deep-equals `cells`; every red unit's row is in `SETUP_ROWS.red`.
  - `validateLayout rejects bad armies`: missing piece (20 cells) → string; 7 privates/5 others count mismatch → string; duplicate square → string; `row: 3` → string; `col: 9` → string; unknown type → string; valid layout → `null`.
  - `layoutFromState is null with pieces unplaced`.
  - `setupApply refused when ready or playing`: ready blue then apply → `ok:false`; after play starts → `ok:false`.
  - `setup timeout uses the default for free squares only` (Review Focus 5): blue default = a layout; before timeout place the blue Flag manually on the square the default gives the 5★ General; timeout fires; Flag still there; 5★ General not on that square; all 21 blue units placed in `SETUP_ROWS.blue`; every other unit whose default square was free is on its default square.
  - Existing setup-timeout test still passes with no `defaults` argument.

- [ ] **Step 2: Run** `node --test test/game.test.js` — Expected: new tests FAIL (`squareFor is not a function`).

- [ ] **Step 3: Implement** the five functions in `game.js` and export them. `setupApply` validates with `validateLayout`, clears own units' `pos`, then for each cell assigns the next unplaced unit of that `type`. `setupTimeout` for each late colour with `defaults[color]`: for each cell whose square is free and for which an unplaced unit of that type remains, place it; then `setupRandomize(state, color, false)`; then `setReady`.

- [ ] **Step 4: Run** `npm test` — Expected: all PASS.

- [ ] **Step 5: Commit** `git add game.js test/game.test.js && git commit -m "Add layout rules to the engine"`

### Task 2: Auth helpers

**Files:**
- Create: `auth.js`
- Test: `test/auth.test.js` (add to the `test` script in `package.json`)

**Interfaces:**
- Produces:
  - `cleanUsername(raw) -> {username}|{error}` (trims; error text for length/characters)
  - `usernameKey(name) -> string` (lowercase)
  - `checkPassword(pw) -> string|null`
  - `hashPassword(pw) -> Promise<string>`; `verifyPassword(pw, stored) -> Promise<boolean>` (false for null/malformed `stored`)
  - `newToken() -> string`; `hashToken(token) -> string` (sha256 hex)
  - `parseCookies(header?: string) -> Record<string,string>`
  - `sessionCookie(token, {secure}) -> string`; `clearSessionCookie({secure}) -> string` (`Max-Age=0`)
  - `SESSION_MS = 30*24*3600*1000`, `RENEW_AFTER_MS = 24*3600*1000`
  - `class RateLimiter({limit, windowMs})` with `hit(key, now = Date.now())`, `retryAfter(key, now = Date.now()) -> ms (0 = allowed)`, `reset(key)`

- [ ] **Step 1: Write the failing tests** `test/auth.test.js`:
  - `cleanUsername`: `'  Alex '` → `{username:'Alex'}`; `'al'`, 21 chars, `'Al ex'`, `'Álex'`, `''`, `null` → `{error}`.
  - `checkPassword`: `'1234567'` → string; `'12345678'` → null; 201 chars → string; `12345678` (number) → string.
  - `hash and verify`: `verifyPassword('correct horse', await hashPassword('correct horse'))` true; wrong password false; stored starts with `'scrypt$16384$8$1$'`; two hashes of the same password differ; `verifyPassword('x', null)` false; `verifyPassword('x','garbage')` false.
  - `tokens`: `newToken()` matches `/^[A-Za-z0-9_-]{43}$/`; `hashToken(t)` is 64 hex chars and stable.
  - `cookies`: `parseCookies('a=1; gsid=abc')` → `{a:'1', gsid:'abc'}`; `parseCookies(undefined)` → `{}`; `sessionCookie('t',{secure:true})` contains `gsid=t`, `HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=2592000`, `Secure`; with `secure:false` no `Secure`.
  - `RateLimiter`: limit 2 → after 2 hits `retryAfter` > 0; after `windowMs` passes → 0; `reset` → 0.

- [ ] **Step 2: Run** `node --test test/auth.test.js` — Expected: FAIL (cannot find module).

- [ ] **Step 3: Implement** `auth.js` per the interface and Global Constraints (`crypto.scrypt` via `util.promisify`, options `{N:16384,r:8,p:1,maxmem:64*1024*1024}`). `RateLimiter` keeps per-key arrays of hit timestamps and drops those older than `windowMs`.

- [ ] **Step 4: Run** `npm test` — Expected: all PASS.

- [ ] **Step 5: Commit** `git add auth.js test/auth.test.js package.json && git commit -m "Add password, session and rate-limit helpers"`

### Task 3: Store: users, sessions, stats, layouts

**Files:**
- Modify (rewrite): `store.js`
- Modify (rewrite): `test/store.test.js`

**Interfaces:**
- Consumes: `usernameKey` (Task 2); `validateLayout` (Task 1) for defensive checks.
- Produces (every method async; ids are 12-char hex strings from `crypto.randomBytes(6)`):
  - `createStore(env) -> store`; `fileStore(dir)`; `pgStore(pool)`; `isFileLocked(dir) -> boolean`
  - `store.kind` (`'file'|'postgres'`), `init()`, `close()`
  - Users: `createUser({username, passwordHash}) -> user|null` (null = name taken; guest when `passwordHash` null); `getUser(id) -> user|null`; `getUserByName(name) -> (user & {passwordHash})|null`; `setPassword(id, hash)` (also `guest=false`); `deleteUser(id)` (cascades)
  - `user = {id, username, guest, createdAt: Date, lastPlayed: Date|null}`
  - Sessions: `createSession(tokenHash, userId, expiresAt: Date)`; `getSession(tokenHash, now = new Date()) -> {userId, expiresAt, renewedAt}|null` (null when expired); `renewSession(tokenHash, expiresAt)`; `deleteSession(tokenHash)`; `deleteUserSessions(userId)`
  - Stats: `record({blue: userId, red: userId, winner}) -> boolean` (false if either user missing or same id; sets both users' `lastPlayed`); `top(limit = 50) -> [{username, guest, wins, losses, draws, points, streak, bestStreak, lastPlayed}]`
  - Layouts: `listLayouts(userId) -> [{id, name, isDefault, cells}]` (default first, then name); `saveLayout(userId, {name, cells, replaceId?}) -> {ok:true, id}|{ok:false, error}`; `renameLayout(userId, id, name) -> {ok}|{ok:false,error}`; `deleteLayout(userId, id) -> {ok}|{ok:false,error}`; `setDefaultLayout(userId, id|null) -> {ok}|{ok:false,error}`; `getDefaultLayout(userId) -> cells|null`
  - Housekeeping: `releaseGuests(cutoff: Date, keepIds: Set<string>) -> number`; `purgeSessions(now: Date) -> number`
- Postgres tables: `users`, `sessions`, `user_stats`, `layouts` (cells stored as TEXT JSON; FKs `ON DELETE CASCADE`). Do not touch the v0.3 `players` table.
- File store: one file `data/store.json`; `init` writes `data/server.lock` with `process.pid`, `close` removes it; `isFileLocked(dir)` true when the lock's pid is alive (`process.kill(pid, 0)`).

- [ ] **Step 1: Write the failing tests** in `test/store.test.js`, one `exercise(store)` run against both `fileStore(tmpdir)` and `pgStore(pg-mem Pool)`:
  - users: create `Alex` → user with `guest:false`; `createUser({username:'alex'})` → `null` (Review Focus 1); `getUserByName('ALEX').username === 'Alex'`; guest `Sam` has `guest:true`; `setPassword(sam.id, h)` → `getUser(sam.id).guest === false`.
  - sessions: create with expiry +1h → `getSession` returns `userId`; with `now` past expiry → `null`; `renewSession` moves expiry; `deleteSession` → null; `deleteUserSessions` removes all for that user.
  - stats: Alex beats Sam, Sam beats Alex, Alex draws Jo → `top()` names `['Alex','Jo','Sam']`, Alex `points 7, bestStreak 2, streak 0`, Sam `guest:false` after upgrade; `record({blue: a, red: a})` → false; `record` with a deleted user id → false; `lastPlayed` set.
  - layouts: save 5 → 6th without `replaceId` `{ok:false}`; with `replaceId` ok and still 5; duplicate name ignoring case → `{ok:false}`; rename to an existing name → `{ok:false}`; `setDefaultLayout(a, id1)` then `(a, id2)` → only id2 `isDefault`; `getDefaultLayout` returns id2's cells; `setDefaultLayout(a, null)` → none; ids of another user → `{ok:false}` for rename/delete/default; `listLayouts` puts the default first.
  - release: guest created 31 days ago with no games → released by `releaseGuests(now-30d, new Set())`; same guest in `keepIds` → kept; account of the same age → kept; released guest's sessions/layouts/stats gone; name can be created again.
  - `purgeSessions` removes only expired sessions.
  - File only: a second `fileStore(dir)` after `close()` sees the same data; `isFileLocked(dir)` true after `init`, false after `close`.

- [ ] **Step 2: Run** `node --test test/store.test.js` — Expected: FAIL.

- [ ] **Step 3: Implement** `store.js` per the interface. Keep the v0.3 scoring (`POINTS`, streak rules, ordering) and its pg-mem note (`best_streak` before `streak` in the upsert). `releaseGuests` deletes in the order that respects FKs or relies on CASCADE; in the file store delete the user's sessions, layouts and stats explicitly.

- [ ] **Step 4: Run** `npm test` — Expected: all PASS.

- [ ] **Step 5: Commit** `git add store.js test/store.test.js && git commit -m "Store users, sessions, stats and layouts"`

### Task 4: Server: accounts, sessions on sockets, seats by user

**Files:**
- Create: `accounts.js`
- Modify: `server.js` (refactor into `createServer`; entry point at the bottom)
- Create: `test/server.test.js` (add to `test` script); `npm install -D socket.io-client@4`

**Interfaces:**
- Consumes: Task 2 helpers; Task 3 store.
- Produces:
  - `accounts.js`: `accountRoutes(store, {loginLimiter, signupLimiter}) -> express.Router` mounted at `/api/auth`; `userFromCookie(store, cookieHeader) -> Promise<{user, tokenHash}|null>`
  - `server.js`: `createServer({store, env, limits?}) -> {app, server, io, rooms, listen(port = 0) -> Promise<number>, close() -> Promise<void>}`; `limits = {loginLimiter, signupLimiter}` defaults to the Global Constraints values (tests pass roomy limiters, and the two rate-limit tests start their own server with the real ones); when `require.main === module`: startup checks (Global Constraints), `store.init()`, hourly + start-up `releaseGuests`/`purgeSessions` (keepIds = user ids seated in `rooms`), `listen(PORT)`.
  - Socket in: `create {timeControl}`, `join {code, rejoinOnly?}`. Socket out (new): `invited {code}` (rejoinOnly with no seat), `signedOut`.
  - Seat shape: `{userId, username, guest, socketId, online}`; `viewFor` seats expose `{name: username, guest, online}`.
  - `/api/leaderboard` rows include `guest`.

- [ ] **Step 1: Write the failing tests** `test/server.test.js`: start `createServer({store: fileStore(tmp), env:{}})` on port 0; helpers `post(path, body, cookie)` returning `{status, json, cookie}` and `connect(cookie)` returning a socket.io-client socket with `extraHeaders: {cookie}`; close everything in `after`.
  - `register, me, logout`: register `Alex`/`password1` → 200, cookie `gsid` set; `GET /api/auth/me` with it → `{username:'Alex', guest:false}`; logout → me 401.
  - `login`: wrong password → 401 `{error:'Wrong username or password.'}`; unknown user → same text; `ALEX` + right password → 200 (Review Focus 1).
  - `duplicate names`: register `alex` → 409; guest ` Alex ` → 409.
  - `guest and upgrade`: guest `Sam` → `guest:true`; `upgrade {password:'short'}` → 400; `upgrade {password:'password2'}` → `guest:false`; upgrade again → 400.
  - `rate limit`: 10 wrong logins for one name → the 11th is 429.
  - `signed-out socket cannot play`: connect without cookie, emit `create` → `problem` "Sign in or play as a guest first."
  - `create and join`: Alex creates (`joined` with `color:'blue'`), Sam joins by code (`red`), both receive `state` with `seats.blue.name === 'Alex'`, `seats.red.guest === true`.
  - `same user second socket takes own seat back` (Review Focus 2): a second Alex socket joins the code → `joined` blue; first socket receives `problem` "This game was opened in another tab." and disconnects; Sam's seat untouched.
  - `one user cannot take both seats`: Alex creates, a second Alex socket joins a room where Alex is seated and red is free → still blue, never red.
  - `rejoinOnly`: Jo (guest) `join {code, rejoinOnly:true}` → `invited {code}`, no seat taken.
  - `session ended elsewhere` (Review Focus 3): Alex signs in twice (two cookies), the first socket uses cookie 1; logout with cookie 1 via HTTP; first socket emits `randomize` → receives `signedOut` and is disconnected.
  - `finished game reaches the leaderboard`: Alex and a fresh guest `Kim` ready (randomize + ready), Kim resigns → `GET /api/leaderboard` has Alex with 3 points and Kim with 0 points and `guest:true`.
  - `sliding renewal`: set Alex's session `renewedAt` to 2 days ago in the store; `GET /api/auth/me` → 200 and a new `Set-Cookie` with `Max-Age=2592000`; the stored `expiresAt` moved forward. A session renewed 1 hour ago → no `Set-Cookie`.
  - `sign-up limit`: 10 guest creations from one client succeed, the 11th → 429.

- [ ] **Step 2: Run** `node --test test/server.test.js` — Expected: FAIL.

- [ ] **Step 3: Implement** `accounts.js` routes per spec (JSON only: `express.json({limit:'10kb'})`, reject other content types with 415); set/clear cookies with Task 2 helpers; sliding renewal inside `userFromCookie` callers (HTTP `me` and socket connect). `me` with an invalid cookie → 401 and clears it.

- [ ] **Step 4: Implement** the `server.js` refactor: move module-level state (`rooms`, timers, `store`) into `createServer`; `io.use` attaches `socket.data.user` / `socket.data.tokenHash`; `create`/`join` and all game/layout handlers first call `stillSignedIn(socket)` (re-reads `store.getSession`; on miss emit `signedOut` and disconnect); a 60 s interval does the same for all connected sockets; seats by `userId`; drop the `name`/`token` payloads; `recordResult` passes user ids and ignores a `false` result.

- [ ] **Step 5: Run** `npm test` — Expected: all PASS.

- [ ] **Step 6: Commit** `git add accounts.js server.js test/server.test.js package.json package-lock.json && git commit -m "Sign-in with accounts and guests; seats belong to users"`

### Task 5: Server: layouts over sockets, default layout, timeout with default

**Files:**
- Modify: `server.js`
- Test: `test/server.test.js`

**Interfaces:**
- Consumes: `setupApply`, `layoutFromState`, `setupTimeout(state, now, defaults)` (Task 1); store layout methods (Task 3).
- Produces socket events: in `layouts:save {name, replaceId?}`, `layouts:load {id}`, `layouts:rename {id, name}`, `layouts:delete {id}`, `layouts:default {id|null}`; out `layouts [{id, name, isDefault, cells}]` (sent after connect for signed-in sockets and after every layout action). Errors use `problem`.

- [ ] **Step 1: Write the failing tests** (Review Focus 4):
  - `layouts list on connect`: a new Alex socket receives `layouts` `[]`.
  - `save requires a full army`: in setup with nothing placed, `layouts:save {name:'A'}` → `problem`; after `randomize` → `layouts` with one entry whose `cells` equal the army on the board (same type per square in own view).
  - `cap of five`: 5 saves ok; 6th → `problem`; 6th with `replaceId` → ok, list still 5.
  - `load`: clear, `layouts:load {id}` → next `state` has the layout on the board; while ready → `problem`, board unchanged; during play → `problem`.
  - `another user's id`: Sam loads/renames/deletes Alex's layout id → `problem`.
  - `default placed when setup begins`: Alex sets a default, creates a new game → first `state` has all 21 of Alex's pieces placed as the default; rematch → placed again.
  - `setup timeout uses the default`: test-only time control injected via `createServer({store, env, timeControls})` with `setupMs: 300`; Alex has a default and places nothing, Sam randomizes; after the timeout the game is `playing` and Alex's pieces match the default.

- [ ] **Step 2: Run** `node --test test/server.test.js` — Expected: new tests FAIL.

- [ ] **Step 3: Implement**: `createServer` accepts optional `timeControls` (defaults to the existing `TIME_CONTROLS`); layout handlers validate with the engine, persist with the store and reply with `layouts`; `applyDefault(room, color)` after a seat is first taken and after each rematch (only if none of that colour's pieces is placed), then `broadcast`; the setup timer callback loads both late players' defaults before calling `G.setupTimeout(room.game, Date.now(), defaults)`.

- [ ] **Step 4: Run** `npm test` — Expected: all PASS.

- [ ] **Step 5: Commit** `git add server.js test/server.test.js && git commit -m "Saved layouts, default layout and setup timeout with default"`

### Task 6: Password reset command

**Files:**
- Create: `scripts/reset-password.js`
- Modify: `package.json` (`"reset-password": "node scripts/reset-password.js"`)
- Test: `test/reset-password.test.js` (add to `test` script)

**Interfaces:**
- Consumes: `createStore`, `isFileLocked` (Task 3); `hashPassword` (Task 2).
- Produces: `resetPassword(store, username) -> Promise<{password}|{error}>` exported from the script; CLI prints `New password for <name>: <password>` or the error and exits 1.

- [ ] **Step 1: Write the failing tests**: account `Alex` with 2 sessions → `resetPassword` returns a 12-char password; `verifyPassword(new, stored)` true; Alex's sessions gone; guest → `{error}` containing "guests have no password"; unknown name → `{error}`; CLI against a locked file store (spawn `node scripts/reset-password.js Alex` with `DATA_DIR` = a dir where a live pid holds `server.lock`) exits 1 with "Stop the server first".

- [ ] **Step 2: Run** `node --test test/reset-password.test.js` — Expected: FAIL.

- [ ] **Step 3: Implement**: password from `crypto.randomBytes` mapped to `[A-Za-z0-9]`, 12 chars.

- [ ] **Step 4: Run** `npm test` — Expected: all PASS.

- [ ] **Step 5: Commit** `git add scripts package.json test/reset-password.test.js && git commit -m "Add reset-password command"`

### Task 7: Client: sign-in, guests, header, rejoin

**Files:**
- Create: `public/account.js` (loaded before `client.js`)
- Modify: `public/index.html`, `public/client.js`, `public/style.css`

**Interfaces:**
- Consumes: `/api/auth/*` (Task 4), socket events `joined`, `invited`, `signedOut`.
- Produces: global `Account` with `Account.user` (`{username, guest}|null`), `Account.init(onChange)`, `Account.signOut()`. `onChange(user)` is called after every sign-in/out/upgrade; `client.js` reconnects the socket there (`socket.disconnect(); socket.connect()`) and reloads the leaderboard.

- [ ] **Step 1: Build the lobby sign-in card** (spec sketch): `#signinCard` with `#loginUser`, `#loginPass`, `#loginBtn`, `#registerBtn`, `#guestName`, `#guestBtn`, `#authStatus`; `#signedInCard` "Signed in as **name**" + guest tag. Create/Join cards are disabled (with a hint) until signed in. Remove `#nameInput` and its hint.
- [ ] **Step 2: Header**: `#userBadge` (name + guest tag), `#addPwBtn` (guests only) opening `#upgradeDialog` (password + confirm, error line), `#signOutBtn`. Guest sign-out first asks: "You're a guest: signing out loses this name and its record unless you add a password first."
- [ ] **Step 3: Rejoin**: delete `tokenKey`, `sessionStorage`/`localStorage` token code and `generals:name`; `create` sends `{timeControl}`; `join` sends `{code}`; on `connect`: if `state` → `join {code: state.code, rejoinOnly:true}`; else if `?game=CODE` and signed in → `join {code, rejoinOnly:true}`; on `invited` → lobby status "You've been invited to game CODE. Click Join." with the code filled in; on `signedOut` → return to the lobby with "You've been signed out."
- [ ] **Step 4: Leaderboard**: "you" highlight compares with `Account.user.username` (case-insensitive); guest rows get a `guest` tag.
- [ ] **Step 5: Browser check** in the preview pane: register, sign out, log in with different case, wrong password message, guest, add password, guest sign-out confirmation, refresh in a game keeps the seat, phone width (375 px) shows the card without overflow. Console has no errors.
- [ ] **Step 6: Run** `npm test` — Expected: all PASS.
- [ ] **Step 7: Commit** `git add public && git commit -m "Lobby sign-in, guests and header account controls"`

### Task 8: Client: layouts panel

**Files:**
- Modify: `public/index.html`, `public/client.js`, `public/style.css`

**Interfaces:**
- Consumes: socket events from Task 5.
- Produces: none for later tasks.

- [ ] **Step 1: Panel** `#layoutsPanel` above the tray in setup (spec sketch): rows with ★ for the default, name, **Load**, and a `⋯` menu (Rename, Set as default / Remove default, Delete with confirm); footer **Save current layout** + "(n of 5)". Load and Save disabled when ready; Save disabled until all 21 are placed.
- [ ] **Step 2: Save dialog** `#saveLayoutDialog`: name input; list of existing layouts to overwrite; at 5 layouts the name field is hidden and an overwrite choice is required.
- [ ] **Step 3: Wire** events: keep `layouts` from the server in a module variable; re-render on `layouts` and on `state`; loading plays the `shuffle` sound (the board change already animates as a setup burst).
- [ ] **Step 4: Browser check**: save, load (board changes), rename, default star, delete, 5-cap overwrite, default auto-placed on a new game and rematch, phone width. No console errors.
- [ ] **Step 5: Commit** `git add public && git commit -m "Saved layouts panel"`

### Task 9: Docs and rules text

**Files:**
- Modify: `public/index.html` (How to Play), `README.md`, `docs/DESIGN.md`, `render.yaml` (comment: `DATABASE_URL` now required)
- Vault (outside the repo, not committed here): `01 Game/Rules.md`

- [ ] **Step 1: How to Play + README + vault Rules**: replace "callsign" with "username"; accounts vs guests; guest name released after 30 days without games; up to 5 saved layouts; default layout placed at setup start; setup timeout uses the default first, then random. README also: testing alone needs a private window as a guest; `npm run reset-password -- <name>` with `DATABASE_URL` set for production; Render refuses to start without `DATABASE_URL`; code layout table adds `auth.js`, `accounts.js`, `scripts/reset-password.js`, new tests.
- [ ] **Step 2: DESIGN.md**: short section on the sign-in card, header controls and layouts panel.
- [ ] **Step 3: Run** `npm test` — Expected: all PASS. `grep -ri callsign public README.md` returns nothing.
- [ ] **Step 4: Commit** `git add public/index.html README.md docs render.yaml && git commit -m "Docs and rules text for accounts and layouts"`

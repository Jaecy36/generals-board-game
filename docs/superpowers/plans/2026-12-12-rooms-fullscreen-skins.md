# Rooms, Quick Match, fullscreen, setup auto-hold and skins: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Quick Match queue, private rooms with spectators/invitations/seat rotation, a fullscreen battle mode with a
who-eats-whom feed, setup auto-hold of the next rank, and three equippable skins (Command, Field Manual, Keep).

**Architecture:** Rooms gain a member list with roles (blue/red/spectator) inside `server.js`; `viewFor` becomes
viewer-aware and never sends a hidden rank. A quick-match queue in `server.js` pairs sockets per time control.
Skins are `body[data-skin]` overrides in a new `public/skins.css`, chosen by a new `public/skins.js` and saved
on the account. The browser code stays plain scripts (no build step).

**Tech Stack:** Node ≥18, Express 4, Socket.io 4, node:test, socket.io-client (tests), plain HTML/CSS/JS.

**Spec:** `docs/superpowers/specs/2026-12-12-rooms-fullscreen-skins-design.md` (read it first; it has every rule).

## Global Constraints
- The server is the arbiter: no `type` of a piece is sent to anyone who doesn't own it while `phase !== 'over'`;
  spectators get no `type` for either army until the game is over (units **and** battles).
- `game.js` rules don't change. `npm test` must pass after every task; add new test files to the `test` script.
- Spectators may chat but every game action (`place unplace randomize clear ready move resign offerDraw
  declineDraw rematch layouts:save layouts:load`) answers `problem` "Spectators can't do that."
- Copy (exact): "That's a quick match; only its two players can open it." · "This room is full." · "Spectators
  can't do that." · "Finish or resign the game before leaving the table." · "This game was opened in another tab."
  (unchanged).
- Limits: 30 members per room; invitation expires after 60 s; one invitation per room at a time; battles list
  max 60.
- Skins: ids `command` (default), `field`, `keep`; labels "Command", "Field Manual", "Keep". Unknown → `command`.
- Design rules (`docs/DESIGN.md`): reduced motion respected (`prefers-reduced-motion`), sounds synthesised, text
  contrast ≥ 4.5:1, team colours only for team things.
- Rules text in four places (How to Play in `public/index.html`, `README.md`, vault
  `D:\GeneralsBoardGame\Generals Board Game Obsidian\01 Game\Rules.md`, code) is updated together in Task 10.
- Commit after each task on branch `rooms-skins`; never push. End commit messages with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus
1. Spectator state never carries `type` before game over, in setup, battle, battles feed, log or after a
   rejoin → Task 1 test `spectator view never carries ranks`.
2. A seated player who refreshes in a room with spectators gets their seat back, not a spectator spot → Task 1
   test `seated player rejoins their seat, not as spectator`.
3. The invited spectator leaves/disconnects before answering → invitation cleared, the inviter can invite again →
   Task 2 test `invite cleared when the invitee leaves`.
4. One user queued from two tabs is never matched with themselves → Task 3 test `no self match`.
5. A queued socket disconnects → it's dropped, the next queuer waits instead of joining a ghost → Task 3 test
   `disconnected queuer is dropped`.

---

### Task 1: Members, roles and the viewer-aware state

**Files:**
- Modify: `server.js` (room model, `createRoom`, `describe`, `syncLog`, `viewFor`, `broadcast`, `attach`, `join`,
  `act`, chat, `disconnect`, idle timer, `seatedUserIds`)
- Create: `test/helpers.js` (move `startServer`, `next`, `stateWhere`, `quiet`, `roomy` out of
  `test/server.test.js`, which then requires them)
- Create: `test/rooms.test.js`; Modify: `package.json` test script (add `test/rooms.test.js`)

**Interfaces:**
- Produces (room object): `room.kind: 'private'|'quick'`, `room.members: Map<userId, member>`,
  `member = { userId, username, guest, socketId, online }`, `room.seats.blue|red: member|null` (same object as in
  `members`), `room.openSeat: boolean` (true for a new private room until both seats have been filled once),
  `room.battles: Array<{n, at, attacker:{color,type}, defender:{color,type}, result}>`, `room.invite: null`
  (filled by Task 2).
- Produces: `createRoom(tc, kind = 'private')`; `roleOf(room, userId) → 'blue'|'red'|'spectator'|null`;
  `viewFor(room, role)` where role is a colour or `'spectator'`; `broadcast(room)` sends to every online member.
- Produces (state, new fields): `role`, `kind`, `you` (`null` for spectators), `members: [{name, guest, online,
  role}]` (players first, then spectators by join order), `battles` (filtered), `invite: null`,
  for spectators `placed: {blue: n, red: n}` in setup and `lostCount: {blue: n, red: n}` otherwise, and
  `log` from the `spectator` text.
- Produces: `joined {code, color, role}` (`color` null for spectators). `socket.data.attach` is not needed yet.
- `join {code, watch, rejoinOnly}`: member already → reattach to their role (kick the old socket with "This game
  was opened in another tab."); quick room and not a member → `problem` "That's a quick match; only its two players
  can open it."; 30 members → "This room is full."; `rejoinOnly` → `invited` (unchanged); else add member; take a
  free seat if `room.openSeat && !watch`, otherwise spectator. When both seats are filled set `openSeat = false`.

- [ ] **Step 1: Move the helpers to `test/helpers.js`** and make `test/server.test.js` use them; run `npm test`,
  expect all existing tests pass.
- [ ] **Step 2: Write failing tests in `test/rooms.test.js`:**
  - `third person to enter the code spectates`: Alex creates, Kip joins → red; Zed joins → `joined.role ===
    'spectator'`, `color === null`; Zed's state `role 'spectator'`, `you null`, `members` names
    `['Alex','Kip','Zed']` with roles `['blue','red','spectator']`.
  - `watch keeps the open seat free`: Kip joins with `watch: true` → spectator, `seats.red === null`, `openSeat`
    still true; then Lee joins without watch → red.
  - `spectator view never carries ranks`: in setup the spectator gets `units.length === 0` and `placed` counts;
    after both randomize+ready, during play every unit has no `type`; after one real challenge (drive a move
    sequence until a `battles` entry exists, or set up units via the room's game object directly and call
    `G.move`), the spectator's `battles[0].attacker.type` and `.defender.type` are `undefined` and no log line
    contains any label from `G.PIECES`; after resign (`phase 'over'`) every unit has a `type`.
  - `players see only their own ranks in battles`: the attacker's state has `battles[0].attacker.type` set and
    `defender.type` undefined; the defender's the reverse.
  - `spectators can't act but can chat`: spectator emits `ready` → `problem` "Spectators can't do that.";
    emits `chat {text:'hi'}` → players' `chat` last entry `{name:'Zed', role:'spectator', text:'hi'}`.
  - `seated player rejoins their seat, not as spectator`: with a spectator present, Kip reconnects (new socket,
    same cookie) and joins → `joined.color === 'red'`.
  - `room full`: 30 members join (guests), the 31st gets "This room is full.".
- [ ] **Step 3: Run `node --test test/rooms.test.js`**, expect failures.
- [ ] **Step 4: Implement** the room model above. `describe(event, room)` returns `{blue, red, spectator}`; the
  spectator text never names a rank (move: "`${name} moved ${from} → ${to}.`"; challenge: "`${name(a)} attacked
  ${at}:` the attacker won / the defender held / both pieces fell."). `chat` entries gain `role`. `syncLog` pushes
  challenge events into `room.battles` (cap 60); `room.battles = []` wherever a new game is created (rematch).
  Seats keep `G.startSetupTimer` when both are present and `applyDefault` for a newly seated member. Update the old
  test that expected "That game already has two players." (a third joiner now spectates) if one exists.
- [ ] **Step 5: `npm test`** → all pass.
- [ ] **Step 6: Commit** `Rooms have members: spectators join by code and see no ranks`.

### Task 2: Leave table, leave room, take a seat, invitations

**Files:** Modify `server.js`; Test `test/rooms.test.js`

**Interfaces:**
- Consumes: Task 1 room model, `roleOf`, `broadcast`, `viewFor`.
- Produces (socket events, all re-check sign-in):
  - `leaveTable`: player only; allowed if `phase === 'over'` or (`phase === 'setup'` and the battle never
    started); else `problem` "Finish or resign the game before leaving the table.". Seat → null (member stays, now a
    spectator); new game in setup (`G.createGame(random first, tcs[room.tc])`), `rematch` reset, `score` reset to
    `{blue:0,red:0,draw:0}`, `log = []`, `battles = []`, `eventsSeen = 0`, invitation cleared. In a quick room it
    acts as `leaveRoom`.
  - `leaveRoom`: spectators any time; players only when `leaveTable` would be allowed (same refusal text). Removes
    the member (and their seat as above), emits `left` to that socket, clears an invitation to/from them. A room
    with no members is deleted.
  - `sit`: spectator only; allowed when a seat is free and (`room.openSeat` or no seat is taken); takes blue if
    free else red. Else `problem` "Seats are filled by invitation.".
  - `invite {username}`: only a seated player, other seat free, `phase !== 'playing'`, no live invitation, target is
    an online spectator member (case-insensitive name). Sets `room.invite = { toUserId, toName, fromColor,
    expiresAt: now + 60000 }` and a timer that clears it and broadcasts. Refusals: "Only a seated player can
    invite.", "The other seat is taken.", "Wait for the current invitation.", "They're not watching this room."
  - `inviteAnswer {accept}`: only the invited user. Accept → seated in the free colour (fresh setup as after
    leaveTable but keep it as is; start setup timer; place their default layout). Decline → invitation cleared,
    inviter's log/toast line "`${name} declined the invitation.`" via a `notice` event to the inviter.
  - State field `invite`: to the invitee `{from: name, expiresIn: ms}`; to the inviter `{to: name, expiresIn}`;
    others `null`.
- Disconnect of the invitee or inviter clears the invitation.

- [ ] **Step 1: Write failing tests:**
  - `leave table after a game, invite a spectator, accept`: Alex/Kip play, Kip resigns; Kip `leaveTable` → Kip's
    state `role 'spectator'`, `seats.red null`, phase `setup`, `score` zeros; Alex `invite {username:'zed'}` → Zed
    state `invite.from === 'Alex'`; Zed `inviteAnswer {accept:true}` → Zed `role 'red'`, Alex sees `seats.red.name
    'Zed'`.
  - `decline keeps the spectator watching`: Zed declines → Zed still `spectator`, Alex gets `notice` "Zed declined
    the invitation.", `invite` null.
  - `leaving mid-battle is refused`: during play `leaveTable` and `leaveRoom` from a player → "Finish or resign the
    game before leaving the table.".
  - `invite cleared when the invitee leaves`: invite Zed, Zed `leaveRoom` → Zed gets `left`; Alex's `invite` null;
    Alex can invite Lee.
  - `invitation expires`: inject a short expiry via `createServer({... , inviteMs: 200})` (add option, default
    60000) → after 300 ms Alex's state `invite` null.
  - `sit at an empty table`: both players leave the table → spectator Zed `sit` → `role 'blue'`; Lee `sit` →
    "Seats are filled by invitation.".
  - `spectator leaves the room`: `leaveRoom` → `left`, removed from everyone's `members`.
- [ ] **Step 2: Run, expect failures. Step 3: Implement. Step 4: `npm test` all pass.**
- [ ] **Step 5: Commit** `Private rooms: leave the table, invite a spectator to play, take an empty seat`.

### Task 3: Quick Match queue

**Files:** Modify `server.js`; Create `test/queue.test.js`; Modify `package.json` test script.

**Interfaces:**
- Consumes: `createRoom(tc, 'quick')`, member/seat model; each connection exposes `socket.data.attach(room, role)`
  (set it in the connection handler so the matcher can seat another socket).
- Produces: `queue:join {timeControl}` → if another waiting entry with the same tc and a different userId exists,
  both are removed, a quick room is created, colours random, both `attach`ed (each gets `joined` and `state`);
  otherwise the entry is stored (one per user: a second tab replaces the first, whose socket gets `queue
  {waiting:false}`) and the socket gets `queue {waiting:true, tc, since}`. `queue:leave` → removed, `queue
  {waiting:false}`. Removed too on disconnect, sign-out, `create`, `join`. Queuing while seated in a room mid-battle
  → "Finish or resign the game before leaving the table."; otherwise queuing leaves the current room (like
  `leaveRoom`).
- Quick rooms: `room.kind === 'quick'`, `openSeat false`, no `invite`/`sit` ("Quick matches have no spectators.").

- [ ] **Step 1: Failing tests:** `two players are matched` (both get `joined` with the same code and different
  colours, state `kind 'quick'`), `different time controls wait`, `no self match` (same cookie, two sockets →
  neither joined; first gets `queue {waiting:false}`), `disconnected queuer is dropped` (A queues, A disconnects,
  B queues → B gets `queue {waiting:true}`), `cancel` (`queue:leave` → `queue {waiting:false}`, then B waits),
  `outsider can't open a quick room` (C joins the code → "That's a quick match; only its two players can open
  it."), `leaving a quick game leaves the room` (after resign, `leaveTable` → `left`; the other sees `seats` of the
  leaver null and `members` without them).
- [ ] **Step 2–4: run (fail), implement, `npm test` (pass).**
- [ ] **Step 5: Commit** `Quick match: a queue per time control pairs two players`.

### Task 4: Skin preference on the account

**Files:** Modify `store.js` (both back ends: `users.skin`, `setSkin(userId, skin)`, `getUser` returns `skin`),
`accounts.js` (`publicUser` adds `skin`, `POST /api/auth/skin`), tests in `test/store.test.js` and
`test/server.test.js`.

**Interfaces:**
- Produces: `SKINS = ['command','field','keep']` exported from `accounts.js`; `store.setSkin(userId, skin) →
  Promise<void>`; user objects carry `skin` (`null` if never set); `publicUser(u) → {username, guest, skin:
  u.skin || 'command'}`; `POST /api/auth/skin {skin}` → 200 `{user}` (signed in), 400 `{error: 'Unknown skin.'}`,
  401 `{error: 'Sign in first.'}`. Postgres `init` runs `ALTER TABLE users ADD COLUMN IF NOT EXISTS skin TEXT`
  after the CREATE TABLE statements (works on the live database, which already has the table).
- Existing tests that `deepEqual` `{user: {username, guest}}` must be updated to include `skin: 'command'`.

- [ ] **Step 1: Failing tests:** store (both back ends, as the existing store tests run): `setSkin` then `getUser`
  → `skin 'field'`; server: register → `user.skin === 'command'`; `POST /api/auth/skin {skin:'keep'}` → 200 and
  `/me` → `skin 'keep'`; `{skin:'neon'}` → 400; signed out → 401.
- [ ] **Step 2–4: run (fail), implement, `npm test` (pass). Step 5: Commit** `Skin choice is saved on the account`.

### Task 5: Lobby, room panel, spectator and quick-match UI

**Files:** Modify `public/index.html`, `public/client.js`, `public/style.css`.

**Interfaces:**
- Consumes: Tasks 1–3 socket events and state fields.
- Lobby: three cards: **Quick match** (time control `#qmTc`, `#qmBtn` "Find a match" ↔ "Cancel", `#qmStatus`
  "Looking for an opponent… 0:12 (Standard)"); **Private room** (time control `#tcSelect`, `#createBtn`
  "Create room"); **Join a room** (`#codeInput`, `#watchBox` checkbox "Just watch", `#joinBtn`). All locked until
  signed in (as today).
- Game screen: `#roomPanel` (right sidebar, above the log) titled "In this room": each member with online dot, name,
  guest tag, role tag (Blue/Red/Watching); for a seated player when the other seat is free and no battle is on, an
  **Invite** button on each online spectator row. Hidden in quick rooms.
- `#inviteDialog` (dialog): "`${from}` invites you to play." with a countdown, **Accept** / **Decline**.
  Inviter sees banner "Waiting for `${to}` to answer…". `notice` events toast.
- Over / setup controls: players get **Leave table** (private) and **Leave room**; quick rooms show **Rematch**,
  **Find new match**, **Lobby**. Spectators: **Flip board**, **Take a seat** (only when allowed), **Leave room**;
  all game controls, the tray and layouts panel hidden; banners for spectators: "You're watching `${blue}` vs
  `${red}`." / "Waiting for players…" etc. `left` → back to the lobby.
- Board for spectators: from blue's side unless flipped (`spectatorFlip` boolean, local only). Pieces with no
  type render as tile backs for both colours; setup shows the empty board and the `placed` counts in the player
  chips.
- Loss panel for spectators: counts for both armies (`lostCount`).
- Chat lines from spectators get a small "spectator" tag.
- Existing behaviours (rejoin, invite link `?game=CODE`, layouts, clocks) unchanged for players.

- [ ] **Step 1: Implement** the markup, rendering and handlers (no browser test framework in this repo; the
  controller checks it in the browser after the task).
- [ ] **Step 2: `npm test`** still passes (server untouched).
- [ ] **Step 3: Commit** `Lobby quick match and private rooms; spectator view, room list and invitations`.

### Task 6: Fullscreen battle mode and the battle feed

**Files:** Modify `public/index.html`, `public/client.js`, `public/style.css`.

**Interfaces:**
- Consumes: `state.battles` (Task 1).
- Produces: `#fullscreenBtn` in the HUD ("Fullscreen" / "Exit fullscreen", `aria-pressed`), key **F** toggles (ignored
  while focus is in an input/textarea/select or a dialog is open), Esc exits. `document.body.classList` gets
  `focus-mode`; `#game.requestFullscreen()` is attempted and its failure ignored; leaving browser fullscreen
  (`fullscreenchange`) also leaves focus mode. Leaving the game (lobby) exits it.
- `#battleFeed` (panel "Who eats whom"): newest first, each item: attacker piece (image if `type`, else a tile back)
  "⚔" defender piece, outcome text from the viewer's side: own attack: "won"/"lost"/"both fell"; own defence:
  "held"/"fell"/"both fell"; spectator: "attacker won"/"defender held"/"both fell"; plus the square. Shown in focus
  mode (right rail) and also in normal mode under the loss panel (C: useful everywhere). Empty: "No challenges yet."
- Focus layout (CSS): hide `.site-header`, lobby chrome, chat, log, layouts panel, rank panel (unless setup); board
  sized by `min(100vh - top bar, …)`; top bar shows the player chips + clocks + score; right rail: battle feed,
  losses; setup keeps tray + setup controls; play controls collapse into a small row. Reduced motion: no transitions.
- A new challenge in focus mode shows a short toast with the same outcome text.

- [ ] **Step 1: Implement. Step 2: `npm test` passes. Step 3: Commit** `Fullscreen battle mode with a who-eats-whom feed`.

### Task 7: Setup auto-hold of the next rank

**Files:** Modify `public/client.js` (`onCell`, tray click, `clear`/`randomize`/layout load handlers).

**Interfaces:**
- Produces: `nextHeldType(units, justPlacedType) → type|null` (pure function over the current state *before* the
  server answers): same type if more than one of it is still unplaced; else the next type after it in `ORDER` with
  unplaced pieces, wrapping; `null` when none.
- `resumeTray` (type|null): when a rank is held and the player clicks one of their placed pieces, the hold is
  suspended (`resumeTray = selectedTray`, `selectedTray = null`, the piece is selected); after the next board
  move/swap or deselect, `selectedTray = resumeTray` if it still has unplaced pieces.
- Clear, Random setup and Load layout set both to `null`.

- [ ] **Step 1: Implement. Step 2: `npm test` passes. Step 3: Commit** `Setup holds the next rank after each placement`.

### Task 8: Skin switcher and the Field Manual skin

**Files:** Create `public/skins.js`, `public/skins.css`; Modify `public/index.html` (link `skins.css` after
`style.css`, load `skins.js` before `client.js`, header `#skinBtn` menu), `public/account.js` (apply the user's
`skin` on sign-in / `/me`), `docs/DESIGN.md` (Skins section).

**Interfaces:**
- Consumes: `POST /api/auth/skin`, `user.skin` (Task 4).
- Produces global `Skins = { list: [{id,label,blurb}], current(), apply(id, {save}) , fromUser(user) }`.
  `apply` sets `document.body.dataset.skin`, loads that skin's Google Fonts `<link>` once
  (`field`: Archivo Narrow 500/600/700, Archivo Black, Courier Prime 400/700; `keep`: Cinzel 500/700, IM Fell
  English 400/italic), stores `localStorage['generals:skin']`, and when `save` and signed in posts to
  `/api/auth/skin` (failure → toast "Couldn't save your skin; it's kept on this device."). Updates
  `<meta name="theme-color">`.
- Header **Skin** menu (`#skinBtn` + popover listing the three with a check on the current one; keyboard
  accessible: Enter/Space/Escape, arrow keys).
- `skins.css`: `body[data-skin='field']` per the spec (variables + per-component overrides: page background, header,
  buttons, inputs, cards/panels, HUD, banner kinds, board frame/brackets/cells/zones/front line, units (own and enemy
  backs), rank badge, log, chat, dialogs, leaderboard, layouts panel, room panel, battle feed, focus mode, toast,
  FX overlay titles). No gradients, glows, blur or `backdrop-filter` in this skin.

- [ ] **Step 1: Implement. Step 2: `npm test` passes. Step 3: Commit** `Skins: switcher and the Field Manual skin`.

### Task 9: The Keep (medieval) skin

**Files:** Modify `public/skins.css`, `docs/DESIGN.md`.

**Interfaces:** Consumes Task 8 (`body[data-skin='keep']`, fonts loaded by `Skins.apply`).
- Per the spec: oak table background, parchment board squares in an iron frame with gold studs (corner brackets
  become studs), azure/gules/Or, Cinzel + IM Fell English, own pieces in heater-shield frames (`clip-path`), enemy
  backs as blank quartered shields, brass-plate buttons, parchment banner strip. Same component coverage as Task 8.

- [ ] **Step 1: Implement. Step 2: `npm test`. Step 3: Commit** `Skins: the Keep medieval skin`.

### Task 10: Rules text, README and version

**Files:** Modify `public/index.html` (How to Play: new items "Quick match", "Private rooms", "Spectators",
"Fullscreen", "Skins"; setup item mentions the auto-hold), `README.md`, vault `01 Game/Rules.md`, `package.json`
version `0.5.0`.

- [ ] **Step 1: Write the same rules in all three texts** (quick match pairing per time control; private room
  open seat, spectators see no ranks, leave table, invitations expire after 60 s, take a seat at an empty table;
  skins are personal). **Step 2: `npm test`. Step 3: Commit** `Rules text: quick match, rooms, spectators, skins`.

### Task 11: Change your username once

**Files:** Modify `store.js`, `accounts.js`, `server.js` (rename live room members), `public/account.js`,
`public/index.html` (dialog), `public/style.css` + `public/skins.css` (dialog in each skin), README + How to Play +
vault Rules/accounts text if usernames are described there; tests in `test/store.test.js`, `test/server.test.js`.

**Interfaces:** per the spec addendum "Change your username once": `store.renameUser`, `POST /api/auth/rename`,
`publicUser.canRename`, `users.renamed_at`, live rename in rooms.

- [ ] **Step 1: Failing tests** (store: rename, taken, used-once, case-only change, file + pg-mem; server route:
  200/400/401/403/409, sign in with the new name, old name free, leaderboard shows new name).
  **Step 2: Implement. Step 3: `npm test`. Step 4: Commit** `Change your username once`.

### Task 12: Setup tray in reach without scrolling

**Files:** Modify `public/index.html`, `public/style.css`, `public/skins.css`, `public/client.js` (only if the
tray markup changes).

**Interfaces:** per the spec addendum "Setup tray in reach".

- [ ] **Step 1: Implement. Step 2: check at the four sizes in all three skins. Step 3: `npm test`. Step 4: Commit**
  `Setup: the whole tray is in reach`.

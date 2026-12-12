# Quick Match, private rooms with spectators, fullscreen battle, setup auto-hold, skins

Date: 2026-12-12. Owner request (verbatim intent below); owner pre-approved everything and was asleep, so every
open decision here is **Claude's call**, marked (C). The owner reviews it in the PR.

## Intent
1. **Quick Match (1v1 solo queue):** queue for a game against any other waiting player. No code, no password.
2. **Private Room:** a shared space behind a room code. Two players compete, everyone else who enters the code
   watches. Spectators can't interfere. After a game the two can rematch; one can leave the table; the one who
   stays can invite a spectator, who accepts (takes the seat) or declines (stays a spectator). Players take turns
   without making a new room.
3. **Fullscreen battle mode:** focus on the board and on "who eats whom", plus whatever else helps.
4. **Setup auto-hold:** once a piece is placed, the next rank is picked automatically (no more "5★, place, 4★,
   place, 3★, place").
5. **Skins:** a redesign that avoids the typical AI look, and a medieval one, as equippable skins next to the
   current look. A skin is only seen by the user who equips it.

## Goals / non-goals / anti-goals
- Goals: the five features above, with the server still the arbiter.
- Non-goals: ranked matchmaking by skill (C: queue is first-come per time control), spectating quick matches,
  new piece artwork, voice chat.
- Anti-goals (would be failure even if it "works"):
  - **A spectator or player ever receiving a hidden enemy rank before the game ends.** Spectators get *less* than
    a player (no ranks for either side) so they can't relay anything to a player.
  - Spectators able to move, ready, resign, offer draws or rematch.
  - A skin that changes what other people see, or breaks the readable rank badges.

## Constraints
- `game.js` rules are unchanged; rooms, seats and queue are `server.js` concerns. `npm test` must pass.
- Rules text lives in four places (How to Play dialog, README, vault `01 Game/Rules.md`, server/game code): the new
  room rules are rules text and go in all of them.
- Design rules (`docs/DESIGN.md`): reduced motion respected, sounds synthesised, team colours only for team things.
- Rooms stay in memory (as today); accounts/stats/layouts/skin in the store.

## Approaches considered
- **Rooms:** (a) extend today's room object with a member list and roles (picked: small change, keeps rejoin by
  code, refresh and all tests); (b) a separate "lobby/table" service with its own socket namespace (cleaner split
  but rewrites every handler and test for no player-visible gain).
- **Skins:** (a) one stylesheet with `body[data-skin=…]` overrides of the existing CSS variables plus per-skin
  rules (picked: no build step, one place to look, fonts loaded only when a skin is equipped); (b) a separate
  stylesheet per skin swapped at runtime (more duplication, flash of the wrong skin).
- **Skin storage:** (a) saved on the account, localStorage before sign-in (picked: it follows the user across
  devices, as "equip" implies); (b) localStorage only (simpler, but forgets on another device).
- **Who-eats-whom feed:** (a) structured `battles` list in each viewer's state, with only the ranks that viewer may
  see (picked); (b) parse the log text in the browser (fragile, wording-dependent).

## Design

### Room kinds and roles
- Room `kind`: `private` (made with **Create room**) or `quick` (made by the queue).
- Every person in a room is a **member** (`userId`, `username`, `guest`, one socket, `online`). A member holds the
  `blue` seat, the `red` seat, or no seat (**spectator**). Seats point at member records.
- One socket per member, as seats work today: opening the room in another tab moves you there.

### Private room rules
- Creator sits in blue. The **first** person to enter the code takes the free seat (the "open seat"), unless they
  tick **Just watch**; everyone after that, and anyone who entered while both seats were full, is a spectator. (C)
- After the open seat is used once, a free seat is filled only by **invitation**, or by **Take a seat** when *no one*
  is seated (an empty table). (C)
- **Rematch:** as today (both click; colours keep, first move alternates; default layouts placed).
- **Leave table:** allowed in setup before the battle starts, or after the game is over (mid-battle you must resign
  first). The leaver becomes a spectator. The other player stays seated; a fresh game in setup waits; rematch flags,
  any invitation and the score reset (the score belongs to a pairing). (C)
- **Invite:** the seated player, when the other seat is free and no battle is on, picks an online spectator from the
  room list. One invitation at a time; it expires after 60 s, or when either side leaves. The invited spectator
  sees **Accept / Decline**. Accept: they take the free seat and a fresh setup starts (their default layout placed).
  Decline: they stay a spectator; the inviter is told. (C: 60 s, one at a time)
- **Leave room:** back to the lobby; allowed for spectators any time and for players when Leave table is allowed.
  Closing the tab is not leaving: you stay a member (offline) and get your seat/spot back from the same link.
- Room member list ("In this room") shows both players and all spectators with online dots; capped at 30 members
  (C), "This room is full." past that.
- Rooms with no member online for 2 hours are removed (as today).

### Quick match rules
- Lobby **Quick match** card: time-control select + **Find a match** / **Cancel**. Players are paired first come,
  first served **within the same time control** (C), never with themselves. While waiting the card shows
  "Looking for an opponent… (Standard)" and an elapsed timer.
- A match makes a `quick` room with both seated (colours random), and both browsers jump into it (URL gets
  `?game=CODE` so refresh and reconnect still work for the two players).
- Quick rooms have **no spectators and no invitations**: entering a quick room's code as a non-player gives
  "That's a quick match; only its two players can open it."
- After a quick game: Rematch as usual, or **Find new match** (leaves the room and queues again with the same time
  control) or **Lobby**. If the opponent leaves, the banner says so and offers Find new match.
- Leaving the queue: Cancel, sign-out, disconnect, or joining/creating a room.

### What spectators see (server-enforced)
- `role: 'spectator'`, `you: null`. Board from blue's side by default; a **Flip board** button flips locally.
- Setup: no pieces at all (only each side's "deploying/ready" tag and how many are placed). Battle: every piece as
  a blank back (no type) for **both** armies. Game over: everything revealed (as players see it).
- Log: neutral text ("Ana moved B3 → B4.", "Ana attacked D5: the defender held.") with no ranks. Chat: allowed,
  names tagged "spectator" (C: chat isn't gameplay).
- No game controls; they see players, clocks, score, casualties as counts, the battle feed (results only), and
  the room list. If invited: the invitation prompt.

### Who-eats-whom feed (`battles`)
- Server keeps `room.battles` from challenge events: `{n, at, attacker:{color,type}, defender:{color,type},
  result: 'attacker'|'defender'|'both'}` (max 60, reset with each new game).
- `viewFor` sends each battle with `type` only for that viewer's own pieces, or for all once the game is over.
  Spectators get no types until the end.
- Shown in fullscreen as a feed of small "A ⚔ B" cards (newest first): your piece's image, "?" for the hidden
  enemy, the outcome word (won / lost / both fell / defender held), square name.

### Fullscreen battle mode
- **Fullscreen** button in the game HUD, and the **F** key (not while typing). Uses the Fullscreen API on the game
  section when available, and always switches the page into a `focus` layout (so it also works on iPhone, which
  lacks element fullscreen). **Esc** / the button again exits.
- Focus layout: board as large as the screen allows, centred. A slim top bar: blue player chip + clock, score,
  red chip + clock, and whose turn. Right rail: the **battle feed**, then casualties (21 enemy pips, your losses),
  then a compact "who beats whom" (folded). Chat, log, layouts and lobby chrome are hidden. Setup controls remain
  visible in setup; draw/resign stay reachable in a small menu; the banner text shows as a one-line strip.
  Extras (C): last-move highlight stays, the turn glow is stronger, a short toast for each new challenge result.
- Reduced motion: no zoom/slide transitions into focus mode.

### Setup auto-hold
- After a tray piece is placed, if more of the same type remain it stays held (as today, e.g. Privates); otherwise
  the **next rank in the chart order** that still has unplaced pieces is held automatically (wrapping to the top
  of the order; nothing when all 21 are placed).
- Clicking one of your placed pieces while a rank is held selects that piece (to move/swap it) instead of
  dropping the held rank on it; after that board move the held rank comes back. (C: avoids surprise swaps.)
- Clear / Random / Load layout drop the hold; picking a tray card sets it.

### Skins
- Three skins, chosen in a header **Skin** menu (and in fullscreen): **Command** (today's dark brass, default),
  **Field Manual** (the redesign), **Keep** (medieval). (C: names)
- Applied as `body[data-skin]`; only the local page changes, so no one else sees it. Saved on the account
  (`users.skin`, `POST /api/auth/skin {skin}`, returned by `/me` and on sign-in) and in localStorage before
  sign-in or for guests too; unknown values fall back to Command.
- Each skin keeps: the board geometry, readable rank badges, team blue/red identity, focus rings, contrast ≥ 4.5:1
  for text, reduced motion. Skin fonts are loaded only when that skin is equipped.
- **Field Manual** (anti-"AI look", from research on what makes UIs look generated: purple/indigo gradients, glows,
  glassmorphism, rounded cards with icons, Inter): a printed cardboard-wargame / field-manual look.
  Cream paper `#efe7d4` with faint grid, olive-black ink `#1f2318`, flat spot inks for teams (navy `#26457a`,
  brick `#a3392b`), one accent (signal orange `#d2561f`) for selection/last move. No gradients, no glows, no blur;
  square corners (2px), 1.5–2px ink rules, hard offset shadows like misregistered print. Type: **Archivo Narrow**
  (labels, uppercase), **Courier Prime** (log, chat, numbers like a typed field report), **Archivo Black** for the
  title. Pieces are die-cut counters: flat team-colour square, cream inset with the insignia, typed badge; enemy
  backs are flat ink with a stencilled star outline. Home zones are diagonal hatching; the front line is a
  dash-dot ink line labelled like a map.
- **Keep** (medieval): dark oak table (CSS wood grain), the board as parchment squares inside an iron frame with
  gold (Or) studs, heraldic tinctures azure `#2a4d8f` and gules `#9b1d20`, Or `#c9a227` accent. Type: **Cinzel**
  (titles, labels), **IM Fell English** (reading text). Pieces sit in heater-shield shapes; enemy backs are blank
  shields with a quartered field; buttons look like stamped brass plates; the banner is a parchment strip.

### Data changes
- `users.skin TEXT NULL` (Postgres: `ALTER TABLE users ADD COLUMN IF NOT EXISTS skin TEXT` in `init`; file store:
  a `skin` field). Allowed values `command | field | keep`.

### Socket API (new / changed)
- Client → server: `create {timeControl}` (private room), `join {code, watch?, rejoinOnly?}`, `queue:join
  {timeControl}`, `queue:leave`, `sit`, `leaveTable`, `leaveRoom`, `invite {username}`, `inviteAnswer {accept}`.
  Existing game actions refuse spectators ("Spectators can't do that.").
- Server → client: `state` (now with `role`, `kind`, `members`, `invite`, `battles`, spectator variants),
  `joined {code, color|null, role}`, `queue {waiting, tc, since}`, `left` (you're out of the room → lobby).

## Left to the builder
- Exact CSS, markup and copy within the rules above; test layout; helper names.

## Addendum (owner request, 2026-12-12): rename once, setup tray in reach

### Change your username once
Owner: "allow the users to change their username one time; if it can't be done, allow a unique display name
that shows instead of the username." It can be done: stats, layouts and sessions point at the user id, and the
name is stored once (`users.username` plus the unique case-insensitive `name_key`), so no display name is needed.
- Any signed-in user (account or guest) can change their username **once**. Same rules as a new username
  (`cleanUsername`: 3–20 letters, numbers, `-`, `_`), unique case-insensitively. Changing only the letter case of
  your own name also counts as the one change. (C)
- Server: `users.renamed_at` (nullable timestamp; `ALTER TABLE users ADD COLUMN IF NOT EXISTS renamed_at TIMESTAMPTZ`);
  `store.renameUser(id, newName)` → `{user}` | `{taken:true}` | `{used:true}`, atomic in Postgres
  (`UPDATE … WHERE id=$1 AND renamed_at IS NULL`, unique violation → taken). `POST /api/auth/rename {username}`
  → 200 `{user}`; 400 with the `cleanUsername` message; 409 "That username is taken."; 403 "You've already changed
  your username once."; 401 "Sign in first.". Counts against the sign-up rate limit. `publicUser` adds
  `canRename` (boolean).
- After a rename: the user signs in with the new name; the leaderboard shows it (it reads from `users`); rooms
  they are in update the member and seat name and broadcast (so the opponent and spectators see the new name);
  the old name is free for others immediately. Never logs passwords; the log line names the user id only.
- Client: the account area in the header gets **Change username** (only while `canRename`), opening a small
  dialog: current name, new name field, the rule "You can do this once.", Save / Cancel; errors shown inline.
  After saving: header name updates, toast "You're now NAME.". Keyboard accessible; styled in all three skins.

### Setup tray in reach
Owner: "when placing pieces, ensure players don't need to scroll down just to click a piece." Today the left
column stacks the layouts panel, then the tray (with its own scroll), so lower ranks sit below the fold.
- During setup (own seat, phase `setup`), at desktop sizes 1280×720, 1366×768 and 1920×1080 and on a phone
  (375×812), every tray rank button and the whole own home zone are visible together without scrolling the page
  or the tray, in all three skins. (C)
- How (builder's call within these rules): put the tray first in setup and make it compact (a grid of all 13
  ranks with counts, no inner scroll), keep it in view (e.g. `position: sticky` beside the board, or a strip
  directly above/below the board on phones), and move "Your layouts" and the help text below it or into a
  collapsible. The auto-hold (Task 7) stays; the held rank stays highlighted in the compact tray.

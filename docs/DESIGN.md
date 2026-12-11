# Visual & audio design plan

## What was wrong (study of v0.2)
| Problem | Effect on players |
|---|---|
| Generic look: purple SaaS buttons and an Inter-style UI | Nothing says "military strategy". It feels like a settings page. |
| Rank labels truncated ("★ GENER", "T. COLON") | Players can't read their own army at a glance. |
| Enemy pieces are loud red "?" blocks | The unknown enemy is the most visible thing on screen and drowns out your own pieces. |
| The board blends into the page, coordinates are faint, and there's no front line | It's hard to read territory, distance and the setup zones. |
| Whose turn it is shows only in a small chip | Players miss their turn. |
| The log numbers newest-first as "1." with no colour | Hard to follow what just happened. |
| No motion and no sound | Pieces teleport. A challenge, the game's big moment, is just a line of text. |

## Direction: "Night command table"
A dark field table under a lamp, with brass fittings and two armies of tiles.

- **Palette.** Ink background `#0a0e13` with faint topographic contour lines. Gunmetal panels `#121a23`.
  Neutral UI accent is **brass** `#d4a64a`, used for chrome, selection and the last move. Team colours,
  **blue** `#3d8bfd` and **red** `#f0524f`, are used *only* for team things: tiles, names and the turn glow.
- **Type.** *Saira Stencil One* for the logo and big announcements. *Saira Condensed* (uppercase, tracked) for
  labels and buttons. System sans for reading text such as the log, chat and rules.
- **Board.** It sits in a framed table with brass corner brackets. Coordinates go on the frame, outside the
  squares. Home zones get a faint team tint. A dashed brass **front line** runs across the middle. The frame
  glows in your colour when it's your turn.
- **Tiles.**
  - *Your pieces* are the existing insignia cards in a team-coloured bevelled frame, with a short rank badge
    (`5★`, `COL`, `SGT`, `PVT`, `SPY`, `FLAG`) instead of truncated text.
  - *Enemy pieces* are the backs of tiles: a team-coloured gradient with an embossed star emblem and a sheen.
    They are quieter than your own tiles.
- **Feedback.** A selected tile lifts and gets a brass ring. Empty targets show a dot. Attack targets show
  pulsing red crosshair corners. The last move shows a faint "from" mark and a brass glow on the "to" square.
- **HUD.** A matchup bar (`Carol ● 0 – 1 ● Dave`) whose underline slides to the player whose turn it is.
  A status strip with an icon. Tactical side cards with small caps headers. Casualties show 21 pips for the
  enemy and greyed tiles for your own losses. The log puts the newest entry first and colour-codes it:
  you, enemy, challenge, result.

## Motion (all off when the OS asks for reduced motion)
| Moment | Effect |
|---|---|
| Any move | The tile slides from square to square (FLIP animation, 240 ms) |
| Challenge | The attacker slides in, both tiles jolt, a flash and sparks appear on the square, the loser shatters into dust, and floating text says *Won*, *Lost* or *Both fell* from your side |
| Setup placement / Random setup | Tiles drop in with a slight bounce, staggered like a cascade |
| Battle begins | "BATTLE BEGINS" stencil title sweeps across, then the enemy tiles drop in |
| Your turn | The board frame pulses in your colour and the matchup underline slides over |
| Enemy piece on your back row | Your back row pulses red |
| Game over | Enemy tiles flip to reveal their ranks. *VICTORY* comes with confetti in your colour, *DEFEAT* with a dimmed board, and *DRAW* stays neutral |

## Sound (synthesised with Web Audio: no audio files, nothing to license)
| Event | Sound |
|---|---|
| Select a piece | Short tick |
| Place in setup / move | Wooden "thock" (a scrape and then a knock for moves) |
| Challenge | Metal clash with a low boom, then a rising two-note (won), a low thud (lost) or a double clash (tie) |
| Your turn | Soft bell |
| Battle begins | Drum roll and a horn chord |
| Victory / defeat / draw | Fanfare / descending minor phrase / neutral two-tone |
| Chat, draw offer, flag threat, error | Pop, alert ding, alert ding, low buzz |
| Your clock or the setup timer under 10 s | Dry tick once a second |

There's a mute toggle in the header, and the setting is remembered. Audio starts on the first click, as browsers require.

## Clocks, leaderboard and rank chart (v0.3)
- **Clocks** sit at the outer end of each player chip, in tabular figures so the digits don't jitter. The running
  clock gets a brass border; under 30 s it turns amber, under 10 s red with a slow pulse and tenths of a second;
  a flagged clock is struck through. The time control and the setup countdown sit in the HUD between the game code
  and the match-up.
- **Who beats whom** sits in the left sidebar, beside the board, in every phase. Each row shows the piece image,
  its name and a short "beats" summary in badge shorthand (e.g. `4★–PVT · FLAG`). Hovering a row, or selecting a
  piece, lights it in brass, what it beats in green and what beats it in red; other rows dim. Green and red here mean
  win and lose (as in the battle log), not teams. The chart is computed from the rules engine (`/api/rules`), so it
  can't drift from the real rules. It folds away and remembers that.
- **Leaderboard**: a "Hall of fame" card (top 10) in the lobby and a full table in a dialog from the header.
  The top three ranks are gold, silver and bronze; your own row is tinted brass with a "you" tag.

## Accounts and layouts (v0.4)
- **Sign-in card.** Shown in the lobby until you are signed in, in the same gunmetal panel style. Username and
  password with **Sign in** and **Create account** buttons, then a separate guest row (name and **Play as guest**).
  Create and join stay locked, with a hint, until you are signed in.
- **Header account controls.** Your name with a small `guest` tag if you are one, an **Add password** button (guests
  only) and **Sign out**. Buttons are brass-outlined ghost buttons like the rest of the header. Guest sign-out asks
  for confirmation. Add password and the layout Save name open as small dialogs in the same style.
- **Setup layouts panel.** A list of up to 5 saved layouts. The default has a brass **★**. Each row has **Load** and a
  **⋯** menu (set or remove default, rename, delete), plus a **Save current layout** button that opens the name dialog. In the narrow
  sidebar each row takes two lines: the name on its own line, the buttons below. Load and Save are disabled once you
  are Ready (the ⋯ menu still works).

## Code
- `public/sound.js`: a small synth with `Sound.play(name)` and mute handling.
- `public/fx.js`: FLIP move animation, ghost tiles for eliminated pieces, a particle canvas (sparks, dust,
  confetti), floating text and the title overlays.
- `public/account.js`: the sign-in card, header account controls and Add password. The layouts panel is in `client.js`.
- `client.js` takes a snapshot of the board before each update and works out what happened (move, challenge,
  phase change, turn change), then calls FX and Sound. It needs no server changes.

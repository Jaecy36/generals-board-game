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

## Skins (v0.5)
- **What a skin is.** A look for your own page only: `body[data-skin]` (mirrored on `<html>`, used there only for the
  page background and colour scheme) plus that skin's block in `public/skins.css`. Nobody else sees it and it is never
  sent to other players. **Command** (`command`, the default) is `style.css` unchanged; **Field Manual** (`field`) is the
  printed redesign; **Keep** (`keep`) is the medieval one.
- **Choosing.** A **Skin** button in the header opens a small menu of the three skins with a check on the one you
  wear (Enter, Space, the arrow keys, Home/End and Escape all work; it closes when focus leaves it). In the
  fullscreen battle view, where the header is hidden, a second **Skin** button sits beside **Fullscreen** and opens
  the same menu inside the game section. The choice is applied at once and kept in localStorage.
- **Saving.** When signed in, the choice is also saved on the account. Guests save too: the skin is kept on their
  guest account and stays through Add password. Which skin wins when you sign in:
  - a **new** account (Create account, Play as guest) takes the skin on this device and saves it;
  - signing in to an **existing** account (Sign in, or the check on page load) takes the account's saved skin;
  - a skin picked while the page is still checking your sign-in is your latest choice and is saved;
  - if saving failed ("Couldn't save your skin; it's kept on this device."), the next sign-in check retries with
    this device's skin instead of taking the account's older one. Signing out keeps the skin on this device.
- **No flash.** A one-line script in `<head>` puts the stored skin on `<html>` (the page background) and
  `skins.js`, the first thing in `<body>`, puts it on `<body>`, so the last skin used on this device is on before
  the page is drawn. A skin's Google Fonts load only when it is equipped. `<meta name="theme-color">` follows the
  skin.
- **Every skin keeps** the board geometry, readable rank badges, blue/red team identity (team colours for team
  things only), visible focus rings, text contrast of at least 4.5:1 and reduced motion.
- **Effects.** `fx.js` reads optional `--fx-*` custom properties (sparks, impact, team dust, confetti, the
  challenge flash, the shatter filter). Command sets none, so its effects are unchanged.

### Field Manual
A printed cardboard-wargame sheet and field manual, chosen to avoid the look of generated UIs (gradients, glows,
glass, rounded icon cards, Inter).
- **Inks.** Cream paper `#efe7d4` with a faint printed grid, olive-black ink `#1f2318`, team spot inks navy `#26457a`
  and brick `#a3392b` (`#963322` for brick text), and one signal orange `#d2561f` for selection, the last move and
  attack targets (never for text). No gradients, glows, blur or `backdrop-filter`: the only gradient functions are
  hard-stop patterns (grid, hatching, crosshairs).
- **Type.** Archivo Black for the title and big announcements, Archivo Narrow (uppercase) for labels and buttons,
  Courier Prime for reading text, the log, chat, clocks and numbers, like a typed field report.
- **Shapes.** 2px corners, 1.5–2px ink rules, hard offset shadows (the cardboard edge, or a second ink slightly
  out of register). Primary buttons are solid ink with an orange offset; danger buttons carry a caution hatch.
- **Board.** A map sheet: kraft grid lines between paper squares, home rows hatched in each team's ink (your setup
  rows in ink), a dash-dot front line labelled `PL` in the row margin like a phase line, and registration marks in
  place of the brass corner brackets. Your turn prints the frame in your team's ink with a hard offset, without a
  pulse.
- **Counters.** Your pieces are die-cut counters: a flat team-colour square, a cream inset with the insignia, a
  typed rank badge, and a hard shadow for the thickness of the board. Enemy backs are flat ink inside the team's
  edge with a stencilled (broken-stroke) star outline. A selected counter lifts by lengthening its shadow.
- **Chrome.** The running clock is printed in reverse (paper on ink); toasts are ink slips; game titles are a paper
  strip between double rules with the word in a second ink.

### Field Manual: references
Takeaways from a short research pass (December 2026); nothing is copied from any game's art or trade dress.
- Wargame counters are small square die-cut card with a unit-type symbol box in the middle and the factors in bold
  along the bottom edge; the symbol should be as large as possible
  ([Hollandspiele, "Five eighths"](https://hollandspiele.com/blogs/hollandazed-thoughts-ideas-and-miscellany/five-eighths),
  [Wikipedia: Counter (board wargames)](https://en.wikipedia.org/wiki/Counter_(board_wargames))). Here: the insignia
  fills the inset and the badge sits on the bottom edge.
- Counters keep art and text about 1.2 mm inside the cut line, because the cut drifts (Hollandspiele). Here: the
  team-colour edge around the cream inset.
- Counter symbols derive from NATO map symbols (APP-6), a framed box per unit type
  ([History of War: NATO map symbols](https://www.historyofwar.org/articles/concepts_natomap.html)). Here: the
  enemy back is a framed ink box with a single symbol.
- Two-colour (Risograph) printing always drifts out of register by a millimetre or so, so designs should still read
  when a layer shifts, and multi-colour type is the main risk
  ([CCS Imaging Center: registration and trapping](https://campus.collegeforcreativestudies.edu/imaging-center/2021/06/22/registration-trapping/)).
  Here: the second ink is only ever an offset shadow; reading text is one ink.
- Halftone and hatching give tone without a third ink
  ([Risograph design reference](https://chrislemke.github.io/website_designs/examples/Risograph.html)). Here:
  hatching made with hard-stop CSS patterns stands in for tints.
- Typewriter-era manuals faked typeset conventions within a monospaced face
  ([Spencer, "Typography", Military Review](https://webarchive.library.unt.edu/web/20121006200521/http://usacac.army.mil/CAC2/MilitaryReview/SpencerTypography.pdf)).
  Here: Courier Prime for the report-like text, with rules and capitals for structure.
- Stencil letters are cut from a sheet, so their strokes are broken by bridges
  ([Kindel, "Recollecting stencil letters"](https://typography.network/wp-content/uploads/2022/12/Kindel_TypPp_5_Recollecting-stencil-letters.pdf)).
  Here: the enemy star is drawn with a broken stroke.
- Map graphics name control lines such as phase lines ("PL") and draw boundaries as dash-dot lines
  ([FM 101-5-1, Operational terms and graphics](https://www.globalsecurity.org/military/library/policy/army/fm/101-5-1/index.html)).
  Here: the front line.

### Keep
A medieval keep: documents and a game board on a dark oak table. Gradients, shadows and a glow are allowed here
(the no-gradient rule is Field Manual's only); everything is still drawn with CSS, with no images.
- **Tinctures.** Azure `#2a4d8f` is blue's side and gules `#9b1d20` red's, used only for team things (pieces, names,
  badges, role tags, home-row washes, casualties). Or `#c9a227` (`#f0d36a` highlight) is the UI accent: rims, studs,
  plates and the selection; on parchment Or is set as text in a dark `#6e4e00`. Losses and errors use sanguine
  `#7a2a14`, wins vert `#2f5d1e` and ties ochre `#7a4f00`, so neither team colour stands for "bad".
- **Surfaces.** The page is oak planks (seams and two grain layers in repeating gradients, candle light from
  above). Panels, the lobby, menus, toasts and dialogs are parchment leaves (`#efe2bf`, iron-gall ink `#2a1a0e`)
  with darkened edges; dialogs and the matchup sit in an iron band. The status banner is a parchment strip with
  swallowtail ends, its kind shown by a coloured rule above and below and by the glyph.
- **Type.** Cinzel (700) for titles, labels, buttons, names and badges; IM Fell English for reading text (hints,
  banner, log, chat, rules), set a little larger than in Command because its x-height is small.
- **Board.** Parchment squares ruled in sepia inside a brushed-iron frame; gold studs run round the frame in the
  padding and the four corner brackets become large domed studs. Home rows are washed in each tincture, your
  setup rows in Or, the front line is a gilt dashed rule. A move target is a bezant (a gold roundel); an attack
  target has iron corner brackets with a gold glow, so it reads on parchment and on either tincture. Your turn
  turns the frame your tincture with the usual glow (stronger in the battle view).
- **Pieces.** Heater shields cut with `clip-path` on the tile's `::before` (rim) and `::after` (field), never on the
  tile itself, so the insignia, rank badge and cell marks are not clipped. Yours have an Or rim and the insignia on
  a parchment plaque in the wide upper part of the shield; an enemy piece once revealed has an argent rim. Enemy
  backs are blank shields with an iron rim and a field quartered in the side's tincture and a deeper shade.
- **Buttons.** Stamped plates with a rivet at each end: aged bronze by default, polished brass for primary, a
  sanguine enamel for danger.
- **Contrast.** Ink on parchment 13:1, muted 6.9:1, Or text 5.9:1, azure and gules on parchment about 6.3:1, text on
  the oak 12:1, light text on the darkest-lit bronze stop 5.0:1. The focus ring is burnished gold `#a06f0a`,
  3.4:1 on parchment and 3.6:1 on oak.

### Keep: references
Takeaways from a short research pass (December 2026); nothing is copied from any game's art.
- Heraldry's rule of tincture: metal (Or, argent) is not laid on metal nor colour on colour, and the reason is
  legibility at a distance ([Wikipedia: Rule of tincture](https://en.wikipedia.org/wiki/Rule_of_tincture),
  [Notre Dame: heraldic colours](https://rarebooks.library.nd.edu/digital/heraldry/colors.html)). Here: colour
  fields (azure, gules) carry metal (Or, argent) rims and a parchment plaque, and Or is the only accent.
- The tinctures are two metals and five colours, with stains such as sanguine treated as colours
  ([Wikipedia: Tincture](https://en.wikipedia.org/wiki/Tincture_(heraldry))). Here: sanguine and vert carry
  loss and win, so the team colours never mean good or bad.
- The heater shape replaced the kite shield by about 1250; its broad flat face made it the shape for painted arms
  ([Wikipedia: Heater shield](https://en.wikipedia.org/wiki/Heater_shield),
  [Wikipedia: Escutcheon](https://en.wikipedia.org/wiki/Escutcheon_(heraldry))). Here: the insignia sits in the
  wide upper part, and the point is left clear.
- Manuscript pages were planned, then pricked and ruled, and rubricators added coloured titles and initials
  ([Nottingham: Laying out the text](https://nottingham.ac.uk/manuscriptsandspecialcollections/researchguidance/medievalbooks/layingoutthetext.aspx),
  [Harvard Chaucer: features of a manuscript page](https://chaucer.fas.harvard.edu/features-manuscript-page)).
  Here: sepia ruled lines between the squares and coloured title capitals; the rubric colour is a dark Or rather
  than red, because red belongs to a team.
- Iron-bound chests wrap the oak in wrought-iron straps fixed with large forged nails
  ([Laneham chest reproduction](https://greydragon.org/furniture/laneham/reproduction.html),
  [Kent Archaeological Society: iron-bound chests](https://kentarchaeology.org.uk/journal/136/study-medieval-iron-bound-chests-domed-standard-chests-kent)).
  Here: the board's iron frame with a row of studs, and the rivets on the button plates.

## Piece faces and landscape play (v0.6)
- **Our own art, drawn by code.** `public/pieces.js` draws every rank's face as a 50×33 SVG from a few shapes (star, eagle, oak leaf, bar, chevron, eye, flag; crown, sword, tower, shield for Keep) and one style per skin. No image files, nothing to license; changing a face is a one-line edit. The web-sourced PNG tiles are gone.
- **Same logic in every skin**, so a player can switch skins without relearning: stars or crown-and-pips for generals, eagle or crossed swords for colonel, silver leaf (outline in Field Manual) for lieutenant colonel, gold leaf (solid) for major, bars or pales for captain and lieutenants (silver/outline = 1st, gold/solid = 2nd), chevrons for sergeant and private, an eye for the spy, a flag or banner for the flag. The rank word is printed on the face and the rank badge stays on the tile.
- **Command:** brass insignia on a dark steel plate, brass label strip. **Field Manual:** black ink on khaki card, double printed rule, typewriter label; gold prints solid, silver as an outline. **Keep:** a painted shield on parchment; tinctures are sable, vert, purpure, or and argent, never red or blue (those mean teams).
- **Faces use system fonts only**: an SVG used as an image can't load web fonts.
- **Landscape on touch screens.** A touch device held upright sees "Turn your device sideways" instead of the board (the lobby still works upright). Where the browser can lock orientation (Android Chrome, fullscreen only) a button opens the fullscreen battle view locked to landscape; iPhones can't lock, so the notice asks the player to turn the phone. On short, wide screens the site header goes, the top bar is one line, the board is sized to the height and stays in view, and the rest scrolls in a column on its right (the tray first while placing pieces, the buttons first in battle).

## Code
- `public/sound.js`: a small synth with `Sound.play(name)` and mute handling.
- `public/fx.js`: FLIP move animation, ghost tiles for eliminated pieces, a particle canvas (sparks, dust,
  confetti), floating text and the title overlays.
- `public/skins.js` and `public/skins.css`: the Skin menu, `Skins.apply` / `Skins.fromUser`, and one CSS block per skin.
- `public/account.js`: the sign-in card, header account controls and Add password. The layouts panel is in `client.js`.
- `client.js` takes a snapshot of the board before each update and works out what happened (move, challenge,
  phase change, turn change), then calls FX and Sound. It needs no server changes.

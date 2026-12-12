# Own piece art per skin, and landscape on touch devices

Date: 2026-12-13 · Approved by the owner ("Approve, start").

## Why
The piece faces are 15 PNG tiles taken from the web (added 2026-12-08) and look the same in every skin. The owner wants art we made ourselves, one set per skin, matching each lobby. Phones held upright make the board too small and packed.

## Goals
- Every rank (15 types) has its own face in each skin: Command, Field Manual, Keep (45 faces).
- Made cheaply: drawn by code from a few shapes, not 45 hand-made files or AI images.
- The small rank label stays on every face so no one learns new symbols.
- On touch devices the board is played sideways; a layout for short, wide screens.

## Non-goals
- Enemy backs: already styled per skin in `skins.css`; unchanged.
- The lobby banner image; rules; server.

## Approaches
1. **Code-drawn SVG (picked).** `public/pieces.js` holds shape helpers (star, bar, chevron, leaf, eagle, crown, shield, eye, banner) and one style per skin; it builds each face as an SVG data URL. One file, crisp at any size, cheap to change. Checked with one contact sheet per skin.
2. Hand-written SVG files, 45 of them: same look, many times the work and upkeep.
3. AI-generated images: blurry at board size, inconsistent, and the "AI look" the owner wanted to avoid.

## Design
- `Pieces.src(type, skin)` returns a cached `data:image/svg+xml` URL; `imgSrc(type)` in `client.js` calls it with the current skin. Changing the skin redraws the pieces on screen.
- Face size 50×33 viewBox (same shape as today's tiles).
- Command: dark olive-black tile, brass trim, flat insignia: generals = stars, colonel = eagle, lt colonel = leaf (silver), major = leaf (gold), captain = 2 bars, 1st lt = 1 bar silver, 2nd lt = 1 bar gold, sergeant = 3 chevrons, private = 1 chevron, spy = eye, flag = flag on pole.
- Field Manual: khaki card, black ink, printed border, the same insignia as line art, typewriter-style label.
- Keep: parchment shield: generals = crown with 1–5 pips, colonel/lt col/major = coronet variants, captain/lts = pale/bend marks, sergeant = chevrons, private = single pale, spy = hooded eye, flag = swallow-tail banner.
- The old PNG piece tiles are deleted.
- Landscape: on `(pointer: coarse)` + portrait, the setup/battle view shows "Turn your device sideways"; Android gets "Fullscreen + landscape" (`requestFullscreen` then `screen.orientation.lock('landscape')`). The lobby still works upright. New `@media (orientation: landscape) and (max-height: 500px)` layout: board fills the height, side column on the right with HUD, tray, log and chat. Spectators included.

## Left to the builder
Exact colours (within each skin's palette in `skins.css` and `DESIGN.md`), shape details, and the side-column ordering.

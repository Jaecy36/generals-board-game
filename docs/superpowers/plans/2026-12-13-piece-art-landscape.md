# Own piece art and landscape play: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the web-sourced piece PNGs with code-drawn faces, one set per skin, and make touch devices play the board in landscape.

**Architecture:** `public/pieces.js` draws each face as an SVG data URL from shared shape helpers plus a per-skin style; `client.js` asks it for image sources and tags piece images with `data-piece`, so a skin change re-points them. Landscape is CSS (`orientation` + `pointer: coarse` media queries) plus a small overlay with a fullscreen/orientation-lock button.

**Tech Stack:** plain browser JS (no build), SVG, CSS; node:test.

**Spec:** `docs/superpowers/specs/2026-12-13-piece-art-landscape-design.md`

## Global Constraints
- 15 piece types from `game.js` `PIECES`; 3 skins `command`, `field`, `keep`.
- Face viewBox `0 0 50 33`; rank label text stays visible on every face.
- No image files, no external fonts inside the SVG (system font stacks only, data URLs can't load web fonts).
- Never send enemy ranks: enemy pieces keep using the CSS backs; nothing here touches `viewFor`.
- Reduced motion respected; team colours only for team things (DESIGN.md).

## Review Focus
- Skin switch mid-game: every visible face (board, tray, battle feed, legend, last-battle panel) changes to the new skin without a reload.
- Text inside SVG with `&`, `<` or `★`: must be escaped/encoded so the data URL renders.
- Phone held upright on the lobby: no overlay (only on setup/battle).
- Desktop with a touch screen (pointer: fine primary): no overlay.
- Rotating back to portrait mid-battle: board state kept, overlay returns, clocks keep running.

---

### Task 1: Drawing kit and wiring

**Files:** Create `public/pieces.js`, `test/pieces.test.js`. Modify `public/client.js` (`imgSrc`, every `img.src = imgSrc(...)` adds `img.dataset.piece = type`), `public/skins.js` (`apply` dispatches `document.dispatchEvent(new CustomEvent('skinchange', { detail: id }))`), `public/index.html` (load `pieces.js` before `client.js`). Delete the 15 piece PNGs in `public/images/` (keep the banner).

**Interfaces:** `Pieces.svg(type, skin) -> string` (SVG markup), `Pieces.src(type, skin = current) -> string` (cached `data:image/svg+xml;charset=utf-8,` URL), `Pieces.TYPES`. Works under `require` in Node (`module.exports`) and as a browser global. On `skinchange`, every `img[data-piece]` gets `Pieces.src(img.dataset.piece)`.

- [ ] Test `every face renders`: for each skin × type, `svg()` starts with `<svg`, has `viewBox="0 0 50 33"`, equal counts of `<g`/`</g>`, and contains the rank label; within a skin the 15 strings are all different; `src()` is a data URL with no raw `#` or `<`.
- [ ] Run, see it fail; implement; run `npm test`, all pass; commit.

### Task 2: The three skins' faces

**Files:** `public/pieces.js` (style tables), a throwaway contact sheet in the scratchpad (not committed).

- [ ] Command, Field Manual, Keep faces as in the spec's Design list; label at the left like today's tiles.
- [ ] Render a contact sheet of all 45 faces at board size and 3×; check one screenshot per skin; fix anything unreadable; commit.

### Task 3: Landscape on touch devices

**Files:** `public/index.html` (overlay markup `#rotateNotice` with text "Turn your device sideways" and button `#rotateLockBtn` "Fullscreen + landscape"), `public/style.css`, `public/client.js` (button handler: `document.documentElement.requestFullscreen()` then `screen.orientation.lock('landscape')`, errors ignored; button hidden when `screen.orientation?.lock` is missing).

- [ ] Overlay shows only when `(pointer: coarse) and (orientation: portrait)` and the board view is up (setup/battle/spectating), via a body class already set for those views.
- [ ] `@media (orientation: landscape) and (max-height: 500px)`: board sized to the height, side column with HUD, tray, log, chat; scrollable column, board never scrolls.
- [ ] Browser-check at 844×390 and 390×844 with touch emulation (setup and battle); `npm test`; commit.

### Task 4: Finish
- [ ] Whole-branch review by a fresh reviewer; fix; push; PR; vault + memory logs.

/* Piece faces, drawn by code: one set per skin, no image files. Each face is a 50×33 SVG (the tile shape) with the
   rank word in a strip on the left and the insignia on the right. The insignia are built from a few shapes (star,
   eagle, oak leaf, bar, chevron, eye, flag, crown, sword, tower, shield) drawn around (0,0); each skin decides the
   colours, the frame and the lettering. Faces are handed out as cached data URLs for <img src>. Loaded before
   client.js (plain script); also required by node tests. Changing the skin re-points every img[data-piece]. */
const Pieces = (() => {
  const TYPES = ['general5', 'general4', 'general3', 'general2', 'general1', 'colonel', 'lt_colonel', 'major',
    'captain', 'lieutenant1', 'lieutenant2', 'sergeant', 'private', 'spy', 'flag'];
  const WORDS = {
    general5: 'GENERAL', general4: 'GENERAL', general3: 'GENERAL', general2: 'GENERAL', general1: 'GENERAL',
    colonel: 'COLONEL', lt_colonel: 'LT COL', major: 'MAJOR', captain: 'CAPTAIN', lieutenant1: '1ST LT',
    lieutenant2: '2ND LT', sergeant: 'SERGEANT', private: 'PRIVATE', spy: 'SPY', flag: 'FLAG'
  };
  const STARS = { general5: 5, general4: 4, general3: 3, general2: 2, general1: 1 };

  const n = (v) => Math.round(v * 100) / 100;

  // ---- shapes, drawn around (0,0) in a box about 30 × 24; `p` is the paint: { fill, stroke, sw } ----
  const attrs = (p) => `fill="${p.fill}"${p.stroke ? ` stroke="${p.stroke}" stroke-width="${p.sw || 0.6}" stroke-linejoin="round"` : ''}`;

  function star(x, y, r, p) {
    let d = '';
    for (let i = 0; i < 10; i++) {
      const a = (-90 + i * 36) * Math.PI / 180;
      const rr = i % 2 ? r * 0.42 : r;
      d += `${i ? 'L' : 'M'}${n(x + rr * Math.cos(a))} ${n(y + rr * Math.sin(a))}`;
    }
    return `<path d="${d}Z" ${attrs(p)}/>`;
  }
  const STAR_LAYOUT = {
    1: [[0, 0, 9.5]],
    2: [[-7.5, 0, 7], [7.5, 0, 7]],
    3: [[-10.5, 1, 5.6], [0, -1.5, 5.6], [10.5, 1, 5.6]],
    4: [[-6.5, -5.6, 5.4], [6.5, -5.6, 5.4], [-6.5, 5.8, 5.4], [6.5, 5.8, 5.4]],
    5: [[-11, -5.6, 5.2], [0, -5.6, 5.2], [11, -5.6, 5.2], [-5.5, 5.8, 5.2], [5.5, 5.8, 5.2]]
  };
  const stars = (count, p) => STAR_LAYOUT[count].map(([x, y, r]) => star(x, y, r, p)).join('');

  const WING = 'M1.6 -3.4L14.6 -10L13.2 -7L15.4 -6.2L12.4 -4L14.6 -2.6L10.6 -1L11.6 1.2L7.4 1.4L6.6 3.6L2.2 3.4Z';
  const eagle = (p) => `<path d="${WING}" ${attrs(p)}/><path d="${WING}" transform="scale(-1 1)" ${attrs(p)}/>`
    + `<path d="M-3 7.2L0 12L3 7.2Z" ${attrs(p)}/><ellipse cx="0" cy="1.4" rx="3.2" ry="6.8" ${attrs(p)}/>`
    + `<circle cx="0" cy="-7" r="2.7" ${attrs(p)}/><path d="M1.8 -7.6L4.4 -6.6L1.9 -5.6Z" ${attrs(p)}/>`;

  const LEAF = 'M0 9C-3 9 -4.2 7 -3.2 5.2C-7.2 5.2 -7.4 2 -4.2 1C-8.2 0 -7.4 -4 -4.2 -4C-6.4 -7.2 -4.2 -10.2 -1.2 -9.2'
    + 'C-1 -12.2 1 -12.2 1.2 -9.2C4.2 -10.2 6.4 -7.2 4.2 -4C7.4 -4 8.2 0 4.2 1C7.4 2 7.2 5.2 3.2 5.2C4.2 7 3 9 0 9Z';
  const leaf = (p, vein) => `<g transform="rotate(-12)"><path d="${LEAF}" ${attrs(p)}/>`
    + `<path d="M0 12.4V-8.2" fill="none" stroke="${vein}" stroke-width="0.9" stroke-linecap="round"/></g>`;

  const bar = (x, p) => `<rect x="${n(x - 2.4)}" y="-10.5" width="4.8" height="21" rx="1" ${attrs(p)}/>`;
  const bars = (count, p) => (count === 2 ? bar(-4.6, p) + bar(4.6, p) : bar(0, p));

  const chevron = (y, p) => `<path d="M-11.5 ${n(y + 4)}L0 ${n(y - 5)}L11.5 ${n(y + 4)}L11.5 ${n(y + 8.2)}L0 ${n(y - 0.8)}L-11.5 ${n(y + 8.2)}Z" ${attrs(p)}/>`;
  const chevrons = (count, p) => (count === 3 ? chevron(-9.5, p) + chevron(-2.5, p) + chevron(4.5, p) : chevron(-2, p));

  const eye = (white, iris, pupil, line) => `<path d="M-14 0Q0 -12 14 0Q0 12 -14 0Z" fill="${white}" stroke="${line}" stroke-width="1"/>`
    + `<circle cx="0" cy="0" r="5.2" fill="${iris}"/><circle cx="0" cy="0" r="2.4" fill="${pupil}"/>`
    + `<circle cx="1.6" cy="-1.7" r="1" fill="${white}"/>`;

  const flag = (pole, cloth, mark, line) => `<rect x="-12" y="-11.5" width="1.9" height="24" fill="${pole}" stroke="${line}" stroke-width="0.4"/>`
    + `<circle cx="-11.05" cy="-12.2" r="1.7" fill="${pole}" stroke="${line}" stroke-width="0.4"/>`
    + `<path d="M-10 -10.5C-4 -13.5 3 -7.5 12.5 -10.5V1.5C3 4.5 -4 -1.5 -10 1.5Z" fill="${cloth}" stroke="${line}" stroke-width="0.6"/>`
    + mark;

  // Keep (heraldry)
  const SHIELD = 'M-10.5 -13H10.5V-1.5C10.5 6 6 10.5 0 13.5C-6 10.5 -10.5 6 -10.5 -1.5Z';
  const crown = (p) => `<path d="M-11 3.5L-11 -6.5L-6 -1.5L0 -9.5L6 -1.5L11 -6.5L11 3.5Z" ${attrs(p)}/>`
    + `<rect x="-11" y="3.5" width="22" height="3.4" ${attrs(p)}/>`;
  // Pips across the wide top of the shield: one per star.
  const pips = (count, p) => Array.from({ length: count }, (_, i) => `<circle cx="${n((i - (count - 1) / 2) * 4.3)}" cy="-8.4" r="1.85" ${attrs(p)}/>`).join('');
  const sword = (p, rot) => `<g transform="rotate(${rot})"><path d="M-1.3 -6V7.5L0 10.5L1.3 7.5V-6Z" ${attrs(p)}/>`
    + `<rect x="-5.6" y="-8" width="11.2" height="2" rx="0.6" ${attrs(p)}/><rect x="-0.9" y="-12" width="1.8" height="4" ${attrs(p)}/>`
    + `<circle cx="0" cy="-12.6" r="1.4" ${attrs(p)}/></g>`;
  const tower = (p, door) => `<path d="M-7 12V-4.5H-7.6V-9.5H-4.6V-7H-1.5V-9.5H1.5V-7H4.6V-9.5H7.6V-4.5H7V12Z" ${attrs(p)}/>`
    + `<path d="M-2.6 12V7A2.6 2.6 0 0 1 2.6 7V12Z" fill="${door}"/>`;
  const pale = (x, p) => `<rect x="${n(x - 2.3)}" y="-13" width="4.6" height="26" ${attrs(p)}/>`;
  const banner = (pole, cloth, edge, line) => `<rect x="-12.5" y="-12" width="1.9" height="25" fill="${pole}" stroke="${line}" stroke-width="0.4"/>`
    + `<path d="M-10.6 -11H12.5L7 -4.6L12.5 1.8H-10.6Z" fill="${cloth}" stroke="${edge}" stroke-width="1.1" stroke-linejoin="round"/>`
    + `<path d="M-5 -7.8L-2.2 -4.6L-5 -1.4L-7.8 -4.6Z" fill="${edge}"/>`;

  // ---- skins ----
  const FONT = {
    command: "'Arial Narrow','Roboto Condensed',Arial,sans-serif",
    field: "'Courier New',Courier,monospace",
    keep: "Georgia,'Times New Roman',serif"
  };

  function word(type, skin, fill) {
    const w = WORDS[type];
    const len = n(Math.min(27, w.length * (skin === 'field' ? 3.4 : 3.2)));
    return `<text transform="translate(7.4 16.5) rotate(-90)" text-anchor="middle" font-family="${FONT[skin]}" `
      + `font-size="5.2" font-weight="700" fill="${fill}" textLength="${len}" lengthAdjust="spacingAndGlyphs">${w}</text>`;
  }

  // Each insignia function returns markup around (0,0) for the skin's metals.
  function insignia(type, m) {
    if (STARS[type]) return stars(STARS[type], m.gold);
    switch (type) {
      case 'colonel': return eagle(m.silver);
      case 'lt_colonel': return leaf(m.silver, m.veinSilver);
      case 'major': return leaf(m.gold, m.veinGold);
      case 'captain': return bars(2, m.silver);
      case 'lieutenant1': return bars(1, m.silver);
      case 'lieutenant2': return bars(1, m.gold);
      case 'sergeant': return chevrons(3, m.gold);
      case 'private': return chevrons(1, m.gold);
      case 'spy': return eye(m.eyeWhite, m.iris, m.pupil, m.line);
      case 'flag': return flag(m.pole, m.cloth, m.flagMark, m.line);
      default: return '';
    }
  }

  const COMMAND = (() => {
    const line = '#0b1015';
    const gold = { fill: '#d8b25c', stroke: line, sw: 0.6 };
    const silver = { fill: '#d3dbe1', stroke: line, sw: 0.6 };
    return {
      gold, silver, line, veinSilver: '#5d6b75', veinGold: '#7a5d22', eyeWhite: '#e9e2cf', iris: '#d8b25c', pupil: line,
      pole: '#d8b25c', cloth: '#e9e2cf', flagMark: star(1.5, -4.6, 3.6, gold)
    };
  })();
  const FIELD = (() => {
    const ink = '#1f2318';
    const paper = '#ece3c8';
    return {
      gold: { fill: ink, stroke: ink, sw: 0.6 }, // gold prints solid
      silver: { fill: paper, stroke: ink, sw: 1.2 }, // silver prints as an outline
      line: ink, veinSilver: ink, veinGold: paper, eyeWhite: paper, iris: ink, pupil: paper,
      pole: ink, cloth: paper, flagMark: star(1.5, -4.6, 3.4, { fill: ink })
    };
  })();

  function command(type) {
    return '<defs><linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#24303b"/>'
      + '<stop offset="1" stop-color="#121920"/></linearGradient></defs>'
      + '<rect width="50" height="33" fill="url(#g)"/>'
      + '<rect width="10.4" height="33" fill="#d8b25c"/>'
      + '<rect x="11.6" y="1.2" width="37.2" height="30.6" rx="1.6" fill="none" stroke="#d8b25c" stroke-opacity="0.45" stroke-width="0.6"/>'
      + word(type, 'command', '#121920')
      + `<g transform="translate(30.4 16.5)">${insignia(type, COMMAND)}</g>`;
  }

  function field(type) {
    const ink = '#1f2318';
    return '<rect width="50" height="33" fill="#ece3c8"/>'
      + `<rect x="0.8" y="0.8" width="48.4" height="31.4" fill="none" stroke="${ink}" stroke-width="0.9"/>`
      + `<rect x="2.3" y="2.3" width="45.4" height="28.4" fill="none" stroke="${ink}" stroke-width="0.3"/>`
      + `<rect x="2.3" y="2.3" width="8.4" height="28.4" fill="${ink}"/>`
      + word(type, 'field', '#ece3c8')
      + `<g transform="translate(30.2 16.5) scale(0.92)">${insignia(type, FIELD)}</g>`;
  }

  // Keep: a painted shield; tinctures avoid red and blue (those are team colours).
  const OR = '#d9a93c';
  const ARGENT = '#f3eee1';
  const SABLE = '#2a2420';
  const VERT = '#2f5a3a';
  const PURPURE = '#5b3a6b';
  const KEEP_LINE = '#3a2414';
  function keepCharge(type) {
    const or = { fill: OR, stroke: KEEP_LINE, sw: 0.7 };
    const argent = { fill: ARGENT, stroke: KEEP_LINE, sw: 0.7 };
    if (STARS[type]) return [SABLE, `${pips(STARS[type], or)}<g transform="translate(0 3.4) scale(0.62)">${crown(or)}</g>`];
    switch (type) {
      case 'colonel': return [VERT, `<g transform="scale(0.78)">${sword(argent, 35)}${sword(argent, -35)}</g>`];
      case 'lt_colonel': return [PURPURE, `<g transform="scale(0.8)">${sword(argent, 0)}</g>`];
      case 'major': return [SABLE, `<g transform="translate(0 -0.5) scale(0.82)">${tower(or, SABLE)}</g>`];
      case 'captain': return [VERT, pale(-4.2, argent) + pale(4.2, argent)];
      case 'lieutenant1': return [PURPURE, pale(0, argent)];
      case 'lieutenant2': return [PURPURE, pale(0, or)];
      case 'sergeant': return [SABLE, `<g transform="translate(0 0.5) scale(0.72)">${chevrons(3, or)}</g>`];
      case 'private': return [VERT, `<g transform="scale(0.72)">${chevrons(1, argent)}</g>`];
      case 'spy': return [SABLE, `<g transform="translate(0 1.5) scale(0.6)"><path d="M-16 1Q0 -22 16 1" fill="none" stroke="${ARGENT}" stroke-width="3"/>`
        + `${eye(ARGENT, VERT, SABLE, KEEP_LINE)}</g>`];
      default: return [null, ''];
    }
  }
  function keep(type) {
    const base = '<defs><radialGradient id="p" cx="0.55" cy="0.45" r="0.75"><stop offset="0" stop-color="#f4e8c8"/>'
      + '<stop offset="1" stop-color="#d9c393"/></radialGradient></defs>'
      + '<rect width="50" height="33" fill="url(#p)"/>'
      + `<path d="M10.6 2V31" stroke="${KEEP_LINE}" stroke-width="0.5" stroke-opacity="0.6"/>`
      + word(type, 'keep', '#5a2e17');
    if (type === 'flag') return `${base}<g transform="translate(30.5 16.8)">${banner(OR, PURPURE, OR, KEEP_LINE)}</g>`;
    const [field, charge] = keepCharge(type);
    return `${base}<g transform="translate(30.5 16.6) scale(1.12)">`
      + `<defs><clipPath id="s"><path d="${SHIELD}"/></clipPath></defs>`
      + `<path d="${SHIELD}" fill="${field}"/><g clip-path="url(#s)">${charge}</g>`
      + `<path d="${SHIELD}" fill="none" stroke="${KEEP_LINE}" stroke-width="0.9"/></g>`;
  }

  const DRAW = { command, field, keep };
  const known = (skin) => Object.prototype.hasOwnProperty.call(DRAW, skin);

  /** The SVG markup of one face. Unknown skins draw as command. */
  function svg(type, skin) {
    const s = known(skin) ? skin : 'command';
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 50 33">${DRAW[s](type)}</svg>`;
  }

  const currentSkin = () => (typeof document !== 'undefined' && document.body && document.body.dataset.skin) || 'command';
  const cache = new Map();
  /** A data URL for <img src>; skin defaults to the one on the page. */
  function src(type, skin = currentSkin()) {
    const s = known(skin) ? skin : 'command';
    const key = `${s}:${type}`;
    if (!cache.has(key)) cache.set(key, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg(type, s))}`);
    return cache.get(key);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('skinchange', () => {
      for (const img of document.querySelectorAll('img[data-piece]')) img.src = src(img.dataset.piece);
    });
  }

  return { TYPES, WORDS, svg, src };
})();

if (typeof module !== 'undefined') module.exports = Pieces;

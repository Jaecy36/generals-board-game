const test = require('node:test');
const assert = require('node:assert');
const { PIECES: RULES } = require('../game.js');
const Pieces = require('../public/pieces.js');

const SKINS = ['command', 'field', 'keep'];
const count = (s, re) => (s.match(re) || []).length;

test('there is a face for every piece type in the rules', () => {
  assert.deepEqual([...Pieces.TYPES].sort(), Object.keys(RULES).sort());
});

for (const skin of SKINS) {
  test(`every ${skin} face is a well-formed SVG with its rank word`, () => {
    const seen = new Set();
    for (const type of Pieces.TYPES) {
      const svg = Pieces.svg(type, skin);
      assert.ok(svg.startsWith('<svg'), `${type} starts with <svg`);
      assert.ok(svg.includes('viewBox="0 0 50 33"'), `${type} viewBox`);
      assert.ok(svg.endsWith('</svg>'), `${type} ends with </svg>`);
      assert.equal(count(svg, /<g[\s>]/g), count(svg, /<\/g>/g), `${type} balanced <g>`);
      assert.ok(svg.includes(`>${Pieces.WORDS[type]}</text>`), `${type} shows its rank word`);
      assert.ok(!seen.has(svg), `${type} differs from the other ${skin} faces`);
      seen.add(svg);
    }
  });
}

test('src() gives an encoded data URL and differs per skin', () => {
  const urls = SKINS.map((skin) => Pieces.src('spy', skin));
  for (const url of urls) {
    assert.ok(url.startsWith('data:image/svg+xml;charset=utf-8,'));
    assert.ok(!/[#<>"]/.test(url.slice(url.indexOf(',') + 1)), 'no raw # < > or " in the payload');
  }
  assert.equal(new Set(urls).size, 3);
  assert.equal(Pieces.src('spy', 'keep'), urls[2], 'cached result is stable');
});

test('an unknown skin falls back to command', () => {
  assert.equal(Pieces.svg('flag', 'nope'), Pieces.svg('flag', 'command'));
});

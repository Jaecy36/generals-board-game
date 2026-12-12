const test = require('node:test');
const assert = require('node:assert');
const { ORDER, nextHeldType } = require('../public/setup-order.js');

const pieces = (spec) => {
  const out = [];
  for (const [type, [placed, unplaced]] of Object.entries(spec)) {
    for (let i = 0; i < placed; i++) out.push({ type, pos: [0, 0] });
    for (let i = 0; i < unplaced; i++) out.push({ type, pos: null });
  }
  return out;
};

test('keeps the same type while more of it remain after this placement', () => {
  assert.equal(nextHeldType(pieces({ private: [0, 6], general5: [0, 1] }), 'private'), 'private');
});

test('moves to the next type in ORDER when the last of a type is placed', () => {
  const units = pieces({ general5: [0, 1], general4: [0, 1], private: [0, 2] });
  assert.equal(nextHeldType(units, 'general5'), 'general4');
});

test('skips types with nothing left to place', () => {
  const units = pieces({ general5: [0, 1], general4: [1, 0], general3: [1, 0], general2: [0, 1] });
  assert.equal(nextHeldType(units, 'general5'), 'general2');
});

test('wraps around to an earlier type', () => {
  const units = pieces({ general5: [0, 1], flag: [0, 1] });
  assert.equal(nextHeldType(units, 'flag'), 'general5');
});

test('null when this placement was the last unplaced piece', () => {
  assert.equal(nextHeldType(pieces({ flag: [0, 1], general5: [1, 0] }), 'flag'), null);
  assert.equal(nextHeldType([], 'flag'), null);
});

test('exports the rank order', () => {
  assert.equal(ORDER[0], 'general5');
  assert.equal(ORDER.length, 15);
});

/* Setup piece order and the auto-hold rule. Loaded before client.js (plain script); also required by node tests. */
const ORDER = ['general5', 'general4', 'general3', 'general2', 'general1', 'colonel', 'lt_colonel', 'major',
  'captain', 'lieutenant1', 'lieutenant2', 'sergeant', 'private', 'spy', 'flag'];

// Which rank to hold after placing one piece of justPlacedType. `units` are the player's own pieces as they are
// BEFORE the server confirms this placement (a piece without `pos` is still in the tray). Pure.
function nextHeldType(units, justPlacedType) {
  const left = (type) => units.filter((u) => u.type === type && !u.pos).length - (type === justPlacedType ? 1 : 0);
  if (left(justPlacedType) > 0) return justPlacedType;
  const start = ORDER.indexOf(justPlacedType);
  for (let i = 1; i <= ORDER.length; i++) {
    const type = ORDER[(start + i) % ORDER.length];
    if (type !== justPlacedType && left(type) > 0) return type;
  }
  return null;
}

if (typeof module !== 'undefined') module.exports = { ORDER, nextHeldType };

// Test-only re-derivation of the co-op Circle region bands (TASK-332 rule), shared
// by the circle suites. Own cube layer and lattice; never loads ai/coop-circle-plan.js.
'use strict';
const TOWN_DISTANCE = {tiny: 3, normal: 4, big: 5};

// Offset columns (odd columns lower) -> axial q = x, r = y - floor(x/2).
const layer = (x, y, R) => {
    const dq = x - R, dr = y - Math.floor(x / 2) - Math.ceil(R / 2);
    return Math.max(Math.abs(dq), Math.abs(dr), Math.abs(dq + dr));
};
const onLattice = (x, y) => (((x - (y - Math.floor(x / 2))) % 3) + 3) % 3 === 0;

// Three portal regions with one wall layer between each pair:
// - core: smallest disc with 3 cells per core portal (chaos, siege, heavy, 3 mage:
//   6 per human + 2 extra heavy per map; TASK-1899);
// - middle ring [core + 2, E]: E is the smallest layer whose band holds ceil(1.25 x) lattice
//   cells and 4 cells per middle portal (2 cavalry, 1 brute, 1 ember per human; TASK-1900), plus 9 per
//   human on big for the elite neutral towns;
// - common ring [E + 2, ringOuter]: ringOuter starts at max(floor(R/2) + 2, E + 2), extended
//   outwards while the ring holds fewer than 2 lattice cells per common ring portal (4 per
//   human: 2 melee, 2 ranged), never past R - 2 - D.
function circleTestBands(R, humans, size) {
    const side = 2 * R + 1, discCells = [], discLattice = [];
    for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) {
        const l = layer(x, y, R);
        if (l > R) continue;
        discCells[l] = (discCells[l] || 0) + 1;
        if (onLattice(x, y)) discLattice[l] = (discLattice[l] || 0) + 1;
    }
    const sum = (list, from, to) => list.slice(from, to + 1).reduce((a, b) => a + (b || 0), 0);
    let core = 0;
    while (core < R && sum(discCells, 0, core) < 3 * (6 * humans + 2)) core++;
    const middleInner = core + 2, middlePortals = 4 * humans;
    const cellsNeeded = 4 * middlePortals + (size === 'big' ? 9 * humans : 0);
    let E = middleInner;
    while (E < R && (sum(discCells, middleInner, E) < cellsNeeded || sum(discLattice, middleInner, E) < Math.ceil(1.25 * middlePortals))) E++;
    const ringInner = E + 2, limit = R - 2 - TOWN_DISTANCE[size];
    let ringOuter = Math.max(Math.floor(R / 2) + 2, ringInner);
    while (ringOuter < limit && sum(discLattice, ringInner, ringOuter) < 2 * 4 * humans) ringOuter++;
    ringOuter = Math.min(ringOuter, limit);
    return {core, middleInner, E, ringInner, ringOuter};
}

// Neutral-town deal: ceil(half) of 2/4/5 per human, ceil(n/2) of them near ('gap') and the rest distant
// (tiny: far; normal: far, ring; big: far, ring, elite); every human floor/ceil(n/humans) towns,
// assignments in slot order with kinds ordered gap, far, ring, elite.
const PER_HUMAN = {tiny: 2, normal: 4, big: 5}, DISTANT = {tiny: ['far'], normal: ['far', 'ring'], big: ['far', 'ring', 'elite']};
const ORDER = ['gap', 'far', 'ring', 'elite'];
function circleTestNeutralDeal(assignments, humans, size) {
    const n = Math.ceil(humans * PER_HUMAN[size] / 2), near = assignments.filter(a => a.kind === 'gap').length;
    const perSlot = [...Array(humans)].map((_, i) => assignments.filter(a => a.slot === i + 1).length);
    const sorted = assignments.every((a, k) => !k || assignments[k - 1].slot < a.slot ||
        (assignments[k - 1].slot === a.slot && ORDER.indexOf(assignments[k - 1].kind) <= ORDER.indexOf(a.kind)));
    const detail = {n, placed: assignments.length, near, nearExpected: Math.ceil(n / 2), perSlot,
        kinds: assignments.map(a => `${a.slot}:${a.kind}`)};
    return {detail, pass: assignments.length === n && near === Math.ceil(n / 2) &&
        assignments.every(a => a.kind === 'gap' || DISTANT[size].includes(a.kind)) &&
        perSlot.every(c => c === Math.floor(n / humans) || c === Math.ceil(n / humans)) &&
        perSlot.reduce((a, b) => a + b, 0) === n && sorted};
}

module.exports = {circleTestBands, circleTestNeutralDeal};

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

// Portal regions and bands (layout of client 0f1a7a69 / 99804206, TASK-1939):
// - core: smallest disc with 3 cells per core portal (chaos, siege, heavy, 2 mage:
//   5 per human + 2 extra heavy per map; TASK-1899, TASK-1940); chaos and siege pack it, heavy and mage take
//   layers [4, coreOuter = core + 2] (two layers outside the packing);
// - middle ring [core + 4, E]: E is the smallest layer whose band holds ceil(1.25 x) lattice
//   cells and 4 cells per middle portal (1 cavalry, 1 brute, 1 ember per human; TASK-1900, TASK-1940);
//   middle portals may overflow to middleOuter = E + 1;
// - distant-town band [E + 1, E + 4] (TASK-1901): four layers, the most a 3x3 of offset cells spans;
//   the one blob wall layer is E + 3;
// - neutral town sites: near towns centre two or three layers inside the wall (nearCentre [E, E + 1], client
//   d0a9d9ca); distant towns centre one to three layers outside max(4, core) (distantCentre) with the whole 3x3
//   inside the middle ring's inner edge. Crowded maps overflow: near towns into (ringOuter - 2, R - 2), distant ones
//   into [E + 1, E + 4];
// - common ring [E + 5, ringOuter]: ringOuter starts at max(floor(R/2) + 4, E + 5), extended
//   outwards while the ring holds fewer than 2 lattice cells per common ring portal (4 per
//   human: 2 melee, 2 ranged), never past R - 2 - D + 2.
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
    while (core < R && sum(discCells, 0, core) < 3 * (5 * humans + 2)) core++;
    const middleInner = core + 4, middlePortals = 3 * humans;
    const cellsNeeded = 4 * middlePortals;
    let E = middleInner;
    while (E < R && (sum(discCells, middleInner, E) < cellsNeeded || sum(discLattice, middleInner, E) < Math.ceil(1.25 * middlePortals))) E++;
    const townInner = E + 1, townOuter = E + 4, ringInner = E + 5, limit = R - TOWN_DISTANCE[size];
    let ringOuter = Math.max(Math.floor(R / 2) + 4, ringInner);
    while (ringOuter < limit && sum(discLattice, ringInner, ringOuter) < 2 * 4 * humans) ringOuter++;
    ringOuter = Math.min(ringOuter, limit);
    const wall = E + 3, distantFrom = Math.max(4, core) + 1;
    return {core, middleInner, E, townInner, townOuter, ringInner, ringOuter,
        coreOuter: core + 2, middleOuter: E + 1, wall,
        nearCentre: [wall - 3, wall - 2], distantCentre: [distantFrom, distantFrom + 2]};
}

// Neutral-town deal: ceil(half) of 2/4/5 per human, ceil(n/2) of them near ('gap') and the rest 'distant' (tiny: all near);
// every human floor/ceil(n/humans) towns, assignments in slot order with kinds ordered gap, distant.
const PER_HUMAN = {tiny: 2, normal: 4, big: 5};
const ORDER = ['gap', 'distant'];
function circleTestNeutralDeal(assignments, humans, size) {
    const n = Math.ceil(humans * PER_HUMAN[size] / 2), near = assignments.filter(a => a.kind === 'gap').length;
    const nearExpected = size === 'tiny' ? n : Math.ceil(n / 2);
    const perSlot = [...Array(humans)].map((_, i) => assignments.filter(a => a.slot === i + 1).length);
    const sorted = assignments.every((a, k) => !k || assignments[k - 1].slot < a.slot ||
        (assignments[k - 1].slot === a.slot && ORDER.indexOf(assignments[k - 1].kind) <= ORDER.indexOf(a.kind)));
    const detail = {n, placed: assignments.length, near, nearExpected, perSlot,
        kinds: assignments.map(a => `${a.slot}:${a.kind}`)};
    return {detail, pass: assignments.length === n && near === nearExpected &&
        assignments.every(a => ORDER.includes(a.kind)) &&
        perSlot.every(c => c === Math.floor(n / humans) || c === Math.ceil(n / humans)) &&
        perSlot.reduce((a, b) => a + b, 0) === n && sorted};
}

module.exports = {circleTestBands, circleTestNeutralDeal};

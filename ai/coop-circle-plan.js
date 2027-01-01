// Seeded Circle region planner for hex co-op maps. It fixes the radius and the
// layer bands only (elite core, common portal ring, human town ring); later
// placement stages consume the plan. Not wired into ai/generateMap.js yet.
const circleScaling = typeof getCoopMapScaling === 'function' ? getCoopMapScaling
    : require('./coop-map-scaling.js').getCoopMapScaling
const circleBaselineRadius = typeof baselineRadius === 'function' ? baselineRadius
    : require('./coop-map-scaling.js').baselineRadius
const circleHexCounts = typeof hexCounts === 'function' ? hexCounts
    : require('./coop-map-scaling.js').hexCounts
const circleGeometry = typeof coopHexLayer === 'function'
    ? {coopHexLayer, coopHexCenter, coopHexMapShape, coopHexLattice}
    : require('./coop-hex-geometry.js')

// Portal categories that live inside the common ring, eight per human plus the per-map extra heavy portals:
// the core (chaos, siege, heavy, mage; packed in the very centre) and the middle ring (cavalry, brute, ember) around it.
const COOP_CIRCLE_CORE_CATEGORIES = ['chaos', 'siege', 'heavy', 'mage']
const COOP_CIRCLE_MIDDLE_CATEGORIES = ['cavalry', 'brute', 'ember']
// Core categories placed CIRCLE_CORE_OUTER_SHIFT layers further out than the core packing (layers
// [2 + shift, core + shift]: they averaged layer 2 there); chaos and siege keep the centre.
const COOP_CIRCLE_CORE_OUTER_CATEGORIES = ['heavy', 'mage']
const CIRCLE_CORE_OUTER_SHIFT = 2
const COOP_CIRCLE_ELITE_CATEGORIES = ['chaos', 'heavy', 'siege', 'mage', 'cavalry', 'brute', 'ember']
// Layers the common ring's outer edge moves towards the border from R/2 (less when the towns are close).
const CIRCLE_RING_SHIFT = 4
// Layers the middle ring starts beyond the core's wall layer (free layers for the gold mines in between), and the
// layers the common ring may come closer to the human town ring than CIRCLE_TOWN_DISTANCE.
const CIRCLE_MIDDLE_OUTWARD = 2
const CIRCLE_RING_TOWARD = 2
// Minimum hex distance from every human town to a common ring portal.
const CIRCLE_TOWN_DISTANCE = Object.freeze({tiny: 3, normal: 4, big: 5})
const CIRCLE_MAX_GROWTH = 8
// Grid legend, rows are y.
const CIRCLE_LEGEND = Object.freeze({'.': 'outside the radius', X: 'core, wall layer and middle ring', o: 'common portal ring',
    T: 'human town ring', '-': 'other playable'})
const circlePlanCache = new Map()

// Scramble the seed before drawing so neighbouring seeds diverge immediately.
function createCircleRandom(seed) {
    let state = seed >>> 0
    state = Math.imul(state ^ (state >>> 16), 0x85ebca6b) >>> 0
    state = Math.imul(state ^ (state >>> 13), 0xc2b2ae35) >>> 0
    state = (state ^ (state >>> 16)) >>> 0
    return function() {
        state = (state + 0x6d2b79f5) >>> 0
        let t = state
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 0x100000000
    }
}

// Odd columns sit half a row lower, matching sprites/sprite.js.
function circleNeighbours(c, side) {
    const shift = c.x % 2 ? 0 : -1
    return [{x:c.x, y:c.y-1}, {x:c.x, y:c.y+1}, {x:c.x-1, y:c.y+shift}, {x:c.x-1, y:c.y+shift+1},
        {x:c.x+1, y:c.y+shift}, {x:c.x+1, y:c.y+shift+1}]
        .filter(n => n.x >= 0 && n.y >= 0 && n.x < side && n.y < side)
}

const circleEliteCache = new Map()
const CIRCLE_MIDDLE_LATTICE_PER_PORTAL = 1.25
const CIRCLE_MIDDLE_CELLS_PER_PORTAL = 4

// Elite portals of one map: 8 per human plus the extra heavy portals.
function circleElitePortals(humans, size) {
    const targets = circleScaling(humans, size).counts.portalCategories
    return COOP_CIRCLE_ELITE_CATEGORIES.reduce((sum, c) => sum + targets[c], 0)
}
const circlePortalsOf = (humans, size, categories) => {
    const targets = circleScaling(humans, size).counts.portalCategories
    return categories.reduce((sum, c) => sum + targets[c], 0)
}

// Inner layers: the core is the smallest disc with three cells per core portal
// (each portal keeps two approach cells; core portals may touch). The middle
// ring starts two layers out (one wall layer between) and ends at the smallest
// layer whose band holds CIRCLE_MIDDLE_LATTICE_PER_PORTAL lattice cells and
// CIRCLE_MIDDLE_CELLS_PER_PORTAL cells per middle portal (they touch no other portal).
function circleEliteMinimum(radius, humans, size) {
    const id = `${radius}:${humans}:${size}`
    if (circleEliteCache.has(id)) return circleEliteCache.get(id)
    const center = circleGeometry.coopHexCenter(radius), side = 2 * radius + 1
    const cells = new Array(radius + 1).fill(0), lattice = new Array(radius + 1).fill(0)
    for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) {
        const layer = circleGeometry.coopHexLayer(x, y, center)
        if (layer > radius) continue
        cells[layer]++
        if (circleGeometry.coopHexLattice(x, y)) lattice[layer]++
    }
    const corePortals = circlePortalsOf(humans, size, COOP_CIRCLE_CORE_CATEGORIES)
    const middlePortals = circlePortalsOf(humans, size, COOP_CIRCLE_MIDDLE_CATEGORIES)
    let core = radius
    for (let layer = 0, total = 0; layer <= radius; layer++) {
        total += cells[layer]
        if (total >= 3 * corePortals) { core = layer; break }
    }
    const middleInner = core + 2 + CIRCLE_MIDDLE_OUTWARD
    let elite = radius
    for (let layer = middleInner, total = 0, onLattice = 0; layer <= radius; layer++) {
        total += cells[layer]; onLattice += lattice[layer]
        if (onLattice >= Math.ceil(CIRCLE_MIDDLE_LATTICE_PER_PORTAL * middlePortals) &&
            total >= CIRCLE_MIDDLE_CELLS_PER_PORTAL * middlePortals) { elite = layer; break }
    }
    const result = {core, middleInner, elite}
    circleEliteCache.set(id, result)
    return result
}

const circleLatticeCache = new Map()

// Lattice cells per layer of a radius-R disc.
function circleLayerLattice(radius) {
    if (circleLatticeCache.has(radius)) return circleLatticeCache.get(radius)
    const center = circleGeometry.coopHexCenter(radius), side = 2 * radius + 1, lattice = new Array(radius + 1).fill(0)
    for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) {
        const layer = circleGeometry.coopHexLayer(x, y, center)
        if (layer <= radius && circleGeometry.coopHexLattice(x, y)) lattice[layer]++
    }
    circleLatticeCache.set(radius, lattice)
    return lattice
}

// Ring lattice cells per common ring portal. Ring groups keep CIRCLE_GROUP_GAP
// from each other, so a ring with fewer cells (a tiny map whose elite core grew
// for the elite portals) has no site for its last groups.
const CIRCLE_RING_LATTICE_PER_PORTAL = 2
// Common ring portals of one map (melee + ranged, 4 per human).
const circleRingPortals = targets => targets.melee + targets.ranged

// Layers of a neutral-town band: a 3x3 of offset cells spans up to four hex layers, so a band this deep holds a
// whole one at every angle. The distant band's first layer (elite + 1) is also the outer wall layer; the near band
// is everything between the common ring and the human town ring, so it may be deeper.
const CIRCLE_TOWN_BAND_DEPTH = 4
// Band cells per distant town: CIRCLE_NEUTRAL_SPACING cells along the band, all layers deep.
const circleTownBandCells = () => CIRCLE_NEUTRAL_SPACING * CIRCLE_TOWN_BAND_DEPTH

// Layer bands, from the centre: the core (<= core), a wall layer, the middle
// ring [middleInner, elite], the distant neutral-town band [townInner, townOuter],
// the common ring [ringInner, ringOuter], the near neutral-town band ringOuter < layer < townRing.
// The common ring ends at R/2 + CIRCLE_RING_SHIFT, extended outwards while it holds fewer
// than CIRCLE_RING_LATTICE_PER_PORTAL lattice cells per ring portal. Layer is
// 1-Lipschitz, so ringOuter <= townRing - D keeps every ring cell at hex
// distance >= D from the whole town ring.
function circleRegions(radius, size, humans) {
    const {core, middleInner, elite} = circleEliteMinimum(radius, humans, size), townRing = radius - 2
    const townInner = elite + 1, townOuter = elite + CIRCLE_TOWN_BAND_DEPTH, ringInner = townOuter + 1
    const limit = townRing - CIRCLE_TOWN_DISTANCE[size] + CIRCLE_RING_TOWARD, lattice = circleLayerLattice(radius)
    const targets = circleScaling(humans, size).counts.portalCategories
    const need = CIRCLE_RING_LATTICE_PER_PORTAL * circleRingPortals(targets)
    let ringOuter = Math.max(Math.floor(3 * radius / 6) + CIRCLE_RING_SHIFT, ringInner), have = 0
    for (let layer = ringInner; layer <= ringOuter; layer++) have += lattice[layer] || 0
    while (have < need && ringOuter < limit) have += lattice[++ringOuter]
    // coreOuter / middleOuter: the outermost layers a core or middle portal may take (heavy and mage sit outside the
    // core packing, middle portals overflow one layer out).
    return {core, middleInner, elite, townInner, townOuter, ringInner, ringOuter: Math.min(ringOuter, limit), townRing,
        coreOuter: core + CIRCLE_CORE_OUTER_SHIFT, middleOuter: elite + 1}
}

// Capacity numbers and their requirements at one candidate radius.
function circleCapacityAt(humans, size, radius) {
    const counts = circleScaling(humans, size).counts, terrain = circleHexCounts(radius)
    const regions = circleRegions(radius, size, humans), center = circleGeometry.coopHexCenter(radius)
    const side = 2 * radius + 1
    let eliteCells = 0, coreCells = 0, middleCells = 0, middleLattice = 0, townBandCells = 0, ringLattice = 0, townRingLattice = 0, playable = 0
    for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) {
        const layer = circleGeometry.coopHexLayer(x, y, center)
        if (layer > radius) continue
        playable++
        const lattice = circleGeometry.coopHexLattice(x, y)
        if (layer <= regions.elite) eliteCells++
        if (layer <= regions.core) coreCells++
        else if (layer >= regions.middleInner && layer <= regions.elite) { middleCells++; if (lattice) middleLattice++ }
        if (layer >= regions.townInner && layer <= regions.townOuter) townBandCells++
        if (layer >= regions.ringInner && layer <= regions.ringOuter && lattice) ringLattice++
        if (layer === regions.townRing && lattice) townRingLattice++
    }
    const elitePortals = circleElitePortals(humans, size), ringPortals = circleRingPortals(counts.portalCategories)
    const corePortals = circlePortalsOf(humans, size, COOP_CIRCLE_CORE_CATEGORIES), middlePortals = elitePortals - corePortals
    const outsideReserved = 9 * (humans + counts.neutralTowns) + counts.goldmines + 3 * (counts.portals - counts.portalCategories.heavy + humans)
    const reserved = eliteCells + outsideReserved
    // Nothing is placed yet, so every inner cell is free; each portal keeps two approach cells.
    const rows = {
        coreCells: {have: coreCells, need: 3 * corePortals},
        middleLattice: {have: middleLattice, need: Math.ceil(CIRCLE_MIDDLE_LATTICE_PER_PORTAL * middlePortals)},
        middleApproach: {have: middleCells - middlePortals, need: (CIRCLE_MIDDLE_CELLS_PER_PORTAL - 1) * middlePortals},
        ringDepth: {have: regions.ringOuter - regions.ringInner + 1, need: 1},
        ringLattice: {have: ringLattice, need: ringPortals},
        townRingLattice: {have: townRingLattice, need: humans},
        nearBandDepth: {have: regions.townRing - regions.ringOuter - 1 + CIRCLE_RING_TOWARD, need: CIRCLE_TOWN_BAND_DEPTH},
        eliteDepth: {have: regions.elite, need: 1},
        townBandDepth: {have: regions.ringInner - regions.elite - 1, need: CIRCLE_TOWN_BAND_DEPTH},
        townBandCells: {have: townBandCells, need: circleTownBandCells() * circleDistantTowns(counts.neutralTowns, size)},
        outsideElite: {have: playable - eliteCells, need: outsideReserved},
        terrain: {have: playable - reserved, need: terrain.mountains + terrain.lakes + terrain.bushes}
    }
    for (const row of Object.values(rows)) row.slack = row.have - row.need
    return {radius, playable, eliteCells, regions, rows, ok: Object.values(rows).every(row => row.slack >= 0)}
}

// Grow from the preset baseline only while the capacity predicate fails.
function circleRadiusPlan(humans, size) {
    const id = `${size}:${humans}`
    if (circlePlanCache.has(id)) return circlePlanCache.get(id)
    const baseline = circleBaselineRadius(humans, size)
    let radius = baseline, capacity = circleCapacityAt(humans, size, radius)
    while (!capacity.ok) {
        if (radius >= baseline + CIRCLE_MAX_GROWTH) {
            throw new Error(`Circle has no feasible radius: size=${size} humans=${humans} baseline=${baseline}`)
        }
        radius++
        capacity = circleCapacityAt(humans, size, radius)
    }
    const plan = {baseline, radius, growth: radius - baseline, capacity}
    circlePlanCache.set(id, plan)
    return plan
}

function clearCirclePlanCache() {
    circlePlanCache.clear()
}

function planCoopCircle(humans, size = 'normal', seed = 1) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
        throw new RangeError('Circle seed must be an unsigned 32-bit integer')
    }
    const radiusPlan = circleRadiusPlan(humans, size), radius = radiusPlan.radius, side = 2 * radius + 1
    const regions = radiusPlan.capacity.regions, center = circleGeometry.coopHexCenter(radius)
    const terrain = circleHexCounts(radius)
    const grid = []
    for (let y = 0; y < side; y++) {
        let line = ''
        for (let x = 0; x < side; x++) {
            const layer = circleGeometry.coopHexLayer(x, y, center)
            line += layer > radius ? '.' : layer <= regions.elite ? 'X'
                : layer >= regions.ringInner && layer <= regions.ringOuter ? 'o' : layer === regions.townRing ? 'T' : '-'
        }
        grid.push(line)
    }
    const cellsOf = ch => {
        const cells = []
        for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) if (grid[y][x] === ch) cells.push({x, y})
        return cells
    }
    return {
        version: 1, size, humans, seed, radius, side, mapSize: {x: side, y: side},
        mapShape: circleGeometry.coopHexMapShape(radius), center,
        counts: {...circleScaling(humans, size).counts, playable: terrain.playable,
            mountains: terrain.mountains, lakes: terrain.lakes, bushes: terrain.bushes},
        eliteCategories: COOP_CIRCLE_ELITE_CATEGORIES.slice(), townDistance: CIRCLE_TOWN_DISTANCE[size],
        legend: CIRCLE_LEGEND, regions: {...regions},
        masks: {elite: cellsOf('X'), ring: cellsOf('o'), townRing: cellsOf('T'), other: cellsOf('-'), outside: cellsOf('.')},
        capacity: {baselineRadius: radiusPlan.baseline, growth: radiusPlan.growth,
            playable: radiusPlan.capacity.playable, eliteCells: radiusPlan.capacity.eliteCells,
            rows: JSON.parse(JSON.stringify(radiusPlan.capacity.rows))},
        grid
    }
}

const circleStartScaling = typeof getCoopMapScaling === 'function' ? getCoopMapScaling
    : require('./coop-map-scaling.js').getCoopMapScaling
const CIRCLE_NEUTRAL_RGB = Object.freeze({r: 208, g: 208, b: 208})
const CIRCLE_OFFSETS3 = Object.freeze([-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => Object.freeze({x: dx, y: dy}))))
const circleChebyshev = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))
const circleHexDistance = (a, b) => circleGeometry.coopHexLayer(a.x, a.y, {q: b.x, r: b.y - Math.floor(b.x / 2)})
// Target hex distance between human towns, and seeded ring walks tried per spacing before relaxing it.
const CIRCLE_START_SPACING = 12
const CIRCLE_START_ATTEMPTS = 64
const CIRCLE_TEAM_ARC = 120
// Every town after the first is at most this hex distance from an earlier one, so allies start close together.
const CIRCLE_TEAM_HEX = CIRCLE_START_SPACING + 4

function circleShuffler(seed) {
    const rng = createCircleRandom(seed >>> 0)
    return list => {
        for (let i = list.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1))
            ;[list[i], list[j]] = [list[j], list[i]]
        }
        return list
    }
}

// Town ring cells in angular order around the centre cell (R, R). Pixel
// positions follow sprites/sprite.js: columns 3/4 of a hex apart, odd columns half a row lower.
function circleRingOrder(plan, layer) {
    const {side, center} = plan, cells = []
    const cx = 1.5 * plan.radius, cy = Math.sqrt(3) * (plan.radius + 0.5 * (plan.radius & 1))
    for (let x = 0; x < side; x++) for (let y = 0; y < side; y++) {
        if (circleGeometry.coopHexLayer(x, y, center) !== layer) continue
        cells.push({x, y, angle: Math.atan2(Math.sqrt(3) * (y + 0.5 * (x & 1)) - cy, 1.5 * x - cx)})
    }
    return cells.sort((a, b) => a.angle - b.angle).map(c => ({x: c.x, y: c.y}))
}

// Layer of every cell id (y * side + x), shared per radius; the plan center is
// always coopHexCenter(radius). circlePassableConnected runs once per candidate
// placement, so recomputing layers there dominated generation time.
const circleLayerTables = new Map()
function circleLayerTable(plan) {
    let table = circleLayerTables.get(plan.radius)
    if (!table) {
        const {side, center} = plan
        table = new Int16Array(side * side)
        for (let id = 0; id < side * side; id++) table[id] = circleGeometry.coopHexLayer(id % side, Math.floor(id / side), center)
        circleLayerTables.set(plan.radius, table)
    }
    return table
}

// In-bounds neighbour ids of every cell id as flat offset/list arrays, shared per side.
const circleAdjacencyTables = new Map()
function circleAdjacencyTable(side) {
    let table = circleAdjacencyTables.get(side)
    if (!table) {
        const start = new Int32Array(side * side + 1), list = []
        for (let id = 0; id < side * side; id++) {
            start[id] = list.length
            for (const n of circleNeighbours({x: id % side, y: Math.floor(id / side)}, side)) list.push(n.y * side + n.x)
        }
        start[side * side] = list.length
        table = {start, list: Int32Array.from(list)}
        circleAdjacencyTables.set(side, table)
    }
    return table
}

// Free cells (layer <= R, not solid) form one component and every listed object
// touches it. Cells with layer > R are always solid (InvisibleMountain at runtime).
function circlePassableConnected(plan, solid, objects) {
    const {side, radius} = plan, layers = circleLayerTable(plan), area = side * side
    const {start, list} = circleAdjacencyTable(side)
    const blocked = new Uint8Array(area), seen = new Uint8Array(area), queue = new Int32Array(area)
    for (const id of solid) if (id >= 0 && id < area) blocked[id] = 1
    let open = 0, tail = 0
    for (let id = 0; id < area; id++) if (layers[id] <= radius && !blocked[id]) {
        open++
        if (!tail) { queue[tail++] = id; seen[id] = 1 }
    }
    for (let i = 0; i < tail; i++) for (let j = start[queue[i]]; j < start[queue[i] + 1]; j++) {
        const id = list[j]
        if (!seen[id] && layers[id] <= radius && !blocked[id]) { seen[id] = 1; queue[tail++] = id }
    }
    return tail === open && objects.every(id => {
        for (let j = start[id]; j < start[id + 1]; j++) if (seen[list[j]]) return true
        return false
    })
}

// Scratch arrays for circleRepairField on a grid of the given area.
function circleRepairScratch(area) {
    return {unsafe: new Uint8Array(area), best: new Float64Array(area), buckets: []}
}

// Updates a BFS field (distance from origin, -1 if unreached) in place after each
// cell in changed became solid (enter false) or an endpoint that is reached but
// not passed through (expand false). Removing options only lengthens paths, and
// BFS distances are unique, so the result equals a full BFS of the new state. Cells that keep a parent one step closer keep
// their distance; the others are re-solved by a unit-weight Dijkstra seeded
// from their kept neighbours. enter/expand are never asked about the origin.
function circleRepairField(distance, origin, adjacentStart, adjacent, enter, expand, changed, scratch) {
    const {unsafe, best, buckets} = scratch
    const expands = id => id === origin || expand(id)
    let low = Infinity, high = -1
    const push = (d, id) => {
        (buckets[d] || (buckets[d] = [])).push(id)
        low = Math.min(low, d); high = Math.max(high, d)
    }
    const children = (c, d) => {
        for (let k = adjacentStart[c]; k < adjacentStart[c + 1]; k++) if (distance[adjacent[k]] === d + 1) push(d + 1, adjacent[k])
    }
    for (const c of changed) if (c !== origin && distance[c] >= 0) push(distance[c], c)
    // Level order: every parent is decided before its children.
    const lost = []
    for (let d = low; d <= high; d++) {
        const list = buckets[d]
        if (!list) continue
        buckets[d] = undefined
        for (const v of list) {
            if (unsafe[v] || distance[v] !== d) continue
            let safe = enter(v)
            if (safe) {
                safe = false
                for (let k = adjacentStart[v]; k < adjacentStart[v + 1] && !safe; k++) {
                    const u = adjacent[k]
                    safe = distance[u] === d - 1 && !unsafe[u] && expands(u)
                }
            }
            if (!safe) { unsafe[v] = 1; lost.push(v) }
            // Children lose v as a parent when v is lost or no longer expands.
            if (!safe || !expands(v)) children(v, d)
        }
    }
    for (const v of lost) distance[v] = -1
    low = Infinity; high = -1
    for (const v of lost) {
        best[v] = Infinity
        if (!enter(v)) continue
        for (let k = adjacentStart[v]; k < adjacentStart[v + 1]; k++) {
            const u = adjacent[k]
            if (distance[u] >= 0 && expands(u)) best[v] = Math.min(best[v], distance[u] + 1)
        }
        if (best[v] !== Infinity) push(best[v], v)
    }
    for (let d = low; d <= high; d++) {
        const list = buckets[d]
        if (!list) continue
        buckets[d] = undefined
        for (const v of list) {
            if (distance[v] >= 0 || best[v] !== d) continue
            distance[v] = d
            if (!expands(v)) continue
            for (let k = adjacentStart[v]; k < adjacentStart[v + 1]; k++) {
                const n = adjacent[k]
                if (unsafe[n] && distance[n] < 0 && best[n] > d + 1 && enter(n)) { best[n] = d + 1; push(d + 1, n) }
            }
        }
    }
    for (const v of lost) unsafe[v] = 0
}

// Starting towns on the town ring (layer R-2); no mines (every mine is neutral,
// placed by placeCircleExpansions). Towns are not evenly spaced. For a target
// spacing S starting at CIRCLE_START_SPACING, up to min(CIRCLE_START_ATTEMPTS, N)
// seeded walks are tried; walk a is the a-th shuffle of the ring indices drawn
// from one seeded shuffler. A walk greedily keeps a ring cell at hex distance
// >= S and Chebyshev >= 3 from every town already kept, and succeeds once
// `humans` towns are kept. If every walk fails, S drops by one; Chebyshev >= 3
// is never relaxed. A kept set also needs every town's nearest other town (hex
// distance) within CIRCLE_TEAM_ARC degrees of it around the centre, so neighbours
// fit in one third of the map. ring.spacing is the S achieved. Slots follow ring order.
// Each town's 3x3 neighbourhood is reserved.
function placeCircleStarts(plan, colorOf = typeof coopPlayerColor === 'function' ? coopPlayerColor : null) {
    if (typeof colorOf !== 'function') throw new TypeError('Circle starts require coopPlayerColor')
    const {side, humans, radius} = plan
    const assets = circleStartScaling(humans, plan.size).startingAssets
    const ring = circleRingOrder(plan, plan.regions.townRing), N = ring.length
    const shuffle = circleShuffler(plan.seed ^ 0x9e3779b9), walks = []
    const walkOf = a => walks[a] || (walks[a] = shuffle([...Array(N).keys()]))
    // Ring indices run around the ring, so arc degrees = index gap x 360 / N.
    const arc = (a, b) => Math.min(Math.abs(a - b), N - Math.abs(a - b)) * 360 / N
    const teamed = kept => kept.every(k => {
        const others = kept.filter(j => j !== k)
        if (!others.length) return true
        const d = Math.min(...others.map(j => circleHexDistance(ring[k], ring[j])))
        return others.some(j => circleHexDistance(ring[k], ring[j]) === d && arc(k, j) <= CIRCLE_TEAM_ARC)
    })
    let indices = null, spacing = null
    for (let S = CIRCLE_START_SPACING; S >= 0 && !indices; S--) {
        for (let attempt = 0; attempt < Math.min(CIRCLE_START_ATTEMPTS, N) && !indices; attempt++) {
            const kept = []
            for (const k of walkOf(attempt)) {
                if (kept.length === humans) break
                if (kept.every(j => circleHexDistance(ring[k], ring[j]) >= S && circleChebyshev(ring[k], ring[j]) >= 3)
                    && (!kept.length || kept.some(j => circleHexDistance(ring[k], ring[j]) <= CIRCLE_TEAM_HEX))) kept.push(k)
            }
            if (kept.length === humans && teamed(kept)) { indices = kept.sort((a, b) => a - b); spacing = S }
        }
    }
    if (!indices) throw new Error(`Circle has no town ring sites: size=${plan.size} humans=${humans}`)
    const towns = indices.map(k => ring[k]), start = indices[0]
    const idOf = c => c.y * side + c.x, cell = id => ({x: id % side, y: Math.floor(id / side)})
    const reserved = new Set()
    for (const t of towns) for (const o of CIRCLE_OFFSETS3) reserved.add(idOf({x: t.x + o.x, y: t.y + o.y}))
    return {
        version: 1, size: plan.size, humans, seed: plan.seed, side, mapSize: plan.mapSize, radius,
        stages: ['towns', 'reserve-neighbourhoods'],
        ring: {layer: plan.regions.townRing, cells: N, start, indices, spacing},
        players: [{slot: 0, rgb: {...CIRCLE_NEUTRAL_RGB}, towns: [], units: [], gold: 0},
            ...towns.map((t, i) => ({slot: i + 1, rgb: colorOf(i + 1), gold: assets.gold, units: [], towns: [{x: t.x, y: t.y}]}))],
        reserved: [...reserved].sort((a, b) => a - b).map(cell),
        goldmines: [],
        assignments: []
    }
}

const CIRCLE_ACCESS_DISPARITY = 4
const CIRCLE_NEUTRAL_TARGET = 2
const CIRCLE_MINE_CLEARANCE = 4
// Every mine at hex distance >= CIRCLE_MINE_FAR (more than 11) from every human town.
const CIRCLE_MINE_FAR = 12
const CIRCLE_MINE_BAND = Object.freeze({min: 12, max: 16})
const CIRCLE_MINE_BAND_STEP = 4
// Hex distance from the owner's town a mine prefers, any spot in the range alike.
const CIRCLE_MINE_NEAR = Object.freeze({min: 8, max: 13})
const CIRCLE_NEUTRAL_SPACING = 5
const CIRCLE_EXPANSION_PASSES = 6
// Neutral towns: counts.neutralTowns in all, ceil(half) of them 'near' ('gap', next to the owner's town) and the
// rest 'distant' (in the band between the middle and the common ring). Placement order of the kinds within a human.
const CIRCLE_NEAR_KIND = 'gap'
const CIRCLE_DISTANT_KIND = 'distant'
const CIRCLE_KIND_ORDER = Object.freeze([CIRCLE_NEAR_KIND, CIRCLE_DISTANT_KIND])
// Tiny maps have near towns only.
const circleDistantTowns = (neutralTowns, size) => size === 'tiny' ? 0 : Math.floor(neutralTowns / 2)
const CIRCLE_GAP_HEX = Object.freeze({min: 5, max: 9})

// Angle in degrees of a cell seen from the map centre; pixel positions as in circleRingOrder.
function circleAngle(plan, c) {
    const cx = 1.5 * plan.radius, cy = Math.sqrt(3) * (plan.radius + 0.5 * (plan.radius & 1))
    return Math.atan2(Math.sqrt(3) * (c.y + 0.5 * (c.x & 1)) - cy, 1.5 * c.x - cx) * 180 / Math.PI
}
// Signed turn from angle a to angle b in degrees, in [-180, 180).
const circleTurn = (a, b) => ((b - a + 180) % 360 + 360) % 360 - 180

// Neutral-town angle rule: angle is within CIRCLE_PORTAL_ARC of the owner's town angle, or inside the
// shorter arc between two human towns.
function circleTownAngleOk(angle, townAngles, owner) {
    if (Math.abs(circleTurn(townAngles[owner], angle)) <= CIRCLE_PORTAL_ARC) return true
    return townAngles.some((a, i) => townAngles.some((b, j) => {
        if (j <= i) return false
        const arc = circleTurn(a, b), at = circleTurn(a, angle)
        return arc >= 0 ? at >= 0 && at <= arc : at <= 0 && at >= arc
    }))
}

// Neutral towns and every gold mine after placeCircleStarts. The neutral towns are dealt
// at random: ceil(n/2) near ('gap') and floor(n/2) 'distant' ones, shuffled and handed out round robin from
// a random human, so every human gets floor or ceil(n/humans) towns and not every human has a near one. Placed in slot
// order, kinds in CIRCLE_KIND_ORDER:
// 'gap' has its whole 3x3 between the common ring and the town ring (ringOuter < layer < townRing) and hex distance
// CIRCLE_GAP_HEX from its owner's town; 'distant' has its whole 3x3 in the band
// [townInner, townOuter]. Both pass circleTownAngleOk (near the owner or between two humans, seen from the map
// centre). Distant towns prefer sites not nearer to another human's town and otherwise take the site
// nearest to its owner (relaxed). Within every tier, sites whose 3x3 is clear of
// the wall layers are tried first (mines too, within their spread tier). Every 3x3 is inside the radius, clear of
// reservations and other neutral 3x3s, at hex distance >= CIRCLE_NEUTRAL_SPACING
// from every other neutral town; gap towns are not strictly closer to
// another human's town than to their owner's. Candidates are shuffled; the neutral
// towns are deliberately uneven, so no nearest-path spread is required of them. Mines are all neutral (owner 0), outside the elite
// core (layer > E), off reservations and at hex distance >= CIRCLE_MINE_CLEARANCE
// from every human town. Mines are dealt: mine k belongs to human k % humans and
// sits on a site no nearer to another human's town and at hex distance >= CIRCLE_MINE_FAR
// from every human town, preferring hex distance CIRCLE_MINE_BAND from its owner's town
// plus CIRCLE_MINE_BAND_STEP per earlier round, else the nearest such site. Without one
// (crowded maps) the mine goes on the wall layer between the core and the middle ring
// (core + 1); failing that, the site with the lowest nearest-mine path spread. The final nearest-mine
// path spread stays within CIRCLE_ACCESS_DISPARITY. Paths treat layer > R and other humans' towns as solid; neutral towns
// and mines are endpoints. Passable connectivity is re-checked after every placement.
function placeCircleExpansions(plan, starts) {
    const {side, humans, radius, center, counts} = plan, elite = plan.regions.elite
    const shuffle = circleShuffler(plan.seed ^ 0x85ebca6b)
    const cell = id => ({x: id % side, y: Math.floor(id / side)}), idOf = c => c.y * side + c.x
    const layers = new Int32Array(side * side)
    for (let id = 0; id < side * side; id++) layers[id] = circleGeometry.coopHexLayer(id % side, Math.floor(id / side), center)
    const layerOf = id => layers[id]
    const towns = starts.players.slice(1).map(p => p.towns[0]), townIds = towns.map(idOf)
    const neutral = [], mineIds = new Set()
    const reserved = new Set(starts.reserved.map(idOf)), townMask = new Uint8Array(side * side)
    for (const id of townIds) townMask[id] = 1
    // Neighbour ids inside the radius as flat offset/list arrays; the BFS runs
    // once per human per check, so it stays allocation-free.
    const adjacentStart = new Int32Array(side * side + 1), adjacentList = []
    for (let id = 0; id < side * side; id++) {
        adjacentStart[id] = adjacentList.length
        if (layers[id] <= radius) for (const n of circleNeighbours(cell(id), side)) if (layers[idOf(n)] <= radius) adjacentList.push(idOf(n))
    }
    adjacentStart[side * side] = adjacentList.length
    const adjacent = Int32Array.from(adjacentList), queue = new Int32Array(side * side)
    const distances = (i, endpoints) => {
        const distance = new Int32Array(side * side).fill(-1)
        let tail = 1
        queue[0] = townIds[i]; distance[townIds[i]] = 0
        for (let k = 0; k < tail; k++) {
            const cid = queue[k]
            if (k > 0 && endpoints[cid]) continue
            for (let j = adjacentStart[cid]; j < adjacentStart[cid + 1]; j++) {
                const id = adjacent[j]
                if (distance[id] >= 0 || townMask[id]) continue
                distance[id] = distance[cid] + 1; queue[tail++] = id
            }
        }
        return distance
    }
    const fields = () => {
        const endpoints = new Uint8Array(side * side)
        for (const id of [...mineIds, ...neutral]) endpoints[id] = 1
        return towns.map((_, i) => distances(i, endpoints))
    }
    const connected = () => {
        const objects = [...townIds, ...neutral, ...mineIds]
        return circlePassableConnected(plan, new Set(objects), objects)
    }
    const spread = values => Math.max(...values) - Math.min(...values)
    const nearestNeutral = d => d.map(di => Math.min(...neutral.map(id => di[id] < 0 ? Infinity : di[id])))
    const box = id => CIRCLE_OFFSETS3.map(o => ({x: id % side + o.x, y: Math.floor(id / side) + o.y}))
    // Candidate sites per kind: whole 3x3 in bounds, inside the radius and off reservations.
    const {ringOuter, townRing, townInner, townOuter, core} = plan.regions, sites = {gap: [], distant: [], gapWide: [], distantWide: []}
    for (let id = 0; id < side * side; id++) {
        if (layerOf(id) > radius) continue
        const cells = box(id)
        if (!cells.every(c => c.x >= 0 && c.y >= 0 && c.x < side && c.y < side && layerOf(idOf(c)) <= radius
            && !reserved.has(idOf(c)))) continue
        const boxLayers = cells.map(c => layerOf(idOf(c)))
        // Near towns centre two or three layers inside the blob wall's layer; distant towns one to three layers
        // outside the first heavy/mage layer (outside the core on big cores), between the core portals and the middle ring.
        const centre = layerOf(id), wall = circleWallLayers(plan.regions)[0], outerCore = 2 + CIRCLE_CORE_OUTER_SHIFT
        if (centre >= wall - 3 && centre <= wall - 2) sites.gap.push(id)
        const distantFrom = Math.max(outerCore, core) + 1
        if (centre >= distantFrom && centre <= distantFrom + 2 && boxLayers.every(l => l < plan.regions.middleInner)) sites.distant.push(id)
        // Crowded maps (many humans) overflow into the wider bands: between the common ring and the town ring, and
        // between the middle and the common ring.
        if (boxLayers.every(l => l > ringOuter - CIRCLE_RING_TOWARD && l < townRing)) sites.gapWide.push(id)
        if (boxLayers.every(l => l >= townInner && l <= townOuter)) sites.distantWide.push(id)
    }
    // Sites clear of the wall layers (circleWallLayers) come first within each
    // candidate list (stable), so the walls keep their planned entrances.
    const wallLayers = circleWallLayers(plan.regions)
    const onWall = id => wallLayers.includes(layerOf(id)) ? 1 : 0
    const boxOnWall = id => box(id).some(c => onWall(idOf(c))) ? 1 : 0
    const offWallFirst = (list, touches) => list.map((id, i) => [id, i, touches(id)])
        .sort((a, b) => a[2] - b[2] || a[1] - b[1]).map(e => e[0])
    const neutralAssignments = []
    // One deal of the neutral-town kinds: [{slot index, kind}] in slot order, kinds in CIRCLE_KIND_ORDER.
    const dealNeutral = () => {
        const n = counts.neutralTowns, near = n - circleDistantTowns(n, plan.size)
        const kinds = shuffle([...Array(n)].map((_, k) => k < near ? CIRCLE_NEAR_KIND : CIRCLE_DISTANT_KIND))
        const order = shuffle([...Array(humans).keys()])
        return kinds.map((kind, k) => ({i: order[k % humans], kind}))
            .sort((a, b) => a.i - b.i || CIRCLE_KIND_ORDER.indexOf(a.kind) - CIRCLE_KIND_ORDER.indexOf(b.kind))
    }
    const within = (d, range) => d >= range.min && d <= range.max
    const byHex = (list, hexOf) => list.map(id => [id, hexOf(id)]).sort((p, q) => p[1] - q[1]).map(p => p[0])
    // Hex distance from each human town to every cell, shared by all passes.
    const townHex = towns.map(t => Array.from({length: side * side}, (_, id) => circleHexDistance(cell(id), t)))
    const townAngles = towns.map(t => circleAngle(plan, t))
    // One pass over humans in slot order; false when a kind has no connected
    // site or the final nearest-neutral spread is too wide.
    const placeNeutral = () => {
        neutral.length = 0; neutralAssignments.length = 0
        const taken = new Set()
        for (const {i, kind} of dealNeutral()) {
            const hexOf = id => townHex[i][id], owned = id => townHex.every(hex => hex[id] >= hexOf(id))
            const isOpen = id => !box(id).some(c => taken.has(idOf(c)))
                && !neutral.some(n => circleHexDistance(cell(id), cell(n)) < CIRCLE_NEUTRAL_SPACING)
            const open = sites[kind].filter(isOpen)
            const valid = open.filter(id => circleTownAngleOk(circleAngle(plan, cell(id)), townAngles, i))
            // [candidates, relaxed] tiers, tried in order.
            // Near towns sit on the blob wall, which is further than CIRCLE_GAP_HEX from the towns of big maps: owned
            // sites in that range first, then owned sites nearest first, then (relaxed) the rest nearest first.
            const tiers = kind === CIRCLE_NEAR_KIND ? [[shuffle(valid.filter(id => owned(id) && within(hexOf(id), CIRCLE_GAP_HEX))), false],
                [byHex(shuffle(valid.filter(owned)), hexOf), false], [byHex(shuffle(valid.filter(id => !owned(id))), hexOf), true]]
                : [[shuffle(valid.filter(owned)), false], [byHex(shuffle(valid.filter(id => !owned(id))), hexOf), true]]
            // Both kinds sit on short inner rings: when none fits the angle rule, the nearest open site.
            tiers.push([byHex(shuffle(open.filter(id => !valid.includes(id))), hexOf), true])
            const wide = sites[kind === CIRCLE_NEAR_KIND ? 'gapWide' : 'distantWide'].filter(isOpen)
            tiers.push([byHex(shuffle(wide.filter(id => owned(id) && circleTownAngleOk(circleAngle(plan, cell(id)), townAngles, i))), hexOf), true],
                [byHex(shuffle(wide), hexOf), true])
            let placed = false
            const boxOnMiddle = id => box(id).some(c => layerOf(idOf(c)) >= plan.regions.middleInner && layerOf(idOf(c)) <= elite) ? 1 : 0
            search: for (const [candidates, relaxed] of tiers) for (const id of offWallFirst(candidates, kind === CIRCLE_NEAR_KIND ? boxOnMiddle : boxOnWall)) {
                neutral.push(id)
                if (connected()) {
                    box(id).forEach(c => taken.add(idOf(c)))
                    neutralAssignments.push({slot: i + 1, kind, ...cell(id), hexDistance: hexOf(id), relaxed})
                    placed = true
                    break search
                }
                neutral.pop()
            }
            if (!placed) return false
        }
        return true
    }
    if (![...Array(CIRCLE_EXPANSION_PASSES)].some(placeNeutral))
        throw new Error(`Circle has no fair neutral town layout: size=${plan.size} humans=${humans} seed=${plan.seed}`)
    for (const id of neutral) for (const c of box(id)) reserved.add(idOf(c))
    const mineSites = []
    for (let id = 0; id < side * side; id++) {
        // Between the core and the blob wall, off the middle ring and its overflow layer.
        const l = layerOf(id), wall = circleWallLayers(plan.regions)[0]
        if (l <= core || l >= wall || (l >= plan.regions.middleInner && l <= plan.regions.middleOuter) || reserved.has(id) || townMask[id]) continue
        mineSites.push(id)
    }
    // Fallback mine sites: the wall layer between the core and the middle ring (core + 1).
    const innerMineSites = []
    for (let id = 0; id < side * side; id++) if (layerOf(id) === core + 1 && !reserved.has(id) && !townMask[id]) innerMineSites.push(id)
    const nearestMine = d => d.map(di => Math.min(...[...mineIds].map(id => di[id] < 0 ? Infinity : di[id])))
    // fields() after one more mine: the previous step's fields updated in place for that mine (circleRepairField).
    const repairScratch = circleRepairScratch(side * side), mineEndpoints = new Uint8Array(side * side)
    const fieldsAfter = (previous, mine) => {
        mineEndpoints.fill(0)
        for (const id of [...mineIds, ...neutral]) mineEndpoints[id] = 1
        previous.forEach((d, i) => circleRepairField(d, townIds[i], adjacentStart, adjacent,
            id => !townMask[id], id => !mineEndpoints[id], [mine], repairScratch))
        return previous
    }
    // One greedy pass over the mine sites, lowest resulting nearest-mine spread
    // first; false when sites run out or the final spread is too wide.
    const placeMines = () => {
        mineIds.clear()
        let previous = null, lastMine = -1
        for (let k = 0; k < counts.goldmines; k++) {
            const d = previous ? fieldsAfter(previous, lastMine) : fields()
            const current = mineIds.size ? nearestMine(d) : towns.map(() => Infinity), tiers = new Map()
            previous = d
            for (const id of mineSites) {
                if (mineIds.has(id)) continue
                // Spread of the nearest-mine distances with this site added; unreachable for a human skips it.
                let lo = Infinity, hi = -Infinity
                for (let i = 0; i < d.length && hi !== Infinity; i++) {
                    const next = d[i][id] < 0 ? Infinity : Math.min(current[i], d[i][id])
                    lo = Math.min(lo, next); hi = Math.max(hi, next)
                }
                if (hi === Infinity) continue
                const tier = Math.max(CIRCLE_NEUTRAL_TARGET, hi - lo)
                if (!tiers.has(tier)) tiers.set(tier, [])
                tiers.get(tier).push(id)
            }
            let placed = false
            // Dealt: mine k belongs to human k % humans, on a site no nearer to another human's town, at hex
            // distance CIRCLE_MINE_BAND from the owner's town, the band moving CIRCLE_MINE_BAND_STEP out per round.
            // Owned sites (no nearer to another human's town) between the core and the middle ring, off the
            // core's first layer (its portals' approach cells) first.
            const owner = k % humans, edgeOf = id => layerOf(id) === core + 1 ? 1 : 0
            // Any site at hex distance CIRCLE_MINE_NEAR from the owner's town, in random order (off the core's and the
            // middle ring's approach layers first); then the rest, nearest to that band first.
            const ownAll = mineSites.filter(id => !mineIds.has(id) && townHex.every(hex => hex[id] >= townHex[owner][id]))
            const off = id => Math.max(0, CIRCLE_MINE_NEAR.min - townHex[owner][id], townHex[owner][id] - CIRCLE_MINE_NEAR.max)
            const own = shuffle(ownAll).map((id, i) => [id, i])
                .sort((a, b) => off(a[0]) - off(b[0]) || edgeOf(a[0]) - edgeOf(b[0]) || a[1] - b[1]).map(e => e[0])
            for (const id of own) {
                mineIds.add(id)
                if (connected()) { placed = true; lastMine = id; break }
                mineIds.delete(id)
            }
            // Fallback when the band has no connected site: the lowest nearest-mine spread tier.
            if (!placed) search: for (const tier of [...tiers.keys()].sort((a, b) => a - b)) {
                for (const id of offWallFirst(shuffle(tiers.get(tier)), onWall)) {
                    mineIds.add(id)
                    if (connected()) { placed = true; lastMine = id; break search }
                    mineIds.delete(id)
                }
            }
            if (!placed) return false
        }
        const d = fields(), nearest = nearestMine(d)
        return nearest.every(Number.isFinite) && spread(nearest) <= CIRCLE_ACCESS_DISPARITY
    }
    if (![...Array(CIRCLE_EXPANSION_PASSES)].some(placeMines))
        throw new Error(`Circle has no fair mine layout: size=${plan.size} humans=${humans} seed=${plan.seed}`)
    const mines = [...mineIds], nearestMines = nearestMine(fields())
    const nearest = neutral.length ? nearestNeutral(fields()) : []
    return {
        version: 1, size: plan.size, humans, seed: plan.seed, side, mapSize: plan.mapSize, radius,
        stages: [...starts.stages, 'neutral-towns', 'reserve-neutral-neighbourhoods', 'neutral-mines'],
        ring: {...starts.ring, indices: starts.ring.indices.slice()},
        players: [{...starts.players[0], towns: neutral.map(cell)},
            ...starts.players.slice(1).map(p => ({...p, towns: p.towns.map(t => ({...t}))}))],
        reserved: [...reserved].sort((a, b) => a - b).map(cell),
        goldmines: mines.map(id => ({...cell(id), owner: 0, income: 20})),
        assignments: starts.assignments.map(a => ({...a, mine: {...a.mine}})),
        expansions: {neutralTowns: neutral.map(cell), neutralAssignments: neutralAssignments.map(a => ({...a})), mines: mines.map(cell),
            nearestNeutralDistance: nearest, neutralSpread: nearest.length ? spread(nearest) : 0,
            nearestMineDistance: nearestMines, mineSpread: spread(nearestMines)}
    }
}

// Common ring categories in the per-human deal order; COOP_CIRCLE_ELITE_CATEGORIES
// fill the elite core.
const COOP_CIRCLE_RING_CATEGORIES = Object.freeze(['melee', 'ranged'])
// Per-human ring portal groups: two melee+ranged pairs. Members of a group are at
// hex distance 1-2 from each other; portals of different groups are at hex distance >= CIRCLE_GROUP_GAP.
const COOP_CIRCLE_RING_GROUPS = Object.freeze([...Array(2)].map(() =>
    Object.freeze({kind: 'pair', categories: Object.freeze(['melee', 'ranged'])})))
const CIRCLE_GROUP_SPAN = 2
const CIRCLE_GROUP_GAP = 3
// Ring and middle portals sit near their owner: within CIRCLE_PORTAL_ARC degrees (at most
// 180 / humans) of the angle of the owning human's town, seen from the map centre. A region
// that does not fit is retried with the arc widened by CIRCLE_PORTAL_ARC_STEP up to 180.
const CIRCLE_PORTAL_ARC = 45
const CIRCLE_PORTAL_ARC_STEP = 15
const CIRCLE_MIDDLE_NEAR_ARC = 90

// Portals after placeCircleExpansions, in three regions with a wall layer between
// each pair: core categories (chaos, siege, heavy, mage) packed in the core (layer <= core,
// centre cells first, touching each other allowed); middle categories (cavalry,
// brute, ember) in the middle ring [middleInner, E], touching no other portal;
// common categories in the ring [ringInner, ringOuter], which keeps them at hex
// distance >= D from every human town. Lattice cells are preferred. Ring portals form
// COOP_CIRCLE_RING_GROUPS per human: every member within CIRCLE_GROUP_SPAN of
// the others, at least CIRCLE_GROUP_GAP from other groups, and a group that
// cannot be completed is retried from another first member.
// Every portal keeps two distinct free approach cells (bipartite matching) that
// are not portals, towns, mines or reservations, and the passable region stays
// connected after every placement. Ring groups and each human's share of the middle
// categories are dealt to that human and placed near it (circlePortalArcs); a middle
// remainder would go near any human. Core portals stay packed in the centre.
function circlePortalArcs(humans) {
    const first = Math.min(CIRCLE_PORTAL_ARC, 180 / Math.max(1, humans)), arcs = []
    for (let a = first; a < 180; a += CIRCLE_PORTAL_ARC_STEP) arcs.push(a)
    return [...arcs, 180]
}
function placeCirclePortals(plan, layout) {
    const {side, humans, radius} = plan, {core, middleInner, elite, ringInner, ringOuter} = plan.regions
    const targets = circleScaling(humans, plan.size).counts.portalCategories
    const shuffle = circleShuffler(plan.seed ^ 0xc2b2ae35)
    const cell = id => ({x: id % side, y: Math.floor(id / side)}), idOf = c => c.y * side + c.x
    const layers = circleLayerTable(plan), layerOf = id => layers[id]
    const townIds = layout.players.flatMap(p => p.towns.map(idOf)), mineIds = layout.goldmines.map(idOf)
    const occupied = new Set([...townIds, ...mineIds]), reserved = new Set(layout.reserved.map(idOf))
    const around = id => circleNeighbours(cell(id), side).map(idOf).filter(n => layerOf(n) <= radius)
    // groupOf[i]: index into portalGroups for ring portals, -1 for middle portals, -2 for core portals.
    const portals = [], categories = [], groupOf = [], portalGroups = [], portalSet = new Set()
    const hex = (a, b) => circleHexDistance(cell(a), cell(b))
    const free = n => !occupied.has(n) && !reserved.has(n) && !portalSet.has(n)
    const wallLayers = circleWallLayers(plan.regions), onWall = n => wallLayers.includes(layerOf(n)) ? 1 : 0
    // Angle from the map centre, as placeCircleTerrain measures it; owner -1 means any human.
    const cx = 1.5 * radius, cy = Math.sqrt(3) * (radius + 0.5 * (radius & 1))
    const angleOf = id => { const x = id % side, y = Math.floor(id / side)
        return Math.atan2(Math.sqrt(3) * (y + 0.5 * (x & 1)) - cy, 1.5 * x - cx) * 180 / Math.PI }
    const turn = a => { a %= 360; return a > 180 ? a - 360 : a < -180 ? a + 360 : a }
    const homeAngles = layout.players.slice(1).map(p => angleOf(idOf(p.towns[0])))
    const arcOf = (id, h) => h >= 0 ? Math.abs(turn(angleOf(id) - homeAngles[h]))
        : Math.min(...homeAngles.map(a => Math.abs(turn(angleOf(id) - a))))
    const near = (list, h, arc) => list.filter(id => arcOf(id, h) <= arc)
    const arcs = circlePortalArcs(humans), usedArcs = {}
    // Two distinct approach cells per portal, or null.
    const approaches = () => {
        // Cells on a wall layer come last, so the walls keep their planned entrances.
        const options = portals.map(id => around(id).filter(free).sort((a, b) => onWall(a) - onWall(b))), owner = new Map()
        const augment = (slot, seen) => {
            for (const n of options[slot >> 1]) {
                if (seen.has(n)) continue
                seen.add(n)
                if (!owner.has(n) || augment(owner.get(n), seen)) { owner.set(n, slot); return true }
            }
            return false
        }
        for (let slot = 0; slot < 2 * portals.length; slot++) if (!augment(slot, new Set())) return null
        const result = portals.map(() => [])
        for (const [n, slot] of owner) result[slot >> 1].push(n)
        return result.map(list => list.sort((a, b) => a - b))
    }
    const connected = () => {
        const objects = [...occupied, ...portals]
        return circlePassableConnected(plan, new Set(objects), objects)
    }
    // Each human's share of a region's categories, repeated once per human; the
    // per-map remainder (the extra heavy portals) comes last.
    const deal = list => [...Array.from({length: humans}, () => list.flatMap(c => Array(Math.floor(targets[c] / humans)).fill(c))).flat(),
        ...list.flatMap(c => Array(targets[c] % humans).fill(c))]
    const groups = [
        {region: 'core', inside: layer => layer <= core,
            sequence: deal(COOP_CIRCLE_CORE_CATEGORIES.filter(c => !COOP_CIRCLE_CORE_OUTER_CATEGORIES.includes(c))), group: -2},
        {region: 'core', inside: layer => layer >= 2 + CIRCLE_CORE_OUTER_SHIFT && layer <= plan.regions.coreOuter,
            sequence: deal(COOP_CIRCLE_CORE_OUTER_CATEGORIES), group: -2},
        // The near neutral towns may take middle-ring cells, so the layer outside the middle ring is the overflow.
        {region: 'middle', inside: layer => layer >= middleInner && layer <= plan.regions.middleOuter, sequence: deal(COOP_CIRCLE_MIDDLE_CATEGORIES), group: -1},
        {region: 'ring', inside: layer => layer >= ringInner && layer <= ringOuter, sequence: deal(COOP_CIRCLE_RING_CATEGORIES)}
    ]
    // Core portals may touch each other (packed in the centre); middle portals touch no
    // portal; ring portals keep CIRCLE_GROUP_GAP from other ring groups (members of
    // their own group are filtered by the caller).
    // Core and middle portals are never taken back, so a cell without two approach cells for every portal
    // stays without them: noApproach skips it. The approach check runs first, it is cheaper than connected().
    const noApproach = new Set()
    const tryPlace = (id, category, group = -1) => {
        if (portalSet.has(id) || (group < 0 && noApproach.has(id))) return false
        if (portals.some((p, i) => {
            const d = hex(p, id)
            if (group === -2 && groupOf[i] === -2) return false
            return group >= 0 && groupOf[i] >= 0 ? groupOf[i] !== group && d < CIRCLE_GROUP_GAP : d < 2
        })) return false
        portals.push(id); portalSet.add(id)
        const fits = approaches()
        if (fits && connected()) { categories.push(category); groupOf.push(group); return true }
        if (!fits && group < 0) noApproach.add(id)
        portals.pop(); portalSet.delete(id)
        return false
    }
    const unplace = () => { portalSet.delete(portals.pop()); categories.pop(); groupOf.pop() }
    // Distance from a cell to the nearest placed ring portal (Infinity if none).
    const ringGap = id => portals.reduce((m, p, i) => groupOf[i] >= 0 ? Math.min(m, hex(p, id)) : m, Infinity)
    // Places one ring group: the first member from firsts, every later member
    // within CIRCLE_GROUP_SPAN of all placed members; backtracks on dead ends.
    // Packed placement tries the closest member cells first.
    const placeGroup = (group, slot, firsts, candidates, packed) => {
        const index = portalGroups.length, members = []
        const extend = k => {
            if (k === group.categories.length) return true
            let pool = k ? candidates.filter(id => members.every(m => hex(portals[m], id) <= CIRCLE_GROUP_SPAN)) : firsts
            if (k && packed) {
                const spread = id => members.reduce((sum, m) => sum + hex(portals[m], id), 0)
                pool = pool.sort((a, b) => spread(a) - spread(b))
            }
            for (const id of pool) {
                if (!tryPlace(id, group.categories[k], index)) continue
                members.push(portals.length - 1)
                if (extend(k + 1)) return true
                members.pop(); unplace()
            }
            return false
        }
        if (!extend(0)) throw new Error(`Circle has no ring portal site: size=${plan.size} humans=${humans} seed=${plan.seed} category=${group.categories.join('+')} slot=${slot}`)
        portalGroups.push({slot, kind: group.kind, members})
    }
    // Every pair starts from the shuffled candidates; packed placement instead starts
    // each pair next to the placed ring portals (closest gap first, then cells on
    // the band edges). The pair count is per human, the positions are not.
    const placeRing = (all, packed, arc) => {
        layout.players.slice(1).forEach((p, i) => COOP_CIRCLE_RING_GROUPS.forEach(g => {
            const candidates = near(all, i, arc)
            let firsts = candidates
            if (packed && portalGroups.length) {
                const edge = id => Math.min(layerOf(id) - ringInner, ringOuter - layerOf(id))
                const key = new Map(candidates.map(id => [id, ringGap(id) * side + edge(id)]))
                firsts = candidates.slice().sort((a, b) => key.get(a) - key.get(b))
            }
            placeGroup(g, i + 1, firsts, candidates, packed)
        }))
    }
    for (const group of groups) {
        const lattice = [], rest = []
        for (let id = 0; id < side * side; id++) {
            if (!group.inside(layerOf(id)) || occupied.has(id) || reserved.has(id)) continue
            ;(circleGeometry.coopHexLattice(id % side, Math.floor(id / side)) ? lattice : rest).push(id)
        }
        let candidates = [...shuffle(lattice), ...shuffle(rest)]
        // Core portals fill the centre outwards (stable sort by layer keeps the shuffle within a layer).
        // Middle portals try cells off the ring's outer layer first, so fewer approach cells land on the wall layer.
        if (group.region === 'core') candidates = candidates.map((id, i) => [id, i])
            .sort((a, b) => layerOf(a[0]) - layerOf(b[0]) || a[1] - b[1]).map(e => e[0])
        // Middle portals are never far from every player: within CIRCLE_MIDDLE_NEAR_ARC of some human town's angle
        // or inside the shorter arc between two human towns (the neutral-town angle rule, wider).
        if (group.region === 'middle') candidates = candidates.filter(id => homeAngles.some(a => Math.abs(turn(angleOf(id) - a)) <= CIRCLE_MIDDLE_NEAR_ARC)
            || circleTownAngleOk(angleOf(id), homeAngles, 0))
        if (group.region === 'middle') candidates = candidates.map((id, i) => [id, i])
            .sort((a, b) => (layerOf(a[0]) > elite) - (layerOf(b[0]) > elite) || (layerOf(a[0]) === elite) - (layerOf(b[0]) === elite) || a[1] - b[1]).map(e => e[0])
        if (group.region === 'ring') {
            const dealt = COOP_CIRCLE_RING_GROUPS.flatMap(g => g.categories)
            if (group.sequence.join() !== Array(humans).fill(COOP_CIRCLE_RING_CATEGORIES.flatMap(c => dealt.filter(k => k === c))).flat().join())
                throw new Error(`Circle ring groups do not match the portal categories: size=${plan.size} humans=${humans} seed=${plan.seed}`)
            // Small rings may not fit spread-out groups: retry them packed.
            const clearRing = () => {
                while (groupOf.length && groupOf[groupOf.length - 1] >= 0) unplace()
                portalGroups.length = 0
            }
            const tries = arcs.flatMap(arc => [[candidates, false, arc], [candidates, true, arc]])
            for (let t = 0; t < tries.length; t++) {
                try { placeRing(...tries[t]); usedArcs.ring = tries[t][2]; break } catch (error) {
                    clearRing()
                    if (t === tries.length - 1) throw error
                }
            }
            continue
        }
        // Middle: the k-th per-human block of the deal belongs to human k, the remainder to any human.
        const block = group.region === 'middle'
            ? COOP_CIRCLE_MIDDLE_CATEGORIES.reduce((n, c) => n + Math.floor(targets[c] / humans), 0) : 0
        group.sequence.forEach((category, k) => {
            const owner = block && k < block * humans ? Math.floor(k / block) : -1
            const tiers = group.region === 'middle' ? arcs : [180]
            const arc = tiers.find(a => near(candidates, owner, a).some(id => tryPlace(id, category, group.group)))
            if (arc === undefined)
                throw new Error(`Circle has no ${group.region} portal site: size=${plan.size} humans=${humans} seed=${plan.seed} category=${category}`)
            if (group.region === 'middle') usedArcs.middle = Math.max(usedArcs.middle || 0, arc)
        })
    }
    const categoryCounts = Object.fromEntries(Object.keys(targets).map(c => [c, categories.filter(k => k === c).length]))
    if (Object.keys(targets).some(c => categoryCounts[c] !== targets[c]))
        throw new Error(`Circle portal categories do not match: size=${plan.size} humans=${humans} seed=${plan.seed}`)
    const assigned = approaches()
    return {
        ...layout,
        stages: [...layout.stages, 'portals', 'reserve-portal-approaches'],
        ring: {...layout.ring, indices: layout.ring.indices.slice()},
        players: layout.players.map(p => ({...p, towns: p.towns.map(t => ({...t}))})),
        reserved: [...new Set([...reserved, ...assigned.flat()])].sort((a, b) => a - b).map(cell),
        goldmines: layout.goldmines.map(m => ({...m})),
        assignments: layout.assignments.map(a => ({...a, mine: {...a.mine}})),
        expansions: JSON.parse(JSON.stringify(layout.expansions)),
        portals: portals.map((id, i) => ({...cell(id), category: categories[i]})),
        portalCategories: categoryCounts,
        portalGroups: portalGroups.map(g => ({slot: g.slot, kind: g.kind, members: g.members.slice()})),
        portalArcs: {...usedArcs},
        portalApproaches: portals.map((id, i) => ({portal: cell(id), cells: assigned[i].map(cell)}))
    }
}

const CIRCLE_TERRAIN_KINDS = Object.freeze({mountains: 1, lakes: 2, bushes: 3})
// "Rooms": seeded walls on the free layer between two portal levels (core | middle,
// middle | distant-town band), so each wall traces the circle around a portal disk. Each wall has
// CIRCLE_WALL_BLOB_FACTOR x one blob per CIRCLE_WALL_SPACING cells of its ring (at least
// CIRCLE_WALL_MIN_BLOBS) of mountains or lakes; a blob takes every open cell of its arc
// within CIRCLE_WALL_BAND layers of the wall layer, and a door of CIRCLE_WALL_GAP cells
// between neighbouring blobs stays free of all terrain. CIRCLE_WALL_FILL is unused since
// the blobs fill their arcs.
const CIRCLE_WALL_SPACING = 12
const CIRCLE_WALL_MIN_BLOBS = 3
const CIRCLE_WALL_FILL = 0.6
// Share of the wall cells taken from the mountain/lake targets (hexCounts); the rest comes on
// top, so the blobs elsewhere keep the amount they had at fill 0.4.
const CIRCLE_WALL_BUDGET_SHARE = 2 / 3
const CIRCLE_WALL_BAND = 1
const CIRCLE_WALL_GAP = 1
// Mountains and lakes, walls included, stay within this share of the playable cells above their targets. It only
// binds on tiny maps, where the walls around the core and the middle ring are long for the map's area.
const CIRCLE_BLOCKING_EXCESS = 0.02
// Blobs per wall x1.5 over the spacing rule above.
const CIRCLE_WALL_BLOB_FACTOR = 1.5

// Wall layers: between the core and the middle ring, and right outside the middle ring
// (the first layer of the distant neutral-town band).
function circleWallLayers(regions) {
    return [regions.elite + 3]
}
const CIRCLE_CLUSTER_FAILURES = 32

// Terrain after placeCirclePortals: seeded connected clusters of mountains,
// lakes and bushes with soft targets from hexCounts (4/3/10 % of playable
// cells). Terrain never lands outside the radius, on objects, on reservations
// (town and neutral 3x3s, portal approaches). Every adjacency and BFS treats
// layer > R as solid. A blocking cluster is kept only if the free region stays
// one component touching every object, every human town still reaches every
// neutral town, mine, portal and approach cell (terrain and other human towns
// solid, objectives as endpoints) and the nearest mine/neutral-town spreads
// stay within CIRCLE_ACCESS_DISPARITY (portals are random per player, so their
// spread is reported but not bounded).
function placeCircleTerrain(plan, layout) {
    const {side, humans, radius, center, counts} = plan
    const random = createCircleRandom((plan.seed ^ 0x27d4eb2f) >>> 0)
    const pick = n => Math.floor(random() * n)
    const area = side * side
    const cell = id => ({x: id % side, y: Math.floor(id / side)}), idOf = c => c.y * side + c.x
    const layers = new Int32Array(area)
    for (let id = 0; id < area; id++) layers[id] = circleGeometry.coopHexLayer(id % side, Math.floor(id / side), center)
    const adjacentStart = new Int32Array(area + 1), adjacentList = []
    for (let id = 0; id < area; id++) {
        adjacentStart[id] = adjacentList.length
        if (layers[id] <= radius) for (const n of circleNeighbours(cell(id), side)) if (layers[idOf(n)] <= radius) adjacentList.push(idOf(n))
    }
    adjacentStart[area] = adjacentList.length
    const adjacent = Int32Array.from(adjacentList)
    const townIds = layout.players.slice(1).map(p => idOf(p.towns[0]))
    const neutralIds = layout.players[0].towns.map(idOf), mineIds = layout.goldmines.map(idOf)
    const portalIds = layout.portals.map(idOf), approachIds = layout.portalApproaches.flatMap(a => a.cells.map(idOf))
    const objects = [...townIds, ...neutralIds, ...mineIds, ...portalIds]
    const targets = [...neutralIds, ...mineIds, ...portalIds, ...approachIds]
    const kind = new Uint8Array(area), forbidden = new Uint8Array(area)
    for (let id = 0; id < area; id++) if (layers[id] > radius) forbidden[id] = 1
    for (const id of [...objects, ...approachIds, ...layout.reserved.map(idOf)]) forbidden[id] = 1
    for (const t of layout.players.flatMap(p => p.towns)) for (const o of CIRCLE_OFFSETS3) {
        const x = t.x + o.x, y = t.y + o.y
        if (x >= 0 && y >= 0 && x < side && y < side) forbidden[y * side + x] = 1
    }
    const blocked = new Uint8Array(area), endpoints = new Uint8Array(area), queue = new Int32Array(area)
    const distances = townIds.map(() => new Int32Array(area))
    for (const id of [...neutralIds, ...mineIds, ...portalIds]) endpoints[id] = 1
    const fill = (origin, distance) => {
        distance.fill(-1); distance[origin] = 0; queue[0] = origin
        let tail = 1
        for (let head = 0; head < tail; head++) {
            const c = queue[head]
            if (head > 0 && endpoints[c]) continue
            for (let k = adjacentStart[c]; k < adjacentStart[c + 1]; k++) {
                const n = adjacent[k]
                if (blocked[n] || distance[n] >= 0) continue
                distance[n] = distance[c] + 1; queue[tail++] = n
            }
        }
    }
    const connected = solid => {
        const seen = new Uint8Array(area)
        let total = 0, tail = 0
        for (let id = 0; id < area; id++) {
            if (layers[id] > radius || solid[id]) continue
            total++
            if (!tail) { queue[tail++] = id; seen[id] = 1 }
        }
        for (let head = 0; head < tail; head++) for (let k = adjacentStart[queue[head]]; k < adjacentStart[queue[head] + 1]; k++) {
            const n = adjacent[k]
            if (!seen[n] && !solid[n]) { seen[n] = 1; queue[tail++] = n }
        }
        const touches = id => { for (let k = adjacentStart[id]; k < adjacentStart[id + 1]; k++) if (seen[adjacent[k]]) return true; return false }
        return tail === total && objects.every(touches)
    }
    const nearestSpread = group => {
        if (!group.length) return 0
        let lo = Infinity, hi = -Infinity
        for (const d of distances) {
            let best = Infinity
            for (const id of group) if (d[id] >= 0 && d[id] < best) best = d[id]
            if (best === Infinity) return Infinity
            lo = Math.min(lo, best); hi = Math.max(hi, best)
        }
        return hi - lo
    }
    // Fields and blocked cells of the last accepted state. Blocking cells only
    // lengthens paths, so a later state that only adds blocked cells is updated
    // from them (circleRepairField) instead of a full fill per town.
    const committed = townIds.map(() => new Int32Array(area)), committedBlocked = new Uint8Array(area)
    let hasCommitted = false
    const repairScratch = circleRepairScratch(area)
    const repair = (origin, distance, added) => circleRepairField(distance, origin, adjacentStart, adjacent,
        id => !blocked[id], id => !blocked[id] && !endpoints[id], added, repairScratch)
    const spreads = {}
    const accepts = () => {
        const solid = new Uint8Array(area)
        for (let id = 0; id < area; id++) solid[id] = blocked[id] = kind[id] === 1 || kind[id] === 2 ? 1 : 0
        for (const id of objects) solid[id] = 1
        if (!connected(solid)) return false
        for (const id of townIds) blocked[id] = 1
        let added = null
        if (hasCommitted) {
            added = []
            for (let id = 0; id < area && added; id++) if (blocked[id] !== committedBlocked[id]) {
                if (blocked[id]) added.push(id)
                else added = null
            }
        }
        const field = (t, i) => {
            if (!added) fill(t, distances[i])
            else { distances[i].set(committed[i]); repair(t, distances[i], added) }
        }
        if (!townIds.every((t, i) => { field(t, i); return targets.every(id => distances[i][id] >= 0) })) return false
        Object.assign(spreads, {mines: nearestSpread(mineIds), neutralTowns: nearestSpread(neutralIds), portals: nearestSpread(portalIds)})
        if (spreads.mines > CIRCLE_ACCESS_DISPARITY) return false
        distances.forEach((d, i) => committed[i].set(d))
        committedBlocked.set(blocked); hasCommitted = true
        return true
    }
    if (!accepts()) throw new Error(`Circle layout breaks access before terrain: size=${plan.size} humans=${humans} seed=${plan.seed}`)
    const open = id => !forbidden[id] && !kind[id]
    const tally = k => kind.reduce((sum, v) => sum + (v === k), 0)
    // Generation stamps: listed[id] === stamp marks membership without allocating a Set per call.
    const listed = new Int32Array(area)
    let stamp = 0
    // Open cells next to kind k, in first-seen order (ascending id, then adjacency order).
    const frontierOf = k => {
        const list = []
        stamp++
        for (let id = 0; id < area; id++) if (kind[id] === k) for (let j = adjacentStart[id]; j < adjacentStart[id + 1]; j++) {
            const n = adjacent[j]
            if (open(n) && listed[n] !== stamp) { listed[n] = stamp; list.push(n) }
        }
        return list
    }
    // Same-kind group labels (0 = not kind k), filled by labelGroups.
    const group = new Int32Array(area)
    const labelGroups = k => {
        group.fill(0)
        let label = 0
        for (let id = 0; id < area; id++) {
            if (kind[id] !== k || group[id]) continue
            group[id] = ++label; queue[0] = id
            for (let head = 0, tail = 1; head < tail; head++) for (let j = adjacentStart[queue[head]]; j < adjacentStart[queue[head] + 1]; j++) {
                const n = adjacent[j]
                if (kind[n] === k && !group[n]) { group[n] = label; queue[tail++] = n }
            }
        }
    }
    const firstOfKind = (id, k) => {
        for (let j = adjacentStart[id]; j < adjacentStart[id + 1]; j++) if (kind[adjacent[j]] === k) return adjacent[j]
        return -1
    }
    const report = {}
    // Most cells of a blocking kind (1 mountains, 2 lakes); half a cell less undoes the rounding of its target.
    const blockingLimit = k => Math.floor((k === 1 ? counts.mountains : counts.lakes) - 0.5 + CIRCLE_BLOCKING_EXCESS * counts.playable)
    const grow = (name, attachShare) => {
        const k = CIRCLE_TERRAIN_KINDS[name], blocking = name !== 'bushes'
        const target = blocking ? Math.min(blockingLimit(k), counts[name] + Math.round((1 - CIRCLE_WALL_BUDGET_SHARE) * walls.byKind[k]))
            : counts[name]
        let placed = tally(k), failures = 0, accepted = 0, rejected = 0
        while (placed < target && failures < CIRCLE_CLUSTER_FAILURES) {
            const remaining = target - placed, frontier = frontierOf(k)
            // Small remainders extend a cluster so every cell keeps a same-kind neighbour.
            const attach = frontier.length > 0 && (remaining < 3 || random() < attachShare)
            // A new cluster keeps clear of same-kind cells outside itself, so it stays a separate group;
            // an attached one may touch only the group it extends, so it never bridges two groups.
            // Members of the allowed cluster are the cells with listed[n] === stamp, or of group label home.
            const clear = (id, home) => {
                for (let j = adjacentStart[id]; j < adjacentStart[id + 1]; j++) {
                    const n = adjacent[j]
                    if (kind[n] === k && listed[n] !== stamp && !(home && group[n] === home)) return false
                }
                return true
            }
            let seed, home = 0
            stamp++
            if (attach) {
                labelGroups(k)
                const single = frontier.filter(id => clear(id, group[firstOfKind(id, k)]))
                const seeds = single.length ? single : frontier
                seed = seeds[pick(seeds.length)]
                home = group[firstOfKind(seed, k)]
            } else {
                const free = []
                for (let id = 0; id < area; id++) if (open(id) && clear(id, 0)) free.push(id)
                if (!free.length) break
                seed = free[pick(free.length)]
            }
            const size = attach && remaining < 3 ? remaining : Math.min(remaining, 2 + pick(3))
            const cluster = [seed]
            kind[seed] = k; listed[seed] = stamp
            while (cluster.length < size) {
                // Open neighbours of the cluster in first-seen order (open cells are never in the cluster).
                const next = [], seen = new Set()
                for (const c of cluster) for (let j = adjacentStart[c]; j < adjacentStart[c + 1]; j++) {
                    const n = adjacent[j]
                    if (!seen.has(n)) { seen.add(n); if (open(n) && clear(n, home)) next.push(n) }
                }
                if (!next.length) break
                const id = next[pick(next.length)]
                kind[id] = k; listed[id] = stamp; cluster.push(id)
            }
            if ((!attach && cluster.length < 2) || (blocking && !accepts())) {
                for (const id of cluster) kind[id] = 0
                failures++; rejected++
                continue
            }
            placed += cluster.length; accepted++; failures = 0
        }
        report[name] = {target, achieved: placed, deviation: placed - target, acceptedClusters: accepted, rejectedClusters: rejected}
    }
    // Walls first: per wall layer, blobs centred at evenly spaced angles from a
    // seeded offset (jittered by up to a fifth of the spacing), with seeded sizes
    // around the mean. A blob grows like a terrain cluster: from a free cell on the
    // wall layer near its centre, a random free neighbour at a time, within the band
    // and its own sector. Band cells between sectors are the corridors and stay free.
    // A blob that breaks access (accepts) is cut to its first half (still connected)
    // until it holds; each blob takes the kind further below its share of the mountain/lake targets.
    // CIRCLE_WALL_BUDGET_SHARE of the wall cells count towards those targets; the growth
    // below fills the rest, so the walls add the remaining share on top.
    const cx = 1.5 * radius, cy = Math.sqrt(3) * (radius + 0.5 * (radius & 1))
    const angleOf = id => { const x = id % side, y = Math.floor(id / side)
        return Math.atan2(Math.sqrt(3) * (y + 0.5 * (x & 1)) - cy, 1.5 * x - cx) }
    const turn = a => { a %= 2 * Math.PI; return a > Math.PI ? a - 2 * Math.PI : a < -Math.PI ? a + 2 * Math.PI : a }
    const walls = {layers: [], cells: 0, blobs: 0, cutBlobs: 0, byKind: {1: 0, 2: 0}}
    for (const layer of circleWallLayers(plan.regions)) {
        if (layer === null) continue
        const ringCells = 6 * layer, count = Math.round(CIRCLE_WALL_BLOB_FACTOR * Math.max(CIRCLE_WALL_MIN_BLOBS, Math.round(ringCells / CIRCLE_WALL_SPACING)))
        const width = 2 * Math.PI / count, cellArc = 2 * Math.PI / ringCells
        const offset = random() * 2 * Math.PI
        const centres = [...Array(count)].map((_, b) => offset + b * width + (random() - 0.5) * 0.4 * width)
        // Door after each blob: CIRCLE_WALL_GAP or one cell more, at random.
        const doors = centres.map(() => (CIRCLE_WALL_GAP + (random() < 0.5 ? 0 : 1)) * cellArc)
        const weights = centres.map(() => 0.5 + random()), total = weights.reduce((a, b) => a + b, 0)
        const band = []
        for (let id = 0; id < area; id++) if (Math.abs(layers[id] - layer) <= CIRCLE_WALL_BAND) band.push(id)
        // Sector of a band cell: the blob whose centre is nearest in angle, or -1 inside a corridor.
        const sectorOf = new Map(band.map(id => {
            const a = angleOf(id)
            let best = -1, bestDiff = Infinity
            centres.forEach((c, b) => { const d = Math.abs(turn(a - c)); if (d < bestDiff) { bestDiff = d; best = b } })
            const prev = centres[(best + count - 1) % count], next = centres[(best + 1) % count]
            const half = Math.min(Math.abs(turn(centres[best] - prev)), Math.abs(turn(next - centres[best]))) / 2
            const side = turn(a - centres[best]) >= 0 ? best : (best + count - 1) % count
            return [id, bestDiff <= half - doors[side] / 2 ? best : -1]
        }))
        let cells = 0
        for (let b = 0; b < count; b++) {
            const mine = band.filter(id => sectorOf.get(id) === b && open(id))
            // About as many cells as its arc has on the wall layer (x0.8-1.6), grown irregularly
            // into the band with wall-layer cells three times as likely, so blobs bulge but hug the circle.
            const size = Math.max(2, Math.round(mine.filter(id => layers[id] === layer).length * (0.8 + 0.8 * random())))
            const near = mine.filter(id => layers[id] === layer).sort((p, q) =>
                Math.abs(turn(angleOf(p) - centres[b])) - Math.abs(turn(angleOf(q) - centres[b])))
            if (!near.length) continue
            const allowed = new Set(mine), blob = [near[pick(Math.min(3, near.length))]]
            allowed.delete(blob[0])
            while (blob.length < size) {
                const next = []
                for (const c of blob) for (let j = adjacentStart[c]; j < adjacentStart[c + 1]; j++)
                    if (allowed.has(adjacent[j]) && !next.includes(adjacent[j])) next.push(adjacent[j])
                if (!next.length) break
                const weight = id => layers[id] === layer ? 3 : 1, sum = next.reduce((t, id) => t + weight(id), 0)
                let r = random() * sum, id = next[next.length - 1]
                for (const n of next) { r -= weight(n); if (r < 0) { id = n; break } }
                blob.push(id); allowed.delete(id)
            }
            // The kind further below its share of the targets; a tie is broken at random.
            const need = walls.byKind[1] / counts.mountains - walls.byKind[2] / counts.lakes
            let k = need < 0 || (need === 0 && random() < 0.5) ? 1 : 2
            // A full kind hands the blob to the other one; the blob is cut to the cells left (none under 2).
            const room = kindOf => blockingLimit(kindOf) - walls.byKind[kindOf]
            if (room(k) < Math.min(blob.length, room(3 - k))) k = 3 - k
            let run = blob.slice(0, Math.max(0, room(k)))
            while (run.length >= 2) {
                for (const id of run) kind[id] = k
                if (accepts()) break
                for (const id of run) kind[id] = 0
                run = run.slice(0, run.length >> 1)
                walls.cutBlobs++
            }
            if (run.length >= 2) { cells += run.length; walls.blobs++; walls.byKind[k] += run.length }
        }
        for (const id of band) if (sectorOf.get(id) === -1) forbidden[id] = 1
        walls.layers.push({layer, ringCells, wallCells: cells, blobs: count})
        walls.cells += cells
    }
    grow('mountains', 0.1)
    grow('lakes', 0.1)
    grow('bushes', 0.1)
    accepts()
    const cellsOf = k => {
        const list = []
        for (let id = 0; id < area; id++) if (kind[id] === k) list.push(cell(id))
        return list
    }
    const playable = counts.playable
    for (const name of Object.keys(report)) Object.assign(report[name], {density: report[name].achieved / playable,
        targetDensity: report[name].target / playable, densityDeviation: (report[name].achieved - report[name].target) / playable})
    return {
        ...layout,
        stages: [...layout.stages, 'mountains', 'lakes', 'bushes'],
        ring: {...layout.ring, indices: layout.ring.indices.slice()},
        players: layout.players.map(p => ({...p, towns: p.towns.map(t => ({...t}))})),
        reserved: layout.reserved.map(c => ({...c})),
        goldmines: layout.goldmines.map(m => ({...m})),
        assignments: layout.assignments.map(a => ({...a, mine: {...a.mine}})),
        expansions: JSON.parse(JSON.stringify(layout.expansions)),
        portals: layout.portals.map(p => ({...p})),
        portalCategories: {...layout.portalCategories},
        portalApproaches: layout.portalApproaches.map(a => ({portal: {...a.portal}, cells: a.cells.map(c => ({...c}))})),
        mountains: cellsOf(CIRCLE_TERRAIN_KINDS.mountains), lakes: cellsOf(CIRCLE_TERRAIN_KINDS.lakes),
        bushes: cellsOf(CIRCLE_TERRAIN_KINDS.bushes), hills: [],
        terrain: {softTargets: true, playable, spreads: {...spreads}, walls, ...report}
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {planCoopCircle, placeCircleStarts, placeCircleExpansions, placeCirclePortals, placeCircleTerrain, circleRingOrder, circlePassableConnected, circleRadiusPlan, circleCapacityAt, circleRegions, circleTownAngleOk, clearCirclePlanCache,
        createCircleRandom, circleNeighbours, COOP_CIRCLE_ELITE_CATEGORIES, COOP_CIRCLE_CORE_CATEGORIES, COOP_CIRCLE_MIDDLE_CATEGORIES, CIRCLE_RING_SHIFT, CIRCLE_TOWN_DISTANCE, CIRCLE_LEGEND,
        CIRCLE_MAX_GROWTH, CIRCLE_ACCESS_DISPARITY, COOP_CIRCLE_RING_CATEGORIES, COOP_CIRCLE_RING_GROUPS, CIRCLE_TERRAIN_KINDS,
        circleWallLayers, CIRCLE_WALL_BLOB_FACTOR, CIRCLE_WALL_SPACING, CIRCLE_WALL_MIN_BLOBS, CIRCLE_WALL_FILL, CIRCLE_WALL_BUDGET_SHARE, CIRCLE_WALL_BAND, CIRCLE_WALL_GAP, CIRCLE_PORTAL_ARC, CIRCLE_PORTAL_ARC_STEP, circlePortalArcs}
}

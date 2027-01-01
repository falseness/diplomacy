// Shared baseline targets for current co-op generation. Valley capacity may enlarge the side.
// suddenDeathRound (TASK-1905): the round the flood starts, 15 on every size (TASK-2066); GameMap.start stores it in
// gameSettings.coop, so games started with another round keep it.
const COOP_SCALING_PRESETS = Object.freeze({
    tiny: Object.freeze({baseSide: 15, minSide: 11, objectsPerHuman: 2, minesPerHuman: 2, suddenDeathRound: 15}),
    normal: Object.freeze({baseSide: 25, minSide: 15, objectsPerHuman: 4, minesPerHuman: 4, suddenDeathRound: 15}),
    big: Object.freeze({baseSide: 39, minSide: 21, objectsPerHuman: 5, minesPerHuman: 6, suddenDeathRound: 15})
})
// The sudden death round of a generated co-op map's size; undefined for tutorials, maps without a size preset and
// declared test fixtures (generation.testFixture.generated === false: hand-placed boards whose size is only a label).
function getCoopSizeSuddenDeathRound(coop) {
    if (!coop || coop.tutorial) return undefined
    const generation = coop.generation
    if (!generation || (generation.testFixture && generation.testFixture.generated === false)) return undefined
    const size = generation.size
    if (typeof size !== 'string' || !Object.prototype.hasOwnProperty.call(COOP_SCALING_PRESETS, size)) return undefined
    return COOP_SCALING_PRESETS[size].suddenDeathRound
}
// TASK-1938: the estimated play time of a generated co-op game of this many humans and size, shown on the setup
// screens' 'Map size' row: R = the size's suddenDeathRound + 16 rounds, minutes = (450 + (R - 10) * 99 *
// (0.46 * N + 0.5 * sqrt(N))) / 60, hours rounded to the nearest 0.5 (at least 0.5): '≈1 hour', '≈1.5 hours'.
function getCoopEstimatedHours(humans, size) {
    if (typeof size !== 'string' || !Object.prototype.hasOwnProperty.call(COOP_SCALING_PRESETS, size)) {
        throw new RangeError(`Unknown co-op size: ${size}`)
    }
    const rounds = COOP_SCALING_PRESETS[size].suddenDeathRound + 16
    const minutes = (450 + (rounds - 10) * 99 * (0.46 * humans + 0.5 * Math.sqrt(humans))) / 60
    const hours = Math.max(0.5, Math.round(minutes / 60 * 2) / 2)
    return `≈${hours} ${hours === 1 ? 'hour' : 'hours'}`
}
// Hex radius presets for the hex co-op map. They are sized for the final elite load, so the
// size selector stays meaningful; growth may only repair an infeasible preset.
const COOP_HEX_RADIUS = Object.freeze({
    tiny: Object.freeze({scale: 8, min: 10}),
    normal: Object.freeze({scale: 11, min: 13}),
    big: Object.freeze({scale: 14, min: 16})
})
// Two melee, ranged and mage portals and one of each remaining category
// (siege, heavy, cavalry, chaos, brute, ember) per initial human, 12 in all (TASK-1940),
// plus COOP_EXTRA_HEAVY_PORTALS heavy portals per map. Matches COOP_PORTAL_CATEGORIES (ai/wave-config.js),
// which the server does not load.
const COOP_PORTAL_CATEGORY_ORDER = Object.freeze(['melee', 'ranged', 'siege', 'heavy', 'cavalry', 'chaos', 'mage', 'brute', 'ember'])
const COOP_EXTRA_HEAVY_PORTALS = 2
// Hand-made tutorial co-op maps (GameMap coop {tutorial:true}) list their own portals and use a
// fixed spawn table instead of the generated schedule: from round 4, every 4 rounds, each free
// portal spawns its type; a chaos portal follows the game's chaos schedule (getCoopScheduledDemonType,
// ai/wave-config.js: a demonLord every 4 rounds from round 32). The tutorial maps use brute and ember portals; melee
// and ranged keep their types for tutorial games saved before those categories existed.
const COOP_TUTORIAL_PORTAL_TYPES = Object.freeze({melee: 'brute', mage: 'hexcaster', siege: 'bombard',
    ranged: 'emberArcher', heavy: 'bulwark', chaos: 'demonLord', brute: 'brute', ember: 'emberArcher'})
const COOP_TUTORIAL_WAVE_INTERVAL = 4

function coopWaveRules() {
    return typeof module !== 'undefined' && module.exports ? require('./wave-config') :
        {getCoopScheduledDemonType, getCoopNextScheduledProduction}
}

function getCoopTutorialDemonType(category, round) {
    if (typeof category !== 'string' || !Object.prototype.hasOwnProperty.call(COOP_TUTORIAL_PORTAL_TYPES, category))
        throw new RangeError('Invalid tutorial portal category')
    if (!Number.isSafeInteger(round) || round < 0) throw new RangeError('Invalid wave round')
    if (category === 'chaos') return coopWaveRules().getCoopScheduledDemonType('chaos', round)
    return round > 0 && round % COOP_TUTORIAL_WAVE_INTERVAL === 0 ? COOP_TUTORIAL_PORTAL_TYPES[category] : null
}

// Tutorial counterpart of getCoopNextScheduledProduction (ai/wave-config.js) for portal previews: the first
// round strictly after the completed round at which getCoopTutorialDemonType (the lookup spawning uses)
// gives a type. Chaos portals take it from the game's schedule directly.
function getCoopTutorialNextProduction(category, completedRound) {
    if (!Number.isSafeInteger(completedRound) || completedRound < 0) throw new RangeError('Invalid wave round')
    if (category === 'chaos') return coopWaveRules().getCoopNextScheduledProduction('chaos', completedRound)
    for (let round = completedRound + 1; ; round++) {
        const type = getCoopTutorialDemonType(category, round)
        if (type) return {round, type, roundsRemaining: round - completedRound}
    }
}
const COOP_PORTALS_PER_HUMAN = Object.freeze({melee: 2, ranged: 2, siege: 1, heavy: 1, cavalry: 1, chaos: 1, mage: 2, brute: 1, ember: 1})

function baselineRadius(initialHumanCount, size) {
    const preset = COOP_HEX_RADIUS[size]
    return Math.max(preset.min, Math.ceil(preset.scale * Math.sqrt(initialHumanCount)))
}

// Terrain targets come from the playable hex cells, not from side squared.
function hexCounts(radius) {
    const playable = 3 * radius * radius + 3 * radius + 1
    // Mountains and lakes were 8 % / 6 %; halved so the board reads as open rooms between terrain blobs.
    return {playable, mountains: Math.round(playable * 0.04),
        lakes: Math.round(playable * 0.03), bushes: Math.round(playable * 0.10)}
}

function getCoopMapScaling(initialHumanCount, size = 'normal') {
    if (!Number.isInteger(initialHumanCount) || initialHumanCount < 1 || initialHumanCount > 12) {
        throw new RangeError('Co-op initial human count must be an integer from 1 to 12')
    }
    if (typeof size !== 'string' || !Object.prototype.hasOwnProperty.call(COOP_SCALING_PRESETS, size)) {
        throw new RangeError('Co-op size must be tiny, normal or big')
    }
    const preset = COOP_SCALING_PRESETS[size]
    const side = Math.max(preset.minSide, Math.ceil(preset.baseSide * Math.sqrt(initialHumanCount / 4)))
    const area = side * side
    // Half the neutral towns of objectsPerHuman (rounded up): near and distant ones dealt at random (coop-circle-plan.js).
    const objects = Math.ceil(initialHumanCount * preset.objectsPerHuman / 2)
    const portalCategories = Object.fromEntries(COOP_PORTAL_CATEGORY_ORDER.map(category => [category, initialHumanCount * COOP_PORTALS_PER_HUMAN[category] +
        (category === 'heavy' ? COOP_EXTRA_HEAVY_PORTALS : 0)]))
    return {size, initialHumanCount, side, mapSize: {x: side, y: side}, area,
        baselineRadius: baselineRadius(initialHumanCount, size),
        counts: {humanTowns: initialHumanCount, neutralTowns: objects,
            goldmines: initialHumanCount * preset.minesPerHuman, portals: Object.values(portalCategories).reduce((a, b) => a + b, 0),
            portalCategories, mountains: Math.round(area * 0.04),
            lakes: Math.round(area * 0.03), bushes: Math.round(area * 0.10)},
        startingAssets: {gold: 100, towns: 1, units: 1}}
}

// Reuse the original roster and replay inputs retained by GameMap/save-load.
// Never infer H from live players, humanSlots, towns or surviving units. These
// are current scaling targets, not a measurement of the stored grid.
function getCoopMapScalingFromMetadata(coop) {
    const generation = coop && coop.generation
    if (!generation || generation.version !== 5 ||
        !Number.isInteger(generation.seed) || generation.seed < 0 || generation.seed > 0xffffffff ||
        generation.playerCount !== coop.initialHumanCount || generation.size === undefined) {
        throw new RangeError('Co-op scaling requires original generation metadata')
    }
    return getCoopMapScaling(coop.initialHumanCount, generation.size)
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {getCoopMapScaling, getCoopMapScalingFromMetadata, getCoopSizeSuddenDeathRound, getCoopEstimatedHours, COOP_PORTAL_CATEGORY_ORDER, COOP_EXTRA_HEAVY_PORTALS,
        COOP_HEX_RADIUS, baselineRadius, hexCounts, COOP_TUTORIAL_PORTAL_TYPES, getCoopTutorialDemonType,
        getCoopTutorialNextProduction}
}

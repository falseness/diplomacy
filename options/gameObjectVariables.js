let players = []
let external = []
let externalProduction = []
let nature = []
let goldmines = []
let grid
let mapBorder
let gameExit = false
// The loaded board is partial (board.hiddenInfo): see loadFromJson.
let hiddenInfo = false
// The server's game status of a partial board (board.status): see hiddenGameStatus.
let hiddenStatus = null

let gameRound
let suddenDeathRound = 40
// TASK-1905: the game's sudden death round: a co-op game's own (gameSettings.coop.suddenDeathRound, by map size), else
// the global one (40, or a tutorial's).
function currentSuddenDeathRound() {
    return gameSettings.coop?.suddenDeathRound ?? suddenDeathRound
}
// TASK-1887: the sudden death cycle that floods cell (x, y), or Infinity when it never floods.
// Player.suddenDeath floods every cell of cycle (gameRound - currentSuddenDeathRound()) / 2 on even
// differences: a rectangular map its outermost remaining row and column ring, a hexagonal map
// (gameSettings.mapShape) its outermost remaining layer inside the radius.
function suddenDeathFloodCycle(x, y) {
    let arr = grid.arr
    let mapShape = gameSettings.mapShape
    if (mapShape && mapShape.type == 'hexagonal') {
        if (arr[x][y].building.isMapEdge)
            return Infinity
        let cycle = mapShape.radius - getHexagonalLayer(x, y, mapShape.center)
        return cycle >= 0 ? cycle : Infinity
    }
    return Math.min(x, y, arr.length - 1 - x, arr[0].length - 1 - y)
}
// The gameRound whose turn change floods cell (x, y) (Infinity when it never floods).
function suddenDeathFloodRound(x, y) {
    return currentSuddenDeathRound() + 2 * suddenDeathFloodCycle(x, y)
}
let gameSettings = {
    isOnline: false,
    withAI: false,
    testAI: false,
    // Browser Play AI ships with a trained, current-vector-schema checkpoint.
    // Tests and development builds may still override this with ?aiModelUrl=.
    aiModelUrl: 'models/play-ai/model.json',
    interface: {
        drawChanceOfWinning: false
    }
}
// Settings from older saves, received boards or a failed restore may omit
// gameSettings.interface. The debug overlay flag (I key) is client-only UI
// state on the grid; a stale copy from older saves is dropped so it is never
// saved or sent with the board again.
function normalizeInterfaceSettings(settings) {
    if (!settings.interface || typeof settings.interface !== 'object')
        settings.interface = {}
    delete settings.interface.drawChanceOfWinningText
    return settings
}
// Fogged landmarks (goldmines, live portals, neutral towns) are drawn in
// competitive and co-op games. Saves and boards without an explicit boolean
// get true; an explicit stored boolean is kept.
function normalizeFogLandmarkSettings(settings) {
    if (typeof settings.drawFogLandmarks !== 'boolean')
        settings.drawFogLandmarks = true
    return settings
}

let whooseTurn
let isFogOfWar = true

let debug = false
let gameSlot = 0

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        players,
        external,
        externalProduction,
        nature,
        goldmines,
        grid,
        mapBorder,
        gameExit,
        gameRound,
        suddenDeathRound,
        currentSuddenDeathRound,
        gameSettings,
        whooseTurn,
        isFogOfWar,
        debug,
        gameSlot
    }
}

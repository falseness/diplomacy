const AI_UNIT_PRODUCTS = ['noob', 'archer', 'KOHb', 'normchel', 'catapult']
const AI_BARRACK_UNIT_PRODUCTS = ['archer', 'KOHb', 'normchel', 'catapult']
const AI_ECONOMY_ADVANCED_UNIT_THRESHOLD = 6
const AI_ECONOMY_TOWN_THREAT_DISTANCE = 6
const AI_ECONOMY_DEFAULT_ACTION_LIMIT = 30
const AI_ECONOMY_DEFAULT_COMMAND_LIMIT = 60
const AI_ECONOMY_STALEMATE_ACTION_LIMIT = 45
const AI_ECONOMY_MULTI_TOWN_ACTION_LIMIT = 45
const AI_ECONOMY_MULTI_TOWN_THRESHOLD = 2
const AI_ECONOMY_SINGLE_TOWN_COUNT = 1
const AI_ECONOMY_PRE_MOVE_PURCHASE_LIMIT = 6
const AI_ECONOMY_POST_MOVE_PURCHASE_LIMIT = 3
const AI_ECONOMY_NEUTRAL_RACE_DISTANCE = 20
const AI_ECONOMY_TOWN_TARGET_SCORE = 12
const AI_ECONOMY_UNIT_TARGET_SCORE = 4
const AI_ECONOMY_NEUTRAL_TOWN_TARGET_SCORE = 48
const AI_ECONOMY_NEUTRAL_RACE_SCORE = 0
const AI_ECONOMY_THREAT_TARGET_SCORE = 90
const AI_ECONOMY_DEFENSIVE_THREAT_TARGET_SCORE = 180
const AI_ECONOMY_SCARCE_OBJECTIVE_THREAT_TARGET_SCORE = 300
const AI_ECONOMY_EARLY_PRESSURE_ROUND = 10
const AI_ECONOMY_OPENING_ASSESSMENT_ROUND = 15
const AI_ECONOMY_STALEMATE_ROUND = 160
const AI_ECONOMY_STALEMATE_TOWN_TARGET_SCORE = 120
const AI_ECONOMY_STALEMATE_UNIT_TARGET_SCORE = -4
const AI_ECONOMY_TOWN_DEFICIT_TARGET_SCORE = 18
const AI_ECONOMY_TOWN_DEFICIT_NEUTRAL_PENALTY = 6
const AI_ECONOMY_TOWN_DEFICIT_NEUTRAL_RECOVERY_SCORE = 30
const AI_ECONOMY_UNIT_ADVANTAGE_TARGET_SCORE = 10
const AI_ECONOMY_UNIT_ADVANTAGE_NEUTRAL_PENALTY = 3
const AI_ECONOMY_UNIT_ADVANTAGE_UNIT_PENALTY = 2
const AI_ECONOMY_MULTIPLAYER_NOOB_THRESHOLD = 6
const AI_ECONOMY_MULTIPLAYER_PRIMARY_TARGET_BONUS = 35
const SIMPLE_ECONOMY_UNITS_PER_TOWN_CAP = 6
const SIMPLE_ECONOMY_LARGE_MAP_UNITS_PER_TOWN_CAP = 5
const SIMPLE_ECONOMY_MAX_UNIT_CAP = 36
const SIMPLE_ECONOMY_LARGE_MAP_MAX_UNIT_CAP = 44
const SIMPLE_ECONOMY_DEFAULT_ACTION_LIMIT = 12
const SIMPLE_ECONOMY_DEFAULT_COMMAND_LIMIT = 200
const SIMPLE_ECONOMY_STALEMATE_PATH_ROUND = 120
const SIMPLE_ECONOMY_LARGE_MAP_CELL_THRESHOLD = 600
// Surplus spending: after its purchases an economy bot keeps buying while it holds this much gold.
const AI_ECONOMY_SPEND_DOWN_GOLD = 60
const AI_ECONOMY_FLOOD_SAVING_ROUNDS = 10
const AI_ECONOMY_MAX_BARRACKS_PER_TOWN = 3
const AI_ECONOMY_BARRACK_MIN_PROJECTED_INCOME = 2

function compareAiTargets(townBonus) {
    return function(left, right) {
        let leftScore = left.distance - (left.kind == 'town' ? townBonus : 0)
        let rightScore = right.distance - (right.kind == 'town' ? townBonus : 0)
        return leftScore - rightScore ||
            left.kind.localeCompare(right.kind) ||
            left.key.localeCompare(right.key)
    }
}

function chooseAiTargetByPriority(targets, townBonus) {
    return targets.slice().sort(compareAiTargets(townBonus))[0]
}

function getAiActionLimit(fallback) {
    if (typeof gameSettings != 'undefined' && gameSettings.aiActionLimit > 0) {
        return gameSettings.aiActionLimit
    }
    return fallback
}

function getAiCommandLimit(fallback) {
    if (typeof gameSettings != 'undefined' && gameSettings.aiCommandLimit > 0) {
        return gameSettings.aiCommandLimit
    }
    return fallback
}

function getAiEconomyModelPolicy(player, playerIndex, distanceFn) {
    if (typeof getAiEconomyObjectivePolicy == 'function') {
        return getAiEconomyObjectivePolicy(player, playerIndex, distanceFn)
    }
    let liveTownCount = player && player.towns ?
        player.towns.filter(function(town) { return !town.killed }).length : 0
    if (player && player.aiInitialTownCount === undefined) {
        player.aiInitialTownCount = liveTownCount
    }
    let hasMultipleFronts = player &&
        player.aiInitialTownCount >= AI_ECONOMY_MULTI_TOWN_THRESHOLD
    let strongestOpponentTownCount = 0
    let strongestOpponentUnitCount = 0
    let liveOpponentCount = 0
    let liveNeutralTownCount = 0
    let nearestNeutralTownDistance = Infinity
    let nearestOpponentTownDistance = Infinity
    if (typeof players != 'undefined') {
        if (players[0] && players[0].towns) {
            liveNeutralTownCount = players[0].towns.filter(function(town) {
                return !town.killed
            }).length
            for (let ownTown of player.towns) {
                if (ownTown.killed) {
                    continue
                }
                for (let neutralTown of players[0].towns) {
                    if (!neutralTown.killed) {
                        nearestNeutralTownDistance = Math.min(
                            nearestNeutralTownDistance,
                            distanceFn(ownTown.coord, neutralTown.coord))
                    }
                }
            }
        }
        for (let opponentIndex = 1; opponentIndex < players.length; ++opponentIndex) {
            let opponent = players[opponentIndex]
            if (opponentIndex == playerIndex || !opponent || opponent.isNeutral ||
                    opponent.isLost) {
                continue
            }
            ++liveOpponentCount
            strongestOpponentTownCount = Math.max(
                strongestOpponentTownCount,
                opponent.towns.filter(function(town) { return !town.killed }).length)
            for (let ownTown of player.towns) {
                if (ownTown.killed) {
                    continue
                }
                for (let opponentTown of opponent.towns) {
                    if (!opponentTown.killed) {
                        nearestOpponentTownDistance = Math.min(
                            nearestOpponentTownDistance,
                            distanceFn(ownTown.coord, opponentTown.coord))
                    }
                }
            }
            strongestOpponentUnitCount = Math.max(
                strongestOpponentUnitCount,
                opponent.units.filter(function(unit) { return !unit.killed }).length)
        }
    }
    let liveUnitCount = player && player.units ?
        player.units.filter(function(unit) { return !unit.killed }).length : 0
    if (player &&
            strongestOpponentTownCount > liveTownCount &&
            liveUnitCount <= strongestOpponentUnitCount + 1) {
        player.aiNeedsDefensiveFocus = true
    }
    let openingAssessmentDue = player &&
        player.aiOpeningAssessmentComplete !== true &&
        typeof gameRound != 'undefined' &&
        gameRound >= AI_ECONOMY_OPENING_ASSESSMENT_ROUND
    if (openingAssessmentDue) {
        player.aiOpeningAssessmentComplete = true
        player.aiOpeningAssessment = {
            round: gameRound,
            liveTownCount: liveTownCount,
            strongestOpponentTownCount: strongestOpponentTownCount,
            liveUnitCount: liveUnitCount,
            strongestOpponentUnitCount: strongestOpponentUnitCount
        }
        if (liveTownCount <= player.aiInitialTownCount &&
                liveTownCount == strongestOpponentTownCount &&
                liveUnitCount <= strongestOpponentUnitCount + 1) {
            player.aiPrioritizeOpponent = true
        }
        if ((hasMultipleFronts ||
                liveTownCount < strongestOpponentTownCount) &&
                liveUnitCount <= strongestOpponentUnitCount + 1) {
            player.aiNeedsDefensiveFocus = true
        }
    }
    let underStrategicPressure = strongestOpponentTownCount > liveTownCount &&
        liveUnitCount <= strongestOpponentUnitCount + 1
    let underEarlyStrategicPressure = underStrategicPressure &&
        player.aiInitialTownCount == AI_ECONOMY_SINGLE_TOWN_COUNT &&
        typeof gameRound != 'undefined' &&
        gameRound < AI_ECONOMY_EARLY_PRESSURE_ROUND
    let prioritizeOpponent = hasMultipleFronts ||
        underEarlyStrategicPressure ||
        (player && player.aiPrioritizeOpponent === true)
    if (player && player.aiPrioritizeOpponent !== true &&
            strongestOpponentTownCount >=
                liveTownCount + AI_ECONOMY_MULTI_TOWN_THRESHOLD) {
        player.aiNeedsObjectiveRecovery = true
    }
    let recoverObjectives = player && player.aiNeedsObjectiveRecovery === true
    let neutralObjectivesDominate =
        liveNeutralTownCount >=
            (liveOpponentCount + 1) * AI_ECONOMY_MULTI_TOWN_THRESHOLD
    if (player && player.aiStartedWithDominantNeutralObjectives === undefined) {
        player.aiStartedWithDominantNeutralObjectives = neutralObjectivesDominate
        player.aiInitialNeutralTownCount = liveNeutralTownCount
        player.aiInitialNeutralObjectiveOnDirectFront =
            liveNeutralTownCount == 0 ||
            nearestNeutralTownDistance * 2 <= nearestOpponentTownDistance
    }
    let singleTownCounterattack = prioritizeOpponent && player &&
        player.aiInitialTownCount == AI_ECONOMY_SINGLE_TOWN_COUNT
    let hasTownAdvantage = liveTownCount > strongestOpponentTownCount
    let shouldPressureEnemyTowns = hasTownAdvantage ||
        (prioritizeOpponent && player &&
            player.aiStartedWithDominantNeutralObjectives !== true &&
            (player.aiInitialNeutralTownCount > 1 || liveNeutralTownCount == 0))
    return {
        enemyTownTargetScore: (singleTownCounterattack ||
                shouldPressureEnemyTowns) &&
                !recoverObjectives ?
            AI_ECONOMY_STALEMATE_TOWN_TARGET_SCORE : AI_ECONOMY_TOWN_TARGET_SCORE,
        useTargetPriorityMovement: prioritizeOpponent || recoverObjectives ||
            neutralObjectivesDominate,
        holdTownThreatDistance: null
    }
}

function shouldAiEconomyModelHoldTown(player, unit, playerIndex, distanceFn) {
    if (typeof shouldHoldTownForAiEconomyObjective == 'function') {
        return shouldHoldTownForAiEconomyObjective(
            player, unit, playerIndex, distanceFn)
    }
    return false
}

// Playable cells only: a hexagonal map is stored in a square array whose corners are map edge cells.
function getCurrentGridCellCount() {
    if (typeof grid == 'undefined' || !grid.arr) {
        return 0
    }
    let count = 0
    for (let column of grid.arr) {
        for (let cell of column) {
            if (!cell.building?.isMapEdge) {
                ++count
            }
        }
    }
    return count
}

function isCurrentGridLargeForSimpleEconomy() {
    return getCurrentGridCellCount() > SIMPLE_ECONOMY_LARGE_MAP_CELL_THRESHOLD
}

function getAiMoveCommands(unit) {
    if (!unit.getAvailableMoveCommands && unit.getAvailableCommands) {
        return unit.getAvailableCommands()
    }
    return unit.getAvailableMoveCommands()
}

// Keep object identity out of serializable command data and fast-grid metadata.
const aiCommandSourceUnits = new WeakMap()

function getAiCommandCell(coord) {
    if (!coord || !Number.isInteger(coord.x) || !Number.isInteger(coord.y) ||
            coord.x < 0 || coord.y < 0 ||
            typeof grid == 'undefined' || !grid.getCell) {
        return null
    }
    if (grid.arr && (!grid.arr[coord.x] ||
            coord.y >= grid.arr[coord.x].length)) {
        return null
    }
    return grid.getCell(coord) || null
}

// A siege unit shoots an enemy 0-hp town not yet marked this round before any other target:
// the shot keeps the town from healing.
function findZeroHpTownShotCommand(unit, commands) {
    let interaction = unit.interaction
    if (typeof InteractionWithCatapult == 'undefined' ||
            !(interaction instanceof InteractionWithCatapult)) {
        return null
    }
    for (let i = 0; i < commands.length; ++i) {
        let cell = getAiCommandCell(commands[i].destinationCoord)
        if (cell && interaction.cellHasUnmarkedZeroHpTown(cell, unit) &&
                unit.canHitSomethingOnCell(cell)) {
            return commands[i]
        }
    }
    return null
}

function resolveLiveAiCommandUnit(player, command) {
    if (!command || !command.whoDoCommandCoord || !command.destinationCoord ||
            typeof grid == 'undefined' || !grid.getCell) {
        return null
    }
    let sourceCell = getAiCommandCell(command.whoDoCommandCoord)
    if (!sourceCell || !sourceCell.unit) {
        return null
    }
    let unit = sourceCell.unit
    if (!player.units.includes(unit) || !unit.coord ||
            !areCoordsEqual(unit.coord, command.whoDoCommandCoord) ||
            (aiCommandSourceUnits.has(command) &&
                aiCommandSourceUnits.get(command) !== unit)) {
        return null
    }
    if (!unit || typeof unit.sendInstructions != 'function' ||
            typeof unit.select != 'function' || typeof unit.skipMoves != 'function' ||
            unit.killed || !unit.isMyTurn) {
        return null
    }
    if (unit.playerColor !== undefined && typeof players != 'undefined' &&
            players.indexOf(player) != unit.playerColor) {
        return null
    }
    return unit
}

function applyLiveAiCommandUnit(player, command) {
    let unit = resolveLiveAiCommandUnit(player, command)
    if (!unit) {
        return false
    }
    let destinationCell = getAiCommandCell(command.destinationCoord)
    if (!destinationCell) {
        return false
    }
    unit.select()
    if (areCoordsEqual(command.whoDoCommandCoord, command.destinationCoord)) {
        unit.skipMoves()
    }
    else {
        unit.sendInstructions(destinationCell)
    }
    return true
}

class SimpleAiPlayer extends Player {
    constructor(color, gold = 90) {
        super(color, gold)
        this.bestEnemyTargetForAI = new BestEnemyTargetForAI()
    }
    nextTurn() {
        super.nextTurn()
        this.play()
    }
    findUnitAttackCommand(unit) {
        let commands = unit.getAvailableCommands()
        let zeroHpTownShot = findZeroHpTownShotCommand(unit, commands)
        if (zeroHpTownShot) {
            return zeroHpTownShot
        }
        for (let i = 0; i < commands.length; ++i) {
            let command = commands[i]
            let cell = grid.arr[command.destinationCoord.x] &&
                grid.arr[command.destinationCoord.x][command.destinationCoord.y]
            if (!cell && grid.getCell) {
                cell = grid.getCell(command.destinationCoord)
            }
            if (!cell) {
                continue
            }
            if (unit.canHitSomethingOnCell) {
                if (unit.canHitSomethingOnCell(cell)) {
                    return command
                }
                continue
            }
            let playerIndex = unit.playerColor
            if (cell.unit && cell.unit.notEmpty && cell.unit.notEmpty() &&
                    !players[playerIndex].isAlliedWith(cell.unit.player)) {
                return command
            }
            if (cell.building && cell.building.notEmpty && cell.building.notEmpty() &&
                    !players[playerIndex].isAlliedWith(cell.building.player)) {
                return command
            }
        }
        return null
    }
    unitDoMoves(unit, remainingActions = Infinity) {
        let usedActions = 0
        while (unit.moves > 0 && unit.isMyTurn !== false &&
                usedActions < remainingActions) {
            const movesBefore = unit.moves
            let attackCommand = this.findUnitAttackCommand(unit)
            if (attackCommand) {
                let cell = grid.arr[attackCommand.destinationCoord.x][attackCommand.destinationCoord.y]
                unit.sendInstructions(cell)
                if (movesBefore == unit.moves) {
                    break
                }
                ++usedActions
                break
            }
            let command = this.bestEnemyTargetForAI.GetCommandNearestToBestTarget(
                getAiMoveCommands(unit).slice(0, getAiCommandLimit(Infinity)),
                unit.coord, grid.arr, unit.playerColor)
            if (!command) {
                if (unit instanceof Bombard) unit.skipMoves()
                break
            }
            assert(command.whoDoCommandCoord.x == unit.coord.x &&
                command.whoDoCommandCoord.y == unit.coord.y)
            unit.sendInstructions(grid.arr[command.destinationCoord.x][command.destinationCoord.y])
            if (movesBefore == unit.moves) {
                break
            }
            ++usedActions
        }
        return usedActions
    }
    play() {
        let remainingActions = getAiActionLimit(Infinity)
        for (let cycle = 0; cycle < this.units.length; ++cycle) {
            if (remainingActions <= 0) {
                break
            }
            if (this.units[cycle].killed) {
                this.units.splice(cycle--, 1)
                continue
            }
            if (this.units[cycle].moves == 0 ||
                    this.units[cycle].isMyTurn === false) {
                continue
            }
            remainingActions -= this.unitDoMoves(this.units[cycle], remainingActions)
        }
        this.vacateProducerHexes()
    }
    // A unit spawns only on its producer's own hex (unitPreparingLogic -> cantCreateNow), so a
    // unit still standing on its own town or barrack while that producer has a unit in production
    // steps to a free adjacent hex (a nearest reachable free hex when every neighbour is taken),
    // the one nearest to its current target, ties and no target by lowest x, y.
    isOwnProducerWithUnitInProduction(cell, unit) {
        let building = cell && cell.building
        return !!(building && building.isPreparingManufacture && !building.killed &&
            building.isPreparingUnit && building.playerColor === unit.playerColor)
    }
    getProducerHexExitCommand(unit) {
        let neighbours = unit.neighbours
        let commands = getAiMoveCommands(unit)
        let way = unit.interaction && unit.interaction.way
        let candidates = []
        for (let i = 0; i < commands.length; ++i) {
            let to = commands[i].destinationCoord
            let cell = getAiCommandCell(to)
            if (areCoordsEqual(to, unit.coord) || !cell || !cell.unit || cell.unit.notEmpty() ||
                    (unit.player && !unit.player.canEnterBuilding(cell.building)) ||
                    this.isOwnProducerWithUnitInProduction(cell, unit)) {
                continue
            }
            let steps = neighbours.some(coord => areCoordsEqual(coord, to)) ? 1 :
                (way && way.getDistance ? way.getDistance(to) : Infinity)
            candidates.push({command: commands[i], steps: steps})
        }
        if (!candidates.length) {
            return null
        }
        let minSteps = Math.min(...candidates.map(candidate => candidate.steps))
        candidates = candidates.filter(candidate => candidate.steps == minSteps)
        let targetFinder = this.bestEnemyTargetForAI
        let target = targetFinder.calculateBestEnemyTarget(
            unit.coord, grid.arr, unit.playerColor)
        let targetDistance = () => 0
        if (target) {
            targetFinder.create(target, BestEnemyTargetForAI.unreachableDistance,
                grid.arr, unit.playerColor, border)
            targetDistance = coord => targetFinder.distance[coord.x][coord.y]
        }
        candidates.sort((left, right) => {
            let l = left.command.destinationCoord
            let r = right.command.destinationCoord
            return targetDistance(l) - targetDistance(r) || l.x - r.x || l.y - r.y
        })
        return candidates[0].command
    }
    vacateProducerHexes() {
        let moved = []
        for (let i = 0; i < this.units.length; ++i) {
            let unit = this.units[i]
            if (unit.killed || !(unit.moves > 0) || unit.isMyTurn === false ||
                    !this.isOwnProducerWithUnitInProduction(grid.getCell(unit.coord), unit)) {
                continue
            }
            let command = this.getProducerHexExitCommand(unit)
            if (!command) {
                continue
            }
            let from = {x: unit.coord.x, y: unit.coord.y}
            // select() rebuilds the unit's ways for its hex; a range unit's sendInstructions
            // reads its rangeWay, which may still belong to another unit.
            unit.select()
            unit.sendInstructions(grid.getCell(command.destinationCoord))
            if (!areCoordsEqual(unit.coord, from)) {
                moved.push({from: from, to: {x: unit.coord.x, y: unit.coord.y}})
            }
        }
        return moved
    }
    chooseAiTarget(targets) {
        return chooseAiTargetByPriority(targets, 0)
    }
    shouldReinforce() {
        return false
    }
}

function getSpendDownCellKey(town, product) {
    return town.coord.x + ',' + town.coord.y + ',' + product
}

class SimpleAiPlayerWithEconomy extends SimpleAiPlayer {
    constructor(color, gold = 90, economyMode = 'war') {
        super(color, gold)
        this.economyMode = economyMode
    }
    inspectEconomy() {
        let state = {
            gold: this.gold,
            income: this.income,
            towns: [],
            barracks: [],
            pendingBarracks: [],
            farms: [],
            pendingFarms: [],
            suburbs: [],
            units: this.units.filter(function(unit) {
                return !unit.killed
            }),
            productionChoices: []
        }
        let townProducts = ['noob', 'suburb', 'farm', 'barrack']
        let barrackProducts = ['noob', 'archer', 'KOHb', 'normchel', 'catapult']
        for (let i = 0; i < this.towns.length; ++i) {
            let town = this.towns[i]
            if (town.killed) {
                continue
            }
            state.towns.push(town)
            let suburbs = town.suburbs || []
            for (let j = 0; j < suburbs.length; ++j) {
                if (suburbs[j].isSuburb &&
                    suburbs[j].playerColor == town.playerColor) {
                    state.suburbs.push(suburbs[j])
                }
            }
            for (let j = 0; j < town.buildings.length; ++j) {
                let building = town.buildings[j]
                if (building.killed) {
                    continue
                }
                if (building.name == 'barrack') {
                    state.barracks.push(building)
                }
                else if (building.name == 'farm') {
                    state.farms.push(building)
                }
            }
            let pendingBuildings = town.buildingProduction || []
            for (let j = 0; j < pendingBuildings.length; ++j) {
                let building = pendingBuildings[j]
                if (!building.killed && building.name == 'barrack') {
                    state.pendingBarracks.push(building)
                }
                else if (!building.killed && building.name == 'farm') {
                    state.pendingFarms.push(building)
                }
            }
            this.addProductionChoices(state.productionChoices, town, townProducts)
        }
        for (let i = 0; i < state.barracks.length; ++i) {
            this.addProductionChoices(
                state.productionChoices, state.barracks[i], barrackProducts)
        }
        return state
    }
    addProductionChoices(choices, producer, products) {
        for (let i = 0; i < products.length; ++i) {
            let product = products[i]
            if (!production[product] || this.gold < production[product].cost) {
                continue
            }
            if (producer.isBadlyDamaged ||
                (producer.isPreparingUnit && AI_UNIT_PRODUCTS.includes(product))) {
                continue
            }
            choices.push({
                producer: producer,
                product: product,
                cost: production[product].cost
            })
        }
    }
    chooseWarProductions(state) {
        let byProducts = function(products) {
            return state.productionChoices.filter(function(choice) {
                return products.includes(choice.product)
            }).sort(function(left, right) {
                return products.indexOf(left.product) -
                        products.indexOf(right.product) ||
                    left.cost - right.cost
            })
        }
        let unitCap = this.getUnitCap(state)
        let unitProducts = state.units.length >= AI_ECONOMY_ADVANCED_UNIT_THRESHOLD ?
            ['catapult', 'normchel', 'KOHb', 'archer', 'noob'] :
            AI_UNIT_PRODUCTS
        let unitChoices = state.units.length < unitCap ?
            this.mixBarrackUnitChoices(
                state, byProducts(unitProducts), unitProducts, Math.ceil(unitCap / 2)) : []
        let barrackCapacity = state.barracks.length + state.pendingBarracks.length
        if (this.aiInitialTownCount == AI_ECONOMY_MULTI_TOWN_THRESHOLD) {
            let choices = []
            if (state.units.length >= AI_ECONOMY_ADVANCED_UNIT_THRESHOLD &&
                    barrackCapacity < state.towns.length) {
                choices = choices.concat(byProducts(['barrack']))
                choices = choices.concat(byProducts(['suburb']))
            }
            return choices.concat(unitChoices)
        }
        let choices = unitChoices.slice()
        if (barrackCapacity < state.towns.length) {
            choices = choices.concat(byProducts(['barrack']))
            choices = choices.concat(byProducts(['suburb']))
        }
        return choices
    }
    getUnitCap(state) {
        let isLargeMap = isCurrentGridLargeForSimpleEconomy()
        let unitsPerTownCap = !isLargeMap ?
            SIMPLE_ECONOMY_UNITS_PER_TOWN_CAP :
            SIMPLE_ECONOMY_LARGE_MAP_UNITS_PER_TOWN_CAP
        let maxUnitCap = !isLargeMap ?
            SIMPLE_ECONOMY_MAX_UNIT_CAP : SIMPLE_ECONOMY_LARGE_MAP_MAX_UNIT_CAP
        return Math.max(
            AI_ECONOMY_ADVANCED_UNIT_THRESHOLD,
            Math.min(
                maxUnitCap,
                state.towns.length * unitsPerTownCap))
    }
    // Even barrack army: the barrack-product choices keep their slots in `choices` but are
    // reordered so the class with the fewest live + in-production units comes first (ties by
    // `productOrder`). A barrack drops its noob choice while it has a barrack product on offer.
    // With a live barrack, town noobs stop at `noobCap` live + in-production noobs, so the rest
    // of the unit cap stays free for barrack units.
    mixBarrackUnitChoices(state, choices, productOrder, noobCap = Infinity) {
        let countUnits = function(product) {
            let unitClass = production[product].class
            return typeof unitClass != 'function' ? 0 : state.units.filter(function(unit) {
                return unit instanceof unitClass
            }).length
        }
        let noobs = countUnits('noob')
        let counts = {}
        for (let i = 0; i < AI_BARRACK_UNIT_PRODUCTS.length; ++i) {
            counts[AI_BARRACK_UNIT_PRODUCTS[i]] = countUnits(AI_BARRACK_UNIT_PRODUCTS[i])
        }
        let producers = state.towns.concat(state.barracks)
        for (let i = 0; i < producers.length; ++i) {
            let producer = producers[i]
            if (!producer.isPreparingUnit || !producer.unitProduction) {
                continue
            }
            if (producer.unitProduction.name == 'noob') {
                ++noobs
            }
            else if (counts[producer.unitProduction.name] !== undefined) {
                ++counts[producer.unitProduction.name]
            }
        }
        let isBarrackUnit = function(choice) {
            return AI_BARRACK_UNIT_PRODUCTS.includes(choice.product)
        }
        let noobsCapped = state.barracks.length > 0 && noobs >= noobCap
        choices = choices.filter(function(choice) {
            if (choice.product != 'noob') {
                return true
            }
            if (noobsCapped) {
                return false
            }
            return choice.producer.name != 'barrack' || !choices.some(function(other) {
                return other.producer === choice.producer && isBarrackUnit(other)
            })
        })
        let mixed = choices.filter(isBarrackUnit).sort(function(left, right) {
            return counts[left.product] - counts[right.product] ||
                productOrder.indexOf(left.product) - productOrder.indexOf(right.product) ||
                left.cost - right.cost
        })
        return choices.map(function(choice) {
            return isBarrackUnit(choice) ? mixed.shift() : choice
        })
    }
    chooseEconomyProductions(state) {
        let byProducts = function(products) {
            return state.productionChoices.filter(function(choice) {
                return products.includes(choice.product)
            }).sort(function(left, right) {
                return products.indexOf(left.product) -
                        products.indexOf(right.product) ||
                    left.cost - right.cost
            })
        }
        let unitChoices = this.mixBarrackUnitChoices(
            state, byProducts(AI_UNIT_PRODUCTS), AI_UNIT_PRODUCTS)
        if (state.units.length == 0) {
            return unitChoices
        }

        let farmCount = state.farms.length + state.pendingFarms.length
        let growthPriority = farmCount < state.towns.length ?
            ['farm', 'suburb'] : ['suburb', 'farm']
        let choices = byProducts(growthPriority)
        if (state.barracks.length + state.pendingBarracks.length == 0) {
            choices = choices.concat(byProducts(['barrack']))
        }
        return choices.concat(unitChoices)
    }
    startEconomyProduction(choice) {
        if (!choice || !choice.producer.prepare(choice.product)) {
            return false
        }
        let activeProduction = choice.producer.activeProduction
        // A unit prepare() leaves activeProduction alone: a building production still armed there
        // (Town.sendInstructions re-arms it while gold covers another) is not this choice and would
        // be placed without a gold check.
        if (!activeProduction || activeProduction.isEmpty() ||
                activeProduction.name != choice.product) {
            return true
        }
        let available = activeProduction.availableHexagons || []
        let validCells = []
        let legalCoords = []
        for (let i = 0; i < available.length; ++i) {
            let cell = grid.getCell(available[i].coord)
            if (activeProduction.canCreateOnCell(cell, choice.producer)) {
                validCells.push(cell)
                // Take the coord from the hexagon: test grids return cells without one.
                legalCoords.push({x: available[i].coord.x, y: available[i].coord.y})
            }
        }
        this.lastProductionCells = {
            candidates: available.map(hexagon => ({x: hexagon.coord.x, y: hexagon.coord.y})),
            legal: legalCoords
        }
        if (AI_UNIT_PRODUCTS.includes(choice.product) &&
                this.aiInitialTownCount == AI_ECONOMY_MULTI_TOWN_THRESHOLD) {
            let targets = []
            let playerIndexForThis = this.getPlayerIndex()
            if (typeof players != 'undefined') {
                for (let playerIndex = 1; playerIndex < players.length; ++playerIndex) {
                    if (playerIndex == playerIndexForThis || !players[playerIndex] ||
                            players[playerIndex].isNeutral || players[playerIndex].isLost) {
                        continue
                    }
                    for (let town of players[playerIndex].towns) {
                        if (!town.killed) {
                            targets.push(town.coord)
                        }
                    }
                }
            }
            validCells.sort((left, right) => {
                let nearestDistance = cell => targets.reduce(
                    (distance, target) => Math.min(
                        distance,
                        this.getActionRankingDistance(cell.coord, target)),
                    Infinity)
                return nearestDistance(left) - nearestDistance(right)
            })
        }
        if (validCells.length) {
            choice.producer.sendInstructions(validCells[0])
            return true
        }
        choice.producer.removeSelect()
        return false
    }
    spendEconomyGold() {
        let choices = this.chooseEconomyProductions(this.inspectEconomy())
        for (let i = 0; i < choices.length; ++i) {
            if (this.startEconomyProduction(choices[i])) {
                return true
            }
        }
        return false
    }
    spendWarGold() {
        let choices = this.chooseWarProductions(this.inspectEconomy())
        for (let i = 0; i < choices.length; ++i) {
            if (this.startEconomyProduction(choices[i])) {
                return true
            }
        }
        return false
    }
    // Net income once every pending production is done: pending farms +4, pending barracks -2,
    // units in production pay their salary.
    getProjectedIncome(state) {
        let income = this.income
        for (let i = 0; i < state.pendingFarms.length; ++i) {
            income += Farm.income
        }
        for (let i = 0; i < state.pendingBarracks.length; ++i) {
            income += Barrack.income
        }
        let producers = state.towns.concat(state.barracks)
        for (let i = 0; i < producers.length; ++i) {
            if (producers[i].isPreparingUnit && production[producers[i].unitProduction.name]) {
                income -= production[producers[i].unitProduction.name].class.salary
            }
        }
        return income
    }
    // Every surplus purchase in spend-down order: (1) units in the TASK-556 mix, (2) barracks,
    // (3) farms, (4) suburbs, (5) units the mix leaves out. Each option says whether it passes
    // the cheap checks and, if not, why. Building cells are only searched when the purchase is
    // tried; `noCellKeys` maps the town/product pairs already found without a legal cell this
    // turn to the cells that were checked.
    getSpendDownOptions(noCellKeys) {
        let state = this.inspectEconomy()
        let projectedIncome = this.getProjectedIncome(state)
        let options = []
        let addOption = (producer, product, reason, cells) => {
            options.push({
                producer: producer,
                product: product,
                cost: production[product].cost,
                legal: !reason,
                reason: reason || null,
                candidateCells: cells ? cells.candidates : null,
                legalCells: cells ? cells.legal : null,
                choice: {producer: producer, product: product, cost: production[product].cost}
            })
        }

        let unitCap = this.getUnitCap(state)
        let producers = state.towns.concat(state.barracks)
        let unitsWithProduction = state.units.length + producers.filter(function(producer) {
            return producer.isPreparingUnit
        }).length
        let unitProducts = state.units.length >= AI_ECONOMY_ADVANCED_UNIT_THRESHOLD ?
            ['catapult', 'normchel', 'KOHb', 'archer', 'noob'] : AI_UNIT_PRODUCTS
        let unitChoices = this.mixBarrackUnitChoices(state, state.productionChoices.filter(
            function(choice) {
                return unitProducts.includes(choice.product)
            }).sort(function(left, right) {
                return unitProducts.indexOf(left.product) - unitProducts.indexOf(right.product) ||
                    left.cost - right.cost
            }), unitProducts, Math.ceil(unitCap / 2))
        let unitReason = function(producer, product) {
            let offered = state.productionChoices.some(function(choice) {
                return choice.producer === producer && choice.product == product
            })
            if (!offered) {
                if (producer.isBadlyDamaged) {
                    return 'producer badly damaged'
                }
                if (producer.isPreparingUnit) {
                    return 'producer busy'
                }
                return this.gold < production[product].cost ? 'unaffordable' : 'salary guard'
            }
            if (unitsWithProduction >= unitCap) {
                return 'unit cap'
            }
            if (projectedIncome - production[product].class.salary < 0) {
                return 'projected income'
            }
            return null
        }.bind(this)
        let isMixChoice = function(producer, product) {
            return unitChoices.some(function(choice) {
                return choice.producer === producer && choice.product == product
            })
        }
        for (let i = 0; i < unitChoices.length; ++i) {
            if (!unitReason(unitChoices[i].producer, unitChoices[i].product)) {
                addOption(unitChoices[i].producer, unitChoices[i].product, null)
            }
        }
        // Units the TASK-556 mix leaves out (town noobs over the half-cap, barrack noobs while a
        // barrack product is on offer) are still legal: they come last, after the suburbs.
        let fallbackUnits = []
        let addUnitOption = function(producer, product) {
            let reason = unitReason(producer, product)
            if (reason) {
                addOption(producer, product, reason)
            }
            else if (!isMixChoice(producer, product)) {
                fallbackUnits.push({producer: producer, product: product})
            }
        }
        for (let i = 0; i < state.towns.length; ++i) {
            addUnitOption(state.towns[i], 'noob')
        }
        for (let i = 0; i < state.barracks.length; ++i) {
            for (let j = 0; j < AI_UNIT_PRODUCTS.length; ++j) {
                addUnitOption(state.barracks[i], AI_UNIT_PRODUCTS[j])
            }
        }

        let buildingProducts = ['barrack', 'farm', 'suburb']
        for (let k = 0; k < buildingProducts.length; ++k) {
            let product = buildingProducts[k]
            for (let i = 0; i < state.towns.length; ++i) {
                let town = state.towns[i]
                let reason = null
                let cells = null
                if (town.isBadlyDamaged) {
                    reason = 'producer badly damaged'
                }
                else if (this.gold < production[product].cost) {
                    reason = 'unaffordable'
                }
                else if (product == 'barrack' && town.buildings.concat(
                        town.buildingProduction || []).filter(function(building) {
                            return !building.killed && building.name == 'barrack'
                        }).length >= AI_ECONOMY_MAX_BARRACKS_PER_TOWN) {
                    reason = 'barrack cap'
                }
                else if (product == 'barrack' && projectedIncome + Barrack.income <
                        AI_ECONOMY_BARRACK_MIN_PROJECTED_INCOME) {
                    reason = 'projected income'
                }
                else if (noCellKeys.has(getSpendDownCellKey(town, product))) {
                    reason = 'no legal cell'
                    cells = noCellKeys.get(getSpendDownCellKey(town, product))
                }
                addOption(town, product, reason, cells)
            }
        }
        for (let i = 0; i < fallbackUnits.length; ++i) {
            addOption(fallbackUnits[i].producer, fallbackUnits[i].product, null)
        }
        return options
    }
    // Surplus spending, run after the bot's own purchases: while it holds
    // AI_ECONOMY_SPEND_DOWN_GOLD or more, buy the first option of getSpendDownOptions that
    // production accepts. When nothing is left, lastSpendDown.noLegalPurchase keeps the
    // enumerated options with the reason each one is not legal (for a building with no legal
    // cell: the candidate cells checked and an empty legalCells list).
    spendDownGold() {
        let purchases = []
        let options = null
        let noCellKeys = new Map()
        while (this.gold >= AI_ECONOMY_SPEND_DOWN_GOLD) {
            options = this.getSpendDownOptions(noCellKeys)
            let bought = null
            for (let i = 0; i < options.length && !bought; ++i) {
                let option = options[i]
                if (!option.legal) {
                    continue
                }
                let goldBefore = this.gold
                this.lastProductionCells = null
                if (this.startEconomyProduction(option.choice) && this.gold < goldBefore) {
                    bought = option
                    continue
                }
                option.legal = false
                if (AI_UNIT_PRODUCTS.includes(option.product)) {
                    option.reason = 'production refused'
                }
                else {
                    option.reason = 'no legal cell'
                    let cells = this.lastProductionCells || {candidates: [], legal: []}
                    option.candidateCells = cells.candidates
                    option.legalCells = cells.legal
                    noCellKeys.set(getSpendDownCellKey(option.producer, option.product), cells)
                }
            }
            if (!bought) {
                break
            }
            // A new suburb can open farm and barrack cells for its town.
            if (bought.product == 'suburb') {
                noCellKeys.delete(getSpendDownCellKey(bought.producer, 'farm'))
                noCellKeys.delete(getSpendDownCellKey(bought.producer, 'barrack'))
            }
            purchases.push({product: bought.product, producer: bought.producer.name,
                at: bought.producer.coord ?
                    {x: bought.producer.coord.x, y: bought.producer.coord.y} : null})
            options = null
        }
        let noLegalPurchase = this.gold >= AI_ECONOMY_SPEND_DOWN_GOLD
        let coordOf = building => building.coord ? {x: building.coord.x, y: building.coord.y} : null
        // A noLegalPurchase turn also records what its proof is checked against: the unit cap,
        // units + units in production and every live producer.
        let state = noLegalPurchase ? this.inspectEconomy() : null
        this.lastSpendDown = {
            purchases: purchases,
            gold: this.gold,
            unitCap: state ? this.getUnitCap(state) : null,
            unitsWithProduction: state ? state.units.length +
                state.towns.concat(state.barracks).filter(function(producer) {
                    return producer.isPreparingUnit
                }).length : null,
            producers: state ? {
                towns: state.towns.map(coordOf),
                barracks: state.barracks.map(coordOf)
            } : null,
            noLegalPurchase: noLegalPurchase,
            options: !options ? [] : options.map(function(option) {
                return {producer: option.producer.name, at: coordOf(option.producer),
                    product: option.product, cost: option.cost, legal: option.legal,
                    reason: option.reason, candidateCells: option.candidateCells,
                    legalCells: option.legalCells}
            })
        }
        return purchases.length
    }
    spendWarGoldWithinLimit(maxPurchases) {
        let purchases = 0
        while (purchases < maxPurchases) {
            if (!this.spendWarGold()) {
                break
            }
            ++purchases
        }
        return purchases
    }
    getPlayerIndex() {
        return AIPlayerWithEconomy.prototype.getPlayerIndex.call(this)
    }
    getActionRankingDistance(left, right) {
        return AIPlayerWithEconomy.prototype.getActionRankingDistance.call(
            this, left, right)
    }
    getLiveTownCount(player) {
        return AIPlayerWithEconomy.prototype.getLiveTownCount.call(this, player)
    }
    getLiveUnitCount(player) {
        return AIPlayerWithEconomy.prototype.getLiveUnitCount.call(this, player)
    }
    getTownDeficitPressure() {
        return AIPlayerWithEconomy.prototype.getTownDeficitPressure.call(this)
    }
    getUnitAdvantagePressure() {
        return AIPlayerWithEconomy.prototype.getUnitAdvantagePressure.call(this)
    }
    getCommandLimit(fallback) {
        return AIPlayerWithEconomy.prototype.getCommandLimit.call(this, fallback)
    }
    getEnemyTargetsForMovement() {
        return AIPlayerWithEconomy.prototype.getEnemyTargetsForMovement.call(this)
    }
    getCommandTowardEnemy(unit, commands) {
        return AIPlayerWithEconomy.prototype.getCommandTowardEnemy.call(
            this, unit, commands)
    }
    getDirectEnemyPathCommand(unit, commands) {
        if (!this.bestEnemyTargetForAI ||
                !this.bestEnemyTargetForAI.GetCommandNearestToBestTarget) {
            return null
        }
        return this.bestEnemyTargetForAI.GetCommandNearestToBestTarget(
            commands, unit.coord, grid.arr, unit.playerColor)
    }
    getTownAdvantage() {
        if (typeof players == 'undefined') {
            return 0
        }
        let playerIndexForThis = this.getPlayerIndex()
        let ownTowns = this.getLiveTownCount(this)
        let strongestOpponentTowns = 0
        for (let playerIndex = 1; playerIndex < players.length; ++playerIndex) {
            if (playerIndex == playerIndexForThis || players[playerIndex].isNeutral) {
                continue
            }
            strongestOpponentTowns = Math.max(
                strongestOpponentTowns,
                this.getLiveTownCount(players[playerIndex]))
        }
        return ownTowns - strongestOpponentTowns
    }
    findUnitAttackCommand(unit) {
        let commands = unit.getAvailableCommands()
        let zeroHpTownShot = findZeroHpTownShotCommand(unit, commands)
        if (zeroHpTownShot) {
            return zeroHpTownShot
        }
        let playerIndex = this.getPlayerIndex()
        let bestCommand = null
        let bestScore = -Infinity
        for (let i = 0; i < commands.length; ++i) {
            let command = commands[i]
            let cell = grid.arr[command.destinationCoord.x] &&
                grid.arr[command.destinationCoord.x][command.destinationCoord.y]
            if (!cell || !unit.canHitSomethingOnCell ||
                    !unit.canHitSomethingOnCell(cell)) {
                continue
            }
            let score = 0
            // A demon on its live portal is hit instead of the portal.
            let portalShielded = unit.interaction && unit.interaction.demonShieldsPortal &&
                unit.interaction.demonShieldsPortal(cell, unit)
            if (!portalShielded && cell.building && cell.building.notEmpty &&
                    cell.building.notEmpty() &&
                    cell.building.playerColor != playerIndex) {
                score += cell.building.name == 'town' ? 10000 : 5000
                score -= cell.building.hp || 0
            }
            if (cell.unit && cell.unit.notEmpty && cell.unit.notEmpty() &&
                    cell.unit.playerColor != playerIndex) {
                score += 1000
                score -= cell.unit.hp || 0
            }
            if (score > bestScore) {
                bestScore = score
                bestCommand = command
            }
        }
        return bestCommand
    }
    unitDoMoves(unit, remainingActions = Infinity) {
        let usedActions = 0
        while (unit.moves > 0 && unit.isMyTurn !== false &&
                usedActions < remainingActions) {
            const movesBefore = unit.moves
            let attackCommand = this.findUnitAttackCommand(unit)
            if (attackCommand) {
                let cell = grid.arr[attackCommand.destinationCoord.x][attackCommand.destinationCoord.y]
                unit.sendInstructions(cell)
                assert(movesBefore - unit.moves > 0)
                ++usedActions
                break
            }
            let isLargeMap = isCurrentGridLargeForSimpleEconomy()
            let commandFallback = !isLargeMap ?
                Infinity : SIMPLE_ECONOMY_DEFAULT_COMMAND_LIMIT
            let moveCommands = getAiMoveCommands(unit).slice(
                0, getAiCommandLimit(commandFallback))
            let shouldPathDirectly = typeof gameRound != 'undefined' &&
                gameRound >= SIMPLE_ECONOMY_STALEMATE_PATH_ROUND &&
                (isLargeMap || this.getTownAdvantage() >= 0)
            let command = shouldPathDirectly ?
                this.getDirectEnemyPathCommand(unit, moveCommands) : null
            if (!command && (isLargeMap ||
                    (this.getTownAdvantage() > 0 && this.getLiveTownCount(this) >= 5))) {
                command = this.getCommandTowardEnemy(unit, moveCommands)
            }
            if (!command) {
                command = this.bestEnemyTargetForAI.GetCommandNearestToBestTarget(
                    moveCommands, unit.coord, grid.arr, unit.playerColor)
            }
            if (!command) {
                break
            }
            assert(command.whoDoCommandCoord.x == unit.coord.x &&
                command.whoDoCommandCoord.y == unit.coord.y)
            unit.sendInstructions(grid.arr[command.destinationCoord.x][command.destinationCoord.y])
            if (movesBefore == unit.moves) {
                break
            }
            ++usedActions
        }
        return usedActions
    }
    playCombatActions() {
        let actionFallback = getCurrentGridCellCount() <= 500 ?
            Infinity : SIMPLE_ECONOMY_DEFAULT_ACTION_LIMIT
        let remainingActions = getAiActionLimit(actionFallback)
        if (this.getLiveTownCount(this) >= AI_ECONOMY_MULTI_TOWN_THRESHOLD ||
                this.getTownAdvantage() >= 3) {
            remainingActions = Math.max(
                remainingActions, AI_ECONOMY_MULTI_TOWN_ACTION_LIMIT)
        }
        for (let cycle = 0; cycle < this.units.length; ++cycle) {
            if (remainingActions <= 0) {
                break
            }
            if (this.units[cycle].killed) {
                this.units.splice(cycle--, 1)
                continue
            }
            if (this.units[cycle].moves == 0 ||
                    this.units[cycle].isMyTurn === false) {
                continue
            }
            remainingActions -= this.unitDoMoves(this.units[cycle], remainingActions)
        }
    }
    // TASK-1887: an own live town stands on a cell sudden death floods within
    // AI_ECONOMY_FLOOD_SAVING_ROUNDS rounds (suddenDeathFloodRound, the flood's own layer rule).
    isOwnTownFloodingSoon() {
        if (typeof gameRound != 'number' || !grid || !grid.arr) {
            return false
        }
        return this.inspectEconomy().towns.some(town => town.coord &&
            suddenDeathFloodRound(town.coord.x, town.coord.y) - gameRound <=
                AI_ECONOMY_FLOOD_SAVING_ROUNDS)
    }
    play() {
        if (this.aiInitialTownCount === undefined) {
            this.aiInitialTownCount = this.getLiveTownCount(this)
        }
        // TASK-1887: gold is kept while sudden death is about to flood an own town.
        if (this.isOwnTownFloodingSoon()) {
            this.playCombatActions()
            this.vacateProducerHexes()
            return
        }
        if (this.economyMode == 'war') {
            let economyState = this.inspectEconomy()
            let purchaseLimit = economyState.towns.length > 1 ?
                AI_ECONOMY_PRE_MOVE_PURCHASE_LIMIT : 1
            this.spendWarGoldWithinLimit(purchaseLimit)
        }
        else {
            this.spendEconomyGold()
        }
        this.spendDownGold()
        this.playCombatActions()
        this.vacateProducerHexes()
    }
    chooseAiTarget(targets) {
        return chooseAiTargetByPriority(targets, 3)
    }
    shouldReinforce(round, unitCount) {
        return round % 6 == 0 && unitCount < 5
    }
}

// A fortress garrison: the economy bot's purchases and combat priorities, but every unit command
// stays inside the defended area x <= defendedMaxX along its whole route (the move way's parent
// chain, which is the path the unit actually walks). A unit on an intact own tower holds it and
// only shoots; once the tower falls it may move inside the area. Melee attacks need the route
// and the target hex inside; a ranged shot that does not move the unit may target any hex.
// Recruits come only from producers inside the area. With no legal command a unit waits.
class TutorialDefenderAiPlayer extends SimpleAiPlayerWithEconomy {
    static defendedMaxX = 5
    isInsideDefendedArea(coord) {
        return coord.x <= TutorialDefenderAiPlayer.defendedMaxX
    }
    isOnIntactOwnTower(unit) {
        let building = grid.getBuilding(unit.coord)
        return !!(building && building.name == 'tower' && !building.killed &&
            building.playerColor === unit.playerColor)
    }
    isStationaryShot(unit, coord) {
        let interaction = unit.interaction
        return interaction instanceof InteractionWithRangeUnit &&
            !interaction.cantRangeInteract(coord, unit) &&
            unit.canHitSomethingOnCell(grid.getCell(coord))
    }
    // Hexes walked from the unit to `coord`, `coord` included, along the unit's current move way.
    getCommandRoute(unit, coord) {
        let way = unit.interaction.way
        let route = []
        let current = {x: coord.x, y: coord.y}
        for (let steps = 0; !areCoordsEqual(current, unit.coord); ++steps) {
            let parent = way.getParent(current)
            if (!parent || areCoordsEqual(parent, current) || steps > grid.arr.length * grid.arr[0].length) {
                return null
            }
            route.unshift(current)
            current = {x: parent.x, y: parent.y}
        }
        return route
    }
    isDefendedCommand(unit, command) {
        let to = command.destinationCoord
        if (areCoordsEqual(to, unit.coord) || this.isStationaryShot(unit, to)) {
            return true
        }
        if (this.isOnIntactOwnTower(unit)) {
            return false
        }
        let route = this.getCommandRoute(unit, to)
        return !!route && route.every(coord => this.isInsideDefendedArea(coord))
    }
    // Runs an inherited decision with the unit's command lists narrowed to defended commands
    // (nested decisions, e.g. unitDoMoves -> findUnitAttackCommand, reuse the outer narrowing).
    withDefendedCommands(unit, decide) {
        if (Object.prototype.hasOwnProperty.call(unit, 'getAvailableCommands')) {
            return decide()
        }
        let ownCommands = unit.getAvailableCommands
        let ownMoveCommands = unit.getAvailableMoveCommands
        unit.getAvailableCommands = () => ownCommands.call(unit)
            .filter(command => this.isDefendedCommand(unit, command))
        unit.getAvailableMoveCommands = () => ownMoveCommands.call(unit)
            .filter(command => this.isDefendedCommand(unit, command))
        try {
            return decide()
        }
        finally {
            delete unit.getAvailableCommands
            delete unit.getAvailableMoveCommands
        }
    }
    findUnitAttackCommand(unit) {
        return this.withDefendedCommands(unit, () => super.findUnitAttackCommand(unit))
    }
    unitDoMoves(unit, remainingActions = Infinity) {
        return this.withDefendedCommands(unit, () => super.unitDoMoves(unit, remainingActions))
    }
    getProducerHexExitCommand(unit) {
        return this.withDefendedCommands(unit, () => super.getProducerHexExitCommand(unit))
    }
    addProductionChoices(choices, producer, products) {
        if (!producer.coord || this.isInsideDefendedArea(producer.coord)) {
            super.addProductionChoices(choices, producer, products)
        }
    }
}

function weightedRandomIndex(weights) {
    assert(weights.length > 0)
    let total = 0.0
    for (let i = 0; i < weights.length; ++i) {
        total += weights[i]
    }
    const threshold = Math.random() * total
    let cumulative = 0.0
    for (let i = 0; i < weights.length; i++) {
        cumulative += weights[i]
        if (threshold < cumulative) {
            return i
        }
    }
    return weights.length - 1
}

function softmaxRandomIndex(arr) {
    const max = Math.max(...arr)
    return weightedRandomIndex(arr.map(x => Math.exp(x - max)))
}

function sampleByTemperature(values, temperature) {
    assert(temperature > 0.0)
    return softmaxRandomIndex(values.map(value => value / temperature))
}

// Zero is greedy play; positive values enable exploration during self-play.
let selfPlayTemperature = 0.0
const AI_MODEL_EQUIVALENT_SCORE_MARGIN = 0.0
let aiModelChoiceStats = {
    modelChoices: 0,
    equivalentChoiceSets: 0,
    maximumEquivalentChoices: 1,
    minimumTopTwoGap: Infinity
}

function selectBestModelIndex(chances) {
    assert(chances.length > 0)
    if (selfPlayTemperature > 0.0) {
        return sampleByTemperature(chances, selfPlayTemperature)
    }
    let maxChance = Math.max(...chances)
    let orderedChances = chances.slice().sort(function(left, right) {
        return right - left
    })
    ++aiModelChoiceStats.modelChoices
    if (orderedChances.length > 1) {
        aiModelChoiceStats.minimumTopTwoGap = Math.min(
            aiModelChoiceStats.minimumTopTwoGap,
            orderedChances[0] - orderedChances[1])
    }
    let maxIndices = []
    for (let i = 0; i < chances.length; ++i) {
        if (maxChance - chances[i] <= AI_MODEL_EQUIVALENT_SCORE_MARGIN) {
            maxIndices.push(i)
        }
    }
    if (maxIndices.length > 1) {
        ++aiModelChoiceStats.equivalentChoiceSets
        aiModelChoiceStats.maximumEquivalentChoices = Math.max(
            aiModelChoiceStats.maximumEquivalentChoices, maxIndices.length)
    }
    return maxIndices.length == 1 ?
        maxIndices[0] : maxIndices[Math.floor(Math.random() * maxIndices.length)]
}

class AIPlayer extends Player {
    constructor(color, gold = 90) {
        super(color, gold)
        this.chosenGrids = []
        this.winningChances = []
    }
    calculateCellsCount(playerColor) {
        let cellsCount = 0
        for (let i = 0; i < grid.arr.length; ++i) {
            for (let j = 0; j < grid.arr[i].length; ++j) {
                cellsCount += grid.arr[i][j].playerColor == playerColor
            }
        }
        return cellsCount
    }
    getWinningChance() {
        return this.getWinningChances([vectoriseGrid()])[0]
    }
    getWinningChances(vectorisedGrids) {
        if (ai_model == null) {
            throw new Error('AI model is not ready; await loadModel() before model-dependent play')
        }
        let predictions = predict(ai_model, vectorisedGrids)
        let result = []
        for (let i = 0; i < predictions.length; ++i) {
            result.push(predictions[i][0])
        }
        return result
    }
    cloneMutableVectorGridForPrediction(mutableGrid) {
        return [
            cloneVectorGridCells(mutableGrid.cells),
            mutableGrid.suddenDeathMetric
        ]
    }
    captureEntityProgressState(entity) {
        if (!entity) {
            return null
        }
        return {
            entity: entity,
            x: entity.coord ? entity.coord.x : null,
            y: entity.coord ? entity.coord.y : null,
            moves: entity.moves,
            hp: entity.hp,
            killed: entity.killed
        }
    }
    hasEntityProgressed(snapshot) {
        if (!snapshot) {
            return false
        }
        let entity = snapshot.entity
        return (entity.coord && (
                entity.coord.x != snapshot.x ||
                entity.coord.y != snapshot.y)) ||
            entity.moves != snapshot.moves ||
            entity.hp != snapshot.hp ||
            entity.killed != snapshot.killed
    }
    captureCommandProgressState(command) {
        if (!command || command.type == 'economy' ||
                !command.whoDoCommandCoord || !command.destinationCoord ||
                typeof grid == 'undefined' || !grid.getCell) {
            return null
        }
        let source = getAiCommandCell(command.whoDoCommandCoord)
        let destination = getAiCommandCell(command.destinationCoord)
        return {
            sourceUnit: this.captureEntityProgressState(source && source.unit),
            destinationUnit: this.captureEntityProgressState(
                destination && destination.unit),
            destinationBuilding: this.captureEntityProgressState(
                destination && destination.building)
        }
    }
    commandMadeAuthoritativeProgress(snapshot) {
        if (!snapshot) {
            return true
        }
        return this.hasEntityProgressed(snapshot.sourceUnit) ||
            this.hasEntityProgressed(snapshot.destinationUnit) ||
            this.hasEntityProgressed(snapshot.destinationBuilding)
    }
    undoCommandSimulation(commands, snapshot) {
        actionManager.undo()
        if (!snapshot) {
            return
        }
        // Undo reconstructs units. Rebind only identities captured before this
        // simulation, immediately after its undo, never arbitrary live occupants.
        for (let state of [snapshot.sourceUnit, snapshot.destinationUnit]) {
            if (!state || state.x === null || state.y === null) {
                continue
            }
            for (let command of commands) {
                if (aiCommandSourceUnits.get(command) === state.entity) {
                    let restoredCell = getAiCommandCell({x: state.x, y: state.y})
                    let restored = restoredCell && restoredCell.unit
                    if (this.units.includes(restored)) {
                        aiCommandSourceUnits.set(command, restored)
                    }
                }
            }
        }
    }
    scoreActionCommandsWithFastVectorGrid(commands, applyCommand) {
        let validCommands = []
        let vectorisedGrids = []
        if (commands.length == 0) {
            return {commands: validCommands, chances: []}
        }
        let baselineVectorGrid = this.candidateScoringGrid ? null : vectoriseGrid()
        let mutableGrid = this.candidateScoringGrid ||
            createMutableVectorGrid(baselineVectorGrid)
        for (let i = 0; i < commands.length; ++i) {
            let applied = null
            let previousAction = actionManager.lastAction
            let progressState = this.captureCommandProgressState(commands[i])
            try {
                if (!applyCommand.call(this, commands[i])) {
                    continue
                }
                if (!this.commandMadeAuthoritativeProgress(progressState)) {
                    continue
                }
                applied = applyFastAction(mutableGrid, commands[i])
                validCommands.push(commands[i])
                vectorisedGrids.push(
                    this.cloneMutableVectorGridForPrediction(mutableGrid))
            }
            finally {
                if (applied) {
                    undoFastAction(mutableGrid, applied)
                }
                // A rejected/no-progress command may not have started an action.
                // In that case undo would remove the last selected real action.
                if (actionManager.lastAction !== previousAction) {
                    this.undoCommandSimulation(commands, progressState)
                }
            }
        }
        return {
            commands: validCommands,
            chances: validCommands.length == 0 ?
                [] : this.getWinningChances(vectorisedGrids)
        }
    }
    getActionCommands() {
        let commands = []
        for (let i = 0; i < this.units.length; ++i) {
            let unit = this.units[i]
            if (unit.killed || unit.moves == 0 || !unit.isMyTurn) {
                continue
            }
            unit.select()
            let available = unit.getAvailableCommands()
            for (let j = 0; j < available.length; ++j) {
                commands.push(available[j])
            }
        }
        return commands
    }
    selectBestCommand() {
        let commands = []
        for (let i = 0; i < this.units.length; ++i) {
            if (this.units[i].killed || this.units[i].moves == 0) {
                continue
            }
            let available = this.units[i].getAvailableCommands()
            for (let j = 0; j < available.length; ++j) {
                if (!available[j] || typeof available[j] != 'object') {
                    continue
                }
                if (!aiCommandSourceUnits.has(available[j])) {
                    aiCommandSourceUnits.set(available[j], this.units[i])
                }
                commands.push(available[j])
            }
        }
        let scored = this.scoreActionCommandsWithFastVectorGrid(
            commands,
            function(command) {
                return applyLiveAiCommandUnit(this, command)
            })
        let foundCommands = scored.commands
        if (foundCommands.length == 0) {
            return [null, -1.0]
        }
        let foundChances = scored.chances
        assert(foundChances.length == foundCommands.length)
        let maxIndex = selectBestModelIndex(foundChances)
        return [foundCommands[maxIndex], foundChances[maxIndex]]
    }
    doActions() {
        // The cache belongs to this synchronous turn only. Standalone selectors
        // still take a fresh snapshot, and exceptions cannot leak a stale cache.
        this.candidateScoringGrid = createMutableVectorGrid(vectoriseGrid())
        try {
            const hardLimit = getAiActionLimit(150)
            let initial = this.cloneMutableVectorGridForPrediction(
                this.candidateScoringGrid)
            this.chosenGrids.push(initial)
            this.winningChances.push(this.getWinningChances([initial])[0])
            let unitsLength = this.units.length
            for (let i = 0; i < hardLimit; ++i) {
                let [bestCommand, chance] = this.selectBestCommand()
                if (!bestCommand) {
                    return
                }
                if (!applyLiveAiCommandUnit(this, bestCommand)) {
                    continue
                }
                // The selected action has already changed the authoritative grid.
                // Retain its fast update for the next selection.
                applyFastAction(this.candidateScoringGrid, bestCommand)
                this.candidateScoringGrid.appliedFastActions.pop()
                this.chosenGrids.push(this.cloneMutableVectorGridForPrediction(
                    this.candidateScoringGrid))
                this.winningChances.push(chance)
                this.updateUnits()
                assert(unitsLength == this.units.length)
            }
            console.log('player reached hard limit')
        }
        finally {
            this.candidateScoringGrid = null
        }
    }
    nextTurn() {
        super.nextTurn()
        if (gameSettings.testAI || gameSettings.withAI) {
            this.doActions()
        }
    }
    chooseAiTarget(targets) {
        return chooseAiTargetByPriority(targets, 1)
    }
    shouldReinforce() {
        return false
    }
}

class AIPlayerWithEconomy extends AIPlayer {
    nextTurn() {
        if (this.aiInitialTownCount === undefined) {
            this.aiInitialTownCount = this.getLiveTownCount(this)
        }
        super.nextTurn()
    }
    calculateCellsCount(playerColor) {
        let cellsCount = 0
        if (typeof players == 'undefined') {
            return cellsCount
        }
        for (let playerIndex = 0; playerIndex < players.length; ++playerIndex) {
            let player = players[playerIndex]
            if (!player || player.isNeutral) {
                continue
            }
            for (let townIndex = 0; townIndex < player.towns.length; ++townIndex) {
                if (!player.towns[townIndex].killed &&
                        player.towns[townIndex].playerColor == playerColor) {
                    ++cellsCount
                }
            }
            for (let unitIndex = 0; unitIndex < player.units.length; ++unitIndex) {
                if (!player.units[unitIndex].killed &&
                        player.units[unitIndex].playerColor == playerColor) {
                    ++cellsCount
                }
            }
        }
        return cellsCount
    }
    getPlayerIndex() {
        if (typeof players == 'undefined') {
            return typeof whooseTurn == 'undefined' ? -1 : whooseTurn
        }
        return players.indexOf(this)
    }
    inspectEconomy() {
        return SimpleAiPlayerWithEconomy.prototype.inspectEconomy.call(this)
    }
    addProductionChoices(choices, producer, products) {
        return SimpleAiPlayerWithEconomy.prototype.addProductionChoices.call(
            this, choices, producer, products)
    }
    chooseWarProductions(state) {
        let byProducts = function(products) {
            return state.productionChoices.filter(function(choice) {
                return products.includes(choice.product)
            }).sort(function(left, right) {
                return products.indexOf(left.product) -
                        products.indexOf(right.product) ||
                        left.cost - right.cost
            })
        }
        let liveOpponentCount = 0
        if (typeof players != 'undefined') {
            let playerIndexForThis = this.getPlayerIndex()
            for (let playerIndex = 1; playerIndex < players.length; ++playerIndex) {
                if (playerIndex != playerIndexForThis && players[playerIndex] &&
                        !players[playerIndex].isNeutral && !players[playerIndex].isLost) {
                    ++liveOpponentCount
                }
            }
        }
        if (liveOpponentCount > 1 &&
                state.units.length < AI_ECONOMY_MULTIPLAYER_NOOB_THRESHOLD) {
            let choices = byProducts(['noob'])
            if (state.barracks.length + state.pendingBarracks.length == 0) {
                choices = choices.concat(byProducts(['barrack']))
            }
            return choices.concat(byProducts(['archer', 'KOHb', 'suburb']))
        }
        const expandedProducts =
            state.units.length >= AI_ECONOMY_ADVANCED_UNIT_THRESHOLD ?
            ['catapult', 'normchel', 'KOHb', 'archer', 'noob'] :
            ['noob', 'archer', 'KOHb', 'normchel', 'catapult']
        let choices = byProducts(expandedProducts)
        let barrackCapacity = state.barracks.length + state.pendingBarracks.length
        if (state.units.length >= AI_ECONOMY_ADVANCED_UNIT_THRESHOLD &&
                barrackCapacity < state.towns.length) {
            choices = choices.concat(byProducts(['barrack', 'suburb']))
        }
        return choices
    }
    startEconomyProduction(choice) {
        return SimpleAiPlayerWithEconomy.prototype.startEconomyProduction.call(this, choice)
    }
    spendWarGold() {
        return SimpleAiPlayerWithEconomy.prototype.spendWarGold.call(this)
    }
    getEnemyTargetsForActionRanking() {
        let targets = []
        if (typeof players == 'undefined') {
            return targets
        }
        let playerIndexForThis = this.getPlayerIndex()
        let primaryOpponentIndex = this.constructor &&
            this.constructor.name == 'AIPlayerWithEconomy' ?
            this.getPrimaryOpponentIndex() : -1
        for (let playerIndex = 1; playerIndex < players.length; ++playerIndex) {
            if (playerIndex == playerIndexForThis || !players[playerIndex] ||
                    players[playerIndex].isNeutral || players[playerIndex].isLost) {
                continue
            }
            let enemy = players[playerIndex]
            for (let i = 0; i < enemy.units.length; ++i) {
                if (!enemy.units[i].killed) {
                    targets.push({
                        coord: enemy.units[i].coord,
                        kind: 'unit',
                        opponentIndex: playerIndex,
                        primaryOpponent: playerIndex == primaryOpponentIndex
                    })
                }
            }
            for (let i = 0; i < enemy.towns.length; ++i) {
                if (!enemy.towns[i].killed) {
                    targets.push({
                        coord: enemy.towns[i].coord,
                        kind: 'town',
                        opponentIndex: playerIndex,
                        primaryOpponent: playerIndex == primaryOpponentIndex
                    })
                }
            }
        }
        return targets
    }
    getActionRankingDistance(left, right) {
        return Math.max(
            Math.abs(left.x - right.x),
            Math.abs(left.y - right.y),
            Math.abs(left.x + left.y - right.x - right.y)
        )
    }
    getLiveTownCount(player) {
        if (!player || !player.towns) {
            return 0
        }
        let count = 0
        for (let i = 0; i < player.towns.length; ++i) {
            if (!player.towns[i].killed) {
                ++count
            }
        }
        return count
    }
    getLiveUnitCount(player) {
        if (!player || !player.units) {
            return 0
        }
        let count = 0
        for (let i = 0; i < player.units.length; ++i) {
            if (!player.units[i].killed) {
                ++count
            }
        }
        return count
    }
    getPrimaryOpponentIndex() {
        if (typeof players == 'undefined') {
            return -1
        }
        let playerIndexForThis = this.getPlayerIndex()
        let ownTowns = this.towns.filter(function(town) {
            return !town.killed
        })
        let bestOpponentIndex = -1
        let bestScore = Infinity
        for (let playerIndex = 1; playerIndex < players.length; ++playerIndex) {
            if (playerIndex == playerIndexForThis || !players[playerIndex] ||
                    players[playerIndex].isNeutral || players[playerIndex].isLost) {
                continue
            }
            let opponent = players[playerIndex]
            let nearestTownDistance = Infinity
            for (let ownIndex = 0; ownIndex < ownTowns.length; ++ownIndex) {
                for (let townIndex = 0; townIndex < opponent.towns.length; ++townIndex) {
                    if (!opponent.towns[townIndex].killed) {
                        nearestTownDistance = Math.min(
                            nearestTownDistance,
                            this.getActionRankingDistance(
                                ownTowns[ownIndex].coord,
                                opponent.towns[townIndex].coord))
                    }
                }
            }
            if (!Number.isFinite(nearestTownDistance)) {
                nearestTownDistance = 0
            }
            let score = nearestTownDistance * 100 +
                this.getLiveTownCount(opponent) * 20 +
                this.getLiveUnitCount(opponent) * 3 +
                playerIndex
            if (score < bestScore) {
                bestScore = score
                bestOpponentIndex = playerIndex
            }
        }
        return bestOpponentIndex
    }
    getTownDeficitPressure() {
        if (typeof players == 'undefined') {
            return 0
        }
        let playerIndexForThis = this.getPlayerIndex()
        let ownTowns = this.getLiveTownCount(this)
        let strongestOpponentTowns = 0
        for (let playerIndex = 1; playerIndex < players.length; ++playerIndex) {
            if (playerIndex == playerIndexForThis || players[playerIndex].isNeutral) {
                continue
            }
            strongestOpponentTowns = Math.max(
                strongestOpponentTowns,
                this.getLiveTownCount(players[playerIndex]))
        }
        return Math.max(0, strongestOpponentTowns - ownTowns)
    }
    getUnitAdvantagePressure() {
        if (typeof players == 'undefined') {
            return 0
        }
        let playerIndexForThis = this.getPlayerIndex()
        let ownUnits = this.getLiveUnitCount(this)
        let strongestOpponentUnits = 0
        for (let playerIndex = 1; playerIndex < players.length; ++playerIndex) {
            if (playerIndex == playerIndexForThis || players[playerIndex].isNeutral) {
                continue
            }
            strongestOpponentUnits = Math.max(
                strongestOpponentUnits,
                this.getLiveUnitCount(players[playerIndex]))
        }
        return Math.max(0, ownUnits - strongestOpponentUnits)
    }
    getEconomyObjectivePolicy() {
        return getAiEconomyModelPolicy(
            this,
            this.getPlayerIndex(),
            this.getActionRankingDistance.bind(this))
    }
    getEnemyTownTargetScore() {
        return this.getEconomyObjectivePolicy().enemyTownTargetScore
    }
    shouldUseTargetPriorityMovement() {
        return this.getEconomyObjectivePolicy().useTargetPriorityMovement
    }
    getTownAdvantage() {
        return SimpleAiPlayerWithEconomy.prototype.getTownAdvantage.call(this)
    }
    getDirectEnemyPathCommand(unit, commands) {
        return SimpleAiPlayerWithEconomy.prototype.getDirectEnemyPathCommand.call(
            this, unit, commands)
    }
    findUnitAttackCommand(unit) {
        return SimpleAiPlayerWithEconomy.prototype.findUnitAttackCommand.call(
            this, unit)
    }
    unitDoMoves(unit, remainingActions = Infinity) {
        return SimpleAiPlayerWithEconomy.prototype.unitDoMoves.call(
            this, unit, remainingActions)
    }
    getActionLimit(fallback) {
        let limit = getAiActionLimit(fallback)
        if (typeof gameRound != 'undefined' &&
                gameRound >= AI_ECONOMY_STALEMATE_ROUND) {
            limit = Math.max(limit, AI_ECONOMY_STALEMATE_ACTION_LIMIT)
        }
        if (this.getLiveTownCount(this) >= AI_ECONOMY_MULTI_TOWN_THRESHOLD) {
            limit = Math.max(limit, AI_ECONOMY_MULTI_TOWN_ACTION_LIMIT)
        }
        return limit
    }
    getCommandLimit(fallback) {
        return getAiCommandLimit(fallback)
    }
    getEnemyTargetsForMovement() {
        if (this.prioritizedTargetsForTurn) {
            return this.prioritizedTargetsForTurn
        }
        let targets = []
        if (typeof players == 'undefined') {
            return targets
        }
        let playerIndexForThis = this.getPlayerIndex()
        let primaryOpponentIndex = this.constructor &&
            this.constructor.name == 'AIPlayerWithEconomy' ?
            this.getPrimaryOpponentIndex() : -1
        for (let playerIndex = 1; playerIndex < players.length; ++playerIndex) {
            if (playerIndex == playerIndexForThis || !players[playerIndex] ||
                    players[playerIndex].isNeutral || players[playerIndex].isLost) {
                continue
            }
            let opponent = players[playerIndex]
            for (let i = 0; i < opponent.towns.length; ++i) {
                if (!opponent.towns[i].killed) {
                    targets.push({
                        coord: opponent.towns[i].coord,
                        kind: 'town',
                        opponentIndex: playerIndex,
                        primaryOpponent: playerIndex == primaryOpponentIndex,
                        threatensTown: false
                    })
                }
            }
            for (let i = 0; i < opponent.units.length; ++i) {
                if (!opponent.units[i].killed) {
                    let threatensTown = false
                    for (let j = 0; j < this.towns.length; ++j) {
                        if (!this.towns[j].killed &&
                            this.getActionRankingDistance(
                                opponent.units[i].coord, this.towns[j].coord) <=
                                    AI_ECONOMY_TOWN_THREAT_DISTANCE) {
                            threatensTown = true
                            break
                        }
                    }
                    targets.push({
                        coord: opponent.units[i].coord,
                        kind: 'unit',
                        opponentIndex: playerIndex,
                        primaryOpponent: playerIndex == primaryOpponentIndex,
                        threatensTown: threatensTown
                    })
                }
            }
        }
        if (players[0]) {
            for (let i = 0; i < players[0].towns.length; ++i) {
                if (!players[0].towns[i].killed) {
                    let enemyDistance = Infinity
                    for (let playerIndex = 1; playerIndex < players.length; ++playerIndex) {
                        if (playerIndex == playerIndexForThis || players[playerIndex].isNeutral) {
                            continue
                        }
                        let opponent = players[playerIndex]
                        for (let townIndex = 0; townIndex < opponent.towns.length; ++townIndex) {
                            if (!opponent.towns[townIndex].killed) {
                                enemyDistance = Math.min(enemyDistance,
                                    this.getActionRankingDistance(
                                        players[0].towns[i].coord,
                                        opponent.towns[townIndex].coord))
                            }
                        }
                        for (let unitIndex = 0; unitIndex < opponent.units.length; ++unitIndex) {
                            if (!opponent.units[unitIndex].killed) {
                                enemyDistance = Math.min(enemyDistance,
                                    this.getActionRankingDistance(
                                        players[0].towns[i].coord,
                                        opponent.units[unitIndex].coord))
                            }
                        }
                    }
                    targets.push({
                        coord: players[0].towns[i].coord,
                        kind: 'neutralTown',
                        threatensTown: false,
                        enemyDistance: enemyDistance
                    })
                }
            }
        }
        this.prioritizedTargetsForTurn = targets
        return targets
    }
    getCommandTowardEnemy(unit, commands) {
        commands = commands || getAiMoveCommands(unit).slice(
            0, this.getCommandLimit(60))
        if (typeof gameRound != 'undefined' &&
                gameRound >= AI_ECONOMY_STALEMATE_ROUND &&
                this.getUnitAdvantagePressure() > 0 &&
                this.bestEnemyTargetForAI &&
                this.bestEnemyTargetForAI.GetCommandNearestToBestTarget) {
            let pathCommand = this.bestEnemyTargetForAI.GetCommandNearestToBestTarget(
                commands, unit.coord, grid.arr, unit.playerColor)
            if (pathCommand) {
                return pathCommand
            }
        }
        let targets = this.getEnemyTargetsForMovement()
        if (!targets.length) {
            return null
        }
        let bestCommand = null
        let bestScore = -Infinity
        let townDeficitPressure = this.getTownDeficitPressure()
        let unitAdvantagePressure = this.getUnitAdvantagePressure()
        for (let i = 0; i < commands.length; ++i) {
            let command = commands[i]
            let destination = grid.getCell(command.destinationCoord)
            if (destination.unit.notEmpty && destination.unit.notEmpty() &&
                    destination.unit.playerColor == this.getPlayerIndex()) {
                continue
            }
            for (let j = 0; j < targets.length; ++j) {
                let distance = this.getActionRankingDistance(
                    command.destinationCoord, targets[j].coord)
                let enemyTownTargetScore = this.getEnemyTownTargetScore ?
                    this.getEnemyTownTargetScore() : AI_ECONOMY_TOWN_TARGET_SCORE
                let townTargetScore = typeof gameRound != 'undefined' &&
                    gameRound >= AI_ECONOMY_STALEMATE_ROUND ?
                    AI_ECONOMY_STALEMATE_TOWN_TARGET_SCORE :
                    enemyTownTargetScore
                let unitTargetScore = typeof gameRound != 'undefined' &&
                    gameRound >= AI_ECONOMY_STALEMATE_ROUND &&
                    !targets[j].threatensTown ?
                    AI_ECONOMY_STALEMATE_UNIT_TARGET_SCORE :
                    AI_ECONOMY_UNIT_TARGET_SCORE
                let score = -distance +
                    (targets[j].kind == 'town' ? townTargetScore +
                        townDeficitPressure * AI_ECONOMY_TOWN_DEFICIT_TARGET_SCORE +
                        unitAdvantagePressure *
                            AI_ECONOMY_UNIT_ADVANTAGE_TARGET_SCORE : 0) +
                    (targets[j].kind == 'unit' ? unitTargetScore -
                        (!targets[j].threatensTown ?
                            unitAdvantagePressure *
                                AI_ECONOMY_UNIT_ADVANTAGE_UNIT_PENALTY : 0) : 0) +
                    (targets[j].kind == 'neutralTown' ?
                        AI_ECONOMY_NEUTRAL_TOWN_TARGET_SCORE -
                            townDeficitPressure * (this.aiNeedsObjectiveRecovery ?
                                -AI_ECONOMY_TOWN_DEFICIT_NEUTRAL_RECOVERY_SCORE :
                                AI_ECONOMY_TOWN_DEFICIT_NEUTRAL_PENALTY) -
                            unitAdvantagePressure *
                                AI_ECONOMY_UNIT_ADVANTAGE_NEUTRAL_PENALTY : 0) +
                    (targets[j].kind == 'neutralTown' &&
                        Number.isFinite(targets[j].enemyDistance) ?
                        Math.max(
                            0,
                            AI_ECONOMY_NEUTRAL_RACE_DISTANCE -
                                targets[j].enemyDistance) *
                            AI_ECONOMY_NEUTRAL_RACE_SCORE : 0) +
                    (targets[j].threatensTown ?
                        (this.aiNeedsDefensiveFocus ?
                            AI_ECONOMY_DEFENSIVE_THREAT_TARGET_SCORE :
                            (this.aiInitialNeutralTownCount <= 1 ?
                                AI_ECONOMY_SCARCE_OBJECTIVE_THREAT_TARGET_SCORE :
                                AI_ECONOMY_THREAT_TARGET_SCORE)) : 0) +
                    (targets[j].primaryOpponent ?
                        AI_ECONOMY_MULTIPLAYER_PRIMARY_TARGET_BONUS : 0)
                if (score > bestScore) {
                    bestScore = score
                    bestCommand = command
                }
            }
        }
        return bestCommand
    }
    scoreUnitCommandForActionRanking(command, targets) {
        let destination = grid.getCell(command.destinationCoord)
        let score = 100
        let playerIndex = this.getPlayerIndex()
        if ((destination.unit && destination.unit.notEmpty && destination.unit.notEmpty() &&
                destination.unit.playerColor != playerIndex) ||
            (destination.building && destination.building.notEmpty &&
                destination.building.notEmpty() &&
                destination.building.playerColor != playerIndex)) {
            score += 10000
        }
        if (targets.length) {
            let before = Infinity
            let after = Infinity
            for (let i = 0; i < targets.length; ++i) {
                before = Math.min(
                    before,
                    this.getActionRankingDistance(command.whoDoCommandCoord, targets[i].coord))
                after = Math.min(
                    after,
                    this.getActionRankingDistance(command.destinationCoord, targets[i].coord) -
                        (targets[i].kind == 'town' ? 1 : 0))
            }
            score += (before - after) * 50 - after
            if (targets.some(function(target) { return target.primaryOpponent })) {
                let beforePrimary = Infinity
                let afterPrimary = Infinity
                for (let i = 0; i < targets.length; ++i) {
                    if (!targets[i].primaryOpponent) {
                        continue
                    }
                    beforePrimary = Math.min(
                        beforePrimary,
                        this.getActionRankingDistance(
                            command.whoDoCommandCoord, targets[i].coord))
                    afterPrimary = Math.min(
                        afterPrimary,
                        this.getActionRankingDistance(
                            command.destinationCoord, targets[i].coord) -
                            (targets[i].kind == 'town' ? 1 : 0))
                }
                score += (beforePrimary - afterPrimary) *
                    AI_ECONOMY_MULTIPLAYER_PRIMARY_TARGET_BONUS
            }
        }
        if (areCoordsEqual(command.whoDoCommandCoord, command.destinationCoord)) {
            score -= 1000
        }
        return score
    }
    scoreEconomyCommandForActionRanking(command) {
        const productScore = {
            noob: 95,
            archer: 90,
            KOHb: 85,
            normchel: 80,
            catapult: 75,
            barrack: 65,
            farm: 55,
            suburb: 50,
            tower: 35,
            bastion: 30,
            wall: 25
        }
        return productScore[command.product] || 0
    }
    getPrioritizedActionCommands(limit = 48) {
        limit = Math.min(limit, this.getCommandLimit(limit))
        let targets = this.getEnemyTargetsForActionRanking()
        return this.getActionCommands().map(command => {
            let score = command.type == 'economy' ?
                this.scoreEconomyCommandForActionRanking(command) :
                this.scoreUnitCommandForActionRanking(command, targets)
            return {command, score}
        }).sort((left, right) => right.score - left.score)
            .slice(0, limit).map(entry => entry.command)
    }
    getUnitCommands() {
        let commands = []
        for (let i = 0; i < this.units.length; ++i) {
            let unit = this.units[i]
            if (unit.killed || unit.moves == 0 || !unit.isMyTurn) {
                continue
            }
            unit.select()
            let available = unit.getAvailableCommands()
            for (let j = 0; j < available.length; ++j) {
                commands.push(available[j])
            }
        }
        return commands
    }
    getProducerProducts(producer) {
        if (producer.name == 'town') {
            return Object.keys(production)
        }
        return AI_UNIT_PRODUCTS
    }
    getEconomyDestinations(producer, product) {
        if (producer.getAvailableProductionCells) {
            return producer.getAvailableProductionCells(product)
        }
        let configured = production[product]
        if (!configured || configured.production.isUnitProduction()) {
            return []
        }
        let candidate = new configured.production(
            configured.turns, configured.cost, configured.class, product)
        candidate.choose(producer)
        let destinations = []
        let available = candidate.availableHexagons || []
        for (let i = 0; i < available.length; ++i) {
            let coord = available[i].coord
            let cell = grid.getCell(coord)
            if (candidate.canCreateOnCell(cell, producer)) {
                destinations.push({ x: coord.x, y: coord.y })
            }
        }
        return destinations
    }
    getEconomyCommandCategory(product) {
        if (production[product].production.isUnitProduction()) {
            return 'unit-training'
        }
        if (product == 'suburb') {
            return 'suburb-expansion'
        }
        return 'building-placement'
    }
    getEconomyCommands() {
        if (this.economyEnabled === false) return []
        let commands = []
        let producers = this.towns.slice()
        for (let i = 0; i < this.towns.length; ++i) {
            let buildings = this.towns[i].buildings || []
            for (let j = 0; j < buildings.length; ++j) {
                if (buildings[j].name == 'barrack') {
                    producers.push(buildings[j])
                }
            }
        }
        for (let i = 0; i < producers.length; ++i) {
            let producer = producers[i]
            if (producer.killed || producer.isBadlyDamaged) {
                continue
            }
            let products = this.getProducerProducts(producer)
            for (let j = 0; j < products.length; ++j) {
                let product = products[j]
                let configured = production[product]
                if (!configured || this.gold < configured.cost) {
                    continue
                }
                let isUnit = configured.production.isUnitProduction()
                if (isUnit && producer.isPreparingUnit) {
                    continue
                }
                if (!isUnit && producer.needInstructions &&
                    producer.needInstructions()) {
                    continue
                }
                let baseCommand = {
                    type: 'economy',
                    category: this.getEconomyCommandCategory(product),
                    product: product,
                    producerCoord: {
                        x: producer.coord.x,
                        y: producer.coord.y
                    }
                }
                if (isUnit) {
                    commands.push(baseCommand)
                    continue
                }
                let destinations = this.getEconomyDestinations(producer, product)
                for (let k = 0; k < destinations.length; ++k) {
                    commands.push(Object.assign({}, baseCommand, {
                        destinationCoord: destinations[k]
                    }))
                }
            }
        }
        return commands
    }
    getActionCommands() {
        return this.getUnitCommands().concat(this.getEconomyCommands())
    }
    applyEconomyCommand(command) {
        if (this.economyEnabled === false) return false
        let producerCell = getAiCommandCell(command.producerCoord)
        let producer = producerCell && producerCell.building
        let configured = Object.prototype.hasOwnProperty.call(
            production, command.product) ? production[command.product] : null
        if (!producer || !producer.notEmpty() || producer.killed ||
                producer.playerColor != this.getPlayerIndex() ||
                !producer.isMyTurn ||
                (producer.name != 'town' && producer.name != 'barrack') ||
                !configured || !this.getProducerProducts(producer).includes(command.product)) {
            return false
        }
        // Validate command shape before prepare: unit preparation spends gold
        // immediately, whereas placement preparation waits for a destination.
        let isUnit = configured.production.isUnitProduction()
        let cell = command.destinationCoord ?
            getAiCommandCell(command.destinationCoord) : null
        if ((isUnit && command.destinationCoord) || (!isUnit && !cell)) {
            return false
        }
        if (!producer.prepare(command.product)) {
            return false
        }
        if (isUnit) {
            return true
        }
        if (!producer.activeProduction ||
            !producer.activeProduction.canCreateOnCell(cell, producer)) {
            producer.removeSelect()
            return false
        }
        producer.sendInstructions(cell)
        return true
    }
    applyActionCommand(command) {
        if (command.type == 'economy') {
            return this.applyEconomyCommand(command)
        }
        let unit = grid.getCell(command.whoDoCommandCoord).unit
        if (!unit || !unit.sendInstructions || unit.killed ||
                (unit.playerColor !== undefined &&
                    unit.playerColor != this.getPlayerIndex())) {
            return false
        }
        unit.select()
        if (areCoordsEqual(command.whoDoCommandCoord, command.destinationCoord)) {
            unit.skipMoves()
        }
        else {
            unit.sendInstructions(grid.getCell(command.destinationCoord))
        }
        return true
    }
    getBestActionCommand() {
        let commands = this.getActionCommands().slice(
            0, this.getCommandLimit(AI_ECONOMY_DEFAULT_COMMAND_LIMIT))
        let scored = this.scoreActionCommandsWithFastVectorGrid(
            commands,
            function(command) {
                return this.applyActionCommand(command)
            })
        let validCommands = scored.commands
        if (validCommands.length == 0) {
            return [null, -1.0]
        }
        let chances = scored.chances
        let maxIndex = selectBestModelIndex(chances)
        return [validCommands[maxIndex], chances[maxIndex]]
    }
    isImmediateAttackCommand(command) {
        if (!command || command.type == 'economy' || !command.destinationCoord) {
            return false
        }
        let destination = grid.getCell(command.destinationCoord)
        let playerIndex = this.getPlayerIndex()
        return (destination.unit && destination.unit.notEmpty &&
                destination.unit.notEmpty() &&
                destination.unit.playerColor != playerIndex) ||
            (destination.building && destination.building.notEmpty &&
                destination.building.notEmpty() &&
                destination.building.playerColor != playerIndex)
    }
    isImmediateTownCaptureCommand(command) {
        if (!this.isImmediateAttackCommand(command)) {
            return false
        }
        let building = grid.getCell(command.destinationCoord).building
        return building && building.notEmpty && building.notEmpty() &&
            building.playerColor != this.getPlayerIndex() &&
            building.name == 'town'
    }
    applyModelRankedImmediateAttack() {
        let commands = this.getUnitCommands().filter(command =>
            this.isImmediateAttackCommand(command))
        if (!commands.length) {
            return false
        }
        this.aiModelRankedAttackOpportunities =
            (this.aiModelRankedAttackOpportunities || 0) + 1
        let townCaptures = commands.filter(command =>
            this.isImmediateTownCaptureCommand(command))
        if (townCaptures.length &&
                this.aiStartedWithDominantNeutralObjectives === false &&
                (this.aiInitialNeutralTownCount <= 1 ||
                    this.aiInitialNeutralObjectiveOnDirectFront === true)) {
            commands = townCaptures
        }
        let scored = this.scoreActionCommandsWithFastVectorGrid(
            commands,
            function(command) {
                return this.applyActionCommand(command)
            })
        let validCommands = scored.commands
        if (!validCommands.length) {
            return false
        }
        let chances = scored.chances
        let maxIndex = selectBestModelIndex(chances)
        let applied = this.applyActionCommand(validCommands[maxIndex])
        if (applied) {
            this.retainSelectedEconomyAction(validCommands[maxIndex])
            this.aiModelRankedAttackActions =
                (this.aiModelRankedAttackActions || 0) + 1
        }
        return applied
    }
    selectBestCommand() {
        return this.getBestActionCommand()
    }
    moveUnitWithEconomy(unit, remainingActions) {
        while (unit.moves > 0 && remainingActions > 0) {
            let movesBefore = unit.moves
            let attackCommand =
                SimpleAiPlayerWithEconomy.prototype.findUnitAttackCommand.call(
                    this, unit)
            if (attackCommand) {
                unit.sendInstructions(grid.getCell(attackCommand.destinationCoord))
                if (movesBefore == unit.moves) {
                    break
                }
                this.aiHeuristicMovementActions =
                    (this.aiHeuristicMovementActions || 0) + 1
                --remainingActions
                continue
            }
            let moveCommands = getAiMoveCommands(unit).slice(
            0, this.getCommandLimit(AI_ECONOMY_DEFAULT_COMMAND_LIMIT))
            if (this.shouldHoldTownWithUnit(unit)) {
                moveCommands = moveCommands.filter(command =>
                    areCoordsEqual(command.destinationCoord, unit.coord) ||
                    this.isImmediateAttackCommand(command))
            }
            let useTargetPriority = this.shouldUseTargetPriorityMovement()
            let command = useTargetPriority ?
                this.getCommandTowardEnemy(unit, moveCommands) : null
            if (!command && this.bestEnemyTargetForAI.GetCommandNearestToBestTarget) {
                command = this.bestEnemyTargetForAI.GetCommandNearestToBestTarget(
                    moveCommands, unit.coord, grid.arr, unit.playerColor)
            }
            if (!command && !useTargetPriority) {
                command = this.getCommandTowardEnemy(unit, moveCommands)
            }
            if (!command) {
                break
            }
            unit.sendInstructions(grid.getCell(command.destinationCoord))
            if (movesBefore == unit.moves) {
                break
            }
            this.aiHeuristicMovementActions =
                (this.aiHeuristicMovementActions || 0) + 1
            --remainingActions
        }
        return remainingActions
    }
    shouldHoldTownWithUnit(unit) {
        return shouldAiEconomyModelHoldTown(
            this,
            unit,
            this.getPlayerIndex(),
            this.getActionRankingDistance.bind(this))
    }
    spendWarGoldWithinLimit(remainingActions, maxPurchases) {
        let purchases = 0
        while (remainingActions > 0 && purchases < maxPurchases) {
            if (!this.spendWarGold()) {
                break
            }
            this.aiHeuristicEconomyActions =
                (this.aiHeuristicEconomyActions || 0) + 1
            ++purchases
            --remainingActions
        }
        return remainingActions
    }
    shouldUseLearnedCombatOnlyTurn() {
        let state = this.inspectEconomy()
        return state.productionChoices.length == 0 &&
            state.barracks.length == 0 &&
            state.pendingBarracks.length == 0 &&
            state.farms.length == 0 &&
            state.pendingFarms.length == 0
    }
    retainSelectedEconomyAction(command) {
        if (this.candidateScoringGrid) {
            applyFastAction(this.candidateScoringGrid, command)
            this.candidateScoringGrid.appliedFastActions.pop()
        }
    }
    refreshEconomyScoringGrid() {
        // Heuristic purchases/movement use several direct game entrypoints.
        // Resynchronize at phase boundaries, outside candidate scoring, while
        // keeping the same mutable grid throughout the turn.
        let fresh = vectoriseGrid()
        this.candidateScoringGrid.cells = fresh[0]
        this.candidateScoringGrid.suddenDeathMetric = fresh[1]
    }
    recordEconomyScoringState() {
        let snapshot = this.cloneMutableVectorGridForPrediction(
            this.candidateScoringGrid)
        this.chosenGrids.push(snapshot)
        this.winningChances.push(this.getWinningChances([snapshot])[0])
    }
    doLearnedCombatOnlyActions() {
        this.candidateScoringGrid = createMutableVectorGrid(vectoriseGrid())
        try {
            this.runLearnedCombatOnlyActions()
        }
        finally {
            this.candidateScoringGrid = null
        }
    }
    doActions() {
        this.candidateScoringGrid = createMutableVectorGrid(vectoriseGrid())
        try {
            this.runEconomyActions()
        }
        finally {
            this.candidateScoringGrid = null
        }
    }
    runLearnedCombatOnlyActions() {
        const hardLimit = this.getActionLimit(150)
        this.recordEconomyScoringState()
        let unitsLength = this.units.length
        for (let i = 0; i < hardLimit; ++i) {
            let [bestCommand, chance] = this.getBestActionCommand()
            if (!bestCommand) {
                return
            }
            if (!this.applyActionCommand(bestCommand)) {
                return
            }
            this.retainSelectedEconomyAction(bestCommand)
            this.chosenGrids.push(this.cloneMutableVectorGridForPrediction(
                this.candidateScoringGrid))
            this.winningChances.push(chance)
            this.updateUnits()
            assert(unitsLength == this.units.length)
        }
        console.log('player reached hard limit')
    }
    runEconomyActions() {
        if (!this.bestEnemyTargetForAI) {
            this.bestEnemyTargetForAI = new BestEnemyTargetForAI()
        }
        this.recordEconomyScoringState()
        this.prioritizedTargetsForTurn = null
        let remainingActions =
            this.getActionLimit(AI_ECONOMY_DEFAULT_ACTION_LIMIT)
        remainingActions = this.spendWarGoldWithinLimit(
            remainingActions, AI_ECONOMY_PRE_MOVE_PURCHASE_LIMIT)
        this.refreshEconomyScoringGrid()
        if (remainingActions > 0 && this.applyModelRankedImmediateAttack()) {
            --remainingActions
            this.updateUnits()
        }
        for (let i = 0; i < this.units.length && remainingActions > 0; ++i) {
            if (this.units[i].killed) {
                this.units.splice(i--, 1)
                continue
            }
            if (!this.units[i].isMyTurn) {
                continue
            }
            remainingActions = this.moveUnitWithEconomy(this.units[i], remainingActions)
        }
        this.prioritizedTargetsForTurn = null
        this.spendWarGoldWithinLimit(
            remainingActions, AI_ECONOMY_POST_MOVE_PURCHASE_LIMIT)
        this.refreshEconomyScoringGrid()
        this.recordEconomyScoringState()
    }
    chooseAiTarget(targets) {
        return chooseAiTargetByPriority(targets, 4)
    }
    shouldReinforce(round, unitCount) {
        return round % 6 == 0 && unitCount < 5
    }
}

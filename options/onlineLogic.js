// Production game server; window.DIPLOMACY_SERVER overrides it for local runs.
const DEFAULT_ONLINE_SERVER = 'wss://playdiplomacy.online:8080'

let onlineLobby = null
let onlineSocket = null
let onlineGameClose = null
let onlineCommit = null
// Competitive seats still moving this round (game:pendingSeats); co-op reads onlineCommit.
let onlineParallelPending = null
// [target, event, handler] of the open game; a lobby game's socket is the
// signed-in session socket, which outlives the game and only loses these.
let onlineListeners = []
// TASK-1970: a board has no mirrorX (display only), so the units of a loaded one face right. Those that faced left on the
// board of the same game shown before, and are still on their cell (same owner, type and id), face left again.
const onlineFacing = {
    // Grid -> the gameID whose board it is: the board on screen may be another game's or a local one's.
    games: new WeakMap(),
    // Before the load: the left-facing units of the shown board ([] when it is not this game's).
    take(gameID) {
        if (this.games.get(grid) !== gameID) return []
        return turnPlayback.leftFacingCells().map(coord => {
            const {name, playerColor, id} = grid.getUnit(coord)
            return {coord, name, playerColor, id}
        })
    },
    // After it.
    putBack(gameID, units) {
        this.games.set(grid, gameID)
        if (units.length) turnPlayback.faceLeft(units.filter(({coord, name, playerColor, id}) => {
            const unit = grid.arr[coord.x]?.[coord.y]?.unit
            return unit?.notEmpty() && unit.name === name && unit.playerColor === playerColor && unit.id === id
        }).map(({coord}) => coord))
    }
}

function onlineLobbyText() {
    if (!gameSettings.isOnline || !onlineLobby) return ''
    const mode = onlineLobby.mode === 'coop' ? 'Co-op' : 'Competitive'
    if (onlineLobby.occupiedHumans === null) return mode + ' — finding human players…'
    return mode + ' — Humans: ' + onlineLobby.occupiedHumans + '/' + onlineLobby.humanCapacity +
        (onlineLobby.occupiedHumans === onlineLobby.humanCapacity ? ' — Full' : ' — Waiting for players')
}

let SendNextTurn

// The game:action stream (options/actionStream.js); null where only the online scripts are loaded.
function onlineActionStream() {
    return typeof ActionStream === 'undefined' ? null : ActionStream
}


// The overlay controls local UI only. Online elapsed time comes from server
// checkpoints and continues independently of overlay/menu visibility.
function unfreezeGame() {
    if (onlinePauseStatus === 'paused') return
    // TASK-1498: the local player acts on the whole board: the queued diffs first.
    gameDiffQueue.flush('acting')
    gameEvent.waitingMode = false
    nextTurnButton.highlightButton = false
    undoButton.enableClick()
    nextTurnButton.enableClick()
    nextTurnButton.setNextPlayerColor(players[whooseTurn].hexColor)
}


class OnlineLogic {
    constructor() {
        this.__playingRightNow = []
    }
    updatePlayingRightNow(playerIndex) {
        this.__playingRightNow.push(playerIndex)
    }
    isPlayingRightNow(playerIndex) {
        return this.__playingRightNow.includes(playerIndex)
    }
}

// Live spectating, client side (PRD sec. 8): the server (server/spectate.js) sends each other
// player's action as game:diff {gameID, seq, actorSeat, diff, paths?}, the cells that changed as
// this player sees them. A diff is applied in place with applyCellDiff (cell records, no
// loadFromJson), both while waiting (waitingMode stays on and the board keeps rendering) and in
// the middle of the local player's own turn: the local turn (whooseTurn) is never taken from a
// remote diff, and the selection and undo stack are kept (parallel players cannot touch the cells
// of the local player's pending actions). paths are the visible segments of the moved units' paths,
// [{unitId, segments: [[{x, y}, ...], ...]}]; the last visible segment is drawn with the movement
// tween (moveTween). seq numbers the messages of this socket in the game without gaps: a message
// ahead of the next expected one is buffered until the gap is filled, an applied seq is dropped.
// Speculative peer units are pictures, not rule entities. Never register them in
// grid/players or serialize them into actions, undo snapshots or stateHash().
const onlineObservation = {
    board: null,
    round: null,
    units: new Map(),
    unitActors: new Map(),
    buildings: new Map(),
    hexagons: new Map(),
    // ownFog()'s last mask with the state it was made for.
    ownVision: null,
    clear() {
        this.clearInspection()
        this.board = null
        this.ownVision = null
        this.round = null
        this.units.clear()
        this.unitActors.clear()
        this.buildings.clear()
        this.hexagons.clear()
    },
    // animate: false when gameDiffHandler.apply played the change's attacks already (render/attackFx.js).
    receive(message, animate = true) {
        // Consume stale sequence slots in gameDiffHandler, but never let their
        // pictures return after authority has advanced or committed this peer.
        if (Number.isInteger(message.gameRound) && message.gameRound !== gameRound) return null
        const pending = onlineCommit?.pendingSeats
        if (Array.isArray(pending) && !pending.includes(message.actorSeat)) return null
        if (this.board !== grid || this.round !== gameRound) {
            this.clear()
            this.board = grid
            this.round = gameRound
        }
        // A peer's attack in the update is animated from the pictures (UI only, render/attackFx.js).
        const attacks = animate && typeof attackFx !== 'undefined' ? attackFx.observedBefore(message.diff.cells, this) : null
        if (Array.isArray(message.visibility)) {
            // Retire cells no longer in the server's shared vision without
            // mutating this active seat's canonical rule board or fog mask.
            for (let x = 0; x < grid.arr.length; x++) for (let y = 0; y < grid.arr[x].length; y++) {
                const key = x + ',' + y, observed = this.hexagons.get(key)
                if (!message.visibility[x]?.[y] && (grid.fogOfWar[x]?.[y] || (observed && !observed.hexagon.unknown))) {
                    this.hexagons.set(key, {actor: message.actorSeat, hexagon: new Hexagon(x, y, null, false)})
                    this.units.set(key, null)
                    this.unitActors.set(key, message.actorSeat)
                    this.buildings.set(key, {actor: message.actorSeat, sprite: null})
                }
            }
        }
        const changed = new Set((message.changedCells || []).map(cell => cell.x + ',' + cell.y))
        for (const cell of message.diff.cells || []) {
            if (!grid.arr[cell.x]?.[cell.y]) continue
            const key = cell.x + ',' + cell.y
            const localHex = grid.getHexagon(cell)
            const observedHex = this.hexagons.get(key)
            // Visibility transitions belong to the recipient, not necessarily to
            // the actor's changed cells (e.g. an ally walks away from an enemy).
            // Retire all pictures on a tombstone and restore newly disclosed cells.
            const visibilityChanged = cell.colour === null || localHex.unknown || observedHex?.hexagon.unknown ||
                (isFogOfWar && !grid.fogOfWar[cell.x][cell.y] && !observedHex && cell.colour !== null)
            const affected = changed.has(key) || visibilityChanged
            // TASK-1860: a building under construction is the record's 'production', its 'building' null.
            const building = cell.building, site = building ? null : cell.production
            if (Object.hasOwn(cell, 'building') && (affected || (building || site)?.owner === message.actorSeat ||
                    this.buildings.get(key)?.actor === message.actorSeat)) {
                const BuildingClass = building?.name === 'town' ? Town : building?.name === 'demonPortal' ? DemonPortal : building && getClass(building.name)
                if (!building || BuildingClass) this.buildings.set(key, {actor: message.actorSeat,
                    sprite: building ? this.sprite(building, cell, BuildingClass, basis.r * 1.4) : site ? this.site(site, cell) : null})
            }
            // Capture trails include cells without a unit. Keep their colours,
            // and remember the actor so undo can restore neutral/previous land.
            if (visibilityChanged || cell.colour === message.actorSeat || observedHex?.actor === message.actorSeat ||
                    localHex.playerColor === message.actorSeat) {
                if (cell.colour === null || (Number.isInteger(cell.colour) && players[cell.colour])) {
                    const suburb = typeof cell.isSuburb === 'boolean' ? cell.isSuburb :
                        cell.colour === localHex.playerColor && localHex.isSuburb
                    this.hexagons.set(key, {actor: message.actorSeat,
                        hexagon: new Hexagon(cell.x, cell.y, cell.colour, suburb)})
                }
            }
            const record = cell.unit
            const previous = this.units.get(key) || grid.getUnit(cell)
            // Another seat's context may contain old copies of unrelated units.
            // Observe the acting seat's units and their vacated cells only.
            if (!affected && record?.owner !== message.actorSeat && previous?.playerColor !== message.actorSeat) continue
            // Our own commands remain visible immediately, even if the peer's
            // isolated board still contains an older copy of our unit.
            if (record && record.owner === whooseTurn) {
                this.units.delete(key)
                this.unitActors.delete(key)
                continue
            }
            let sprite = null
            const UnitClass = record && getClass(record.name)
            if (UnitClass && Number.isInteger(record.owner) && players[record.owner]) {
                // Skip constructors: unit constructors mutate the rule board.
                sprite = this.sprite(record, cell, UnitClass, -basis.r * 0.125)
            }
            this.units.set(key, sprite)
            this.unitActors.set(key, message.actorSeat)
        }
        if (attacks)
            attackFx.observedAfter(attacks, message, this)
        this.refreshInspection()
        return {observation: true}
    },
    // TASK-1860: the picture of a building under construction (a town's or an external one). Its constructor changes no
    // rule state and nothing registers it: the grid, the towns and externalProduction do not hold it.
    site(record, cell) {
        const site = new BuildingProduction(record.turns, production[record.name].cost, getClass(record.name), record.name)
        site.coord = {x: cell.x, y: cell.y}
        Object.defineProperty(site, 'playerColor', {value: record.owner ?? cell.colour})
        return site
    },
    sprite(record, cell, Class, margin) {
        const sprite = Object.create(Class.prototype, Object.fromEntries(
            Object.entries({...record, coord: {x: cell.x, y: cell.y}})
                .map(([key, value]) => [key, {value, writable: true, configurable: true}])))
        Object.defineProperty(sprite, 'playerColor', {value: record.owner ?? cell.colour})
        // A town/barrack record's unitProduction is plain JSON ({name: 'Empty'} or {name, turns}); readers such as
        // isPreparingUnit (atmosphericLighting.emitsLight) call its methods, so give the picture a real production.
        if (record.unitProduction && typeof record.unitProduction === 'object') {
            const production = unpackCellUnitProduction(record.unitProduction)
            production.coord = {x: cell.x, y: cell.y}
            Object.defineProperty(sprite, 'unitProduction', {value: production, writable: true, configurable: true})
        }
        sprite.pos = sprite.calcPos()
        sprite.hpBar = new HealthBar({x: sprite.pos.x + assets.size / 2,
            y: sprite.pos.y + assets.size / 2 + margin}, sprite.maxHP)
        // Constructors are skipped above; retain the unit bar palette as well as its geometry.
        if (sprite.isUnit) {
            sprite.hpBar.healthColor = '#00e600'
            // Define data directly, never call Unit.moves (its setter needs rules interaction).
            const moves = Number.isFinite(record.moves) && record.moves >= 0 ? record.moves : null
            Object.defineProperty(sprite, 'moves', {value: moves, configurable: true})
            if (moves !== null) {
                sprite.movesBar = new Bar({x: sprite.pos.x + assets.size / 2,
                    y: sprite.pos.y + assets.size / 2 + basis.r * 0.1},
                    sprite.speed, '#ffa500', undefined, basis.r * 0.4, basis.r * 0.225)
                sprite.movesBar.repaintRects(moves)
            }
            // Unit.drawBars without a moves bar of hidden moves (attack effects draw the sprite with it too).
            // Same owner rule as Unit.drawBars: a peer's bar goes once it leaves pendingSeats.
            Object.defineProperty(sprite, 'drawBars', {configurable: true, value(ctx) {
                Entity.prototype.drawBars.call(this, ctx)
                if (this.movesBar && shouldShowMovesBar(this))
                    this.movesBar.draw(ctx)
            }})
        }
        sprite.updateHPBar()
        return sprite
    },
    acceptBoard(board) {
        const pending = board.coopCommit?.pendingSeats
        if (board.gameRound !== this.round || !Array.isArray(pending) || board.gameSettings?.coop?.result) {
            this.clear()
            return
        }
        const keep = new Set(pending)
        for (const [key, actor] of this.unitActors) if (!keep.has(actor)) {
            this.units.delete(key)
            this.unitActors.delete(key)
        }
        for (const map of [this.hexagons, this.buildings])
            for (const [key, entry] of map) if (!keep.has(entry.actor)) map.delete(key)
        this.board = grid
        this.ownVision = null
        this.refreshInspection(true)
    },
    clearInspection() {
        if (typeof gameEvent !== 'undefined' && gameEvent?.selected?.isObservedInspection) {
            gameEvent.removeSelection()
            gameEvent.hideAll()
        }
    },
    inspectionFor(cell) {
        if (!this.hidesUnit(cell)) return null
        const sprite = this.units.get(cell.coord.x + ',' + cell.coord.y)
        if (!sprite) return null
        // Only this read-only view enters selection; the sprite never gains an interaction.
        return {
            isObservedInspection: true, isUnit: true, coord: {...sprite.coord}, playerColor: sprite.playerColor,
            notEmpty() { return true },
            needInstructions() { return false }, sendInstructions() { return true },
            removeSelect() {
                border.visible = false
                entityInterface.visible = false
            },
            select() {
                const info = sprite.info
                info.canSkipMoves = false
                info.isDestroyable = false
                // Only a shown moves row (own seat or co-op ally, Unit.showsMovesRow) reads 'Hidden'.
                if (sprite.moves === null && 'moves' in info.info) info.info.moves = 'Hidden / ' + sprite.speed
                entityInterface.change(info, sprite.player.fullColor)
                // TASK-1931: the cell's outline, as a selected building's (a picture has no reach to draw).
                Building.prototype.changeBorder.call(sprite)
                grid.drawLogicText = false
            }
        }
    },
    refreshInspection(authority = false) {
        if (typeof gameEvent === 'undefined' || !gameEvent?.selected?.isUnit) return
        const selected = gameEvent.selected
        if (selected.playerColor === whooseTurn) return
        const cell = grid.getCell(selected.coord)
        if (!selected.isObservedInspection && !this.hidesUnit(cell)) {
            if (authority) {
                if (cell.unit === selected && (!isFogOfWar || grid.fogOfWar[cell.coord.x][cell.coord.y])) selected.select()
                else { gameEvent.removeSelection(); gameEvent.hideAll() }
            }
            return
        }
        const view = this.inspectionFor(cell)
        // Without a stable wire identity, clearing on a move/death avoids selecting a replacement.
        gameEvent.removeSelection()
        if (view) { gameEvent.selected = view; view.select() }
        else gameEvent.hideAll()
    },
    // TASK-1928: the cells the local player's own units and towns see now (Player.accumulateVision, no ally's), counted as
    // grid.fogOfWar; null without fog of war. Read for every drawn cell under an unknown picture, so it is kept until the
    // next vision search (grid.newVisionUsedValue), action or undo.
    ownFog() {
        const player = players[whooseTurn], action = actionManager.lastAction
        if (!isFogOfWar || !grid.visionWay || !player) return null
        const kept = this.ownVision
        if (kept && kept.board === grid && kept.player === player && kept.action === action &&
            kept.search === grid.newVisionUsedValue) return kept.fog
        const viewerFog = grid.fogOfWar
        try {
            grid.clearFogOfWarArr()
            player.accumulateVision(true)
            this.ownVision = {board: grid, player, action, search: grid.newVisionUsedValue, fog: grid.fogOfWar}
        } finally {
            grid.fogOfWar = viewerFog
        }
        return this.ownVision.fog
    },
    // TASK-1928: a peer's unknown picture (the team without my moves of this turn does not see the cell) gives way while my
    // own units or towns see the cell and the board knows its contents. A real picture never does.
    unknownGivesWay(cell) {
        const {x, y} = cell.coord
        return !cell.hexagon.unknown && !!this.hexagons.get(x + ',' + y)?.hexagon.unknown && this.ownFog()?.[x][y] > 0
    },
    hidesBuilding(cell) {
        const picture = this.buildings.get(cell.coord.x + ',' + cell.coord.y)
        return this.board === grid && !!picture && !this.portalDestroyed(picture) &&
            !(!picture.sprite && this.unknownGivesWay(cell))
    },
    // TASK-1929: the damage of my own hits of this turn on the pictured portal, which the peer's board does not hold: the hp
    // before the first of them (its undo record) less the board's; Infinity: they destroyed it. An undone hit has no record.
    ownPortalDamage(picture) {
        if (picture.ownDamage !== undefined) return picture.ownDamage
        const {coord} = picture.sprite, portal = grid.getBuilding(coord)
        const first = actionManager.arr.find(({building}) => building?.name === 'demonPortal' && coordsEqually(building.coord, coord))
        return !first ? 0 : portal.isDemonPortal ? first.building.hp - portal.hp : Infinity
    },
    // TASK-1929: a pictured portal my own shot destroyed: neither the picture nor its bar is left.
    portalDestroyed(picture) {
        const {sprite} = picture
        return !!sprite?.isDemonPortal && !grid.getBuilding(sprite.coord).isDemonPortal && this.ownPortalDamage(picture) === Infinity
    },
    // TASK-1929: before the turn's end clears my undo records: my hits stay counted on the peers' pictures.
    keepOwnDamage() {
        if (this.board !== grid) return
        for (const picture of this.buildings.values())
            if (picture.sprite?.isDemonPortal) picture.ownDamage = this.ownPortalDamage(picture)
    },
    // TASK-1937: what a pictured building trains, {name, turns, color}: a portal's next demon (public, by its category and the
    // round; the badge in the cell's colour, as the grid's), the unit of an ally's town or barrack; null: nothing, an enemy's
    // training, or a level-of-detail frame (the grid's passes draw none there either).
    trainedUnit(sprite) {
        if (grid.lod) return null
        if (sprite.isDemonPortal) {
            const next = sprite.nextProduction
            return next && {name: next.type, turns: next.roundsRemaining}
        }
        const unit = sprite.isPreparingManufacture ? sprite.unitProduction : null
        if (!unit?.notEmpty() || !players[whooseTurn]?.isAlliedWith(sprite.player)) return null
        return {name: unit.name, turns: unit.turns, color: sprite.player.hexColor}
    },
    // The bar and the turns badge (a site's, a trained unit's) of a pictured building.
    drawBuildingBars(ctx, picture) {
        const {sprite} = picture
        // TASK-1860: a site has no hp bar but its turns badge, drawn here: the grid's cell texts are left out of layered
        // frames and of my fog. None in a level-of-detail frame, as for the grid's own.
        if (sprite.isBuildingProduction()) {
            if (!grid.lod) productionPreviewText(sprite.coord, sprite.turns, sprite.player.hexColor).draw(ctx)
            return
        }
        this.drawBuildingBar(ctx, picture)
        // Over the bar, as the grid's cell texts.
        const unit = this.trainedUnit(sprite)
        if (unit) productionPreviewText(sprite.coord, unit.turns, unit.color).draw(ctx)
    },
    // A portal's bar: with the peer's hits and mine, never above the board's hp.
    drawBuildingBar(ctx, picture) {
        const {sprite} = picture
        if (!sprite.isDemonPortal) return Entity.prototype.drawBars.call(sprite, ctx)
        const portal = grid.getBuilding(sprite.coord)
        const hp = Math.min(sprite.hp - this.ownPortalDamage(picture), portal.isDemonPortal ? portal.hp : Infinity)
        if (!otherSettings.alwaysDisplayHPBar && hp >= sprite.maxHP) return
        // (the sprite keeps the peer's hp: attackFx.observedBefore reads the peer's next hit from it)
        if (sprite.hpBar.paintedHP !== hp) sprite.hpBar.repaintRects(hp)
        sprite.hpBar.draw(ctx)
    },
    hidesUnit(cell) {
        const key = cell.coord.x + ',' + cell.coord.y
        if (this.board !== grid || !this.units.has(key) ||
            (cell.unit.notEmpty() && cell.unit.playerColor === whooseTurn)) return false
        if (this.units.get(key) || !this.unknownGivesWay(cell)) return true
        // An allied human's unit always sees its own cell: where the team sees nothing it stands no more (it moved on, and
        // its picture may be drawn there).
        return cell.unit.notEmpty() && cell.unit.player.role === 'HUMAN' && cell.unit.player.isAlliedWith(players[whooseTurn])
    },
    hexagonFor(cell) {
        if (this.board !== grid || cell.hexagon.playerColor === whooseTurn ||
                (cell.unit.notEmpty() && cell.unit.playerColor === whooseTurn)) return null
        const hexagon = this.hexagons.get(cell.coord.x + ',' + cell.coord.y)?.hexagon
        return hexagon && !(hexagon.unknown && this.unknownGivesWay(cell)) ? hexagon : null
    },
    draw(ctx) {
        if (this.board !== grid) return
        for (const picture of this.buildings.values()) if (picture.sprite && !this.portalDestroyed(picture)) {
            const {sprite} = picture
            // As the grid's passes: a demon portal's art is its category's image (imageName), not 'demonPortal'.
            if (sprite.isBuildingProduction()) drawProductionPreview(ctx, sprite.name, sprite.pos)
            else {
                drawCachedImage(ctx, cachedImages[grid.getEntityBodyImageName(sprite)], sprite.pos)
                const unit = this.trainedUnit(sprite)
                if (unit) drawProductionPreview(ctx, unit.name, sprite.pos)
            }
            const cell = grid.getCell(sprite.coord)
            if (cell.unit.notEmpty() && !this.hidesUnit(cell) && !moveTween.isActive(cell.unit)) cell.unit.draw(ctx)
        }
        for (const sprite of this.units.values()) {
            if (!sprite) continue
            const local = grid.getUnit(sprite.coord)
            if (local.notEmpty() && local.playerColor === whooseTurn) continue
            // An attack effect draws its attacker (and a ranged hit's target) itself while it plays.
            if (typeof attackFx !== 'undefined' && attackFx.hidesUnit(sprite)) continue
            // Only server-filtered unit records enter this layer. Its shared
            // vision may reveal a peer beyond our turn-opening fog.
            // Bars first, as in Unit.draw: the moves bar stays under the unit's own body.
            sprite.drawBars(ctx)
            drawCachedImage(ctx, grid.getEntityBodyImage(sprite), sprite.pos)
        }
        // Match grid overlays: occupied building bars stay above every unit body.
        for (const picture of this.buildings.values()) if (picture.sprite && !this.portalDestroyed(picture))
            this.drawBuildingBars(ctx, picture)
    }
}

// Display-only allied balances. This closure never writes players or serialized rules state.
const onlineAlliedGoldDelivery = (() => {
    let gameID = null, round = null, revision = null, values = new Map()
    const clear = id => { gameID = id; round = null; revision = null; values.clear() }
    const accept = (data, owner) => {
        if (!data || data.gameID !== gameID || data.gameRound !== round || data.revision !== revision) return
        for (const [key, gold] of Object.entries(data.values || {})) {
            const index = Number(key)
            if (index === whooseTurn || (owner !== undefined && index !== owner) ||
                    !players[index] || !players[whooseTurn]?.isAlliedWith(players[index])) continue
            if (typeof gold === 'number' && Number.isFinite(gold)) values.set(index, gold)
        }
    }
    const snapshot = board => {
        round = board.gameRound; revision = board.coopCommit?.revision ?? null
        values.clear(); accept(board.alliedGold)
    }
    return {cache: Object.freeze({get: index => values.has(index) ? values.get(index) : null}), clear, snapshot,
        receive: message => {
            if (Number.isSafeInteger(message.seq) && Number.isSafeInteger(message.actorSeat))
                accept(message.alliedGold, message.actorSeat)
        }}
})()
const onlineAlliedGold = onlineAlliedGoldDelivery.cache

const gameDiffHandler = {
    gameID: null,
    lastSeq: 0,
    // seq -> message waiting for an earlier one.
    buffered: new Map(),
    // A new game or a new socket (the server counts seq per socket from 1).
    reset(gameID = null, lastSeq = 0) {
        // TASK-1498: a reconnect / reopened turn of the same game applies the queued diffs first (at once, in seq order);
        // another game (or none) drops them.
        if (gameID !== null && gameID === this.gameID) gameDiffQueue.flush('reset')
        else gameDiffQueue.discard()
        gameDiffQueue.dropFinalBoard()
        this.gameID = gameID
        this.lastSeq = lastSeq
        this.buffered.clear()
        onlineAlliedGoldDelivery.clear(gameID)
        remoteEffects.clear()
        onlineObservation.clear()
    },
    // Takes one game:diff message; returns the applyCellDiff results of the messages applied now,
    // in seq order (empty when it was buffered, stale or for another game).
    receive(message) {
        if (!message || !message.diff || (this.gameID !== null && message.gameID !== this.gameID))
            return []
        if (!Number.isInteger(message.seq))
            return [this.deliver(message)]
        if (message.seq <= this.lastSeq)
            return []
        this.buffered.set(message.seq, message)
        const applied = []
        while (this.buffered.has(this.lastSeq + 1)) {
            const next = this.buffered.get(++this.lastSeq)
            this.buffered.delete(this.lastSeq)
            applied.push(this.deliver(next))
        }
        return applied.filter(result => result !== gameDiffQueue.QUEUED)
    },
    // TASK-1498: a message next in seq order: queued while the local player waits (gameDiffQueue, played one step at a
    // time), else the queue is applied first and the message at once.
    deliver(message) {
        if (gameDiffQueue.accepts()) {
            gameDiffQueue.push(message)
            return gameDiffQueue.QUEUED
        }
        gameDiffQueue.flush('acting')
        return this.apply(message)
    },
    apply(message) {
        if (typeof grid === 'undefined' || !grid)
            return null
        onlineAlliedGoldDelivery.receive(message)
        if (message.observation) return onlineObservation.receive(message)
        const observing = onlineObservation.board === grid
        const diff = {...message.diff}
        // The wire boardDiff tags entities by list/owner; applyCellDiff uses runtime layer tags.
        // In particular a town update must not be mistaken for an unsupported building and removed.
        const suburbs = new Map()
        for (const cell of diff.cells || [])
            if (cell.building?.list === 'towns')
                for (const suburb of cell.building.suburbs || [])
                    suburbs.set(cellDiffKey(suburb), suburb.isSuburb !== false)
        diff.cells = (diff.cells || []).map(cell => {
            const wire = cell.building?.list || cell.production?.list || cell.unit?.owner !== undefined
            if (!wire && 'isSuburb' in cell) return cell
            const local = grid.arr[cell.x][cell.y].hexagon
            const unit = cell.unit ? {...cell.unit} : null
            if (unit) delete unit.owner
            const building = cell.building?.list ? revealedCellEntity(cell.building) : cell.building
            if (cell.building?.list === 'towns') {
                delete building.buildings
                delete building.buildingProduction
            }
            return {...cell, unit,
                isSuburb: 'isSuburb' in cell ? Boolean(cell.isSuburb) : suburbs.has(cellDiffKey(cell)) ? suburbs.get(cellDiffKey(cell)) :
                    local.playerColor === cell.colour && local.isSuburb,
                building,
                production: cell.production?.list ? revealedCellEntity(cell.production) : cell.production}
        })
        if (diff.meta) {
            diff.meta = {...diff.meta}
            delete diff.meta.whooseTurn
        }
        const segmented = Array.isArray(message.paths) ? message.paths : []
        const hints = segmented.map(entry => this.pathHint(entry)).filter(Boolean)
        if (hints.length || Array.isArray(diff.paths))
            diff.paths = (Array.isArray(diff.paths) ? diff.paths : []).concat(hints)
        const before = remoteEffects.snapshot(diff.cells)
        // An opponent's attack in the change is animated (UI only, render/attackFx.js).
        const attacks = typeof attackFx !== 'undefined' ? attackFx.remoteBefore(diff.cells) : null
        // Heals in the change (turn starts) the player sees are animated too (UI only, render/healFx.js).
        const heals = typeof healFx !== 'undefined' ? healFx.remoteBefore(diff.cells) : null
        const inspectedTown = entityInterface.townInspectionCoord?.()
        const result = applyCellDiff(diff)
        // Wire metadata uses boardDiff's fields envelope. The local viewer/turn
        // and timer stay local; public round/settings and authoritative status advance.
        const fields = diff.meta?.fields
        if (fields) {
            if (Number.isInteger(fields.gameRound)) gameRound = fields.gameRound
            if (fields.gameSettings) gameSettings = fields.gameSettings
            if (typeof fields.isFogOfWar === 'boolean') isFogOfWar = fields.isFogOfWar
            if (hiddenInfo && fields.status) hiddenStatus = fields.status
        }
        // Updating a child may recreate it at the end of its town's list. Restore the
        // wire order after all cells are applied, without recreating unchanged children.
        for (const cell of message.diff.cells || []) {
            if (cell.building?.list !== 'towns') continue
            const town = cellDiffTownAt(cell)
            if (!town) continue
            for (const field of ['buildings', 'buildingProduction']) {
                const order = new Map((cell.building[field] || []).map((entry, index) =>
                    [cellDiffKey(entry.coord), index]))
                town[field].sort((a, b) => (order.get(cellDiffKey(a.coord)) ?? Infinity) -
                    (order.get(cellDiffKey(b.coord)) ?? Infinity))
            }
        }
        if (inspectedTown) entityInterface.refreshTown?.(inspectedTown)
        // TASK-1997: another player's army that could not be paid turns to dust where it was seen; it was not hit.
        const unpaid = remoteEffects.unpaidArmy(before, message)
        remoteEffects.play(before, hints, unpaid)
        // A unit whose path left the fog has no visible start to match: it slides along the last
        // visible segment, from where it came into view.
        for (const hint of hints) {
            const unit = grid.getUnit(hint.to)
            if (unit.notEmpty() && !moveTween.isActive(unit))
                moveTween.start(unit, hint.path)
        }
        if (attacks)
            attackFx.remoteAfter(attacks, message, diff.paths, unpaid)
        if (heals)
            healFx.remoteAfter(heals, unpaid)
        // Waiting views also need pictures of uncommitted co-op actions: a
        // different peer's commit can replace their rule board before this actor ends.
        if (observing || (gameSettings.coop && onlineCommit?.pendingSeats?.includes(message.actorSeat)))
            onlineObservation.receive({...message, changedCells: message.changedCells || message.diff.cells}, false)
        return result
    },
    // {from, to, path} for applyCellDiff from {segments} (a hint already in that shape is kept):
    // from is where the unit was first seen, path its last visible segment.
    pathHint(entry) {
        if (!entry)
            return null
        if (!Array.isArray(entry.segments))
            return entry.path || (entry.from && entry.to) ? entry : null
        const segments = entry.segments.filter(segment => Array.isArray(segment) && segment.length)
        if (!segments.length)
            return null
        const last = segments[segments.length - 1]
        return {from: segments[0][0], to: last[last.length - 1], path: last}
    }
}

// TASK-1498: online opponents and allies step by step. While the local player waits (gameEvent.waitingMode: not its
// turn, or its parallel turn already committed), the game:diff messages next in seq order (gameDiffHandler.deliver) are
// queued and applied one at a time from the frame loop (tick, drawMain): each applied diff waits for its own move slide
// (moveTween), attack effects (attackFx: its sequential replay with the camera glide where attackFx uses it) and heal
// effects (healFx), or a short dwell when nothing of it animates. Pacing: every message is applied within targetMs of
// its arrival: the clocks of moveTween / attackFx / healFx run faster (wrapped, as turnPlaybackView does offline) when
// the steps left (estimated per message) would not fit; a message older than capMs applies the whole queue at once.
// Flush (no player time is spent and no one acts on a stale board): all queued diffs are applied at once, in seq
// order, with their attacks in place (no glide), before anything else when a board arrives (receiveBoard / resyncBoard:
// the local turn starts, turn change, game end), when the local player acts (unfreezeGame, waitingMode off: a parallel
// turn), on a reconnect / reopened turn (gameDiffHandler.reset of the same game) and when playback is off. Off (today's
// behaviour: every diff at once) when otherSettings.replayOthers is false, the 'animations' row is off (animateMoves /
// animateAttacks false), in headless runs (gameSettings.testAI, no screen glide) and while enabled is false. UI only:
// the same diffs are applied by the same gameDiffHandler.apply in the same order, so the board (stateHash) after the
// queue equals the one of immediate application.
const gameDiffQueue = {
    QUEUED: Symbol('queued'),
    // null: on when the conditions above hold; false / true force it (tests).
    enabled: null,
    targetMs: 27000,
    capMs: 29000,
    // A step's wait never exceeds this (real ms).
    stepTimeoutMs: 4000,
    // Scaled ms a diff is estimated to take: with a move slide / attack, without; dwell of a diff with nothing animated.
    estimateMs: {animated: 1250, still: 450},
    dwellMs: 350,
    // [{message, arrival}] waiting, in seq order.
    pending: [],
    // The applied step still playing: {seq, real, scaled, dwell, entry}, null when none.
    step: null,
    clock: {real0: 0, scaled0: 0, speed: 1},
    wrapped: [],
    // TASK-1963: the finished game's board, held while the last moves play (holdFinalBoard): {load, due}, null when none.
    finalBoard: null,
    finalBoardMs: 4000,
    // Evidence and tests: the last steps and flushes (bounded); called after each step / flush.
    log: [],
    onStep: null,
    onFlush: null,
    now() {
        return typeof performance != 'undefined' ? performance.now() : Date.now()
    },
    settingsAllow() {
        if (this.enabled === false)
            return false
        return !(typeof otherSettings !== 'undefined' && (otherSettings.replayOthers === false ||
            otherSettings.animateMoves === false || otherSettings.animateAttacks === false))
    },
    // Whether a message next in seq order waits in the queue now.
    accepts() {
        if (!this.settingsAllow() || typeof gameEvent === 'undefined' || !gameEvent || !gameEvent.waitingMode)
            return false
        if (typeof grid === 'undefined' || !grid)
            return false
        if (this.enabled === true)
            return true
        if (typeof gameSettings !== 'undefined' && gameSettings && gameSettings.testAI)
            return false
        const screen = gameEvent.screen
        return !!screen && typeof screen.glideTo === 'function' && typeof canvas !== 'undefined' && !!canvas && !!canvas.offset
    },
    isActive() {
        return this.pending.length > 0 || this.step !== null
    },
    push(message) {
        this.pending.push({message, arrival: this.now()})
    },
    record(entry) {
        this.log.push(entry)
        if (this.log.length > 256)
            this.log.shift()
    },
    // (estimate only: a move hint slides; whether the applied diff plays anything is busy() after it)
    animates(message) {
        return Array.isArray(message.paths) && message.paths.length > 0
    },
    scaledNow() {
        return this.clock.scaled0 + (this.now() - this.clock.real0) * this.clock.speed
    },
    // The effects' clocks run at speed (wrapped on the first speed-up, rebased at every change: no jump).
    setSpeed(speed) {
        if (speed === this.clock.speed)
            return
        const scaled = this.scaledNow()
        if (speed !== 1 && !this.wrapped.length && typeof moveTween !== 'undefined')
            for (const object of [moveTween, typeof attackFx !== 'undefined' ? attackFx : null, typeof healFx !== 'undefined' ? healFx : null])
                if (object) {
                    const hadOwn = Object.prototype.hasOwnProperty.call(object, 'now'), previous = object.now
                    const entry = {object, hadOwn, previous, read: () => previous.call(object), speed: () => this.clock.speed}
                    entry.real0 = entry.read()
                    entry.scaled0 = entry.real0
                    object.now = () => entry.scaled0 + (entry.read() - entry.real0) * this.clock.speed
                    this.wrapped.push(entry)
                }
        for (const entry of this.wrapped) {
            const now = entry.object.now()
            entry.real0 = entry.read()
            entry.scaled0 = now
        }
        this.clock = {real0: this.now(), scaled0: scaled, speed}
    },
    // The real clocks back; running slides and effects keep their progress (their start times moved onto the real clock).
    unwrap() {
        for (const entry of this.wrapped) {
            const shift = entry.object.now() - entry.read()
            if (entry.hadOwn)
                entry.object.now = entry.previous
            else
                delete entry.object.now
            if (!shift)
                continue
            if (entry.object === moveTween)
                for (const tween of moveTween.tweens.values()) tween.startTime -= shift
            else
                for (const e of entry.object.effects || []) if (e.startTime !== null && e.startTime !== undefined) e.startTime -= shift
        }
        this.wrapped = []
        this.clock = {real0: this.now(), scaled0: this.now(), speed: 1}
    },
    // The speed at which every queued message is applied within targetMs of its arrival (one frame each not scaled).
    pace() {
        const now = this.now()
        let need = 1, sum = this.step ? Math.max(0, this.step.dwell - (this.scaledNow() - this.step.scaled)) : 0
        for (let i = 0; i < this.pending.length; ++i) {
            const {message, arrival} = this.pending[i]
            sum += this.animates(message) ? this.estimateMs.animated : this.estimateMs.still
            const available = Math.min(arrival + this.targetMs, this.finalBoard ? this.finalBoard.due : Infinity) - now - (i + 1) * 20
            need = Math.max(need, sum / Math.max(available, 250))
        }
        const speed = Math.min(64, Math.max(1, need))
        this.setSpeed(Math.round(speed * 100) / 100)
        return this.clock.speed
    },
    // Whether the applied step's slide or effects still play (on the scaled clocks).
    busy() {
        if (typeof moveTween !== 'undefined')
            for (const unit of [...moveTween.tweens.keys()])
                if (moveTween.state(unit))
                    return true
        if (typeof attackFx !== 'undefined') {
            if (attackFx.replay)
                return true
            const now = attackFx.now()
            if (attackFx.effects.some(e => e.startTime === null || now - e.startTime < e.duration))
                return true
        }
        if (typeof healFx !== 'undefined') {
            const now = healFx.now()
            if (healFx.effects.some(e => e.startTime === null || now - e.startTime < e.duration))
                return true
        }
        return false
    },
    // TASK-1963: a terminal board that arrives while the last moves are queued or play: loading it would apply the queue
    // at once and drop the running effects, so load() runs once endScreenReady says the result may show (at most 5 s from
    // now; the queue is paced to fit). A later terminal board takes the held one's place, its wait goes on.
    holdFinalBoard(load) {
        this.finalBoard = {load, due: this.finalBoard ? this.finalBoard.due : this.now() + this.finalBoardMs}
        endScreenReady()
    },
    // Asked every frame while a board is held. The last step is over in the frame its effects end, not in the next tick.
    finalBoardReady() {
        if (this.step && !this.pending.length && this.stepOver())
            this.endStep()
        return endScreenReady()
    },
    // The applied step has played (its effects and its dwell).
    stepOver() {
        return this.scaledNow() - this.step.scaled >= this.step.dwell && !this.busy()
    },
    endStep(now = this.now()) {
        this.step.entry.ms = Math.round(now - this.step.real)
        this.step = null
    },
    releaseFinalBoard() {
        const held = this.finalBoard
        this.finalBoard = null
        if (held)
            held.load()
    },
    // The game was left or its board is asked anew (a reconnect, a reopened turn).
    dropFinalBoard() {
        if (!this.finalBoard)
            return
        this.finalBoard = null
        endScreenGate.reset()
    },
    // Every frame (drawMain): the next queued diff once the last one has played.
    tick() {
        if (this.finalBoard && this.finalBoardReady())
            this.releaseFinalBoard()
        if (!this.isActive()) {
            if (this.wrapped.length)
                this.unwrap()
            return
        }
        if (!this.accepts())
            return this.flush('off')
        const now = this.now()
        if (this.pending.length && now - this.pending[0].arrival > this.capMs)
            return this.flush('cap')
        const step = this.step
        if (step) {
            const timeout = now - step.real > this.stepTimeoutMs
            if (!timeout && !this.stepOver())
                return
            if (timeout)
                step.entry.timeout = true
            this.endStep(now)
        }
        if (!this.pending.length) {
            this.setSpeed(1)
            this.unwrap()
            return
        }
        const speed = this.pace()
        const {message, arrival} = this.pending.shift()
        const entry = {seq: message.seq ?? null, actor: message.actorSeat ?? null, waited: Math.round(now - arrival),
            at: Math.round(now), speed, left: this.pending.length}
        this.record(entry)
        gameDiffHandler.apply(message)
        // (an attack effect starts in the frame's prune: startTime null counts as playing)
        this.step = {seq: entry.seq, real: now, scaled: this.scaledNow(), dwell: this.busy() ? 0 : this.dwellMs, entry}
        if (this.onStep)
            this.onStep(entry, message)
    },
    // Every queued diff at once, in seq order, its attacks in place (a running attack replay ends: no glide); the
    // clocks back to real time. reason: 'board', 'acting', 'reset', 'off', 'cap', 'resync'.
    flush(reason) {
        if (!this.isActive() && !this.wrapped.length)
            return 0
        const items = this.pending
        this.pending = []
        this.step = null
        const fx = typeof attackFx !== 'undefined' ? attackFx : null
        const sequential = fx ? fx.sequential : null
        if (fx)
            fx.sequential = false
        try {
            if (fx && fx.replay)
                fx.advance(fx.now())
            if (typeof grid !== 'undefined' && grid)
                for (const {message} of items)
                    gameDiffHandler.apply(message)
        } finally {
            if (fx)
                fx.sequential = sequential
        }
        this.setSpeed(1)
        this.unwrap()
        const entry = {flush: reason, count: items.length, seqs: items.map(item => item.message.seq ?? null), at: Math.round(this.now())}
        this.record(entry)
        if (this.onFlush)
            this.onFlush(entry)
        return items.length
    },
    // Another game (or none): the queued diffs are dropped.
    discard() {
        this.pending = []
        this.step = null
        this.finalBoard = null
        this.setSpeed(1)
        this.unwrap()
        endScreenGate.reset()
    }
}

// TASK-1961: when a victory / defeat screen may show over a finished game: once the last move's slide, the attack and heal
// effects, the queued diffs and a playback of AI turns are over and the board has stood still for settleMs, or capMs after
// the first ask (a stuck animation never hides the result). The caller asks every frame while its result is due; when
// nothing plays at the first ask, or with the menu's 'animations' off, the answer is yes at once. Reads only: it starts,
// ends and delays no animation.
const endScreenGate = {
    settleMs: 500,
    capMs: 5000,
    // This game's first ask; whether an ask since found something playing; the first ask that found it over.
    firstAsk: null,
    waited: false,
    stillSince: null,
    // TASK-1962: when what the last ask found playing ends (ms), null when not known: asked once a frame, the 500 ms count
    // from the end itself, not from the first frame after it.
    endAt: null,
    // Another game (gameDiffQueue.discard, turnPlayback.reset): its end is asked anew.
    reset() {
        this.firstAsk = null
        this.waited = false
        this.stillSince = null
        this.endAt = null
    },
    playingUntil(now) {
        if (gameDiffQueue.pending.length || typeof turnPlaybackView !== 'undefined' && turnPlaybackView.isActive() ||
                typeof attackFx !== 'undefined' && attackFx.replay)
            return null
        // (the queue may run the animations' clocks faster)
        const speed = gameDiffQueue.wrapped.length ? gameDiffQueue.clock.speed : 1
        const ends = []
        for (const fx of [typeof attackFx !== 'undefined' && attackFx, typeof healFx !== 'undefined' && healFx])
            for (const e of fx ? fx.effects : [])
                ends.push(e.startTime === null ? NaN : e.startTime + e.duration - fx.now())
        if (typeof moveTween !== 'undefined')
            for (const tween of moveTween.tweens.values())
                ends.push(tween.startTime + (tween.path.length - 1) * moveTween.msPerCell - moveTween.now())
        const left = Math.max(...ends)
        return Number.isFinite(left) ? now + left / speed : null
    },
    playing() {
        return gameDiffQueue.isActive() || gameDiffQueue.busy() ||
            (typeof turnPlaybackView !== 'undefined' && (turnPlaybackView.isActive() || turnPlaybackView.busy()))
    },
    ready(now) {
        if (!animationsSettingOn())
            return true
        if (this.firstAsk === null)
            this.firstAsk = now
        if (this.playing()) {
            this.waited = true
            this.stillSince = null
            this.endAt = this.playingUntil(now)
        }
        else if (this.stillSince === null)
            this.stillSince = Math.min(now, this.endAt ?? now)
        return now - this.firstAsk >= this.capMs ||
            this.stillSince !== null && (!this.waited || now - this.stillSince >= this.settleMs)
    }
}
function endScreenReady(now = gameDiffQueue.now()) {
    return endScreenGate.ready(now)
}

// Effects of remote diffs (PRD sec. 7.6): a sound, hit flash or highlight of another player's
// action plays only for cells the local player sees (fog off, or in vision before or after the
// diff and not an unknown cell), so effects never leak what happens in the fog. gameDiffHandler
// takes a snapshot of the diff's cells before applyCellDiff and plays the effects of the change:
// a unit or building losing hp or a unit killed -> 'hit'/'death' sound and hit flash, a town
// changing owner -> 'capture' sound and highlight, a unit arriving -> 'move' sound and highlight
// of its cell and of its visible path. sound, hitFlash and highlight are the effect functions
// (tests spy on them); flashes and highlights are drawn by grid.draw for a short time.
const remoteEffects = {
    flashMs: 400,
    highlightMs: 800,
    // {kind: 'hit' | 'highlight', cells, startTime} being drawn.
    active: [],
    // name -> Audio-like object with play(); the game ships no sound assets yet.
    sounds: {},
    now() {
        return typeof performance != 'undefined' ? performance.now() : Date.now()
    },
    visible(cell) {
        if (!grid.arr[cell.x] || !grid.arr[cell.x][cell.y])
            return false
        if (grid.arr[cell.x][cell.y].hexagon.unknown)
            return false
        return !isFogOfWar || Boolean(grid.fogOfWar[cell.x][cell.y])
    },
    // The diff's cells before the diff: what stood there and whether the player saw it.
    snapshot(records) {
        return (Array.isArray(records) ? records : []).filter(record => grid.arr[record.x] && grid.arr[record.x][record.y])
            .map(record => {
                const cell = grid.arr[record.x][record.y]
                return {x: record.x, y: record.y, visible: this.visible(record),
                    unit: cell.unit.notEmpty() ? cell.unit : null, unitHp: cell.unit.hp,
                    unitColour: cell.unit.playerColor, unitPos: cell.unit.pos && {...cell.unit.pos},
                    building: cell.building.notEmpty() ? cell.building : null,
                    buildingHp: cell.building.hp, buildingColour: cell.building.playerColor}
            })
    },
    // TASK-1997: the acting player's units that died in the change because its army was not paid (Player.crisisPenalty):
    // cell key -> its entry in before; null when that is not what happened. A waiting player is sent the turn start with
    // the turn's first action, and changedCells are the cells the action itself changed: a unit gone from any other cell
    // still seen was not moved by it, and nothing but the debt kills units at their own turn start. Then no unit stands
    // where it stood before; one that is there now was finished in a town at the same turn start (applyCellDiff may have
    // moved an old unit object there, so a unit's death is read from its cell, not from killed). An ally's sight is
    // shared: its units' cells may go dark with them.
    unpaidArmy(before, message) {
        const slot = message.actorSeat, player = players[slot]
        if (!player || slot === whooseTurn || !Array.isArray(message.changedCells))
            return null
        const gone = new Map()
        for (const cell of before)
            if (cell.unit && cell.unitColour === slot && grid.getUnit(cell) !== cell.unit)
                gone.set(cellDiffKey(cell), cell)
        const acted = new Set(message.changedCells.map(cellDiffKey)), known = new Map(before.map(cell => [cellDiffKey(cell), cell]))
        const ally = players[whooseTurn]?.isAlliedWith(player)
        for (const [key, cell] of gone)
            if (!cell.visible || !ally && !this.visible(cell))
                gone.delete(key)
        if (![...gone.keys()].some(key => !acted.has(key)))
            return null
        const stands = unit => {
            const cell = known.get(cellDiffKey(unit.coord))
            return !cell || cell.unit === unit
        }
        return player.units.some(unit => !unit.killed && stands(unit)) ? null : gone
    },
    // Plays the effects of the change since snapshot before; hints are the diff's path hints. unpaid: unpaidArmy's.
    play(before, hints = [], unpaid = null) {
        const highlighted = new Map()
        const highlight = cell => highlighted.set(cell.x + ',' + cell.y, {x: cell.x, y: cell.y})
        const pathEnds = new Set(hints.map(hint => hint.to && hint.to.x + ',' + hint.to.y))
        for (const cell of before) {
            const coord = {x: cell.x, y: cell.y}
            if (!cell.visible && !this.visible(coord))
                continue
            const unit = grid.getUnit(coord)
            const building = grid.getBuilding(coord)
            if (cell.unit && cell.unit.killed) {
                if (!unpaid?.has(cellDiffKey(cell))) {
                    this.sound('death', coord)
                    this.hitFlash(coord)
                }
            }
            else if (cell.unit && unit === cell.unit && unit.hp < cell.unitHp) {
                this.sound('hit', coord)
                this.hitFlash(coord)
            }
            if (cell.building && building === cell.building) {
                if (building.hp < cell.buildingHp) {
                    this.sound('hit', coord)
                    this.hitFlash(coord)
                }
                if (building.isTown() && building.playerColor !== cell.buildingColour) {
                    this.sound('capture', coord)
                    highlight(coord)
                }
            }
            if (unit.notEmpty() && unit !== cell.unit) {
                this.sound('move', coord)
                if (!pathEnds.has(coord.x + ',' + coord.y))
                    highlight(coord)
            }
        }
        for (const hint of hints)
            for (const cell of Array.isArray(hint.path) ? hint.path : [])
                if (this.visible(cell)) highlight(cell)
        if (highlighted.size)
            this.highlight([...highlighted.values()])
    },
    sound(name, cell) {
        const sound = this.sounds[name]
        if (sound && typeof sound.play === 'function')
            sound.play()
    },
    hitFlash(cell) {
        this.active.push({kind: 'hit', cells: [{x: cell.x, y: cell.y}], startTime: this.now()})
    },
    highlight(cells) {
        this.active.push({kind: 'highlight', cells: cells.map(cell => ({x: cell.x, y: cell.y})), startTime: this.now()})
    },
    clear() {
        this.active = []
    },
    // Drawn over the board; a cell that fell back into the fog is no longer drawn.
    draw(ctx) {
        if (!this.active.length)
            return
        const now = this.now()
        this.active = this.active.filter(effect =>
            now - effect.startTime < (effect.kind === 'hit' ? this.flashMs : this.highlightMs))
        for (const effect of this.active) {
            const fade = 1 - (now - effect.startTime) / (effect.kind === 'hit' ? this.flashMs : this.highlightMs)
            ctx.save()
            ctx.lineWidth = Math.max(1, basis.r * 0.1)
            for (const cell of effect.cells) {
                if (!this.visible(cell))
                    continue
                const pos = grid.arr[cell.x][cell.y].hexagon.calcPos()
                ctx.beginPath()
                ctx.arc(pos.x, pos.y, basis.r * 0.75, 0, 2 * Math.PI)
                if (effect.kind === 'hit') {
                    ctx.fillStyle = 'rgba(255, 40, 40, ' + (0.6 * fade) + ')'
                    ctx.fill()
                }
                else {
                    ctx.strokeStyle = 'rgba(255, 230, 80, ' + fade + ')'
                    ctx.stroke()
                }
            }
            ctx.restore()
        }
    }
}

// The public terrain of lobby games by gameID (game:terrain under the server's HIDDEN_INFO, PRD sec. 6.3): sent once
// per game:open, before the board; the boards then carry no nature, only terrainId and terrainChanges.
const onlineTerrains = new Map()

function cacheOnlineTerrain(message) {
    if (!message || typeof message.gameID !== 'string' || typeof message.terrainId !== 'string' ||
            !Array.isArray(message.nature)) return false
    onlineTerrains.set(message.gameID, message)
    return true
}

// The board to load: a board without nature (terrainId) gets the cached terrain plus its terrainChanges
// (boardWithTerrain, options/filteredView.js); null when that terrain is not cached. Other boards stay as they are.
function boardWithOnlineTerrain(gameID, board) {
    if (!('terrainId' in board)) return board
    const terrain = onlineTerrains.get(gameID)
    if (!terrain || terrain.terrainId !== board.terrainId) return null
    return boardWithTerrain(board, terrain)
}

// The online recovery panel (#online-recovery) with the message; returns its
// button factory, button(label, action).
function showOnlinePanel(label, message) {
    document.getElementById('online-recovery')?.remove()
    const panel = document.createElement('div')
    panel.id = 'online-recovery'
    panel.setAttribute('role', 'alertdialog')
    panel.setAttribute('aria-label', label)
    panel.style.cssText = 'position:fixed;inset:30% 10% auto;z-index:10000;padding:24px;background:white;color:black;text-align:center;border:2px solid #444;font:20px sans-serif;overflow-wrap:anywhere'
    const text = document.createElement('p')
    text.textContent = message
    panel.append(text)
    const button = (label, action) => {
        const b = document.createElement('button')
        b.textContent = label
        b.style.cssText = 'padding:12px 24px;margin:8px;font:inherit'
        b.onclick = event => { event.stopPropagation(); action() }
        panel.append(b)
        return b
    }
    document.body.append(panel)
    return button
}

// A short message over the game that goes away by itself (#online-notice); the game is not frozen.
function showOnlineNotice(message, duration = 3000) {
    document.getElementById('online-notice')?.remove()
    const notice = document.createElement('div')
    notice.id = 'online-notice'
    notice.setAttribute('role', 'status')
    notice.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:10000;padding:8px 16px;background:rgba(0,0,0,0.75);color:white;font:18px sans-serif;pointer-events:none'
    notice.textContent = message
    document.body.append(notice)
    setTimeout(() => notice.remove(), duration)
}

// Freezes the open online game, if any (set by SetupServerCommunicationLogic).
let onlineGameFreeze = null
let onlinePauseStatus = 'running'
// The open online game's forfeit (the (i) panel's 'forfeit', interface/statisticsinterface.js; set by
// SetupServerCommunicationLogic): available() while this seat still plays, send() resolves the game:forfeit ack.
let onlineForfeit = null
// The open online game's pause controls (the (i) panel's pause section, interface/statisticsinterface.js; set by
// SetupServerCommunicationLogic): state() is what the section shows, vote() sends game:pauseVote, kick(seat) removes a
// seat (the host while paused); onchange, set by the panel, is called whenever state() changes.
let onlinePause = null
const FORFEIT_MESSAGE = 'You forfeited. The AI plays your side. You can watch the replay when the game ends.'
// The open online game's AI win offer (TASK-1891, server game:aiWinOffer / game:open's aiWinOffer, protocol doc 4.12; set by
// SetupServerCommunicationLogic; the prompt is interface/statisticsinterface.js AiWinOfferInterface): round() is the
// offered round while the prompt is due (else null), accept() resolves the game:aiWinAccept ack, decline() hides it.
let onlineAiWin = null
// gameID -> the last declined offer's round: a declined offer stays hidden (also over a reconnect or a reopened game)
// until the server offers a later round.
const onlineAiWinDeclined = new Map()
// The open online game is over on the last board the server sent (set by SetupServerCommunicationLogic): the game-over
// screen (interface/statisticsinterface.js OnlineResultInterface) waits for it, not for a local end not yet committed.
let onlineGameOver = null
// This seat of the open online co-op game has lost everything on the last board the server sent and the game goes on for its
// allies (TASK-1993, set by SetupServerCommunicationLogic): interface/coopFallenInterface.js. Not for a kicked or forfeited seat.
let onlineSeatFallen = null
// The open online game's round order as the last accepted board carries it (turnOrder, protocol doc 4.2; set by
// SetupServerCommunicationLogic), [] without one: preTurnOrder (interface/nextTurnPause.js).
let onlineTurnOrder = null
// The nickname of a seat of the open online game (TASK-1986: seatNicknames of its last accepted board, protocol doc 4.2; set
// by SetupServerCommunicationLogic): null without an account or from a server that sends no names.
let onlineSeatNickname = null

// What a seat is called (TASK-1986): its nickname in an online game, cut to maxWidth in font when they are given; else, and in
// offline games and replays, 'Player N'.
function seatName(index, font, maxWidth) {
    const nickname = gameSettings.isOnline && onlineSeatNickname?.(index)
    if (!nickname) return 'Player ' + index
    if (!font) return nickname
    mainCtx.font = font
    return hubEllipsis(mainCtx, nickname, maxWidth)
}

// A server board (packed, as received) is terminal: a partial board's status, a co-op result, or fewer than two
// competitive players with a town or a unit (stored boards drop killed entities; server/lobby/gameReplay.js isTerminalBoard).
function onlineBoardFinished(board) {
    if (!board?.players) return false
    if (board.hiddenInfo) return !!board.status?.ended
    if (board.gameSettings?.coop) return board.gameSettings.coop.result != null
    return board.players.slice(1).filter(player => player?.towns?.length || player?.units?.length).length < 2
}

// The seat has no town and no unit on a server board (packed, as received): a partial board's status says so.
function onlineBoardSeatLost(board, seat) {
    if (board.hiddenInfo) return !!board.status?.lostPlayers?.includes(seat)
    const player = board.players[seat]
    return !!player && !player.towns?.length && !player.units?.length
}

// The loaded online board's game is over: the server's status on a partial board, else the co-op result or fewer
// than two players left (server/lobby/gameReplay.js isTerminalBoard).
function onlineGameFinished() {
    if (hiddenInfo) return hiddenGameStatus().ended
    if (gameSettings.coop) return players[0].coopResult !== null
    return players.slice(1).filter(player => !player.isLost).length < 2
}

// The server runs other rules code (an ack RULES_VERSION_MISMATCH, protocol doc
// section 2.7): freeze the open game and offer a reload that fetches the new client.
function showRulesVersionPanel(expected, signIn = false) {
    if (onlineGameFreeze) onlineGameFreeze()
    const button = showOnlinePanel('New version available',
        signIn ? 'Server version mismatch (RULES_VERSION_MISMATCH). Reload the page to sign in.'
            : 'A new version of the game is available. Reload the page to keep playing online.')
    if (signIn) {
        const panel = document.getElementById('online-recovery')
        panel.style.top = '48%'
        panel.style.padding = '12px'
        panel.style.font = '16px/1.4 sans-serif'
        panel.querySelector('p').style.margin = '0 0 8px'
    }
    button('Reload', () => location.reload()).focus()
}

// The server speaks another browser protocol (an OUTDATED_CLIENT ack, protocol doc section 4.9): same reload offer.
function showOutdatedClientPanel() {
    if (onlineGameFreeze) onlineGameFreeze()
    const button = showOnlinePanel('Please reload', 'This page is outdated: please reload it.')
    button('Reload', () => location.reload()).focus()
}

// Stops the open online game: the signed-in session socket stays connected for
// the hub and only loses the game's listeners.
function closeOnlineGameSocket() {
    onlineGameClose?.()
    onlineGameClose = null
    gameDiffQueue.dropFinalBoard()
    onlineSocket = null
    onlineGameFreeze = null
    onlineForfeit = null
    onlinePause = null
    onlineAiWin = null
    onlineGameOver = null
    onlineSeatFallen = null
    onlineTurnOrder = null
    onlineSeatNickname = null
    onlineActionStream()?.stop()
    onlinePauseStatus = 'running'
    delete window.kick
    for (const [target, event, handler] of onlineListeners) target.off(event, handler)
    onlineListeners = []
}

// Account boundaries discard only this page's subscriptions and private caches.
function resetOnlineIdentity() {
    if (!onlineSocket) return
    onlineGameFreeze?.()
    gameEvent.removeSelection()
    gameEvent.hideAll()
    menu.back()
    closeOnlineGameSocket()
    onlineLobby = null
    onlineCommit = null
    onlineParallelPending = null
    gameDiffHandler.reset()
    onlineTerrains.clear()
    SendNextTurn = () => {}
}

// A lobby game (lobby:started or a 'your games' row): game:open on the signed-in
// session socket; the first board enters the game, with no save-slot picker.
function openLobbyGame(gameID) {
    gameSettings.isOnline = true
    SetupServerCommunicationLogic(gameID)
}

function enterLobbyGame() {
    menu.selectedTree?.leave?.()
    GameManager.clearBasisValues()
    lastGameFrameTime = undefined
    framesPerSecond = 60
    requestAnimationFrame(gameLoop)
}

// Plays the lobby game gameID over the signed-in session socket.
function SetupServerCommunicationLogic(gameID) {
    let reconnectTown = gameDiffHandler.gameID === gameID ? entityInterface.townInspectionCoord?.() : null
    closeOnlineGameSocket()
    const socket = onlineSocket = onlineSession.connect()
    onlineGameClose = () => socket.emit('game:close', {gameID, recoveryEpoch: socket.recoveryEpochs?.[gameID]})
    const listeners = onlineListeners
    let pauseState = null
    // The first board after joining or reconnecting centres the camera on this seat once (TASK-1164); later rounds
    // leave it where the player put it. Every board's whooseTurn is the recipient's seat.
    let cameraFocusPending = true
    const focusCameraOnJoin = () => {
        if (!cameraFocusPending) return
        cameraFocusPending = false
        focusCameraOnPlayerStart(players[whooseTurn])
    }
    // The pause section's vote error (or a kick's ack).
    let voteError = ''
    let voting = false
    const renderPause = () => onlinePause?.onchange?.()
    const voteEnabled = () => !!pauseState && !voting && pauseState.required.includes(clockBoard?.playerIndex) &&
        !pauseState.consent.includes(clockBoard?.playerIndex) && pauseState.status !== 'pausePending'
    // Why the vote button is disabled ('' while it is enabled), in the order of voteEnabled's conditions.
    const voteReason = () => {
        if (!pauseState || voteEnabled()) return ''
        if (voting) return 'Sending your vote…'
        if (!pauseState.required.includes(clockBoard?.playerIndex)) return 'You have no vote in this game'
        if (pauseState.consent.includes(clockBoard?.playerIndex))
            return pauseState.status === 'pausePending' ? 'You voted · waiting for turns to finish' : 'You voted'
        return 'Waiting for turns to finish'
    }
    // state(): the section's texts (status, voteLabel, error: the old box's strings) and, for the (i) panel's
    // drawing, the same facts as data: seat, remaining voters and the disabled vote's reason. The server clock is the
    // HUD timer's (applyPlayerClock).
    onlinePause = {
        onchange: null,
        state() {
            if (!pauseState) return {row: null, status: 'Loading server pause status…', voteLabel: '', voteEnabled: false,
                error: voteError, kickSeats: [], seat: clockBoard?.playerIndex ?? null, remaining: [], voteReason: ''}
            const remaining = pauseState.required.filter(p => !pauseState.consent.includes(p))
            return {
                row: pauseState,
                status: (pauseState.status === 'paused' ? 'Fully paused' : pauseState.status === 'pausePending'
                    ? 'Pause pending — finishing active turns' : 'Running') +
                    ` · ${pauseState.consent.length}/${pauseState.required.length} ${pauseState.phase} votes · Remaining voters: ${remaining.join(', ') || 'none'}`,
                voteLabel: pauseState.phase === 'resume' ? 'Vote to resume' : 'Vote to pause',
                voteEnabled: voteEnabled(),
                error: voteError,
                kickSeats: clockBoard?.playerIndex === 1 && pauseState.status === 'paused'
                    ? pauseState.required.filter(p => p !== 1) : [],
                seat: clockBoard?.playerIndex ?? null,
                remaining,
                voteReason: voteReason(),
            }
        },
        async vote() {
            if (socket !== onlineSocket || !voteEnabled()) return
            voting = true
            renderPause()
            const ack = await onlineSession.request('game:pauseVote', {gameID, phase: pauseState.phase,
                cycle: pauseState.cycle, recoveryEpoch: socket.recoveryEpochs?.[gameID]})
            if (socket !== onlineSocket) return
            if (ack.ok) { voting = false; voteError = ''; acceptPause(ack.state) }
            else {
                voteError = `Vote rejected: ${ack.error}. Refreshing server state…`
                renderPause()
                await onlineSession.openGame(gameID)
                voting = false
            }
            renderPause()
        },
        async kick(seat) {
            const ack = await onlineSession.kickPlayer(gameID, seat)
            if (socket !== onlineSocket) return
            voteError = ack.ok ? `${seatName(seat)} removed` : `Kick rejected: ${ack.error}`
            renderPause()
        },
    }
    const acceptPause = row => {
        if (socket !== onlineSocket || row?.gameID !== gameID || !Number.isSafeInteger(row.revision) ||
                (pauseState && row.revision <= pauseState.revision) || !Array.isArray(row.required) ||
                !Array.isArray(row.consent) || !['running', 'pausePending', 'paused'].includes(row.status)) return
        pauseState = row
        onlinePauseStatus = row.status
        if (row.status === 'paused') {
            playerClock = null
            applyPlayerClock()
            gameEvent.waitingMode = true
            nextTurnButton.disableClick()
            undoButton.disableClick()
            nextTurnPauseInterface.visible = false
        }
        // Only over an accepted board: after a reconnect (or a reopened turn) the clock row arrives before game:open's
        // board, and the board on screen is the one from before the outage, whose moves the new board discards.
        if (row.status === 'running' && acceptedBoard &&
                row.pendingTurns?.some(key => Number(key.split(':')[3]) === clockBoard?.playerIndex)) unfreezeGame()
        renderPause()
    }
    let playerClock = null
    let clockBoard = null
    // Kept from a dropped connection to the next board: the old board is still on screen.
    let seatNicknames = null
    const applyPlayerClock = () => {
        if (typeof timer === 'undefined' || !timer) return
        // A board can precede its clock checkpoint. Never let that gap, a menu
        // pause or a transport disconnect turn the display into an authority.
        timer.check = () => {}
        Object.defineProperty(timer, 'timeLeft', {configurable: true, get: () => {
            if (!playerClock || (clockBoard && (playerClock.round !== clockBoard.round ||
                    playerClock.playerIndex !== clockBoard.playerIndex))) return 0
            const serverNow = performance.now() + playerClock.serverOffset
            return Math.max(0, playerClock.remainingMs - (playerClock.running
                ? Math.max(0, serverNow - playerClock.serverTimestamp) : 0))
        }})
    }
    const reconcileClockBoard = board => {
        clockBoard = {round: board.gameRound, playerIndex: board.whooseTurn}
        seatNicknames = board.seatNicknames
        applyPlayerClock()
        renderPause()
    }
    // Every recorded action of this game is streamed as game:action (options/actionStream.js); a refusal's resync
    // board is loaded by resyncBoard.
    const reopenTurn = () => {
        if (socket !== onlineSocket || failed) return
        onlineActionStream()?.restart()
        gameEvent.waitingMode = true
        nextTurnButton.disableClick()
        undoButton.disableClick()
        onlineCommit = null
        onlineParallelPending = null
        competitiveDelivery = null
        acceptedBoard = null
        gameDiffHandler.reset(gameID)
        requestCurrentGame()
    }
    onlineActionStream()?.start(socket, gameID, resyncBoard, reopenTurn)
    const on = (target, event, handler) => {
        const currentHandler = (...args) => {
            if (socket === onlineSocket && listeners === onlineListeners) handler(...args)
        }
        target.on(event, currentHandler)
        listeners.push([target, event, currentHandler])
    }
    on(socket, 'game:clockState', acceptPause)
    renderPause()
    on(socket, 'game:recovery', row => {
        if (row.gameID !== gameID) return
        (socket.recoveryEpochs ||= {})[gameID] = row.recoveryEpoch
        onlineActionStream()?.restart()
    })
    on(socket, 'game:clock', row => {
        if (socket !== onlineSocket || row.gameID !== gameID) return
        const key = typeof row.key === 'string' ? row.key.split(':').map(Number) : []
        if (key.length !== 4 || !key.every(n => Number.isSafeInteger(n) && n >= 0) ||
                key[3] !== row.playerIndex || !Number.isSafeInteger(row.revision) || row.revision < 0 ||
                !Number.isFinite(row.serverTimestamp) || !Number.isFinite(row.remainingMs) ||
                row.remainingMs < 0 || typeof row.running !== 'boolean') return
        const [round, component, turn] = key
        if (clockBoard && (round < clockBoard.round || row.playerIndex !== clockBoard.playerIndex)) return
        if (playerClock) {
            if (row.playerIndex !== playerClock.playerIndex || round < playerClock.round || (round === playerClock.round &&
                    (component !== playerClock.component || turn < playerClock.turn))) return
            if (row.key === playerClock.key && (row.revision <= playerClock.revision ||
                    row.serverTimestamp < playerClock.serverTimestamp)) return
        }
        playerClock = {...row, round, component, turn,
            serverOffset: row.serverTimestamp - performance.now()}
        applyPlayerClock()
        renderPause()
    })
    document.getElementById('online-recovery')?.remove()
    // The host kicks a seat from the DevTools console: kick(playerIndex).
    window.kick = async playerIndex => {
        const ack = await onlineSession.kickPlayer(gameID, playerIndex)
        if (ack.ok) console.log('kick ok', playerIndex)
        else console.warn('kick failed', ack.error)
    }
    let failed = false
    // Set by an 'error' KICKED or a kicked: true board; this seat sends no more turns.
    let kicked = false
    // Set by an ok game:forfeit or a forfeited: true board: the server's AI plays this seat.
    let forfeited = false
    // Set by a LAST_PLAYER game:forfeit answer: nobody else plays, the forfeit is not offered again.
    let lastPlayerAnswered = false
    // Freezes the board (no more turns from this socket).
    const freeze = () => {
        failed = true
        onlineLobby = null
        gameEvent.waitingMode = true
        nextTurnButton.disableClick()
        undoButton.disableClick()
        nextTurnPauseInterface.visible = false
        if (typeof timer !== 'undefined' && timer) timer.pause()
    }
    onlineGameFreeze = () => { if (socket === onlineSocket) freeze() }
    onlineForfeit = {
        available: () => socket === onlineSocket && !failed && !kicked && !forfeited && !!acceptedBoard &&
            !gameSettings.tutorial && !players[whooseTurn]?.isLost && !onlineGameFinished(),
        // TASK-1863: no other human seat still plays (the server would answer LAST_PLAYER): the pause state's voters
        // are the seats not kicked and not forfeited, less the lost ones; or the server already answered LAST_PLAYER.
        lastPlayer: () => lastPlayerAnswered || (!!pauseState && Number.isSafeInteger(clockBoard?.playerIndex) &&
            !pauseState.required.some(seat => seat !== clockBoard.playerIndex && players[seat] && !players[seat].isLost)),
        // On ok the game closes to the menu with FORFEIT_MESSAGE; an error leaves the game as it is.
        async send() {
            const ack = await onlineSession.forfeit(gameID)
            if (!ack.ok && ack.error === 'LAST_PLAYER' && socket === onlineSocket) lastPlayerAnswered = true
            if (!ack.ok || socket !== onlineSocket) return ack
            forfeited = true
            freeze()
            gameEvent.removeSelection()
            gameEvent.hideAll()
            // The hub's status line shows the message until the hub is left or (TASK-1864) the game is listed as finished.
            menu.onlineHub.setNotice(FORFEIT_MESSAGE, gameID)
            menu.back()
            return ack
        },
    }
    // The newest AI win offer's round (game:aiWinOffer or game:open's ack); a later round's board ends it (the server
    // clears the offer when the next round commits).
    let aiWinRound = null
    const offerAiWin = offer => {
        if (socket !== onlineSocket || !Number.isSafeInteger(offer?.round) || (aiWinRound !== null && offer.round < aiWinRound))
            return
        aiWinRound = offer.round
    }
    onlineAiWin = {
        round: () => {
            if (socket !== onlineSocket || aiWinRound === null || failed || kicked || forfeited || !acceptedBoard ||
                    gameSettings.tutorial || !gameSettings.coop || gameRound > aiWinRound || onlineGameFinished() ||
                    onlineAiWinDeclined.get(gameID) >= aiWinRound)
                return null
            return aiWinRound
        },
        accept: () => onlineSession.request('game:aiWinAccept', {gameID, round: aiWinRound}),
        decline: () => { if (aiWinRound !== null) onlineAiWinDeclined.set(gameID, aiWinRound) },
    }
    on(socket, 'game:aiWinOffer', offer => { if (offer?.gameID === gameID) offerAiWin(offer) })
    onlineSeatNickname = index => socket === onlineSocket && seatNicknames?.[index] || null
    onlineTurnOrder = () => socket === onlineSocket && acceptedBoard?.turnOrder || []
    onlineGameOver = () => socket === onlineSocket && !kicked && onlineBoardFinished(acceptedBoard)
    onlineSeatFallen = () => socket === onlineSocket && !failed && !kicked && !forfeited && !!acceptedBoard?.gameSettings?.coop &&
        gameEvent.waitingMode && onlineBoardSeatLost(acceptedBoard, whooseTurn) && !onlineGameFinished()
    // Freezes the board and shows a panel with the message; returns the panel's button factory.
    const showPanel = (label, message) => {
        freeze()
        return showOnlinePanel(label, message)
    }
    const backToMenu = button => button('Back to menu', () => {
        document.getElementById('online-recovery')?.remove()
        menu.back()
    })
    const fail = message => {
        if (socket !== onlineSocket || failed) return
        const button = showPanel('Online connection problem',
            message + ' Retry to reload the saved turn, or go back to the menu.')
        const retry = button('Retry', () => {
            document.getElementById('online-recovery')?.remove()
            SetupServerCommunicationLogic(gameID)
        })
        backToMenu(button)
        retry.focus()
    }
    const removedByHost = () => {
        if (socket !== onlineSocket) return
        kicked = true
        backToMenu(showPanel('Removed from game', 'You were removed from this game by the host.')).focus()
    }
    // The shipped Socket.IO 3.0 client reports transport startup errors on its manager.
    on(socket.io, 'error', () => fail(socket.connected ? 'Connection lost.' : 'Could not connect. Check your connection.'))
    on(socket, 'connect_error', () => fail('Could not connect. Check your connection.'))
    on(socket, 'disconnect', () => {
        if (socket !== onlineSocket) return
        onlineAlliedGoldDelivery.clear(gameID)
        fail('Connection lost.')
    })
    on(socket, 'error', error => error === 'STALE_TURN' || error === 'STALE_RECOVERY' ? reopenTurn() : error === 'KICKED' ? removedByHost()
        : fail(error === 'OUTDATED_CLIENT' ? 'This page is outdated: please reload it.' : 'The server rejected the action.'))
    onlineCommit = null
    onlineParallelPending = null
    gameDiffHandler.reset(gameID)
    // Competitive scheduling gives each player one active turn per round.
    // A waiting connection may become active in that same round when its
    // component predecessor finishes. Reconnect deliberately reloads authority.
    let competitiveDelivery = null
    let acceptedBoard = null
    // Set when a board named a terrain this client does not hold and game:open was re-sent for it.
    let terrainRequested = false
    function receiveBoard(body, active) {
        if (socket !== onlineSocket || failed) return false
        // TASK-1498: the queued diffs are applied before any board (turn start, turn change, game end).
        gameDiffQueue.flush('board')
        const board = boardWithOnlineTerrain(gameID, typeof body === 'string' ? JSON.parse(body) : body)
        if (!board) {
            // game:open answers with game:terrain first; a second miss is a protocol error.
            if (terrainRequested) fail('The server sent an unknown map.')
            else {
                terrainRequested = true
                requestCurrentGame()
            }
            return false
        }
        terrainRequested = false
        const commit = board.coopCommit
        if (board.gameSettings?.coop) {
            if (!commit || !Number.isSafeInteger(commit.revision) || commit.revision < 0 ||
                    typeof commit.gameID !== 'string') return false
            if (onlineCommit && (commit.gameID !== onlineCommit.gameID ||
                    commit.revision <= onlineCommit.revision)) return false
        }
        if (!board.gameSettings?.coop) {
            if (!Number.isSafeInteger(board.gameRound) || board.gameRound < 0) return false
            if (competitiveDelivery && (board.gameRound < competitiveDelivery.round ||
                    (board.gameRound === competitiveDelivery.round &&
                        (competitiveDelivery.active || !active)))) return false
        }
        // Protocol 2 supplies an authoritative filtered snapshot and accepted prefix.
        const inspectedTown = acceptedBoard ? entityInterface.townInspectionCoord?.() : reconnectTown
        const restoreTownInspection = () => {
            if (inspectedTown) entityInterface.refreshTown?.(inspectedTown)
            reconnectTown = null
        }
        const continuing = !!(board.gameSettings?.coop && (!board.hiddenInfo || board.coopContinuing) && acceptedBoard && active &&
            (!gameEvent.waitingMode || onlineActionStream()?.flushed) && board.gameRound === acceptedBoard.gameRound &&
            board.whooseTurn === whooseTurn && board.turnIdentity === acceptedBoard.turnIdentity && !board.gameSettings.coop.result)
        if (continuing && typeof BROWSER_PROTOCOL !== 'undefined' && BROWSER_PROTOCOL === 2 && onlineActionStream()) {
            const update = board.coopContinuing
            if (!update || !Number.isSafeInteger(update.lastSeq) || !update.snapshot ||
                    !Array.isArray(update.snapshot.cells) || !Array.isArray(update.accepted)) {
                fail('The server sent an incomplete turn update.')
                return false
            }
            // Next Turn disables input while its end is still queued. Replay those
            // commands as active, then retain the caller's waiting state.
            const waiting = gameEvent.waitingMode
            gameEvent.waitingMode = false
            try {
                onlineActionStream().continueFrom(update, () => {
                    gameEvent.removeSelection()
                    gameEvent.hideAll()
                    const cells = update.snapshot.cells.filter(cell =>
                        JSON.stringify(packCellRecord(cell.x, cell.y)) !== JSON.stringify(cell))
                    applyCellDiff({...update.snapshot, cells})
                    // Cell application preserves object identity; restore authoritative
                    // list order too, since order participates in the state hash.
                    const order = (live, packed) => {
                        const byCoord = new Map(live.map(value => [cellDiffKey(value.coord), value]))
                        live.splice(0, live.length, ...packed.map(value => byCoord.get(cellDiffKey(value.coord))))
                    }
                    board.players.forEach((player, i) => {
                        order(players[i].units, player.units)
                        order(players[i].towns, player.towns)
                        player.towns.forEach((town, j) => {
                            order(players[i].towns[j].buildings, town.buildings)
                            order(players[i].towns[j].buildingProduction, town.buildingProduction)
                        })
                    })
                    for (const [live, packed] of [[external, board.external], [externalProduction, board.externalProduction],
                        [nature, board.nature], [goldmines, board.goldmines]]) order(live, packed)
                    gameSettings = board.gameSettings
                    if (hiddenInfo) hiddenStatus = board.status
                })
            } finally {
                gameEvent.waitingMode = waiting
            }
            reconcileClockBoard(board)
            acceptedBoard = board
            onlineObservation.acceptBoard(board)
            onlineAlliedGoldDelivery.snapshot(board)
            restoreTownInspection()
            onlineCommit = commit
            return 'continued'
        }
        // Clear references and panels while their old board still exists.
        // A received board may remove a selected entity or hide its cell.
        // A lobby game opened from the menu may have no board yet.
        if (grid) {
            gameEvent.removeSelection()
            gameEvent.hideAll()
        }
        // TASK-1996: the board of a new own turn: an army that could not be paid is gone from it and turns to dust once the
        // pre-turn screen is closed (UI only, render/healFx.js). Not on a first board (a reload, a reconnect) or at the end.
        const army = typeof healFx !== 'undefined' && active && acceptedBoard && board.whooseTurn === whooseTurn &&
            board.turnIdentity !== acceptedBoard.turnIdentity && !onlineBoardFinished(board) ? healFx.armyBefore(whooseTurn) : null
        const facingLeft = grid ? onlineFacing.take(gameID) : []
        loadFromJson(JSON.stringify(board))
        if (army) healFx.armyAfter(army, whooseTurn)
        if (grid) onlineFacing.putBack(gameID, facingLeft)
        reconcileClockBoard(board)
        onlineObservation.acceptBoard(board)
        onlineAlliedGoldDelivery.snapshot(board)
        restoreTownInspection()
        if (menu.visible) enterLobbyGame()
        // Waiting and newly joined recipients need bounds for the received map too.
        GameManager.updateCameraBorders()
        acceptedBoard = board
        onlineActionStream()?.restart(board.actionResume, board.turnIdentity)
        if (active && board.actionResume?.ended) {
            // End reached the server before the connection dropped; finish its commit.
            socket.emit('nextTurn', JSON.stringify({gameID, endHash: stateHash(), turnIdentity: board.turnIdentity, recoveryEpoch: socket.recoveryEpochs?.[gameID]}))
            return 'continued'
        }
        if (!board.gameSettings?.coop) competitiveDelivery = {round: board.gameRound, active}
        onlineCommit = commit || null
        // A partial board's end comes from the server's status, not from the local lists.
        if (hiddenInfo && players[0].isGameEnded) {
            showHiddenGameEnd()
            return 'ended'
        }
        return true
    }
    // The server refused an action of this turn and sent its board after the accepted ones (TASK-686): load it in
    // place of the local state, which ran ahead. The turn, its clock and (when the turn was ended locally and its
    // nextTurn dropped) the controls go on; the selection and the undo stack (loadFromJson clears it: its entries were
    // recorded on the replaced board) start again. Returns true when the board was loaded.
    function resyncBoard(body, turnEnded) {
        if (socket !== onlineSocket || failed) return false
        gameDiffQueue.flush('resync')
        const board = boardWithOnlineTerrain(gameID, typeof body === 'string' ? JSON.parse(body) : body)
        if (!board || board.whooseTurn !== whooseTurn || board.gameRound !== gameRound) {
            fail('The server corrected a move this page cannot show.')
            return false
        }
        // The wall clock is local: the server's board carries the turn-start timers.
        const restored = {...board, timers: getGameObject().timers}
        const runningTimer = timer
        onlineObservation.clear()
        if (grid) {
            gameEvent.removeSelection()
            gameEvent.hideAll()
        }
        const facingLeft = grid ? onlineFacing.take(gameID) : []
        loadFromJson(JSON.stringify(restored))
        if (grid) onlineFacing.putBack(gameID, facingLeft)
        onlineAlliedGoldDelivery.snapshot(board)
        if (turnEnded) {
            // onlineNextTurn saved the remaining time into timers; the reloaded timer resumes from it.
            unfreezeGame()
            timer.updateLastPause()
        } else timer = runningTimer
        // Loading an ended turn creates a new Timer; restore server authority
        // before it can check local expiry, including frozen time and grace.
        applyPlayerClock()
        showOnlineNotice('Move corrected by server')
        return true
    }
    // The end of a hidden-information game: the board stays frozen under the result banner.
    function showHiddenGameEnd() {
        gameEvent.waitingMode = true
        nextTurnButton.highlightButton = false
        nextTurnButton.disableClick()
        undoButton.disableClick()
        nextTurnPauseInterface.visible = false
        if (typeof timer !== 'undefined' && timer) timer.pause()
    }
    onlineLobby = {mode: gameSettings.coop ? 'coop' : 'competitive', occupiedHumans: null}
    on(socket, 'game:terrain', message => {
        if (socket === onlineSocket && message?.gameID === gameID) cacheOnlineTerrain(message)
    })
    // A seat that waits gets no board when the game ends without another turn for it (a competitive seat eliminated
    // by the last turn). On lobby:listChanged (a new round or a result) a waiting seat asks game:myFinished; once this
    // game is listed there, game:open again, whose board shows the end.
    on(socket, 'lobby:listChanged', async () => {
        if (failed || kicked || !acceptedBoard || onlineBoardFinished(acceptedBoard) || !gameEvent.waitingMode ||
            gameDiffQueue.finalBoard) return
        const ack = await onlineSession.myFinishedGames()
        if (socket !== onlineSocket || failed || onlineBoardFinished(acceptedBoard) || !ack.ok ||
            !ack.games.some(game => game.gameID === gameID)) return
        requestCurrentGame()
    })
    on(socket, 'lobbyStatus', status => {
        if (socket !== onlineSocket) return
        onlineLobby = status
    })

    // TASK-1963: a board of this seat's turn or wait; the finished game's board waits for the last moves still playing.
    const onBoard = (event, handler) => on(socket, event, body => {
        if (!failed && (gameDiffQueue.finalBoard || gameDiffQueue.accepts() && endScreenGate.playing())) {
            body = typeof body === 'string' ? JSON.parse(body) : body
            if (onlineBoardFinished(body)) {
                gameDiffQueue.holdFinalBoard(() => handler(body))
                return
            }
            gameDiffQueue.releaseFinalBoard()
        }
        handler(body)
    })

    onBoard('gameStarted', game => {
        console.log('gameStarted')

        const delivery = receiveBoard(game, true)
        if (!delivery || delivery === 'continued' || delivery === 'ended') return

        nextTurnPauseInterface.visible = false
        unfreezeGame()
        focusCameraOnJoin()

    });
    onBoard('playYourTurn', game => {

        console.log(`playYourTurn`)
        const delivery = receiveBoard(game, true)
        if (!delivery || delivery === 'continued' || delivery === 'ended') return
        nextTurnPauseInterface.visible = true

        unfreezeGame()

        focusCameraOnJoin()

    });
    onBoard('waitYouTurn', game => {
        console.log(`waitYouTurn`)

        const board = typeof game === 'string' ? JSON.parse(game) : game
        const delivery = receiveBoard(board, false)
        if (!delivery || delivery === 'ended') return
        // game:open answers a kicked seat with its board marked kicked: true.
        if (board.kicked) { removedByHost(); return }
        if (board.forfeited) forfeited = true

        if (isFogOfWar) {
            players[whooseTurn].changeFogOfWarByVision()
        }
        focusCameraOnJoin()

        gameEvent.waitingMode = true
        nextTurnButton.setNextPlayerColor(players[whooseTurn].hexColor)
        undoButton.disableClick()
        nextTurnPauseInterface.visible = false
        nextTurnButton.highlightButton = false
        nextTurnButton.disableClick()
        timer.pause()
    });

    on(socket, 'game:pendingSeats', message => {
        if (socket !== onlineSocket || failed || message?.gameID !== gameID ||
            !Number.isSafeInteger(message.gameRound) || !Array.isArray(message.pendingSeats)) return
        onlineParallelPending = {gameRound: message.gameRound, pendingSeats: message.pendingSeats}
    })

    // Other players' actions as this seat sees them, applied live (waiting or mid-turn).
    on(socket, 'game:diff', message => {
        if (socket !== onlineSocket || failed) return
        gameDiffHandler.receive(message)
    })

    const requestCurrentGame = async () => {
        const ack = await onlineSession.openGame(gameID)
        if (!ack.ok && ack.error !== 'TIMEOUT') fail('The server rejected the action.')
        if (ack.ok && ack.aiWinOffer) offerAiWin(ack.aiWinOffer)
    }
    on(socket, 'connect', () => {
        if (socket !== onlineSocket) return
        // A transport reconnect keeps this socket and its listeners. Resume
        // only from the saved turn requested below; local uncommitted actions
        // must not survive an ambiguous disconnect.
        reconnectTown = entityInterface.townInspectionCoord?.() || reconnectTown
        failed = false
        cameraFocusPending = true
        document.getElementById('online-recovery')?.remove()
        onlineCommit = null
        onlineParallelPending = null
        competitiveDelivery = null
        acceptedBoard = null
        // Unacked and unsent actions belong to the dropped local turn; the reloaded board restarts the log.
        onlineActionStream()?.restart()
        // The server numbers game:diff per socket, from 1 again.
        gameDiffHandler.reset(gameID)
        // The session re-sends auth:session, then game:open.
    })
    requestCurrentGame()
    SendNextTurn = () => {
        if (kicked || onlinePauseStatus === 'paused') return
        if (failed || !socket.connected) { fail('Connection lost.'); return }
        console.log('SendNextTurn')
        console.trace('SendNextTurn called')
        // Protocol 2 (TASK-687): no board, only the hash of the turn's 'end' (actionRecorder.js recordEnd); the server
        // commits its replay of the streamed actions (TASK-684), so send after the stream flushed.
        const recoveryEpoch = socket.recoveryEpochs?.[gameID]
        const turnIdentity = acceptedBoard?.turnIdentity
        const send = () => {
            if (socket === onlineSocket && !failed && recoveryEpoch === socket.recoveryEpochs?.[gameID]) {
                // The queued end may have waited for reveal acknowledgements.
                const ended = (actionLog.current() || actionLog.lastTurn())?.actions.at(-1)
                const endHash = ended?.action.t === 'end' ? ended.hash : stateHash()
                socket.emit('nextTurn', JSON.stringify({gameID: gameID, endHash: endHash, recoveryEpoch, turnIdentity}))
            }
        }
        const stream = onlineActionStream()
        if (stream) stream.afterFlush(send)
        else send()
    }
}

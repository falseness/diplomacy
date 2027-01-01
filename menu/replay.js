// Replay viewer shell (PRD sec. 9.2), offline. A recording:
//   {snapshots: [{round, board}], turns: [{round, playerIndex, actions: [...], endHash}]}
// board: a saved game object (or its JSON text) at the start of that round, as loadFromJson reads it;
// actions: the PRD sec. 3 schema ({t:'unit', from, to, expect}, 'skip', 'train', 'build', 'destroy',
// 'undo', 'end'). The timeline has one 'start' entry per turn and one entry per action; the position
// is the last applied entry. A turn starts from its round snapshot when it is the first turn of a
// round with one, else the turn advances by the rules (income, moves, productions: nothing extra is
// stored). Stepping back reloads the round snapshot and applies the entries up to the position.
// Actions go through window.applyAction when present, otherwise through replayExecuteAction, which
// drives the same UI calls a player's clicks do. Display only: the fog view ('off' = everything
// visible, or a player's vision) and the move tween; while an action runs the fog is the acting
// player's, as in the game.
// A server recording (game:replay, its turns carry their round component) starts every turn as the server
// emitted it (ReplaySession.serverTurnStart). Hash drift (PRD sec. 9.2): a turn whose board does not reach its
// endHash (sha-256 stateHash for server recordings, else replayStateHash) is marked (driftMarkers), and the replay
// resyncs at the next turn that starts from a round snapshot.
const REPLAY_ACTION_TYPES = ['unit', 'skip', 'train', 'build', 'destroy', 'undo', 'end']

// The board state without timers (they hold wall-clock time), FNV-1a 32-bit hex.
function replayStateHash() {
    const {timers, ...state} = getGameObject()
    const text = JSON.stringify(state)
    let hash = 0x811c9dc5
    for (let i = 0; i < text.length; ++i) {
        hash ^= text.charCodeAt(i)
        hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return hash.toString(16).padStart(8, '0')
}

function replayCoord(coord) {
    return coord && Number.isInteger(coord.x) && Number.isInteger(coord.y) &&
        !isCoordNotOnMap(coord, grid.arr.length, grid.arr[0].length) ? grid.arr[coord.x][coord.y] : null
}

function replayClearSelection() {
    // Before the first board is loaded there is no grid.
    if (grid) gameEvent.hideAll()
    gameEvent.removeSelection()
}

function replayOwnBuilding(cell) {
    const building = cell && cell.building
    return building && building.notEmpty() && !building.killed && building.isMyTurn ? building : null
}

// {ok, reason}; a rejected action leaves the state unchanged. An accepted action pushes an
// undo entry ('undo' pops one), as the UI path does.
function replayExecuteAction(action) {
    const reject = reason => {
        replayClearSelection()
        return {ok: false, reason}
    }
    const entries = actionManager.arr.length
    const pushed = () => {
        replayClearSelection()
        return actionManager.arr.length > entries ? {ok: true} : {ok: false, reason: 'rejected by the rules'}
    }
    if (!action || !REPLAY_ACTION_TYPES.includes(action.t))
        return reject('unknown action')
    replayClearSelection()
    if (action.t === 'end')
        return {ok: true}
    if (action.t === 'undo')
        return actionManager.undo() ? {ok: true} : reject('nothing to undo')
    if (action.t === 'unit' || action.t === 'skip') {
        const from = action.t === 'unit' ? action.from : action.at
        const cell = replayCoord(from)
        const unit = cell && cell.unit
        if (!unit || unit.isEmpty() || unit.killed || !unit.isMyTurn)
            return reject('no own unit')
        if (action.expect && action.expect.name !== undefined && action.expect.name !== unit.name)
            return reject('unexpected unit')
        gameEvent.clickOnCell(from)
        if (action.t === 'skip') {
            skipMovesOfSelected()
            return pushed()
        }
        const target = replayCoord(action.to)
        if (!target || !gameEvent.selected.needInstructions())
            return reject('no target or no moves')
        gameEvent.selected.sendInstructions(target)
        return pushed()
    }
    const producerCoord = action.t === 'destroy' ? action.at : action.producer
    const building = replayOwnBuilding(replayCoord(producerCoord))
    if (!building)
        return reject('no own building')
    if (action.t === 'destroy') {
        if (action.layer !== undefined && action.layer !== replayBuildingLayer(building))
            return reject('unexpected layer')
        gameEvent.selected = building
        destroySelected()
        return pushed()
    }
    const configured = Object.prototype.hasOwnProperty.call(production, action.product) ? production[action.product] : null
    if ((building.name !== 'town' && building.name !== 'barrack') || building.isBadlyDamaged || !configured)
        return reject('cannot produce')
    const isUnit = configured.production.isUnitProduction()
    // A barrack trains units only (its panel lists no buildings).
    if (building.name === 'barrack' && !isUnit)
        return reject('cannot produce')
    if (isUnit !== (action.t === 'train'))
        return reject(isUnit ? 'a unit is trained' : 'a building needs a cell')
    const cell = isUnit ? null : replayCoord(action.at)
    if (!isUnit && !cell)
        return reject('no cell')
    gameEvent.selected = building
    building.select()
    if (!building.prepare(action.product))
        return reject('cannot prepare')
    if (!isUnit) {
        if (!building.activeProduction || !building.activeProduction.canCreateOnCell(cell, building))
            return reject('cannot build there')
        building.sendInstructions(cell)
    }
    return pushed()
}

// The action as the rules API (options/actionApi.js) takes it: its destroy layer is 'building' for every own
// building (options/actionRecorder.js records it so), while a recording may name the building's kind
// ('town', 'production'; replayBuildingLayer), which replayExecuteAction checks.
function replayEngineAction(action) {
    if (action.t === 'destroy' && (action.layer === 'town' || action.layer === 'production'))
        return {...action, layer: 'building'}
    return action
}

function replayBuildingLayer(building) {
    if (building.isTown())
        return 'town'
    if (building.isBuildingProduction())
        return 'production'
    return 'building'
}

// Cells from the unit's cell to `to` along the way its selection computed (UI only, for the tween).
function replayUnitPath(from, to) {
    const unit = grid.getUnit(from)
    if (!unit || unit.isEmpty() || !unit.interaction || !unit.interaction.way)
        return null
    gameEvent.clickOnCell(from)
    const way = unit.interaction.way
    const path = [{x: to.x, y: to.y}]
    for (let guard = 0; guard < 64 && !coordsEqually(path[0], from); ++guard) {
        const parent = way.getParent(path[0])
        if (coordsEqually(parent, path[0]))
            break
        path.unshift(parent)
    }
    replayClearSelection()
    return coordsEqually(path[0], from) ? path : null
}

// The hash a recording's endHash is compared with: options/actionRecorder.js stateHash (sha-256, 64 hex digits,
// the server's action logs) or replayStateHash (8 hex digits, offline recordings).
function replayHashLike(endHash) {
    return endHash.length === 64 && typeof stateHash == 'function' ? stateHash() : replayStateHash()
}

// One round of a co-op server recording (TASK-1866). Co-op seats share the round: a seat plays on the united board of
// the turns its teammates committed before (server/index.js unitedCoopView), so its endHash covers those turns too.
// The recording lists the turns by component and does not say in which order they were committed: solveNext() finds the
// next committed turn, the one that reaches its endHash on the united board of the turns found so far.
//   committed  per component of the round, how many of its turns are found;
//   united     the board with those turns;
//   starts     turn index -> the board the seat's turn starts from; ends: the board its actions leave.
// A forfeited seat's turn is played by the server on its component's board alone (server/forfeit.js). A turn no
// candidate explains starts as in a competitive round (ReplaySession.componentTurnStart) and is marked as drift.
class ReplayCoopRound {
    constructor(session, round) {
        this.session = session
        this.round = round
        this.opening = session.snapshotBoard(round)
        const components = new Map()
        session.recording.turns.forEach((turn, index) => {
            if (turn.round !== round || turn.component < 1) return
            if (!components.has(turn.component)) components.set(turn.component, [])
            components.get(turn.component).push(index)
        })
        this.components = [...components.keys()].sort((a, b) => a - b).map(component => components.get(component))
        this.starts = new Map()
        this.ends = new Map()
        this.prepared = new Map()
        this.ownRows = new Map()
        this.committed = this.components.map(() => 0)
        this.united = this.opening
        // The united boards passed on the way, newest first; lateView: the one a turn started from last, if any.
        this.earlier = []
        this.lateView = null
        this.view = null
        this.cellComponents = this.findCellComponents()
    }
    // Solves only as far as the turn asked for, so a round of many seats does not stop the viewer at its start.
    startOf(index) {
        while (!this.starts.has(index)) this.solveNext()
        return this.starts.get(index)
    }
    turn(index) {
        return this.session.recording.turns[index]
    }
    // A lost seat: the server plays its turn as soon as its component reaches it (advanceAutomatedComponent).
    isAutomated(index) {
        const player = this.opening.players[this.turn(index).playerIndex]
        return !player.towns.length && !player.units.length
    }
    // The component's own board after its first `count` turns.
    componentBoard(component, count) {
        return count ? this.ends.get(this.components[component][count - 1]) : this.opening
    }
    // The component whose seats can reach the cell in this round (server/index.js unitedComponentFields), 0 for none.
    // The boards loaded for it also give the turn starts of the components' first seats.
    findCellComponents() {
        const owners = this.opening.grid.map(column => column.map(() => 0))
        const paint = (playerIndex, component) => {
            const way = new InfluenceFieldWay(grid)
            for (const column of grid.arr) {
                for (const cell of column) {
                    if (cell.hexagon.playerColor != playerIndex) continue
                    way.paintInfluenceField(cell.coord, 0)
                    if (!cell.unit.isEmpty())
                        way.paintInfluenceField(cell.coord, cell.unit.speed + (cell.unit.range || 0))
                }
            }
            way.influenceFieldVisited.forEach((column, x) => column.forEach((value, y) => {
                if (value) owners[x][y] = component
            }))
        }
        this.components.forEach((turns, component) => turns.forEach((index, position) => {
            if (this.isAutomated(index)) return
            const {playerIndex} = this.turn(index)
            const prepared = this.session.preparedTurnState(this.opening, playerIndex, () => paint(playerIndex, component))
            paint(playerIndex, component)
            if (!position) this.prepared.set(index, prepared)
        }))
        return owners
    }
    overlay(board, component, position) {
        const index = this.components[component][position]
        const {playerIndex} = this.turn(index)
        if (!this.prepared.has(index))
            this.prepared.set(index, this.session.preparedTurnState(this.componentBoard(component, position), playerIndex))
        ReplaySession.overlayPreparedTurn(board, this.prepared.get(index), playerIndex)
    }
    // The turn's recorded actions on a board; returns the board after them and its hash.
    play(board, index) {
        const turn = this.turn(index)
        this.session.loadBoard(board)
        for (const action of this.session.turnActionIndexes(turn, false)) {
            this.session.restoreRulesFog()
            this.session.runAction(turn.actions[action])
        }
        replayClearSelection()
        const hash = this.session.turnHash(turn.endHash)
        return {hash, board: this.session.boardObject()}
    }
    // The cells of a list's rows in the component's own field, in the order its board has them after `count` turns.
    ownRowCells(component, count, name) {
        const key = component + ',' + count + ',' + name
        if (!this.ownRows.has(key)) {
            const source = this.componentBoard(component, count)
            const rows = source[name] || source.players.flatMap(player => player[name])
            this.ownRows.set(key, rows.map(row => row.coord).filter(({x, y}) => this.cellComponents[x][y] === component)
                .map(({x, y}) => x + ',' + y))
        }
        return this.ownRows.get(key)
    }
    // server/index.js orderReplayRows: every list of the united board in the order of the component boards, each
    // giving the order of the rows in its own field. The hash covers the order.
    orderRows(board, committed) {
        const ordering = name => {
            const ranks = new Map()
            committed.forEach((count, component) => {
                for (const cell of this.ownRowCells(component, count, name)) ranks.set(cell, ranks.size)
            })
            const rank = row => ranks.get(row.coord.x + ',' + row.coord.y) ?? ranks.size
            return rows => rows.slice().sort((a, b) => rank(a) - rank(b))
        }
        const units = ordering('units')
        const towns = ordering('towns')
        const result = {...board, players: board.players.map(player =>
            ({...player, units: units(player.units), towns: towns(player.towns)}))}
        for (const name of ['external', 'externalProduction', 'nature', 'goldmines'])
            result[name] = ordering(name)(result[name])
        return result
    }
    // The board emitted to the seat whose turn is next in `component` (getTurnGameObjectForEmit): the united board with
    // every pending seat's turn start on it.
    unitedStart(view, component) {
        if (!view.emitted) {
            view.emitted = this.orderRows(view.board, view.committed)
            this.components.forEach((turns, other) => {
                if (view.committed[other] < turns.length) this.overlay(view.emitted, other, view.committed[other])
            })
        }
        return {...view.emitted, whooseTurn: this.turn(this.components[component][view.committed[component]]).playerIndex}
    }
    // The component's next turn start on a board without the other pending seats' turn starts.
    aloneStart(board, component) {
        const position = this.committed[component]
        const start = {...board, players: board.players.slice(),
            whooseTurn: this.turn(this.components[component][position]).playerIndex}
        this.overlay(start, component, position)
        return start
    }
    // Plays the turn from a candidate start; true (and the turn is solved) when it reaches the recorded end hash.
    reaches(index, start, accept = false) {
        const end = this.play(start, index)
        if (!accept && end.hash !== this.turn(index).endHash) return false
        this.starts.set(index, start)
        this.ends.set(index, end.board)
        return true
    }
    // The turn is committed: united is the board with it.
    commit(component, united) {
        this.earlier.unshift(this.view)
        this.committed = this.committed.slice()
        ++this.committed[component]
        this.united = united
        this.view = null
    }
    // The united board after a turn played on the emitted board: its end without the pending seats' turn starts (parallel
    // seats never touch each other's cells).
    withoutTurnStarts(end, component) {
        const board = {...end, players: end.players.slice()}
        this.components.forEach((turns, other) => {
            if (other !== component && this.committed[other] < turns.length)
                ReplaySession.overlayPreparedTurn(board, {player: this.united.players[this.turn(turns[this.committed[other]]).playerIndex],
                    external: this.united.external, externalProduction: this.united.externalProduction},
                    this.turn(turns[this.committed[other]]).playerIndex)
        })
        return board
    }
    solveNext() {
        this.view ||= {committed: this.committed, board: this.united}
        const pending = this.components.map((turns, component) => ({component, index: turns[this.committed[component]]}))
            .filter(({index}) => index !== undefined)
        const automated = pending.find(({index}) => this.isAutomated(index))
        if (automated) {
            const {component, index} = automated
            const {playerIndex} = this.turn(index)
            const start = {...this.componentBoard(component, this.committed[component]), whooseTurn: playerIndex}
            this.session.loadBoard(start)
            externalNextTurn()
            natureNextTurn()
            players[playerIndex].nextTurn()
            const end = this.session.boardObject()
            this.starts.set(index, start)
            this.ends.set(index, end)
            // server/orderedReplay.js: on the united board only the seat's fields but its units and towns change.
            const {units, towns, ...fields} = end.players[playerIndex]
            const board = {...this.united, players: this.united.players.slice()}
            board.players[playerIndex] = {...board.players[playerIndex], ...fields}
            this.commit(component, board)
            return
        }
        const logged = pending.filter(({index}) => this.turn(index).endHash)
        // A turn that ended before a teammate's commit reached its seat starts from an earlier united board.
        const startsFrom = (view, {component, index}) => view.committed[component] === this.committed[component] &&
            this.reaches(index, this.unitedStart(view, component))
        let late = this.lateView && logged.find(turn => startsFrom(this.lateView, turn))
        if (!late) {
            this.lateView = null
            const next = logged.find(turn => startsFrom(this.view, turn))
            if (next) {
                this.commit(next.component, this.withoutTurnStarts(this.ends.get(next.index), next.component))
                return
            }
            late = logged.find(turn => this.lateView = this.earlier.find(view => startsFrom(view, turn))) ||
                logged.find(({component, index}) => this.reaches(index,
                    this.aloneStart(this.componentBoard(component, this.committed[component]), component)))
        }
        // A turn without a log (a kicked seat, an expired deadline) changes nothing, but its seat is not pending any more.
        const unlogged = !late && pending.find(({index}) => !this.turn(index).endHash)
        if (unlogged) {
            const {component, index} = unlogged
            this.starts.set(index, this.unitedStart(this.view, component))
            this.ends.set(index, this.componentBoard(component, this.committed[component]))
            this.commit(component, this.united)
            return
        }
        if (!late) {
            late = logged[0]
            this.reaches(late.index, this.session.componentTurnStart(late.index,
                this.componentBoard(late.component, this.committed[late.component])), true)
        }
        this.commit(late.component, this.play(this.aloneStart(this.united, late.component), late.index).board)
    }
}

class ReplaySession {
    static parse(source) {
        const recording = typeof source === 'string' ? JSON.parse(source) : source
        if (!recording || !Array.isArray(recording.snapshots) || !Array.isArray(recording.turns) ||
                !recording.snapshots.length || !recording.turns.length)
            throw new Error('not a replay: snapshots and turns needed')
        for (const turn of recording.turns) {
            if (!Number.isInteger(turn.round) || !Number.isInteger(turn.playerIndex) || !Array.isArray(turn.actions))
                throw new Error('not a replay: a turn needs round, playerIndex and actions')
        }
        if (!recording.snapshots.some(snapshot => snapshot.round === recording.turns[0].round))
            throw new Error('not a replay: no snapshot for the first round')
        return recording
    }
    constructor(source) {
        this.recording = ReplaySession.parse(source)
        this.showUndos = false
        this.fogView = 'off'
        this.position = -1
        this.results = []
        this.drift = new Set()
        // turn index -> {turn, round, playerIndex, expected, actual, inherited, resyncTurn}
        this.driftLog = new Map()
        this.serverTurns = this.recording.turns.every(turn => Number.isInteger(turn.component))
        this.snapshotBoards = new Map()
        this.boardOnline = false
        this.coopRound = null
        // The Grid the last seek left on screen (keepShownGrid).
        this.shownGrid = null
        this.playTimer = null
        this.speed = 1
        this.buildTimeline()
    }
    // Compacted view: an undo and the action it undid are both left out.
    turnActionIndexes(turn, showUndos = this.showUndos) {
        const indexes = []
        turn.actions.forEach((action, index) => {
            if (action.t === 'end')
                return
            if (action.t === 'undo' && !showUndos) {
                indexes.pop()
                return
            }
            indexes.push(index)
        })
        return indexes
    }
    buildTimeline() {
        this.entries = []
        this.turnStarts = []
        this.recording.turns.forEach((turn, turnIndex) => {
            this.turnStarts.push(this.entries.length)
            this.entries.push({kind: 'start', turn: turnIndex})
            for (const index of this.turnActionIndexes(turn))
                this.entries.push({kind: 'action', turn: turnIndex, index, action: turn.actions[index]})
        })
    }
    // The snapshot a turn starts from, null when it continues the previous turn's board: a server recording's
    // turn continues the previous turn of its round component, an offline one the previous turn of its round.
    snapshotFor(turnIndex) {
        const turn = this.recording.turns[turnIndex]
        const previous = this.recording.turns[turnIndex - 1]
        if (previous && previous.round === turn.round && (!this.serverTurns || previous.component === turn.component))
            return null
        return this.recording.snapshots.find(snapshot => snapshot.round === turn.round) || null
    }
    // The next turn after turnIndex that starts from a snapshot (where a drift is resynced), null if none.
    nextSnapshotTurn(turnIndex) {
        for (let index = turnIndex + 1; index < this.recording.turns.length; ++index) {
            if (this.snapshotFor(index))
                return index
        }
        return null
    }
    // Drift markers in turn order; inherited: the turn continued a drifted board (not the drift's origin).
    driftMarkers() {
        return [...this.driftLog.values()].sort((a, b) => a.turn - b.turn)
    }
    // The drift a snapshot turn resyncs, null if none.
    resyncOf(turnIndex) {
        return this.driftMarkers().find(marker => marker.resyncTurn === turnIndex && !marker.inherited) || null
    }
    // The turn whose snapshot an entry is replayed from.
    baseTurn(entryIndex) {
        let turnIndex = this.entries[entryIndex].turn
        while (turnIndex > 0 && !this.snapshotFor(turnIndex))
            --turnIndex
        return turnIndex
    }
    get turnIndex() {
        return this.position < 0 ? -1 : this.entries[this.position].turn
    }
    get turn() {
        return this.recording.turns[this.turnIndex]
    }
    get atEnd() {
        return this.position >= this.entries.length - 1
    }
    loadBoard(board) {
        moveTween.clear()
        loadFromJson(typeof board === 'string' ? board : JSON.stringify(board))
        // The viewer plays offline; the hashes cover the recorded flag (turnHash, boardObject).
        this.boardOnline = gameSettings.isOnline
        gameSettings.isOnline = false
        actionManager.clear()
    }
    withRecordedOnline(read) {
        const viewer = gameSettings.isOnline
        gameSettings.isOnline = this.boardOnline
        try {
            return read()
        } finally {
            gameSettings.isOnline = viewer
        }
    }
    turnHash(endHash) {
        return this.withRecordedOnline(() => replayHashLike(endHash))
    }
    // The current state as a saved board (getGameObject, a copy).
    boardObject() {
        return this.withRecordedOnline(() => JSON.parse(JSON.stringify(getGameObject())))
    }
    snapshotBoard(round) {
        if (!this.snapshotBoards.has(round)) {
            const board = this.recording.snapshots.find(snapshot => snapshot.round === round).board
            this.snapshotBoards.set(round, typeof board === 'string' ? JSON.parse(board) : board)
        }
        return this.snapshotBoards.get(round)
    }
    // server/index.js prepareHumanTurnState: the player's part of the board after its turn start (income, moves,
    // productions), from board. onLoaded runs on the loaded board before the turn start.
    preparedTurnState(board, playerIndex, onLoaded = null) {
        this.loadBoard({...board, whooseTurn: playerIndex})
        onLoaded?.()
        const player = players[playerIndex]
        if (playerIndex >= 1 && player && !player.isNeutral && !player.isLost) {
            externalNextTurn()
            player.nextTurn()
        }
        const game = this.boardObject()
        return {player: game.players[playerIndex], external: game.external, externalProduction: game.externalProduction}
    }
    // The overlay of a prepared turn state on a board (server/orderedReplay.js overlayPreparedTurn): the player and its
    // own external rows. Replaces the board's lists (board.players must be the caller's own array), never edits them.
    static overlayPreparedTurn(board, prepared, playerIndex) {
        const owned = row => board.grid[row.coord.x][row.coord.y] == playerIndex
        board.players[playerIndex] = prepared.player
        board.external = board.external.filter(row => !owned(row)).concat(prepared.external.filter(owned))
        board.externalProduction = board.externalProduction.filter(row => !owned(row))
            .concat(prepared.externalProduction.filter(owned))
    }
    // A server recording's turn start, as getTurnGameObjectForEmit (server/index.js) emitted it to the player. In co-op
    // it holds the teammates' turns committed before (ReplayCoopRound).
    serverTurnStart(turnIndex) {
        const turn = this.recording.turns[turnIndex]
        if (turn.component > 0 && this.snapshotBoard(turn.round).gameSettings?.coop) {
            // The round shown last is kept: every turn start and step back in it reads it.
            if (this.coopRound?.round !== turn.round) this.coopRound = new ReplayCoopRound(this, turn.round)
            this.loadBoard(this.coopRound.startOf(turnIndex))
            return
        }
        this.loadBoard(this.componentTurnStart(turnIndex,
            this.snapshotFor(turnIndex) ? this.snapshotBoard(turn.round) : this.boardObject()))
    }
    // A turn start in a round whose components keep their own boards (competitive): base, the board of its round
    // component so far (the round snapshot for the component's first turn, else the board the previous turn left) with,
    // for every human component of the round in order (component 0 is the neutral 0's automatic turn), the prepared turn
    // state of its head overlaid (the player, and its own external rows): the acting player's from that board, another
    // component's opening turn's from the round snapshot.
    componentTurnStart(turnIndex, base) {
        const turn = this.recording.turns[turnIndex]
        const snapshot = this.snapshotBoard(turn.round)
        const board = {...base, whooseTurn: turn.playerIndex}
        if (turn.component > 0) {
            const heads = new Map()
            for (const other of this.recording.turns) {
                if (other.round === turn.round && other.component > 0 && !heads.has(other.component))
                    heads.set(other.component, other.playerIndex)
            }
            heads.set(turn.component, turn.playerIndex)
            board.players = board.players.slice()
            for (const component of [...heads.keys()].sort((a, b) => a - b)) {
                const index = heads.get(component)
                ReplaySession.overlayPreparedTurn(board,
                    this.preparedTurnState(component === turn.component ? base : snapshot, index), index)
            }
        }
        return board
    }
    // The rules part of a turn change (advanceOfflineTurn without saves, UI and AI).
    advanceTo(playerIndex) {
        for (let guard = 0; guard < players.length; ++guard) {
            whooseTurn = (whooseTurn + 1) % players.length
            actionManager.clear()
            externalNextTurn()
            natureNextTurn()
            players[whooseTurn].nextTurn()
            if (whooseTurn === playerIndex)
                return true
        }
        return false
    }
    restoreRulesFog() {
        if (isFogOfWar && grid.visionWay)
            players[whooseTurn].changeFogOfWarByVision()
    }
    runAction(action) {
        let result
        try {
            result = typeof applyAction == 'function' ? applyAction(replayEngineAction(action)) : replayExecuteAction(action)
        } catch (error) {
            console.log('replay action failed', error)
            result = {ok: false, reason: String(error && error.message || error)}
        }
        return {ok: !!(result && result.ok), reason: result && result.reason}
    }
    applyEntry(entryIndex, animate = false) {
        const entry = this.entries[entryIndex]
        const turn = this.recording.turns[entry.turn]
        replayClearSelection()
        if (entry.kind === 'start') {
            const snapshot = this.snapshotFor(entry.turn)
            if (this.serverTurns) this.serverTurnStart(entry.turn)
            else if (snapshot) this.loadBoard(snapshot.board)
            else this.advanceTo(turn.playerIndex)
            actionManager.clear()
            this.restoreRulesFog()
            this.results[entryIndex] = whooseTurn === turn.playerIndex ? {ok: true} :
                {ok: false, reason: `turn of player ${whooseTurn}, recorded ${turn.playerIndex}`}
        } else {
            this.restoreRulesFog()
            const action = entry.action
            const unit = action.t === 'unit' ? grid.getUnit(action.from) : null
            const path = animate && unit && unit.notEmpty() ? replayUnitPath(action.from, action.to) : null
            this.results[entryIndex] = this.runAction(action)
            if (path && unit && !unit.killed && !coordsEqually(unit.coord, action.from)) {
                const end = path.findIndex(cell => coordsEqually(cell, unit.coord))
                if (end > 0) moveTween.start(unit, path.slice(0, end + 1))
            }
        }
        const next = this.entries[entryIndex + 1]
        if (turn.endHash && (!next || next.turn !== entry.turn)) {
            const actual = this.turnHash(turn.endHash)
            if (actual === turn.endHash) {
                this.drift.delete(entry.turn)
                this.driftLog.delete(entry.turn)
            } else {
                this.drift.add(entry.turn)
                this.driftLog.set(entry.turn, {turn: entry.turn, round: turn.round, playerIndex: turn.playerIndex,
                    expected: turn.endHash, actual, inherited: !this.snapshotFor(entry.turn) && this.drift.has(entry.turn - 1),
                    resyncTurn: this.nextSnapshotTurn(entry.turn)})
            }
        }
        this.position = entryIndex
    }
    seek(target, animate = false) {
        target = Math.max(0, Math.min(this.entries.length - 1, target))
        const base = this.turnStarts[this.baseTurn(target)]
        if (this.position < 0 || target < this.position || base > this.position)
            this.position = base - 1
        while (this.position < target)
            this.applyEntry(this.position + 1, animate && this.position + 1 === target)
        this.keepShownGrid()
        this.applyView()
        this.onChange?.()
    }
    // TASK-1859: a turn start loads a board into a new Grid, which has nothing to draw the ground from until its caches are
    // built (the frames showed the bare grey board meanwhile). The loaded board goes into the Grid shown so far instead, as a
    // turn playback's does (Grid.takeBoard): only the cells that differ are drawn again.
    keepShownGrid() {
        if (this.shownGrid && this.shownGrid !== grid && this.shownGrid.takeBoard?.(grid))
            grid = this.shownGrid
        this.shownGrid = grid
    }
    stepForward() {
        if (this.atEnd)
            return false
        this.seek(this.position + 1, true)
        return true
    }
    stepBack() {
        if (this.position <= 0)
            return false
        moveTween.clear()
        this.seek(this.position - 1)
        return true
    }
    jumpToTurn(turnIndex) {
        moveTween.clear()
        this.seek(this.turnStarts[Math.max(0, Math.min(this.turnStarts.length - 1, turnIndex))])
    }
    jumpToRound(round) {
        const turnIndex = this.recording.turns.findIndex(turn => turn.round === round)
        if (turnIndex >= 0) this.jumpToTurn(turnIndex)
    }
    // Keeps the position: the same turn and, in it, the last applied action still shown.
    setShowUndos(show) {
        if (this.showUndos === !!show)
            return
        const entry = this.entries[this.position]
        this.showUndos = !!show
        this.buildTimeline()
        let target = this.turnStarts[entry.turn]
        if (entry.kind === 'action') {
            for (let i = target + 1; i < this.entries.length && this.entries[i].turn === entry.turn &&
                    this.entries[i].index <= entry.index; ++i)
                target = i
        }
        this.position = -1
        moveTween.clear()
        this.seek(target)
    }
    get fogViewAvailable() {
        return isFogOfWar && !!grid.visionWay
    }
    // 'off': everything visible; a player index: that player's vision.
    setFogView(view) {
        this.fogView = view === 'off' ? 'off' : Number(view)
        this.applyView()
        // Looking at what that player sees.
        if (this.fogView !== 'off' && players[this.fogView] && grid)
            gameEvent.screen.moveToPlayer(players[this.fogView])
        this.onChange?.()
    }
    applyView() {
        replayClearSelection()
        if (!this.fogViewAvailable)
            return
        if (this.fogView === 'off') {
            for (const column of grid.fogOfWar) column.fill(1)
        } else if (players[this.fogView]) {
            players[this.fogView].changeFogOfWarByVision()
        }
    }
    play(speed) {
        this.pause()
        this.speed = speed
        const tick = () => {
            if (!this.stepForward() || this.atEnd) {
                this.pause()
                this.onChange?.()
                return
            }
            this.playTimer = setTimeout(tick, 1000 / this.speed)
        }
        this.playTimer = setTimeout(tick, 1000 / this.speed)
    }
    pause() {
        clearTimeout(this.playTimer)
        this.playTimer = null
    }
    get playing() {
        return this.playTimer !== null
    }
    describe(entryIndex = this.position) {
        const entry = this.entries[entryIndex]
        if (!entry)
            return ''
        const turn = this.recording.turns[entry.turn]
        const actions = this.entries.filter(other => other.turn === entry.turn && other.kind === 'action')
        const number = entry.kind === 'start' ? 0 : actions.indexOf(entry) + 1
        const result = this.results[entryIndex]
        const action = entry.kind === 'start' ? 'turn start' : replayActionText(entry.action)
        return `round ${turn.round} · player ${turn.playerIndex} · action ${number}/${actions.length}: ${action}` +
            (result && !result.ok ? ` (rejected: ${result.reason})` : '') +
            (this.drift.has(entry.turn) ? ' · hash drift' : '') +
            (entry.kind === 'start' && this.resyncOf(entry.turn) ? ` · resynced from the round ${turn.round} snapshot` : '')
    }
}

function replayActionText(action) {
    const at = coord => coord ? `${coord.x},${coord.y}` : '?'
    switch (action.t) {
    case 'unit': return `${action.expect?.name || 'unit'} ${at(action.from)} → ${at(action.to)}`
    case 'skip': return `skip ${at(action.at)}`
    case 'train': return `train ${action.product} at ${at(action.producer)}`
    case 'build': return `build ${action.product} ${at(action.producer)} → ${at(action.at)}`
    case 'destroy': return `destroy ${action.layer || 'building'} ${at(action.at)}`
    default: return action.t
    }
}

// The open replay (null when none): the game loop draws its board, the game's own input stays off.
let replayViewer = null

// The controls below the board: step back/forward, play x1/x4, pause, jump to round/turn, fog view,
// undos shown/compacted, statistics panel, exit.
class ReplayControls {
    constructor(session, onExit, onStatistics) {
        this.session = session
        const bar = this.container = document.createElement('div')
        bar.id = 'replay-controls'
        bar.style.cssText = 'position:absolute;left:0;right:0;bottom:0;z-index:2;display:flex;flex-wrap:wrap;' +
            'align-items:center;background:rgba(255,255,255,0.85)'
        this.layout()
        bar.addEventListener('click', event => event.stopPropagation())
        const button = (id, text, handler) => {
            const element = document.createElement('button')
            element.id = id
            element.textContent = text
            element.addEventListener('click', handler)
            bar.append(element)
            return element
        }
        button('replay-back', '◀ step', () => { session.pause(); session.stepBack() })
        button('replay-step', 'step ▶', () => { session.pause(); session.stepForward() })
        button('replay-play1', 'play x1', () => session.play(1))
        button('replay-play4', 'play x4', () => session.play(4))
        button('replay-pause', 'pause', () => { session.pause(); this.update() })
        this.jump = document.createElement('select')
        this.jump.id = 'replay-jump'
        session.recording.turns.forEach((turn, index) => {
            const option = document.createElement('option')
            option.value = String(index)
            option.textContent = `round ${turn.round} · player ${turn.playerIndex}`
            this.jump.append(option)
        })
        this.jump.addEventListener('change', () => { session.pause(); session.jumpToTurn(Number(this.jump.value)) })
        bar.append(this.jump)
        this.fog = document.createElement('select')
        this.fog.id = 'replay-fog'
        bar.append(this.fog)
        this.fog.addEventListener('change', () => session.setFogView(this.fog.value))
        const label = document.createElement('label')
        this.undos = document.createElement('input')
        this.undos.type = 'checkbox'
        this.undos.id = 'replay-undos'
        this.undos.addEventListener('change', () => { session.pause(); session.setShowUndos(this.undos.checked) })
        label.append(this.undos, ' show undos')
        bar.append(label)
        // TASK-1933: opens and closes the statistics panel (drawn on the canvas, under the status line).
        button('replay-stats', 'stats', onStatistics)
        button('replay-exit', 'exit', onExit)
        this.status = document.createElement('span')
        this.status.id = 'replay-status'
        bar.append(this.status)
        document.body.append(bar)
    }
    // TASK-1485: gap, padding and font at the current WIDTH x HEIGHT (also after a screen resize).
    layout() {
        const gap = `${HEIGHT * 0.007 / devicePixelRatio}px`
        Object.assign(this.container.style, {gap, padding: gap, font: `${menuDomFontSize() * 0.875}px Arial`})
    }
    update() {
        const session = this.session
        const fogOptions = ['off'].concat(session.fogViewAvailable ?
            players.map((player, index) => index).filter(index => !players[index].isNeutral) : [])
        if (this.fog.options.length !== fogOptions.length) {
            this.fog.textContent = ''
            for (const value of fogOptions) {
                const option = document.createElement('option')
                option.value = String(value)
                option.textContent = value === 'off' ? 'fog off' : `view as player ${value}`
                this.fog.append(option)
            }
        }
        this.fog.value = String(session.fogView)
        this.jump.value = String(session.turnIndex)
        this.undos.checked = session.showUndos
        this.status.textContent = session.describe() + (session.playing ? ` · playing x${session.speed}` : '')
    }
    remove() {
        this.container.remove()
    }
}

// returnTree: the menu screen exit goes back to (the replays screen unless given, e.g. the online hub).
class ReplayViewer {
    constructor(source, returnTree = null) {
        this.session = new ReplaySession(source)
        this.returnTree = returnTree
        this.statisticsShown = false
    }
    open() {
        this.savedMoveCamera = otherSettings.moveCameraToUndoTarget
        otherSettings.moveCameraToUndoTarget = false
        try {
            this.session.seek(0)
        } catch (error) {
            otherSettings.moveCameraToUndoTarget = this.savedMoveCamera
            throw error
        }
        replayViewer = this
        GameManager.clearBasisValues()
        // Only the camera follows the mouse; clicks do not reach the game.
        removeEvents()
        if (!mobilePhone) {
            document.addEventListener('mousemove', mousemove)
            document.addEventListener('wheel', mousewheel)
            // TASK-1907: the camera keys and keyboard zoom work as in a game; no other game key reaches it
            // but Escape, the debug view (TASK-1932)
            this.onKeydown = event => {
                if (isEditableTarget(event.target) || gameEvent.keyboardZoom(event))
                    return
                if (event.keyCode == Events.kEscapeKeycode) {
                    gameEvent.keyboard(event.keyCode, event.shiftKey, event.repeat, event.timeStamp)
                    return
                }
                gameEvent.keyboardCamera(event.keyCode, event.repeat, event.timeStamp)
            }
            this.onKeyup = event => {
                gameEvent.releaseZoomKey(event)
                gameEvent.keyup(event.keyCode, event.timeStamp)
            }
            this.onBlur = () => {
                gameEvent.resetKeyboardZoom()
                gameEvent.resetCameraInput()
            }
            document.addEventListener('keydown', this.onKeydown)
            document.addEventListener('keyup', this.onKeyup)
            window.addEventListener('blur', this.onBlur)
        }
        nextTurnPauseInterface.visible = false
        gameEvent.screen.moveToPlayer(players[whooseTurn])
        this.controls = new ReplayControls(this.session, () => this.close(), () => this.toggleStatistics())
        this.session.onChange = () => {
            this.controls.update()
            this.refreshStatistics()
        }
        this.controls.update()
        lastGameFrameTime = undefined
        framesPerSecond = 60
        requestAnimationFrame(gameLoop)
    }
    toggleStatistics() {
        this.statisticsShown = !this.statisticsShown
        this.refreshStatistics()
    }
    // Every seek and fog view hides the panel (hideAll): shown again with the board's numbers.
    refreshStatistics() {
        if (this.statisticsShown) statisticsInterface.show()
        else statisticsInterface.hide()
    }
    // The player whose knowledge the panel shows, null: everyone's numbers (no fog, or the fog view is off).
    get statisticsViewer() {
        const {fogView, fogViewAvailable} = this.session
        return fogViewAvailable && fogView !== 'off' ? fogView : null
    }
    // The canvas rows free for the panel: under the status line, above the controls.
    get statisticsArea() {
        const top = HEIGHT * 0.07
        const bar = this.controls.container.getBoundingClientRect().height * devicePixelRatio
        return {top, height: HEIGHT * 0.99 - bar - top}
    }
    close() {
        this.statisticsShown = false
        statisticsInterface.hide()
        this.session.pause()
        this.controls.remove()
        otherSettings.moveCameraToUndoTarget = this.savedMoveCamera
        moveTween.clear()
        replayViewer = null
        gameExit = true
        removeEvents()
        this.removeKeyListeners()
        menu.visible = true
        menu.start()
        // The screen stayed selected while the replay was shown: enter it again (the replays inputs, the hub's feed).
        const tree = this.returnTree ?? menu.replays
        if (menu.selectedTree === tree) tree.enter()
        else menu.setTree(tree)
    }
    removeKeyListeners() {
        if (!this.onKeydown)
            return
        document.removeEventListener('keydown', this.onKeydown)
        document.removeEventListener('keyup', this.onKeyup)
        window.removeEventListener('blur', this.onBlur)
        this.onKeydown = this.onKeyup = this.onBlur = null
        // a key held at exit must not keep scrolling or zooming the next screen's camera
        gameEvent.resetKeyboardZoom()
        gameEvent.resetCameraInput()
    }
    drawOverlay(ctx) {
        const text = this.session.describe()
        ctx.save()
        ctx.font = Math.min(18 * window.devicePixelRatio, WIDTH / 40) + 'px Arial'
        ctx.textAlign = 'center'
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)'
        ctx.fillRect(WIDTH * 0.1, HEIGHT * 0.01, WIDTH * 0.8, HEIGHT * 0.05)
        ctx.fillStyle = 'black'
        ctx.fillText(`replay · ${text}`, WIDTH / 2, HEIGHT * 0.045)
        ctx.restore()
    }
}

// A 'My finished games' row: settings, rounds, players, when it finished.
function replayFinishedGameText(game) {
    const finished = game.finishedAt ? 'finished ' + game.finishedAt.slice(0, 16).replace('T', ' ') : 'finished'
    return [hubSettingsText(game.settings), `${game.rounds} rounds`, (game.players || []).join(', '), finished].join(' · ')
}

// 'replays' (behind otherSettings.showReplays): a recording from a file or a URL, or one of the signed-in
// account's finished games ('My finished games': game:myFinished, opened through game:replay).
class ReplayTree {
    constructor(_menu) {
        this.menu = _menu
        this.container = null
        this.title = new Text(NaN, NaN, 1, 'replays', MENU_THEME.text)
        this.status = new Text(NaN, NaN, 1, '', MENU_THEME.mutedText)
        this.buttons = []
        this.layout()
    }
    setParent(parent, _menu) {
        this.buttons = [Menu.getButton(undefined, 'back', _menu.setTree, parent, true, _menu)]
        this.layout()
    }
    // TASK-1485: the title, status, back and (while shown) the DOM panel at the current WIDTH x HEIGHT (also after a
    // screen resize).
    layout() {
        Object.assign(this.title, {x: WIDTH / 2, y: HEIGHT * 0.3, fontSize: 0.04 * WIDTH})
        Object.assign(this.status, {x: WIDTH / 2, y: HEIGHT * 0.6, fontSize: 0.025 * WIDTH})
        for (const button of this.buttons) menuRefitButton(button, {x: Menu.columnX(), y: HEIGHT * 0.7})
        if (!this.container) return
        Object.assign(this.container.style, {left: `${WIDTH / 2 / devicePixelRatio}px`, top: `${HEIGHT * 0.4 / devicePixelRatio}px`,
            gap: `${HEIGHT * 0.009 / devicePixelRatio}px`, font: `${menuDomFontSize()}px Arial`})
        const listGap = `${HEIGHT * 0.0045 / devicePixelRatio}px`
        this.finishedPanel.style.gap = this.finishedList.style.gap = listGap
    }
    enter() {
        this.leave()
        const div = this.container = document.createElement('div')
        div.id = 'replay-open'
        div.style.cssText = 'position:absolute;transform:translateX(-50%);z-index:1;display:flex;flex-direction:column'
        div.addEventListener('click', event => event.stopPropagation())
        const file = document.createElement('input')
        file.type = 'file'
        file.id = 'replay-file'
        file.accept = '.json,application/json'
        file.addEventListener('change', () => file.files[0] && this.openFile(file.files[0]))
        const row = document.createElement('div')
        const url = document.createElement('input')
        url.id = 'replay-url'
        url.placeholder = 'recording URL'
        const open = document.createElement('button')
        open.id = 'replay-open-url'
        open.textContent = 'open'
        open.addEventListener('click', () => this.openUrl(url.value))
        row.append(url, open)
        const finished = this.finishedPanel = document.createElement('div')
        finished.id = 'replay-finished'
        finished.style.cssText = 'display:flex;flex-direction:column;max-height:40vh;overflow-y:auto'
        const heading = document.createElement('b')
        heading.textContent = 'My finished games'
        this.finishedList = document.createElement('div')
        this.finishedList.id = 'replay-finished-list'
        this.finishedList.style.cssText = 'display:flex;flex-direction:column'
        finished.append(heading, this.finishedList)
        div.append(file, row, finished)
        document.body.append(div)
        this.layout()
        this.loadFinished(div)
    }
    leave() {
        this.container?.remove()
        this.container = null
    }
    // Lists the signed-in (or resumable) account's finished games; late results for a closed screen are dropped.
    async loadFinished(container) {
        const list = this.finishedList
        const show = text => {
            list.textContent = ''
            const line = document.createElement('span')
            line.id = 'replay-finished-status'
            line.textContent = text
            list.append(line)
        }
        this.finishedGames = null
        if (typeof onlineSession === 'undefined' || !onlineSession.account && !onlineSession.hasStoredSession) {
            show('sign in (play online) to list your finished games')
            return
        }
        show('loading…')
        const account = onlineSession.account || await onlineSession.resume()
        if (this.container !== container) return
        if (!account) {
            show('sign in (play online) to list your finished games')
            return
        }
        const ack = await onlineSession.myFinishedGames()
        if (this.container !== container) return
        if (!ack.ok) {
            show(`could not list: ${ack.error}`)
            return
        }
        this.finishedGames = ack.games
        if (!ack.games.length) {
            show('no finished games')
            return
        }
        list.textContent = ''
        for (const game of ack.games) {
            const button = document.createElement('button')
            button.className = 'replay-finished-game'
            button.dataset.gameId = game.gameID
            button.textContent = replayFinishedGameText(game)
            button.addEventListener('click', () => this.openFinished(game.gameID))
            list.append(button)
        }
    }
    async openFinished(gameID) {
        const container = this.container
        this.status.text = 'loading…'
        const ack = await onlineSession.replayGame(gameID)
        if (this.container !== container) return false
        if (!ack.ok) {
            this.status.text = `could not load: ${ack.error}`
            return false
        }
        return this.open(ack)
    }
    openFile(file) {
        this.status.text = 'reading…'
        const reader = new FileReader()
        reader.onload = () => this.open(reader.result)
        reader.onerror = () => { this.status.text = 'could not read the file' }
        reader.readAsText(file)
    }
    async openUrl(url) {
        this.status.text = 'loading…'
        try {
            const response = await fetch(url)
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            this.open(await response.text())
        } catch (error) {
            this.status.text = `could not load: ${error.message}`
        }
    }
    open(source) {
        // A replay builds a board, so it waits for the game sprites like every game entry.
        if (!gameSpritesLoaded)
            return whenGameSpritesReady(() => this.open(source))
        let viewer
        try {
            viewer = new ReplayViewer(source)
        } catch (error) {
            this.status.text = error.message
            return false
        }
        try {
            viewer.open()
        } catch (error) {
            console.error('replay: could not open', error)
            this.status.text = `could not open: ${error.message}`
            return false
        }
        this.status.text = ''
        this.leave()
        return true
    }
    click(pos) {
        for (const button of this.buttons) button.click(pos)
    }
    draw(ctx) {
        this.title.draw(ctx)
        this.status.draw(ctx)
        for (const button of this.buttons) button.draw(ctx)
    }
}

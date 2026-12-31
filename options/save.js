// Whether the current game keeps its timers and player history in the online namespace of gameStorageSlot; chosen
// when a game is set up (GameManager.setUpBoard) or loaded (unpackAll).
let onlineGameStorage = false
// The localStorage prefix of the current game's timers and player history: the save slot gameSlot for a local game.
// An online game or a tutorial has no save slot, so it gets its own namespace and never overwrites the offline slot's keys.
function gameStorageSlot() {
    if (onlineGameStorage)
        return 'online:'
    return gameSettings.tutorial ? 'tutorial:' : gameSlot
}

class SaveManager {
    constructor() {
        this.pendingSave = false
        this.flushScheduled = false
        // a save still waiting when the page goes away is written then
        if (typeof window != 'undefined' && window.addEventListener)
            window.addEventListener('pagehide', () => this.flush())
    }
    save() {
        this.pendingSave = false
        // TASK-1496: during a step-by-step playback of AI turns (options/turnPlayback.js) the save stores the computed
        // board, never the playback's intermediate one.
        if (typeof turnPlaybackView !== 'undefined' && turnPlaybackView.isActive())
            return turnPlaybackView.withLiveBoard(() => this.saveBoard())
        this.saveBoard()
    }
    saveBoard() {
        // A tutorial is never saved.
        if (gameSettings.tutorial)
            return
        updateExternal()
        // Nature destroyed since the last neutral turn (a flooded or cleared bush) is not saved: it would be back after a load.
        removeFromArrayIfKilled(nature)

        saveGame()
        //console.log("saved")
    }
    // The turn-end save: the same save, run after the next frame is shown (a task queued from that
    // frame's requestAnimationFrame callback runs after its paint). Whatever could change the saved
    // state first (an input, the next turn end, leaving the game, a load) calls flush(), so the save
    // is never skipped and saves the state of the turn end.
    saveAfterNextFrame() {
        if (typeof requestAnimationFrame != 'function') {
            this.save()
            return
        }
        // a save still waiting is of an earlier turn end (its player's timer and history keys): written first
        this.flush()
        this.pendingSave = true
        if (this.flushScheduled)
            return
        this.flushScheduled = true
        requestAnimationFrame(() => setTimeout(() => {
            this.flushScheduled = false
            this.flush()
        }, 0))
    }
    flush() {
        if (!this.pendingSave)
            return
        this.pendingSave = false
        this.save()
    }
    load() {
        this.flush()
        return loadGame()
    }
}

class JsonUnpackManager {
    constructor() {
        this.unitClass = {
            imp: Imp,
            clawling: Clawling,
            hound: Hound,
            brute: Brute,
            bulwark: Bulwark,
            spitter: Spitter,
            emberArcher: EmberArcher,
            hexcaster: Hexcaster,
            demonQueen: DemonQueen,
            ravager: Ravager,
            demonLord: DemonLord,
            bombard: Bombard,
            mortar: Mortar,
            noob: Noob,
            archer: Archer,
            KOHb: KOHb,
            normchel: Normchel,
            catapult: Catapult
        }
        this.buildingClass = {
            demonPortal: DemonPortal,
            farm: Farm,
            barrack: Barrack,
            wall: Wall, 
            bastion: Bastion,
            tower: Tower,
            lake: Lake,
            sea: Sea, 
            mountain: Mountain,
            invisibleMountain: InvisibleMountain,
            bush: Bush,
            hill: Hill
        }
    }
    setPlayerTimerByIndex(index, _timer) {
        localStorage.setItem(gameStorageSlot() + 'timer' + index, JSON.stringify(_timer))
    }
    getPlayerTimerByIndex(index) {
        return localStorage.getItem(gameStorageSlot() + 'timer' + index)
    }
    static timeNotFound = 9999
    getPlayerTime() {
        let _timer = this.getPlayerTimerByIndex(whooseTurn)
        return _timer ? JSON.parse(_timer).time : timeNotFound
    }
    unpackUnit(packedUnit, _unit) {
        if (packedUnit.name == 'Empty') {
            let empty = new Empty()
            grid.setUnit(empty, packedUnit.coord)
            return empty
        }
        let unit = Unit.withTutorialOwner(packedUnit.tutorialOwner,
            () => new _unit(packedUnit.coord.x, packedUnit.coord.y))
        if (Object.prototype.hasOwnProperty.call(packedUnit, 'id')) unit.id = packedUnit.id
        unit.hp = packedUnit.hp
        unit.wasHitted = packedUnit.wasHitted
        unit.moves = packedUnit.moves
        unit.updateHPBar()
        return unit
    }
    fullUnpackUnit(packedUnit) {
        this.unpackUnit(packedUnit, this.unitClass[packedUnit.name])
    }
    unpackBuilding(packedBuilding, _building) {
        if (packedBuilding.name == 'Empty') {
            let empty = new Empty()
            grid.setBuilding(empty, packedBuilding.coord)
            return empty
        }

        let building = packedBuilding.name == 'demonPortal'
            ? new _building(packedBuilding.coord.x, packedBuilding.coord.y, packedBuilding.category)
            : new _building(packedBuilding.coord.x, packedBuilding.coord.y)
        if (Object.prototype.hasOwnProperty.call(packedBuilding, 'id')) building.id = packedBuilding.id

        building.hp = packedBuilding.hp
        building.wasHitted = packedBuilding.wasHitted

        if (packedBuilding.name == 'barrack' &&
            packedBuilding.unitProduction.name != 'Empty') {
            building.unitProduction = new UnitProduction(
                packedBuilding.unitProduction.turns,
                production[packedBuilding.unitProduction.name].cost,
                this.unitClass[packedBuilding.unitProduction.name],
                packedBuilding.unitProduction.name)
        }
        building.updateHPBar()
        return building
    }
    fullUnpackBuilding(packedBuilding) {
        if (packedBuilding.hill === true)
            return this.unpackBuilding(packedBuilding, Hill)
        return this.unpackBuilding(packedBuilding, this.buildingClass[packedBuilding.name])
    }
    unpackBuildingProduction(packedProduction, _production, _class) {
        if (packedProduction.name == 'Empty') {
            let empty = new Empty()
            return empty
        }

        let res = new _class(
            packedProduction.turns, production[packedProduction.name].cost,
            _production, packedProduction.name)
        
        res.coord = packedProduction.coord

        grid.arr[packedProduction.coord.x][packedProduction.coord.y].building = res
        
        return res
    }
    unpackManufacture(packedManufacture, _manufacture) {
        return this.unpackBuildingProduction(
            packedManufacture, _manufacture, ManufactureProduction)
    }
    fullUnpackManufacture(packedManufacture) {
        return this.unpackManufacture(packedManufacture,
            this.buildingClass[packedManufacture.name])
    }
    unpackExternal(packedExternal, _external) {
        return this.unpackBuildingProduction(packedExternal, _external, ExternalProduction)
    }
    fullUnpackExternal(packedExternal) {
        return this.unpackExternal(packedExternal,
            this.buildingClass[packedExternal.name])
    }
    unpackAllExternal(packedExternal, packedExternalProduction) {
        external = []
        externalProduction = []

        for (let i = 0; i < packedExternal.length; ++i) {
            let packedBuilding = packedExternal[i]
            let res = this.unpackBuilding(packedBuilding, this.buildingClass[packedBuilding.name])
            //external.push(res)
        }
        for (let i = 0; i < packedExternalProduction.length; ++i) {
            let packedProduction = packedExternalProduction[i]
            let res = this.unpackExternal(packedProduction, 
                this.buildingClass[packedProduction.name])
            externalProduction.push(res)
        }
    }
    unpackHexagon(packedHexagon) {
        let x = packedHexagon.coord.x
        let y = packedHexagon.coord.y
        grid.arr[x][y].hexagon = new Hexagon(x, y, packedHexagon.player, packedHexagon.suburb)
    }
    unpackTown(packedTown) {
        let town = new Town(packedTown.coord.x, packedTown.coord.y, true)
        town.isRecentlyCaptured = packedTown.isRecentlyCaptured

        town.hp = packedTown.hp
        town.updateHPBar()
        town.wasHitted = packedTown.wasHitted

        town.suburbs = []
        for (let q = 0; q < packedTown.suburbs.length; ++q) {
            let packedSuburb = packedTown.suburbs[q]
            let hexagon =  grid.arr[packedSuburb.x][packedSuburb.y].hexagon
            // An unknown cell is nobody's suburb (hidden-information boards).
            if (hexagon.unknown)
                continue
            town.suburbs.push(hexagon)
            // hexagon can be in suburbs array, but no be suburb
            // (it need for undo work with no bugs)
            if (Object.prototype.hasOwnProperty.call(packedSuburb, 'isSuburb')) {
                hexagon.isSuburb = Boolean(packedSuburb.isSuburb)
            }
            else if (hexagon.playerColor == town.playerColor) {
                hexagon.isSuburb = true
            }
        }
        for (let q = 0; q < packedTown.buildings.length; ++q) {
            let packedBuilding = packedTown.buildings[q]
            town.buildings.push(
                this.unpackBuilding(packedBuilding, this.buildingClass[packedBuilding.name]))
            town.buildings[q].town = town
        }
        for (let q = 0; q < packedTown.buildingProduction.length; ++q) {
            let packedManufacture = packedTown.buildingProduction[q]
            town.buildingProduction.push(
                this.unpackManufacture(packedManufacture,
                    this.buildingClass[packedManufacture.name]))
            town.buildingProduction[q].town = town
        }
        if (packedTown.unitProduction.name != 'Empty') {
            town.unitProduction = new UnitProduction(
                packedTown.unitProduction.turns,
                production[packedTown.unitProduction.name].cost,
                this.unitClass[packedTown.unitProduction.name],
                packedTown.unitProduction.name)
        }
    }
    unpackAllNature(packedNature) {
        nature = []
        for (let i = 0; i < packedNature.length; ++i) {
            let natureBuilding = new this.buildingClass[packedNature[i].name](
                packedNature[i].coord.x, packedNature[i].coord.y)
        }
    }
    validatePortalTiles(packedExternal, packedPlayers) {
        for (const portal of packedExternal) {
            if (portal.name !== 'demonPortal') continue
            const slot = gameSettings.coop && gameSettings.coop.demonSlot
            if (!Number.isInteger(slot) || !players[slot] || players[slot].role !== 'DEMONS' ||
                    portal.ownerSlot !== slot)
                throw new Error('portal requires demon ownership')
            const {x, y} = portal.coord
            if (isCoordNotOnMap({x, y}, grid.arr.length, grid.arr[0].length) ||
                    !grid.getBuilding({x, y}).isEmpty())
                throw new Error('portal requires empty building cell')
            // The serialized registry is the ownership evidence before units
            // exist. Never repaint a genuine human occupant into a demon.
            for (let i = 0; i < packedPlayers.length; ++i) {
                if (i !== slot && packedPlayers[i].units.some(unit =>
                        unit.name !== 'Empty' && unit.coord.x === x && unit.coord.y === y))
                    throw new Error('portal requires empty or demon-occupied unit cell')
            }
            // Unknown cell (hidden-information board): the portal is a landmark, its cell's colour is not sent.
            const hexagon = grid.getHexagon({x, y})
            if (!hexagon.unknown && hexagon.playerColor !== slot)
                throw new Error('Invalid saved portal ownership')
        }
    }
    unpackAll(jsonGrid, jsonPlayers, jsonExternal, jsonExternalProduction, 
            jsonNature, jsonGoldmines, jsonTimer, jsonWhooseTurn, jsonGameRound, jsonIsFogOfWar, jsonGameSettings) {
        // Reject obsolete co-op saves before mutating the active board or timers.
        const settings = jsonGameSettings == null ? null : JSON.parse(jsonGameSettings)
        let packedExternal = normalizeLegacyCoopPortalCategories(JSON.parse(jsonExternal))
        if (settings && settings.coop) {
            const coop = settings.coop
            // TASK-1511: a hand-made co-op tutorial map has no coop.generation; the turn playback (turnPlaybackView.load)
            // loads its own snapshot of such a board (one this client just serialized) with ownSnapshot set. Every other
            // load (saves, online boards) keeps the check.
            if (!(this.ownSnapshot && coop.tutorial === true))
                getCoopMapScalingFromMetadata(coop)
            if (coop.balanceVersion !== 2 || coop.waveGeneration !== undefined)
                throw new Error('Unsupported co-op wave metadata')
            const savedGrid = JSON.parse(jsonGrid)
            for (const portal of packedExternal) {
                if (portal.name !== 'demonPortal') continue
                if (!COOP_PORTAL_CATEGORIES.includes(portal.category))
                    throw new Error('Invalid saved portal category')
                // A portal is a public landmark: on a hidden-information board its cell may be unknown (null).
                const colour = savedGrid[portal.coord.x]?.[portal.coord.y]
                if (portal.ownerSlot !== coop.demonSlot || (colour !== coop.demonSlot && !(hiddenInfo && colour === null)))
                    throw new Error('Invalid saved portal ownership')
            }
        }
        // A board of the game open in onlineSession (the server loads no onlineSession).
        onlineGameStorage = typeof onlineSession !== 'undefined' && onlineSession.openGameID !== null
        let packedTimer = JSON.parse(jsonTimer)
        if (packedTimer.type == 'long') {
            timer = new LongTimer(packedTimer.time)
        }
        else {
            timer = new Timer()
            timer.time = packedTimer.time
        }
        let packedGrid = JSON.parse(jsonGrid)
        let packedPlayers = JSON.parse(jsonPlayers)
        let packedExternalProduction = JSON.parse(jsonExternalProduction)
        let packedNature = JSON.parse(jsonNature)
        let packedGoldmines = JSON.parse(jsonGoldmines)
        whooseTurn = JSON.parse(jsonWhooseTurn)
        gameRound = JSON.parse(jsonGameRound)
        isFogOfWar = JSON.parse(jsonIsFogOfWar)
        if (jsonGameSettings == null) {
            // default value
            gameSettings = {
                'isOnline': false
            }
        }
        else {
            gameSettings = JSON.parse(jsonGameSettings)
        }
        // Before any restore step that can throw, so later frames still draw.
        normalizeInterfaceSettings(gameSettings)
        normalizeFogLandmarkSettings(gameSettings)

        let gridSize = {
            x: packedGrid.length,
            y: packedGrid[0].length
        }
        grid = new Grid(0, 0, gridSize)


        for (let i = 0; i < packedGrid.length; ++i) {
            for (let j = 0; j < packedGrid[i].length; ++j) {
                // null: a cell whose contents are unknown (hiddenInfo boards)
                grid.arr[i][j].hexagon.firstpaint(packedGrid[i][j])
            }
        }
        goldmines = []
        for (let i = 0; i < packedGoldmines.length; ++i) {
            new Goldmine(packedGoldmines[i].coord.x, packedGoldmines[i].coord.y, packedGoldmines[i].income)
        }

        players = []
        for (let i = 0; i < packedPlayers.length; ++i) {
            if (!i)
                players.push(new NeutralPlayer(packedPlayers[i].color, packedPlayers[i].gold))
            else if (gameSettings.coop && i === gameSettings.coop.demonSlot)
                players.push(new DemonPlayer(packedPlayers[i].color, packedPlayers[i].gold))
            else 
                players.push(new Player(packedPlayers[i].color, packedPlayers[i].gold))

            for (let j = 0; j < packedPlayers[i].towns.length; ++j) {
                let packedTown = packedPlayers[i].towns[j]
                this.unpackTown(packedTown)
            }
        }
        this.validatePortalTiles(packedExternal, packedPlayers)
        for (let i = 0; i < packedPlayers.length; ++i) {
            for (let j = 0; j < packedPlayers[i].units.length; ++j) {
                let packedUnit = packedPlayers[i].units[j]
                this.unpackUnit(packedUnit, this.unitClass[packedUnit.name])
            }
        }
        this.unpackAllExternal(packedExternal, packedExternalProduction)
        this.unpackAllNature(packedNature)

        if (isFogOfWar)
            players[whooseTurn].changeFogOfWarByVision()
    }
}

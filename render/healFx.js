// Heal animations (TASK-1445, concept B 'heal vs repair'), UI only: the rules heal at a turn's start as before
// (Entity.hpIncrease, applied in Player.nextTurn); only the drawing animates, as attackFx does for attacks. Input is
// never blocked: nothing waits for an effect.
// A healed unit's suburb cell lights up (TASK-1971: the suburb heals it): a pale green rim, its glow and a green fill, and
// five '+' signs rise over the unit. The light and the '+' are images made once (lightImage, plusImage); every cell's light
// is drawn before the first unit, so none covers a unit healing beside it. The unit lifts by at most 0.05 r (5 px at the
// concept's r = 100) with a short green tint (one tinted copy per sprite, made once), its new hp pips fill in with a flash
// and a green '+N' floats up. A level-of-detail frame has the light without the '+' signs and '+N'. A healed building is repaired (TASK-1446): a hammer taps twice at
// its roof with gold spark bursts, brick chips fly in to its walls, its new pips flash in and a green '+N' floats up (its
// hp bar is left out of the grid's bar passes while the effect holds it: Grid.healBarHidden).
// TASK-1446: a turn start's heals play as a staggered wave once it is seen (startWave): those whose cell is off screen
// then are skipped (their hp and pips are final), the rest start one after another by their distance from the screen's
// centre, min(60 ms, 1500 ms / n) apart (the last about 1.5 s after the first at most); at most maxDrawn effects play at
// once, one due while that many play is skipped (startDue), not delayed.
// Offline the turn player's heals are read around its nextTurn (before / after, offlineNextTurn); their clock starts on
// the first frame drawn without the pass-device screen (prune), so nothing plays behind it. While an effect plays its
// unit is left out of the grid's unit passes (Grid.getStillUnit reads hidden) and drawn here, over the board's frame
// (drawMain): a held still or level-of-detail frame stays held, a zoom gesture keeps its raster, the board cache is not
// rebuilt for an effect. A finished effect keeps its unit (drawn in place, as the board draws it) until the board
// changes anyway (the unit moves, dies or its bars change, a camera pan, an undo, the turn's end), as attackFx does.
// Plain canvas code: rects, lines and images made once (shadowBlur only while the light's is made); no filters or new
// assets. Off when otherSettings.animateHeals is false (no effect is queued; running ones end at once).
// TASK-1447: others' heals the screen's player sees play too, in place (no camera move), in the next wave of its view.
// Offline an AI's turn start heals its units and buildings and then plays (Player.nextTurn calls healed before the AI's
// moves); each heal on a cell the viewer sees (the last local human's fog: endTurn keeps a copy, as attackFx; all cells
// without fog) is queued, fogged ones get nothing. endTurn drops the ended turn's own effects and keeps others' waiting
// ones; a new local human viewer drops those (setViewer, no leak to the next human). Online and co-op the heals arrive
// in the server's cell diffs (remoteBefore / remoteAfter around applyCellDiff in gameDiffHandler.apply, as attackFx):
// the same entity on the same cell with more hp, not hit before the diff (a heal needs wasHitted false; an undo of a hit
// restores hp of a hit entity), on a cell seen before and after it (a cell revealed from fog is not a heal); the player's
// own heals online too. A peer's observed mid-turn action (onlineObservation) never heals (heals happen at turn starts).
// TASK-1994: kind 'unpaid' (concept S1): a unit that died because its army was not paid stands whole until its start, then
// breaks from left to right into dust of its own colours that blows away to the right. It is dead and off the board, so it is
// not in hidden and no check of its state ends it: its time does (prune). The units start one after another from the left
// (startDust); none is skipped for maxDrawn: above dustUnits they have fewer grains each (dustOf).
// TASK-1995: offline Player.crisisPenalty queues it (unpaid) for the turn player's army and for an AI's units the viewer
// sees; an AI's in fog when the view opens are dropped (prune). A unit made on or moved onto such a cell is seen at once: the
// dead one's picture is not drawn over it, only its dust.
// TASK-1996: online the server has played the turn start: the units that stood on the board shown before the own turn's board
// get it (armyBefore / armyAfter, options/onlineLogic.js receiveBoard).
// TASK-1997: others' armies online: the game:diff of their turn start (remoteAfter's unpaid: remoteEffects.unpaidArmy).
// API: play(event), draw(ctx, now), isActive(), clear(), now(); the hooks call before(slot) / after(snapshot), healed(player),
// unpaid(player), endTurn(), setViewer(slot), remoteBefore(records) / remoteAfter(snapshot, unpaid),
// armyBefore(slot) / armyAfter(units, slot) and prune().
// Removing this file and its guarded calls leaves the game as it was.
class HealFx {
    // Most effects queued (a bound on memory): a new one drops the oldest.
    maxEffects = 256
    // Most effects playing at once (the wave's cap): one due while that many play is skipped.
    maxDrawn = 16
    // The most units of a dying army that break into all their grains (TASK-1998): a larger one has fewer and larger grains, in
    // all no more than this many units have and fewer the larger it is (dustOf), drawn by colour (drawByColour).
    dustUnits = 8
    // ms of the unit effect (the concept's unit part: 0.7 of its 1 s loop) and of the building repair.
    durations = {unit: 700, building: 900, unpaid: 1350}
    // The wave's start step: min(step, span / n) ms for n heals.
    wave = {step: 60, span: 1500}
    // The dust's wave: ms before its first unit, the most between two units and the most for all of them (the last ends at
    // lead + span + durations.unpaid = 2600 ms).
    dustWave = {lead: 200, step: 150, span: 1050}
    // image -> {copy, px, n, round, colours}: its copy in main memory, the pixels and the colours of its n x n cells (dustSource).
    dustSources = new Map()
    // The last wave started (tests and evidence): its clock, heals started, step, heals skipped off screen.
    lastWave = null
    effects = []
    // The units the effects draw (hideUnits; Grid.getStillUnit looks them up directly).
    hidden = new Set()
    // image -> green tinted copy (a canvas of the sprite's size), made on first use.
    tints = new Map()
    // The lit cell and a '+' sign: canvases made on first use (lightImage, plusImage) at IMAGE_R px to the hexagon's radius,
    // reaching LIGHT_REACH and PLUS_REACH radii from their centres.
    light = null
    plus = null
    static IMAGE_R = 128
    static LIGHT_REACH = 1.5
    static PLUS_REACH = 0.15
    // The five signs' x offsets from the unit's centre in r.
    static PLUS_X = [-0.55, 0.5, -0.2, 0.62, 0.2]
    // Brick chips (the concept's 10): angle (radians) and start (in the repair's s), made once.
    chips = Float32Array.from({length: 20}, (_, j) => j % 2 ? 0.15 + 0.3 * ((Math.floor(j / 2) * 0.381 + 0.17) % 1) :
        2 * Math.PI * ((j / 2 * 0.618 + 0.05) % 1))
    // The repair's two taps: when their spark bursts start (in s).
    static TAPS = [0.15, 0.45]
    // The dust (TASK-1994): a grain's flight as a part of its unit's time, and the colours it goes through.
    static DUST_FLIGHT = 0.45
    static DUST_SHADES = 5
    // A big army's grain colours are rounded to multiples of this (of 255): few fill styles (drawByColour).
    static DUST_COARSE = 16
    // Random numbers in (0, 1) that only depend on coord (a function giving the next one).
    static random(coord) {
        let seed = (coord.x * 7919 + coord.y * 104729 + 1) * 48271 % 2147483647
        return () => (seed = seed * 16807 % 2147483647) / 2147483647
    }
    // Counters for tests and evidence: effects queued, dropped by the queue bound, heals of no animated kind, heals skipped
    // off screen when their wave started, effects skipped by the cap (maxDrawn).
    stats = {queued: 0, dropped: 0, skipped: 0, offscreen: 0, capped: 0}
    // A prune ran since the last draw (draw).
    pruned = false
    // The camera at the last prune (offset and scale), to tell a pan.
    camera = {x: NaN, y: NaN, scale: NaN}
    // The local human whose view the effects are for (offline), and the ended human's fog others' heals are judged by.
    viewer = null
    view = null
    // The turn start snapshot waiting for its heals (before -> healed / after).
    pending = null
    // Clock in ms; tests may replace it.
    now() {
        return typeof performance != 'undefined' ? performance.now() : Date.now()
    }
    enabled() {
        return typeof otherSettings === 'undefined' || otherSettings.animateHeals !== false
    }
    // Whether the screen's player sees coord: no fog, else the ended human's fog copy (an AI turn's vision is in
    // grid.fogOfWar then) or the board's fog.
    seen(coord) {
        if (typeof isFogOfWar === 'undefined' || !isFogOfWar || typeof grid === 'undefined' || !grid.fogOfWar)
            return true
        return Boolean((this.view || grid.fogOfWar)[coord.x]?.[coord.y])
    }
    // The hp of slot's units and buildings before its turn start heals them (offlineNextTurn); null when off. A slot that is
    // not a local human (an AI) is others': its heals are queued for the cells the viewer sees.
    before(slot) {
        this.pending = null
        if (!this.enabled() || typeof players === 'undefined' || !players[slot] || players[slot].isNeutral || typeof grid === 'undefined')
            return null
        const entities = [], hp = []
        for (const unit of players[slot].units)
            if (!unit.killed && unit.hp < unit.maxHP) {
                entities.push(unit)
                hp.push(unit.hp)
            }
        for (const column of grid.arr)
            for (const cell of column) {
                const b = cell.building
                if (b.notEmpty() && !b.isNature && b.hp !== undefined && b.playerColor === slot && b.hp < b.maxHP) {
                    entities.push(b)
                    hp.push(b.hp)
                }
            }
        return this.pending = {slot, player: players[slot], other: players[slot].constructor !== Player, entities, hp, done: false}
    }
    // Player.nextTurn has applied player's heals (an AI plays after it): the pending snapshot's heals are read now.
    healed(player) {
        if (this.pending && this.pending.player === player)
            this.after(this.pending)
    }
    // Player.crisisPenalty is about to kill player's army at its turn start (between before and after: offline): an 'unpaid'
    // effect for each unit (others': on a cell the viewer sees).
    unpaid(player) {
        const pending = this.pending
        if (!pending || pending.player !== player)
            return
        for (const unit of player.units) {
            if (unit.killed || pending.other && !this.seen(unit.coord))
                continue
            const effect = this.play({entity: unit, coord: {x: unit.coord.x, y: unit.coord.y}, kind: 'unpaid', sprite: this.imageOf(unit)})
            if (effect) {
                effect.other = pending.other
                effect.slot = pending.slot
            }
        }
    }
    // After the turn start: a heal event for each entity whose hp rose (others': on a cell the viewer sees). Once per
    // snapshot.
    after(snapshot) {
        if (!snapshot || snapshot.done)
            return 0
        snapshot.done = true
        if (this.pending === snapshot)
            this.pending = null
        let n = 0
        for (let i = 0; i < snapshot.entities.length; ++i) {
            const entity = snapshot.entities[i], amount = entity.hp - snapshot.hp[i]
            if (!(amount > 0) || entity.killed)
                continue
            const unit = entity.isUnit
            const coord = unit ? entity.coord : entity.hexagon?.coord ?? entity.coord
            if (snapshot.other && !this.seen(coord))
                continue
            const effect = this.play({entity, coord: {x: coord.x, y: coord.y}, kind: unit ? 'unit' : 'building', amount, from: snapshot.hp[i],
                sprite: this.imageOf(entity)})
            if (effect) {
                effect.other = snapshot.other
                ++n
            }
        }
        return n
    }
    // A turn ends: its own effects stop; others' waiting ones (an AI turn just played) stay for the next view, but not the
    // rest of an army whose dust has begun (its wave has start times). A local
    // human's ending turn leaves its fog as the view others' heals are judged by (offline).
    endTurn() {
        this.pending = null
        this.effects = this.effects.filter(e => e.other && !e.begun && (e.kind !== 'unpaid' || e.startTime === null))
        this.hideUnits()
        const ending = typeof players !== 'undefined' && typeof whooseTurn !== 'undefined' ? players[whooseTurn] : null
        if (ending && ending.constructor === Player && !(typeof gameSettings !== 'undefined' && gameSettings.isOnline))
            this.view = typeof isFogOfWar !== 'undefined' && isFogOfWar && grid.fogOfWar ? grid.fogOfWar.map(column => Array.from(column)) : null
    }
    // The screen shows slot's view (its fog rebuilt): others' effects queued for another human's view are dropped (slot's
    // own heals stay). An AI slot keeps the last human's view.
    setViewer(slot) {
        if (typeof players !== 'undefined' && players[slot]?.constructor !== Player)
            return
        if (this.viewer !== null && this.viewer !== slot) {
            this.effects = this.effects.filter(e => !e.other)
            this.hideUnits()
        }
        this.viewer = slot
        this.view = null
    }
    // An online change's cells before applyCellDiff (records: the diff's cells): their unit and building with hp, whether
    // each was hit, and whether the screen's player saw the cell.
    remoteBefore(records) {
        if (!this.enabled() || !Array.isArray(records) || typeof grid === 'undefined')
            return null
        const cells = []
        for (const record of records) {
            const cell = grid.arr[record.x]?.[record.y]
            if (!cell || cell.hexagon.unknown)
                continue
            const coord = {x: record.x, y: record.y}
            if (!this.seen(coord))
                continue
            const unit = cell.unit.notEmpty() && cell.unit.hp < cell.unit.maxHP && !cell.unit.wasHitted ? cell.unit : null
            const b = cell.building
            const building = b.notEmpty() && !b.isNature && b.hp !== undefined && b.hp < b.maxHP && !b.wasHitted ? b : null
            if (unit || building)
                cells.push({coord, unit, hp: unit?.hp, building, buildingHp: building?.hp, moves: unit?.moves})
        }
        return cells
    }
    // After applyCellDiff: the same unit or building on its cell with more hp, the cell still seen, is a heal event.
    // unpaid: the cells whose unit died unpaid (remoteEffects.unpaidArmy): an 'unpaid' effect for each.
    remoteAfter(before, unpaid = null) {
        if (!before)
            return 0
        let n = 0
        for (const {x, y, unit, unitColour, unitPos} of unpaid?.values() ?? []) {
            // (the unit as it stood: its object may be another unit now, and its owner is its cell's, unknown in fog)
            const coord = {x, y}
            const entity = Object.create(unit, {coord: {value: coord}, pos: {value: unitPos}, playerColor: {value: unitColour}})
            const effect = this.play({entity, coord, kind: 'unpaid', sprite: this.imageOf(entity)})
            if (effect) {
                effect.other = this.seen(coord)
                ++n
            }
        }
        for (const cell of before) {
            const coord = cell.coord
            if (!this.seen(coord) || grid.arr[coord.x][coord.y].hexagon.unknown)
                continue
            for (const [entity, from, kind] of [[cell.unit, cell.hp, 'unit'], [cell.building, cell.buildingHp, 'building']]) {
                if (!entity || entity.killed || !(entity.hp > from))
                    continue
                if ((kind === 'unit' ? grid.getUnit(coord) : grid.getBuilding(coord)) !== entity)
                    continue
                const effect = this.play({entity, coord: {x: coord.x, y: coord.y}, kind, amount: entity.hp - from, from,
                    sprite: this.imageOf(entity)})
                if (effect) {
                    effect.other = true
                    ++n
                }
            }
        }
        return n
    }
    // slot's units still standing before an online board of its turn start is loaded, with their pictures; null when off.
    armyBefore(slot) {
        if (!this.enabled() || typeof players === 'undefined' || !players[slot] || typeof grid === 'undefined' || !grid)
            return null
        return players[slot].units.filter(unit => !unit.killed).map(unit =>
            ({entity: unit, coord: {x: unit.coord.x, y: unit.coord.y}, kind: 'unpaid', sprite: this.imageOf(unit)}))
    }
    // After the load (which cleared the effects): no unit and no gold left is an army that was not paid (Player.crisisPenalty):
    // an 'unpaid' effect for each of them.
    armyAfter(units, slot) {
        const player = players[slot]
        if (!units || !player || player.gold !== 0 || player.units.some(unit => !unit.killed))
            return 0
        // (a unit's owner is its cell's, and in fog the new board no longer knows that cell: the picture needs it)
        for (const {entity} of units)
            Object.defineProperty(entity, 'playerColor', {value: slot})
        return units.filter(event => this.play(event)).length
    }
    // event: {entity, coord, kind 'unit' | 'building', amount, from (hp before), sprite}, or {entity, coord, kind 'unpaid',
    // sprite} for a unit that dies unpaid (played before or after its kill). Its clock starts on the first frame
    // drawn without the pass-device screen (prune). Returns the effect, or null.
    play(event) {
        const unpaid = event?.kind === 'unpaid'
        if (!this.enabled() || !event || !event.entity || !unpaid && !(event.amount > 0))
            return null
        if (!unpaid && event.kind !== 'unit' && event.kind !== 'building') {
            ++this.stats.skipped
            return null
        }
        const unit = event.entity
        const effect = event
        if (!unpaid)
            effect.from ??= unit.hp - event.amount
        effect.sprite ??= this.imageOf(unit)
        effect.duration = this.durations[event.kind]
        // (set by startWave; begun: started by startDue)
        effect.startTime = null
        effect.begun = false
        effect.hp = unit.hp
        effect.moves = unit.moves
        // The bar before the heal (the pips the effect fills in): its own HealthBar at the entity's bar position.
        effect.oldBar = null
        if (!unpaid && unit.hpBar && typeof HealthBar !== 'undefined') {
            effect.oldBar = new HealthBar(unit.hpBar.pos, unit.maxHP)
            // TASK-1491: the heal fills exactly the pending pips the bar showed before it.
            effect.oldBar.repaintRects(effect.from, event.amount)
        }
        this.effects = this.effects.filter(e => e.entity !== unit)
        this.effects.push(effect)
        ++this.stats.queued
        while (this.effects.length > this.maxEffects) {
            this.effects.shift()
            ++this.stats.dropped
        }
        this.hideUnits()
        return effect
    }
    clear() {
        this.effects.length = 0
        this.hidden.clear()
    }
    // The pass-device screen covers the board: the effects wait.
    held() {
        return typeof nextTurnPauseInterface !== 'undefined' && !!nextTurnPauseInterface?.visible
    }
    finished(e, now = this.now()) {
        return e.startTime !== null && now - e.startTime >= e.duration
    }
    // Starts waiting effects as a wave (no pass-device screen: startWave), drops those whose entity is no longer as the
    // heal left it (a unit moved, killed, hit, its moves spent; a building destroyed or hit) and finished ones once the
    // camera pans (their units and bars go back to the board's passes in a frame drawn live anyway), and starts the due
    // ones under the cap (startDue).
    prune(now = this.now()) {
        this.pruned = true
        if (!this.enabled() && this.effects.length)
            this.clear()
        const moved = this.cameraMoved()
        if (!this.effects.length)
            return
        const panning = this.panning(moved)
        const before = this.effects.length
        // (an AI's army is not shown in the fog of the view that opened)
        this.effects = this.effects.filter(e => e.kind !== 'unpaid' || !e.other || e.startTime !== null || this.seen(e.coord))
        if (!this.held() && this.effects.some(e => e.startTime === null)) {
            this.startDust(now)
            if (this.effects.some(e => e.startTime === null))
                this.startWave(now)
        }
        this.effects = this.effects.filter(e => {
            const u = e.entity
            if (e.kind === 'unpaid')
                return !this.finished(e, now)
            if (u.killed || u.hp !== e.hp || panning && this.finished(e, now))
                return false
            // (others' waiting heals: the AI played on after its heals; a unit still on its cell keeps its effect)
            if (e.other && !e.begun)
                e.moves = u.moves
            if (e.kind === 'building')
                return grid.arr[e.coord.x]?.[e.coord.y]?.building === u
            return u.coord.x === e.coord.x && u.coord.y === e.coord.y && grid.getUnit(e.coord) === u && u.moves === e.moves
        })
        this.startDue(now)
        if (this.effects.length !== before)
            this.hideUnits()
    }
    // The waiting 'unpaid' effects' wave, from now: one off the main canvas is dropped (nothing of it stays on the board), the
    // others start from left to right, units of one column in an order of their own.
    startDust(now) {
        const waiting = this.effects.filter(e => e.kind === 'unpaid' && e.startTime === null)
        if (!waiting.length)
            return
        const ctx = typeof mainCtx !== 'undefined' ? mainCtx : null
        const t = ctx?.getTransform?.(), w = ctx?.canvas?.width, h = ctx?.canvas?.height, half = assets.size / 2
        const skipped = new Set(waiting.filter(({entity: {pos}}) => {
            const x = t ? t.a * (pos.x + half) + t.c * (pos.y + half) + t.e : 0, y = t ? t.b * (pos.x + half) + t.d * (pos.y + half) + t.f : 0
            return w > 0 && h > 0 && !(x >= 0 && y >= 0 && x <= w && y <= h)
        }))
        this.stats.offscreen += skipped.size
        if (skipped.size)
            this.effects = this.effects.filter(e => !skipped.has(e))
        const army = waiting.filter(e => !skipped.has(e)), {lead, step, span} = this.dustWave
        for (const e of army) {
            e.order = HealFx.random(e.coord)()
            // (read back from the GPU here, while the army stands, not when a unit starts)
            this.dustSource(this.imageOf(e.entity) || e.sprite)
        }
        army.sort((a, b) => a.entity.pos.x - b.entity.pos.x || a.order - b.order)
        army.forEach((e, i) => {
            e.startTime = now + lead + i * Math.min(step, span / Math.max(1, army.length - 1))
            e.army = army.length
        })
    }
    // The waiting effects' wave, from now: those whose entity's centre is off the main canvas are skipped (stats.offscreen,
    // settled: finished at once), the rest start by their distance from the canvas centre, min(wave.step, wave.span / n) ms
    // apart. The effects are kept in start order.
    startWave(now) {
        const ctx = typeof mainCtx !== 'undefined' ? mainCtx : null
        const t = ctx?.getTransform?.(), w = ctx?.canvas?.width, h = ctx?.canvas?.height
        const half = typeof assets !== 'undefined' ? assets.size / 2 : 0
        let offscreen = 0, n = 0
        const wave = []
        for (const e of this.effects) {
            if (e.startTime !== null)
                continue
            e.distance = 0
            if (t && w > 0 && h > 0) {
                const cx = e.entity.pos.x + half, cy = e.entity.pos.y + half
                const x = t.a * cx + t.c * cy + t.e, y = t.b * cx + t.d * cy + t.f
                if (!(x >= 0 && y >= 0 && x <= w && y <= h)) {
                    ++offscreen
                    this.settle(e, now)
                    e.offscreen = true
                    continue
                }
                e.distance = Math.hypot(x - w / 2, y - h / 2)
            }
            ++n
            wave.push(e)
        }
        wave.sort((a, b) => a.distance - b.distance)
        const step = n ? Math.min(this.wave.step, this.wave.span / n) : 0
        for (let i = 0; i < wave.length; ++i)
            wave[i].startTime = now + i * step
        this.effects.sort((a, b) => a.startTime - b.startTime)
        this.stats.offscreen += offscreen
        this.lastWave = {at: now, n, step, offscreen}
    }
    // Starts the effects due by now in start order; one due while maxDrawn play is skipped (stats.capped, settled: its hp
    // and pips final).
    startDue(now) {
        let playing = 0
        for (const e of this.effects)
            if (e.kind !== 'unpaid' && e.begun && now - e.startTime < e.duration)
                ++playing
        for (const e of this.effects) {
            if (e.begun || e.startTime === null || e.startTime > now)
                continue
            if (e.kind === 'unpaid') {
                e.begun = true
                continue
            }
            if (playing >= this.maxDrawn) {
                this.settle(e, now)
                e.capped = true
                ++this.stats.capped
            }
            else {
                e.begun = true
                if (now - e.startTime < e.duration)
                    ++playing
            }
        }
    }
    // A skipped heal (off screen at its wave's start, or due while maxDrawn play): finished at once, its unit or building
    // drawn here as the board draws it (hp and pips final) until the board changes anyway, as a finished effect. It stays
    // in effects so the board's unit and bar passes (hidden) do not change during the wave: a change there makes the
    // board's held still frame again (TASK-1448: one board redraw and snapshot per skipped heal).
    settle(e, now) {
        e.startTime = now - e.duration
        e.begun = true
    }
    // Whether the camera moved since the last prune at the same scale (and follows it).
    cameraMoved() {
        if (typeof canvas === 'undefined' || !canvas?.offset)
            return false
        const c = this.camera, o = canvas.offset
        const moved = (c.x !== o.x || c.y !== o.y) && c.scale === canvas.scale
        c.x = o.x
        c.y = o.y
        c.scale = canvas.scale
        return moved
    }
    // Whether the camera pans: moved or Screen.surfaceMoving, out of a zoom gesture.
    panning(moved) {
        const screen = typeof gameEvent !== 'undefined' ? gameEvent?.screen : undefined
        return (moved || !!screen?.surfaceMoving) && !screen?.zoomGesture
    }
    hideUnits() {
        this.hidden.clear()
        for (const e of this.effects)
            if (e.kind !== 'unpaid')
                this.hidden.add(e.entity)
    }
    // An effect plays or waits for its start in a wave (one behind the pass-device screen or held at its end does not).
    isActive() {
        this.prune()
        const now = this.now()
        return this.effects.some(e => e.startTime !== null && now - e.startTime < e.duration)
    }
    // How many effects play (started by startDue, not finished) at now.
    playing(now = this.now()) {
        let n = 0
        for (const e of this.effects)
            if (e.begun && now - e.startTime < e.duration)
                ++n
        return n
    }
    imageOf(entity) {
        return typeof cachedImages !== 'undefined' && typeof grid !== 'undefined' ? grid.getEntityBodyImage(entity) : undefined
    }
    ease(t) {
        return 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, t)))
    }
    // drawMain prunes before the board is drawn (its units left out by that prune's hidden set); the draw after it in the
    // same frame does not prune again.
    draw(ctx, now = this.now()) {
        if (!this.pruned)
            this.prune(now)
        this.pruned = false
        if (!this.effects.length)
            return
        const t = ctx.getTransform(), margin = 3 * basis.r, half = assets.size / 2
        const lod = typeof grid !== 'undefined' && (grid.lod || !!grid.lodTransform?.(ctx))
        // (the board's transform: cached bars are made for it, blitBars)
        this.restTransform = t
        const flying = []
        const reach = Math.abs(t.a) * margin
        const offScreen = u => {
            const cx = u.pos.x + half, cy = u.pos.y + half
            const x = t.a * cx + t.c * cy + t.e, y = t.b * cx + t.d * cy + t.f
            return x < -reach || y < -reach || x > ctx.canvas.width + reach || y > ctx.canvas.height + reach
        }
        // (an effect waiting behind the pass-device screen or for its start in the wave: its first pose, the bar before the heal)
        const progress = e => e.startTime === null || !e.begun ? 0 : Math.max(0, Math.min(1, (now - e.startTime) / e.duration))
        // The healed units' cells, all of them under every unit drawn here.
        for (const e of this.effects)
            if (e.kind === 'unit' && !offScreen(e.entity))
                this.drawCellLight(ctx, e, progress(e))
        for (const e of this.effects) {
            if (offScreen(e.entity))
                continue
            ctx.save()
            const s = progress(e)
            if (e.kind === 'unpaid') {
                this.drawUnpaid(ctx, e, s, Math.abs(t.a))
                flying.push([e, s])
            }
            else if (e.kind === 'building')
                this.drawRepair(ctx, e, this.finished(e, now) && e.begun ? 1 : s, lod)
            else if (this.finished(e, now) && e.begun)
                this.drawUnit(ctx, e, 0, 1.4, 0, lod)
            else
                this.drawUnitHeal(ctx, e, s, lod)
            ctx.restore()
        }
        // (a big army's units get ready one in each frame, ahead of their start: several start in one frame)
        const next = flying.find(([e]) => e.army > this.dustUnits && e.dust === undefined)?.[0]
        if (next)
            next.dust = this.dustOf(next, Math.abs(t.a))
        // (every unit's grains after all the pictures: over them, and one run of rectangles for the GPU's recorder)
        if (flying.length) {
            ctx.save()
            const byColour = new Map()
            for (const [e, s] of flying)
                this.drawGrains(ctx, e, s, e.army > this.dustUnits ? byColour : null)
            this.drawByColour(ctx, byColour)
            ctx.restore()
        }
    }
    // How strong the unit heal is at s: 0 at its ends, 1 halfway.
    swell(s) {
        return s > 0 && s < 1 ? Math.sin(Math.PI * s) : 0
    }
    // The healed unit's cell lit at s in [0, 1].
    drawCellLight(ctx, e, s) {
        const a = Math.min(1, 1.3 * this.swell(s))
        if (!(a > 0))
            return
        const d = HealFx.LIGHT_REACH * basis.r, half = assets.size / 2, u = e.entity
        ctx.globalAlpha = a
        ctx.drawImage(this.lightImage(), u.pos.x + half - d, u.pos.y + half - d, 2 * d, 2 * d)
        ctx.globalAlpha = 1
    }
    // The unit heal over its lit cell, s in [0, 1]. Sizes in r (basis.r): the concept's scene had r = 100 px.
    drawUnitHeal(ctx, e, s, lod) {
        const r = basis.r, u = e.entity, half = assets.size / 2
        const x = u.pos.x + half, y = u.pos.y + half, a = this.swell(s)
        this.drawUnit(ctx, e, -0.05 * r * a, (s - 0.35) / 0.3, 0.3 * a, lod)
        if (lod)
            return
        // the '+' signs, one after another from the cell's lower half to over its upper half
        const d = HealFx.PLUS_REACH * r
        for (let j = 0; j < HealFx.PLUS_X.length; ++j) {
            const q = s * 1.5 - j * 0.13
            if (!(q > 0 && q < 1))
                continue
            ctx.globalAlpha = this.swell(q)
            ctx.drawImage(this.plusImage(), x + HealFx.PLUS_X[j] * r - d, y + (0.55 - 1.15 * q) * r - d, 2 * d, 2 * d)
        }
        ctx.globalAlpha = 1
        this.drawGain(ctx, x, y - 1.1 * r, (s - 0.35) / 0.65, e.amount, r)
    }
    // The unit lifted by dy, its hp bar filled to k (0: before the heal, 1: after; the new pips flash around k = 0.6) and
    // its sprite tinted green at tint.
    drawUnit(ctx, e, dy, k, tint, lod) {
        const u = e.entity, image = this.imageOf(u) || e.sprite
        ctx.save()
        ctx.translate(0, dy)
        if (!lod)
            this.drawBars(ctx, e, k)
        if (image) {
            ctx.drawImage(image, u.pos.x, u.pos.y)
            if (tint > 0) {
                ctx.globalAlpha = tint
                ctx.drawImage(this.tinted(image), u.pos.x, u.pos.y)
                ctx.globalAlpha = 1
            }
        }
        ctx.restore()
    }
    // The dust (S1), s in [0, 1]; scale: device px per world unit. The picture in small cells: each stays in place until its
    // leave time (a ragged front from left to right), then flies right and up as a square grain that darkens, shrinks and
    // fades (drawGrains). The cells still in place are one canvas (e.dust.canvas) the leaving ones are cut out of.
    drawUnpaid(ctx, e, s, scale) {
        const x0 = e.entity.pos.x, y0 = e.entity.pos.y
        // (a unit that stands there now is not covered)
        const free = typeof grid === 'undefined' || grid.getUnit(e.coord).isEmpty()
        if (s <= 0) {
            const image = this.imageOf(e.entity) || e.sprite
            if (image && free)
                ctx.drawImage(image, x0, y0)
            return
        }
        const dust = e.dust ??= this.dustOf(e, scale)
        if (!dust)
            return
        const {canvas, cells, n} = dust, edge = i => Math.round(i * canvas.width / n)
        if (dust.gone < cells.length) {
            const g = canvas.getContext('2d')
            for (let c; (c = cells[dust.gone]) && c.leave <= s; ++dust.gone)
                g.clearRect(edge(c.i), edge(c.j), edge(c.i + 1) - edge(c.i), edge(c.j + 1) - edge(c.j))
            if (free)
                ctx.drawImage(canvas, x0, y0)
        }
    }
    // byColour: the grains are not drawn but put there, fill style -> [x, y, size, alpha, ...] (drawByColour).
    drawGrains(ctx, e, s, byColour = null) {
        const dust = e.dust
        if (!dust || s <= 0)
            return
        const {cells, step} = dust, x0 = e.entity.pos.x, y0 = e.entity.pos.y, r = basis.r
        // (the cells are in the order they leave: those whose flight is over come first)
        while (dust.spent < dust.gone && (s - cells[dust.spent].leave) / HealFx.DUST_FLIGHT >= 1)
            ++dust.spent
        for (let k = dust.spent; k < dust.gone; ++k) {
            const c = cells[k], p = (s - c.leave) / HealFx.DUST_FLIGHT
            if (!c.colours || p >= 1)
                continue
            const go = p * p * 0.6 + p * 0.4, size = step * (1 - 0.55 * p) * c.size
            const colour = c.colours[Math.min(HealFx.DUST_SHADES - 1, Math.floor(p * HealFx.DUST_SHADES))]
            const x = x0 + c.i * step + go * r * c.right + Math.sin(c.phase + p * 6) * 0.05 * r
            const y = y0 + c.j * step - go * r * c.up + Math.sin(c.phase * 2 + p * 4) * 0.05 * r
            if (byColour) {
                const grains = byColour.get(colour)
                if (grains)
                    grains.push(x, y, size, 1 - p * p)
                else
                    byColour.set(colour, [x, y, size, 1 - p * p])
                continue
            }
            ctx.globalAlpha = 1 - p * p
            ctx.fillStyle = colour
            ctx.fillRect(x, y, size, size)
        }
    }
    // A big army's grains, one fill style after another: setting it for each grain is over half of a grain's cost.
    drawByColour(ctx, byColour) {
        for (const [colour, grains] of byColour) {
            ctx.fillStyle = colour
            for (let k = 0; k < grains.length; k += 4) {
                ctx.globalAlpha = grains[k + 3]
                ctx.fillRect(grains[k], grains[k + 1], grains[k + 2], grains[k + 2])
            }
        }
    }
    // An 'unpaid' effect's picture and its cells by leave time, made when it starts or shortly before: n cells a side, at most
    // 40 and no smaller than 2 device px, fewer in an army above dustUnits: all its grains are no more than those of dustUnits
    // units (at 40 units 0.6 of them). The grains' randomness comes from the unit's cell: the same unit breaks the same way every time. Null without a picture.
    dustOf(e, scale) {
        const source = this.dustSource(this.imageOf(e.entity) || e.sprite)
        if (!source)
            return null
        const image = source.copy
        const fewer = Math.min(1, this.dustUnits / e.army) ** 0.65
        const n = Math.max(6, Math.round(fewer * Math.min(40, image.width * scale / 2)))
        const canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        canvas.getContext('2d', {willReadFrequently: true}).drawImage(image, 0, 0)
        const colours = this.dustCells(source, n, e.army > this.dustUnits ? HealFx.DUST_COARSE : 1)
        const random = HealFx.random(e.coord), cells = []
        for (let j = 0; j < n; ++j)
            for (let i = 0; i < n; ++i) {
                const front = 0.55 * (0.8 * i + 0.2 * (n - j)) / n + 0.3 * random() + 0.06 * Math.sin(9 * j / n)
                cells.push({i, j, leave: front, right: 0.95 * (0.6 + random()), up: 0.15 + 0.75 * random(),
                    phase: 2 * Math.PI * random(), size: 1.1 * (0.6 + 0.9 * random()), colours: colours[j * n + i]})
            }
        // (the first grain leaves at s = 0, the last one is gone at s = 1)
        const fronts = cells.filter(c => c.colours).map(c => c.leave), first = Math.min(...fronts), last = Math.max(...fronts)
        for (const c of cells)
            c.leave = Math.max(0, Math.min(1, (c.leave - first) / (last - first || 1))) * (1 - HealFx.DUST_FLIGHT)
        cells.sort((a, b) => a.leave - b.leave)
        return {canvas, cells, n, step: canvas.width / n, gone: 0, spent: 0}
    }
    // image's entry in dustSources, made on first use; null without a picture. Its pixels are read once, here: each
    // read waits for the GPU.
    dustSource(image) {
        if (!(image?.width > 0))
            return null
        let source = this.dustSources.get(image)
        // (a sprite rebuilt at another size is the same canvas)
        if (source?.copy.width !== image.width) {
            const copy = document.createElement('canvas')
            copy.width = image.width
            copy.height = image.height
            const g = copy.getContext('2d', {willReadFrequently: true})
            g.drawImage(image, 0, 0)
            const px = g.getImageData(0, 0, copy.width, copy.height).data
            if (this.dustSources.size >= 16)
                this.dustSources.clear()
            this.dustSources.set(image, source = {copy, px, n: 0, round: 1, colours: null})
        }
        return source
    }
    // The colour at the middle of each of the picture's n x n cells, as the fill styles of a grain's flight (it darkens); null
    // where the picture is empty. Each channel is rounded to a multiple of round.
    dustCells(source, n, round) {
        if (source.n !== n || source.round !== round) {
            const {px, copy: {width, height}} = source
            source.n = n
            source.round = round
            source.colours = Array.from({length: n * n}, (_, k) => {
                const o = 4 * (Math.floor((Math.floor(k / n) + 0.5) * height / n) * width + Math.floor((k % n + 0.5) * width / n))
                return px[o + 3] < 60 ? null : Array.from({length: HealFx.DUST_SHADES}, (_, shade) => {
                    const m = Math.min(0.55, 0.8 * (shade + 0.5) / HealFx.DUST_SHADES)
                    return `rgb(${[70, 52, 44].map((v, q) => Math.min(255, round * Math.round((px[o + q] * (1 - m) + v * m) / round))).join()})`
                })
            })
        }
        return source.colours
    }
    // The building repair (H-B), s in [0, 1] (1: done, its bars as the board draws them). Sizes in r from the sprite's centre
    // (the concept's town at r = 100 px): the hammer pivots at (0.7, -0.85) and taps twice in the first 60 %, spark bursts
    // at (0.35, -0.55) from each tap, chips fly in from 1.2 r to the walls (0.2 r up), pips from s = 0.45, '+N' over it.
    drawRepair(ctx, e, s, lod) {
        const r = basis.r, b = e.entity, half = assets.size / 2
        const tx = b.pos.x + half, ty = b.pos.y + half
        if (s > 0 && s < 1) {
            const a = Math.min(1, s * 5, (1 - s) * 5)
            const tap = Math.abs(Math.sin(2 * Math.PI * Math.min(1, s / 0.6)))
            this.drawHammer(ctx, tx + 0.7 * r, ty - 0.85 * r, (160 + 55 * (1 - tap)) * Math.PI / 180, a, r)
            ctx.strokeStyle = 'rgb(255, 220, 110)'
            ctx.lineWidth = 0.03 * r
            ctx.lineCap = 'butt'
            for (const when of HealFx.TAPS) {
                const q = (s - when) / 0.2
                if (!(q > 0 && q < 1))
                    continue
                const hx = tx + 0.35 * r, hy = ty - 0.55 * r, d = (0.1 + 0.4 * q) * r
                ctx.globalAlpha = 1 - q
                ctx.beginPath()
                for (let j = 0; j < 8; ++j) {
                    const c = Math.cos(-Math.PI * j / 7), si = Math.sin(-Math.PI * j / 7)
                    ctx.moveTo(hx + c * d, hy + si * d)
                    ctx.lineTo(hx + c * (d + 0.08 * r), hy + si * (d + 0.08 * r))
                }
                ctx.stroke()
            }
            if (!lod) {
                ctx.fillStyle = 'rgb(190, 120, 80)'
                ctx.strokeStyle = 'rgb(90, 50, 30)'
                ctx.lineWidth = 0.012 * r
                for (let j = 0; j < this.chips.length; j += 2) {
                    const q = (s - this.chips[j + 1]) / 0.35
                    if (!(q > 0 && q < 1))
                        continue
                    const d = 1.2 * r * (1 - this.ease(q)), ang = this.chips[j]
                    const x = tx + Math.cos(ang) * d, y = ty - 0.2 * r + Math.sin(ang) * d * 0.6
                    ctx.globalAlpha = Math.min(1, (1 - q) * 3)
                    ctx.fillRect(x - 0.05 * r, y - 0.03 * r, 0.1 * r, 0.06 * r)
                    ctx.strokeRect(x - 0.05 * r, y - 0.03 * r, 0.1 * r, 0.06 * r)
                }
            }
            ctx.globalAlpha = 1
        }
        if (!lod) {
            this.drawBars(ctx, e, s >= 1 ? 1.4 : (s - 0.45) / 0.25)
            this.drawGain(ctx, tx, ty - 1.1 * r, (s - 0.45) / 0.55, e.amount, r)
        }
    }
    // A hammer from its pivot (x, y) at angle ang: a wooden handle 0.34 r long, a grey head across its end.
    drawHammer(ctx, x, y, ang, a, r) {
        const c = Math.cos(ang), si = Math.sin(ang)
        const hx = x + c * 0.34 * r, hy = y + si * 0.34 * r, px = -si * 0.13 * r, py = c * 0.13 * r
        ctx.globalAlpha = a
        ctx.strokeStyle = 'rgb(120, 80, 40)'
        ctx.lineWidth = 0.06 * r
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(hx, hy)
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(hx + px - c * 0.05 * r, hy + py - si * 0.05 * r)
        ctx.lineTo(hx + px + c * 0.09 * r, hy + py + si * 0.09 * r)
        ctx.lineTo(hx - px + c * 0.09 * r, hy - py + si * 0.09 * r)
        ctx.lineTo(hx - px - c * 0.05 * r, hy - py - si * 0.05 * r)
        ctx.closePath()
        ctx.fillStyle = 'rgb(170, 175, 185)'
        ctx.fill()
        ctx.strokeStyle = 'rgb(60, 60, 70)'
        ctx.lineWidth = 0.012 * r
        ctx.stroke()
    }
    // The entity's bars as its drawBars draws them, its hp bar crossfading from the bar before the heal to the bar now.
    drawBars(ctx, e, k) {
        const u = e.entity
        k = Math.max(0, Math.min(k, 1.4))
        const old = e.oldBar
        if ((k <= 0 || k >= 1.4 || !old) && this.blitBars(ctx, e, k <= 0 && old ? 'before' : 'after'))
            return
        if (!old || k >= 1.4)
            u.drawBars(ctx)
        else {
            if (otherSettings.alwaysDisplayHPBar || e.from < u.maxHP) {
                if (k < 1)
                    old.draw(ctx)
                if (k > 0) {
                    ctx.globalAlpha = Math.min(1, k)
                    u.syncHPBar?.()
                    u.hpBar.draw(ctx)
                    ctx.globalAlpha = 1
                }
                // the new pips' flash: a light outline peaking at k = 0.6
                const f = 0.9 * Math.max(0, 1 - Math.abs(k - 0.6) / 0.6)
                if (f > 0) {
                    const rects = u.hpBar.rects, w = 0.03 * basis.r
                    ctx.globalAlpha = f
                    ctx.strokeStyle = 'rgb(220, 255, 220)'
                    ctx.lineWidth = w
                    for (let i = 0; i < rects.length; ++i) {
                        const n = rects[i], o = old.rects[i]
                        if (o && o.healthy === n.healthy && o.width === n.width)
                            continue
                        ctx.strokeRect(n.x - 2 * w, n.y - 2 * w, n.width + 4 * w, n.height + 4 * w)
                    }
                    ctx.globalAlpha = 1
                }
            }
            if (e.kind === 'unit' && typeof shouldShowMovesBar === 'function' && shouldShowMovesBar(u))
                u.movesBar.draw(ctx)
        }
    }
    // TASK-1448: an effect's bars at rest ('before': the bar before the heal, k = 0; 'after': as the board draws them,
    // k = 1.4) are drawn once into a small canvas at the board's device scale and pixel phase (barsImage) and blitted each
    // frame, where every pip was a fill and a stroke every frame for every effect (most of a wave's draw time); the
    // crossfade and flash between them are drawn live. A lifted unit's bars (drawUnit's dy) are blitted at the nearest
    // device pixel. False (drawn live) for a rotated or rescaled context and entities with their own drawBars.
    blitBars(ctx, e, pose) {
        const t = ctx.getTransform(), rest = this.restTransform, u = e.entity
        if (!rest || t.a !== rest.a || t.d !== rest.d || t.b || t.c || typeof document === 'undefined' ||
                u.drawBars !== Entity.prototype.drawBars && !(typeof Unit !== 'undefined' && u.drawBars === Unit.prototype.drawBars))
            return false
        const image = this.barsImage(e, pose, rest)
        if (!image)
            return false
        if (image.canvas) {
            ctx.save()
            ctx.setTransform(1, 0, 0, 1, 0, 0)
            ctx.drawImage(image.canvas, image.x + Math.round(t.e - rest.e), image.y + Math.round(t.f - rest.f))
            ctx.restore()
        }
        return true
    }
    // The pose's bars in device pixels for transform t: {canvas, x, y} (canvas null: no bar shown), remade when what they
    // show or the transform's scale or sub-pixel phase changed. One canvas per effect, reused.
    barsImage(e, pose, t) {
        const u = e.entity, moves = e.kind === 'unit' && typeof shouldShowMovesBar === 'function' && shouldShowMovesBar(u)
        if (pose === 'after')
            u.syncHPBar?.()
        const hp = pose === 'before' ? (otherSettings.alwaysDisplayHPBar || e.from < u.maxHP ? e.oldBar : null) :
            otherSettings.alwaysDisplayHPBar || !u.isFullHP ? u.hpBar : null
        const bars = [hp, moves ? u.movesBar : null]
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
        for (const bar of bars) {
            if (!bar)
                continue
            const b = HealthBar.reach(bar.rects)
            x0 = Math.min(x0, b.x0)
            y0 = Math.min(y0, b.y0)
            x1 = Math.max(x1, b.x1)
            y1 = Math.max(y1, b.y1)
        }
        const key = [pose, t.a, t.d, t.e - Math.floor(t.e), t.f - Math.floor(t.f), u.hp, u.maxHP,
            pose === 'after' ? u.hpBar?.paintedPending : e.amount, u.moves, moves,
            otherSettings.alwaysDisplayHPBar, x0, y0, x1, y1].join()
        const cached = e.bars
        if (cached && cached.key === key)
            return cached.image
        const image = {canvas: null, x: 0, y: 0}
        if (x0 <= x1) {
            const X0 = Math.floor(t.a * x0 + t.e) - 2, Y0 = Math.floor(t.d * y0 + t.f) - 2
            const w = Math.ceil(t.a * x1 + t.e) + 2 - X0, h = Math.ceil(t.d * y1 + t.f) + 2 - Y0
            if (!(w > 0 && h > 0 && w * h <= 1 << 20))
                return null
            const canvas = cached?.canvas || document.createElement('canvas')
            canvas.width = w
            canvas.height = h
            const c = canvas.getContext('2d')
            c.setTransform(t.a, 0, 0, t.d, t.e - X0, t.f - Y0)
            if (pose === 'after')
                u.drawBars(c)
            else
                for (const bar of bars)
                    bar?.draw(c)
            Object.assign(image, {canvas, x: X0, y: Y0})
        }
        e.bars = {key, image, canvas: image.canvas || cached?.canvas}
        return image
    }
    // '+N' rising from y, q in (0, 1].
    drawGain(ctx, x, y, q, amount, r) {
        if (!(q > 0 && q <= 1))
            return
        ctx.globalAlpha = q < 0.6 ? 1 : (1 - q) / 0.4
        ctx.font = `bold ${Math.round(0.38 * r)}px serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.lineJoin = 'round'
        ctx.lineWidth = 0.08 * r
        ctx.strokeStyle = 'rgb(0, 50, 10)'
        ctx.fillStyle = 'rgb(90, 255, 110)'
        const text = '+' + amount, ty = y - (0.3 + 0.45 * q) * r
        ctx.strokeText(text, x, ty)
        ctx.fillText(text, x, ty)
        ctx.globalAlpha = 1
    }
    // A canvas reaching `reach` radii from its centre at IMAGE_R px to the radius, painted once by paint(g, r) about (0, 0).
    // (__gpuBaked: the GPU renderer uploads it once, mipmapped, not every frame as an effect's canvas)
    bake(reach, paint) {
        const c = document.createElement('canvas'), r = HealFx.IMAGE_R
        c.width = c.height = Math.ceil(2 * reach * r)
        c.__gpuBaked = true
        const g = c.getContext('2d')
        g.translate(c.width / 2, c.height / 2)
        paint(g, r)
        return c
    }
    // A lit cell: its fill, and its rim with the glow around it.
    lightImage() {
        return this.light ??= this.bake(HealFx.LIGHT_REACH, (g, r) => {
            const k = 0.93 * r, h = k * Math.sqrt(3) / 2
            g.beginPath()
            g.moveTo(-k / 2, -h)
            for (const [x, y] of [[k / 2, -h], [k, 0], [k / 2, h], [-k / 2, h], [-k, 0]])
                g.lineTo(x, y)
            g.closePath()
            g.fillStyle = 'rgba(110, 255, 150, 0.35)'
            g.fill()
            g.shadowColor = 'rgb(61, 255, 106)'
            g.shadowBlur = 0.35 * r
            g.lineWidth = 0.09 * r
            g.strokeStyle = 'rgb(214, 255, 224)'
            g.stroke()
            g.stroke()
        })
    }
    // A '+' sign 0.2 r wide, pale green with a dark green rim.
    plusImage() {
        return this.plus ??= this.bake(HealFx.PLUS_REACH, (g, r) => {
            const size = 0.2 * r
            for (const [length, width, colour] of [[1.38, 0.72, 'rgb(10, 90, 34)'], [1, 0.34, 'rgb(201, 255, 214)']]) {
                const l = length * size, w = width * size
                g.fillStyle = colour
                g.fillRect(-l / 2, -w / 2, l, w)
                g.fillRect(-w / 2, -l / 2, w, l)
            }
        })
    }
    // image's green copy (its shape filled green), made on first use.
    tinted(image) {
        let c = this.tints.get(image)
        if (!c) {
            if (this.tints.size > 64)
                this.tints.clear()
            c = document.createElement('canvas')
            c.width = image.width
            c.height = image.height
            const g = c.getContext('2d')
            g.drawImage(image, 0, 0)
            g.globalCompositeOperation = 'source-atop'
            g.fillStyle = 'rgb(90, 255, 130)'
            g.fillRect(0, 0, c.width, c.height)
            this.tints.set(image, c)
        }
        return c
    }
}

// The one instance the hooks call.
const healFx = new HealFx()

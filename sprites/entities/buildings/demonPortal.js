// Portals are combat objectives, never products or economic buildings.
class DemonPortal extends Building {
    static get maxHP() { return COOP_PORTAL_HEALTH }
    static healSpeed = 0
    // Per-category durability. Entity's constructor reads this before category
    // exists, so it falls back to the static value until the constructor resets hp.
    get maxHP() {
        return this.category === undefined ? DemonPortal.maxHP : coopPortalHealth(this.category)
    }
    // Every portal carries a validated current category.
    constructor(x, y, category) {
        const slot = gameSettings.coop && gameSettings.coop.demonSlot
        if (!Number.isInteger(slot) || !players[slot] || players[slot].role !== 'DEMONS')
            throw new Error('portal requires demon ownership')
        if (!COOP_PORTAL_CATEGORIES.includes(category))
            throw new RangeError('invalid portal category')
        if (isCoordNotOnMap({x, y}, grid.arr.length, grid.arr[0].length) ||
                !grid.getBuilding({x, y}).isEmpty())
            throw new Error('portal requires empty building cell')
        const occupant = grid.getUnit({x, y})
        if (!occupant.isEmpty() && !players[slot].units.includes(occupant))
            throw new Error('portal requires empty or demon-occupied unit cell')
        // Setup and deserialization share ownership bookkeeping, without adding
        // a player action to the undo stack. The building cell is still empty.
        // An unknown cell (hidden-information board: the portal is a public landmark) stays unknown.
        const hexagon = grid.getHexagon({x, y})
        if (!hexagon.unknown)
            hexagon.repaint(slot, false)
        super(x, y, 'demonPortal')
        Object.defineProperty(this, 'ownerSlot', {value: slot})
        Object.defineProperty(this, 'category', {value: category})
        // Fresh portal at its category max; deserialization overwrites hp afterwards.
        this.hp = this.maxHP
        this.hpBar = new HealthBar(this.hpBar.pos, this.maxHP)
        external.push(this)
    }
    get playerColor() { return this.ownerSlot }
    get isDemonPortal() { return true }
    get isExternal() { return true }
    get canBeDestroyed() { return false }
    // Each category has its own artwork (assets/sprites/demonPortal<Category>.svg);
    // the entity name stays 'demonPortal' for saves and ledgers.
    // Named once per category: the surface cache checks read it for every portal every frame.
    static IMAGE_NAMES = new Map()
    get imageName() {
        const category = this.category
        let name = DemonPortal.IMAGE_NAMES.get(category)
        if (name === undefined) {
            name = 'demonPortal' + category[0].toUpperCase() + category.slice(1)
            DemonPortal.IMAGE_NAMES.set(category, name)
        }
        return name
    }
    // The panel's title: what the portal spawns. Categories without a label here show their own key ('Siege portal').
    static LABELS = Object.freeze({melee: 'Swarm', ranged: 'Spitter', brute: 'Brute', ember: 'Ember Archer'})
    get displayName() {
        const category = this.category
        return (DemonPortal.LABELS[category] ?? category[0].toUpperCase() + category.slice(1)) + ' portal'
    }
    // Next scheduled wave production from the same pure lookup spawning uses
    // (ai/wave-config.js). It depends only on category and completed rounds, so
    // a blocked portal shows its next attempt and never a queued backlog. A
    // committed wave (typedWaves.lastRound) counts as completed before gameRound
    // advances. Hand-made tutorial maps (coop.tutorial) spawn from their fixed
    // table (generateTutorialCoopWave), so they preview from it too
    // (ai/coop-map-scaling.js). Null for destroyed portals.
    get nextProduction() {
        const coop = gameSettings.coop
        if (this.killed || !coop)
            return null
        const completed = Math.max(gameRound, coop.typedWaves ? coop.typedWaves.lastRound : 0)
        if (coop.tutorial)
            return getCoopTutorialNextProduction(this.category, completed)
        return getCoopNextScheduledProduction(this.category, completed)
    }
    get info() {
        const result = super.info
        result.displayName = this.displayName
        result.image = this.imageName
        const next = this.nextProduction
        if (next) {
            addProductionPreviewInfo(result.info, DEMON_TYPES[next.type].name, next.roundsRemaining)
        }
        return result
    }
    select(isNeedToChangeBorder = true) {
        super.select(isNeedToChangeBorder)
        entityInterface.refreshPortal(this, false)
    }
    removeSelect() {
        super.removeSelect()
        entityInterface.visible = false
    }
    isObstacle(playerColor) { return false }
    toJSON() {
        const result = {...super.toJSON(), ownerSlot: this.ownerSlot}
        result.category = this.category
        if (Object.prototype.hasOwnProperty.call(this, 'id')) result.id = this.id
        return result
    }
    hit(damage) {
        if (this.killed) return true
        if (!Number.isFinite(damage) || damage < 0) throw new RangeError('invalid portal damage')
        const destroyed = super.hit(damage)
        if (!destroyed && gameEvent.selected === this)
            entityInterface.refreshPortal(this)
        return destroyed
    }
    kill() {
        if (this.killed) return
        this.hp = 0
        this.killed = true
        if (grid.getBuilding(this.coord) === this) grid.setBuilding(new Empty(), this.coord)
        for (let i = external.length - 1; i >= 0; i--)
            if (external[i] === this) external.splice(i, 1)
        if (gameEvent.selected === this) gameEvent.removeSelection()
        this.updateHPBar()
    }
    draw(ctx) {
        if (this.killed) return
        drawCachedImage(ctx, cachedImages[this.imageName], this.pos)
    }
    // Overlay pass only (never the surface cache): translucent upcoming demon
    // and its rounds remaining. Also keeps the selected portal's information
    // current across rounds and schedule upgrades without reselection.
    drawNextProduction(ctx) {
        const next = this.nextProduction
        if (!next) return
        drawProductionPreview(ctx, next.type, this.pos, this.coord, next.roundsRemaining)
        if (gameEvent.selected !== this) return
        entityInterface.refreshPortal(this)
    }
    // A live portal always draws its bar (Grid.isOverlayCell).
    get showsBar() {
        return !this.killed
    }
    // TASK-1513: the bar is synced (syncHPBar: hpIncrease, paintedHP) only when the portal's hp or hit state changed
    // since it last was, not every frame.
    drawBars(ctx) {
        if (this.killed) return
        const bar = this.hpBar
        if (bar.syncedHP !== this.hp || bar.syncedHit !== this.wasHitted) {
            this.syncHPBar()
            bar.syncedHP = this.hp
            bar.syncedHit = this.wasHitted
        }
        bar.draw(ctx)
    }
}

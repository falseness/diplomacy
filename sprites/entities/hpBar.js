class Bar {
    #pos
    constructor(pos, hpCount, healthColor = '#2bb52b', dmgColor = '#b3b3b3', 
        w = basis.r * 0.15, h = basis.r * 0.15) {
        this.rects = new Array(hpCount)
        this.width = w//#00ff00
        this.height = h
        this.healthColor = healthColor
        this.dmgColor = dmgColor
        
        const strokeWidth = basis.r * 0.03  
        for (let i = 0; i < this.rects.length; ++i) {
            this.rects[i] = new Rect(
                NaN, NaN,
                this.width, this.height, undefined, strokeWidth, 
                this.healthColor, 'black'
            )
        }
        this.pos = pos
    }
    get pos() {
        return this.#pos
    }
    set pos(pos) {

        const intervalX = basis.r * 0.05
        const marginY = -basis.r * 0.9
        let hpBarWidth = this.width * this.rects.length + 
            intervalX * (this.rects.length - 1)

        for (let i = 0; i < this.rects.length; ++i) {
            this.rects[i].pos = 
                {x: pos.x - hpBarWidth / 2 + i * this.width + i * intervalX,
                y: pos.y + marginY}
        }
    }
    repaintRects(healthCount) {
        if (healthCount < 0)
            return
        // A save from before a speed cut can hold more moves than the bar has boxes.
        healthCount = Math.min(healthCount, this.rects.length)
        for (let i = 0; i < healthCount; ++i) {
            this.rects[i].color = this.healthColor
        }
        for (let i = healthCount; i < this.rects.length; ++i) {
            this.rects[i].color = this.dmgColor
        }
        this.shape = undefined
    }
    // TASK-1513: one sprite of the whole bar (SpriteCache) on the main canvas, its boxes' fills and strokes elsewhere.
    draw(ctx) {
        const first = this.rects[0]
        if (first && SpriteCache.draw(ctx, this.spriteShape(), first.x, first.y, this))
            return
        this.paintSprite(ctx)
    }
    paintSprite(ctx) {
        for (let i = 0; i < this.rects.length; ++i) {
            this.rects[i].draw(ctx)
        }
    }
    spriteAnchor() {
        return this.rects[0]
    }
    // What the bar draws around its first box: the boxes' size, stroke and colours (their spacing follows from them).
    spriteShape() {
        if (this.shape && !this.shape.dead)
            return this.shape
        const rects = this.rects, first = rects[0]
        if (!first)
            return null
        let key = 'M|' + this.width + '|' + this.height + '|' + first.strokeWidth + '|' + basis.r
        for (const rect of rects)
            key += '|' + rect.color
        return this.shape = SpriteCache.shape(key, () => {
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
            for (const rect of rects) {
                const sw = rect.strokeWidth || 0
                x0 = Math.min(x0, rect.x - sw); y0 = Math.min(y0, rect.y - sw)
                x1 = Math.max(x1, rect.x + rect.width + sw); y1 = Math.max(y1, rect.y + rect.height + sw)
            }
            return {x0: x0 - first.x, y0: y0 - first.y, x1: x1 - first.x, y1: y1 - first.y}
        }, true, false)
    }
}
// Health is decomposed independently into remaining and missing big (HealthBar.BIG HP, drawn at 2x size) and
// one-HP boxes. Movement continues to use Bar above, with its original geometry and colors.
// TASK-1491: the hp the entity heals at its owner's next turn start (Entity.hpIncrease, the pendingHP argument) is
// drawn as pending one-HP boxes between the healthy and the missing ones; the missing hp left after it is decomposed
// as before, so a big missing box the pending hp reaches is split into one-HP boxes.
// TASK-1973: a pending box is grey as a missing one, with a green '+' with a dark rim on its top right corner; the bar
// draws the '+' itself, over all its boxes, so every place that draws a HealthBar shows it.
class HealthBar {
    static BIG = 5
    static MARK_COLOR = '#3dff5a'
    static MARK_RIM = '#062b0c'
    // Count of repaintRects calls (TASK-1491 sync evidence: Entity.syncHPBar repaints only on a change).
    static repaints = 0
    constructor(pos, maxHP) {
        this.maxHP = maxHP
        this.healthColor = '#2bb52b'
        this.dmgColor = '#b3b3b3'
        this._pos = pos
        this.repaintRects(maxHP)
    }
    get pos() { return this._pos }
    set pos(pos) {
        this._pos = pos
        this.layout()
    }
    repaintRects(hp, pendingHP = 0) {
        ++HealthBar.repaints
        // Overkill affects gameplay HP, but cannot add missing-health boxes.
        const healthy = Math.max(0, Math.min(this.maxHP, Math.floor(hp)))
        const missing = this.maxHP - healthy
        // The pending heal fills at most the missing hp (NaN, negative: none).
        const heal = Math.max(0, Math.min(missing, Math.floor(pendingHP) || 0))
        const rest = missing - heal
        this.paintedHP = hp
        this.paintedPending = pendingHP
        this.rects = []
        for (const [count, value, filled, pending] of [
            [Math.floor(healthy / HealthBar.BIG), HealthBar.BIG, true, false], [healthy % HealthBar.BIG, 1, true, false],
            [heal, 1, false, true],
            [rest % HealthBar.BIG, 1, false, false], [Math.floor(rest / HealthBar.BIG), HealthBar.BIG, false, false]
        ]) {
            for (let i = 0; i < count; i++) {
                const rect = new Rect(0, 0, 0, 0)
                rect.hpValue = value
                rect.healthy = filled
                rect.pending = pending
                this.rects.push(rect)
            }
        }
        this.layout()
    }
    // The box colour of a rect of this bar.
    colorOf(rect) {
        return rect.healthy ? this.healthColor : this.dmgColor
    }
    layout() {
        this.width = this.height = basis.r * 0.15
        const gap = basis.r * 0.05
        const total = this.rects.reduce((sum, rect) =>
            sum + this.width * (rect.hpValue === HealthBar.BIG ? 2 : 1), 0) +
            gap * Math.max(0, this.rects.length - 1)
        let x = this.pos.x - total / 2
        const centerY = this.pos.y - basis.r * 0.9 + this.height / 2
        for (const rect of this.rects) {
            rect.width = this.width * (rect.hpValue === HealthBar.BIG ? 2 : 1)
            rect.height = this.height * (rect.hpValue === HealthBar.BIG ? 2 : 1)
            rect.strokeWidth = basis.r * 0.03
            rect.color = this.colorOf(rect)
            rect.pos = {x, y: centerY - rect.height / 2}
            x += rect.width + gap
        }
    }
    // The layout is redone only when what it reads changed (the rects themselves only change
    // in repaintRects and layout), not on every draw of every bar every frame.
    draw(ctx) {
        this.ensureLayout()
        // A bar without boxes (no maxHP: bushes, goldmines) draws nothing.
        if (!this.rects.length)
            return
        // TASK-1513: one sprite of the whole bar (SpriteCache) on the main canvas.
        if (SpriteCache.draw(ctx, this.spriteShape(), this.pos.x, this.pos.y, this))
            return
        this.paint(ctx)
    }
    ensureLayout() {
        const pos = this.pos, key = this.laidOut
        if (!key || key.rects !== this.rects || key.x !== pos.x || key.y !== pos.y || key.r !== basis.r ||
                key.healthColor !== this.healthColor || key.dmgColor !== this.dmgColor) {
            this.layout()
            if (!key || key.rects !== this.rects || key.r !== basis.r || key.healthColor !== this.healthColor ||
                    key.dmgColor !== this.dmgColor)
                this.shape = undefined
            this.laidOut = {rects: this.rects, x: pos.x, y: pos.y, r: basis.r, healthColor: this.healthColor,
                dmgColor: this.dmgColor}
        }
    }
    paint(ctx) {
        for (const rect of this.rects)
            rect.draw(ctx)
        // (after all boxes: a '+' reaches over the next one)
        for (const rect of this.rects)
            if (rect.pending) this.drawPendingMark(ctx, rect)
    }
    paintSprite(ctx) {
        this.ensureLayout()
        this.paint(ctx)
    }
    spriteAnchor() {
        return this.pos
    }
    // What the bar draws around its anchor (pos): its boxes in order (big or one-HP; healthy, pending or missing),
    // colours and basis.r (the layout follows from them).
    spriteShape() {
        if (this.shape && !this.shape.dead)
            return this.shape
        let key = 'H|' + basis.r + '|' + this.healthColor + '|' + this.dmgColor + '|'
        for (const rect of this.rects)
            key += (rect.hpValue === HealthBar.BIG ? 'B' : '1') + (rect.healthy ? 'h' : rect.pending ? 'p' : 'm')
        const rects = this.rects, pos = this.pos
        return this.shape = SpriteCache.shape(key, () => {
            const {x0, y0, x1, y1} = HealthBar.reach(rects)
            return x0 <= x1 ? {x0: x0 - pos.x, y0: y0 - pos.y, x1: x1 - pos.x, y1: y1 - pos.y} : {x0: 0, y0: 0, x1: 0, y1: 0}
        }, true, false)
    }
    // The '+' of a pending box as filled boxes, in drawing order: its dark rim, then its green, each a wide and a tall one.
    // Centred on the box's top right corner, so it reaches 0.5 of the box's width out of it (reach). The GPU renderer draws
    // the same boxes (gpuRenderer.barOp).
    static markBoxes(rect) {
        const x = rect.x + rect.width, y = rect.y, s = rect.width * 0.72, green = s * 0.17, rim = s * 0.36, over = rim - green
        const boxes = []
        for (const [half, long, color] of [[rim, s / 2 + over, HealthBar.MARK_RIM], [green, s / 2, HealthBar.MARK_COLOR]])
            boxes.push({x0: x - long, y0: y - half, x1: x + long, y1: y + half, color},
                {x0: x - half, y0: y - long, x1: x + half, y1: y + long, color})
        return boxes
    }
    drawPendingMark(ctx, rect) {
        for (const b of HealthBar.markBoxes(rect)) {
            ctx.fillStyle = b.color
            ctx.fillRect(b.x0, b.y0, b.x1 - b.x0, b.y1 - b.y0)
        }
    }
    // The box {x0, y0, x1, y1} all rects of a bar (HealthBar or Bar) are drawn in: outlines and the '+' of pending ones.
    static reach(rects) {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
        for (const rect of rects) {
            const sw = rect.strokeWidth || 0, mark = rect.pending ? rect.width * 0.5 : 0
            x0 = Math.min(x0, rect.x - sw); y0 = Math.min(y0, rect.y - Math.max(sw, mark))
            x1 = Math.max(x1, rect.x + rect.width + Math.max(sw, mark)); y1 = Math.max(y1, rect.y + rect.height + sw)
        }
        return {x0, y0, x1, y1}
    }
}

// The round's turn order for the pre-turn screen (TASK-1947): [{seats: [{playerIndex, state, nickname}]}], the groups
// play in parallel, a group's seats one after another; state: 'done' | 'playing' | 'waiting', 'you' for the seat whose
// screen it is. Only living human seats: no neutral, demon or AI seat.
// Online it is the accepted board's turnOrder, offline one group in seat order without nicknames.
function preTurnOrder() {
    if (gameSettings.isOnline)
        return (onlineTurnOrder?.() ?? []).map(({seats}) => ({seats: seats.map(({playerIndex, state, nickname}) =>
            ({playerIndex, state: playerIndex === whooseTurn ? 'you' : state, nickname}))}))
    const seats = players.flatMap((player, playerIndex) => player.constructor !== Player || player.isLost ? [] : [{
        playerIndex,
        state: playerIndex === whooseTurn ? 'you' : playerIndex < whooseTurn ? 'done' : 'waiting'
    }])
    return seats.length ? [{seats}] : []
}
// A '#rrggbb' colour with the CSS filter brightness(brightness) saturate(saturation) applied (ctx.filter is missing in
// Safari).
function mutedColor(hex, brightness, saturation) {
    const value = parseInt(hex.slice(1), 16)
    const rgb = [16, 8, 0].map(shift => ((value >> shift) & 255) * brightness)
    const grey = 0.213 * rgb[0] + 0.715 * rgb[1] + 0.072 * rgb[2]
    return `rgb(${rgb.map(c => Math.round(Math.max(0, Math.min(255, grey + (c - grey) * saturation)))).join(', ')})`
}
// A parchment sheet of unit u with a button's warm glow on it.
function drawParchmentSheet(ctx, {x, y, width, height}, button, u) {
    ctx.save()
    ctx.shadowColor = 'rgba(0, 0, 0, 0.6)'
    ctx.shadowBlur = 4 * u
    ctx.shadowOffsetY = u
    const fill = ctx.createLinearGradient(0, y, 0, y + height)
    fill.addColorStop(0, '#d9c9a4')
    fill.addColorStop(1, '#c9b68b')
    roundedRectPath(ctx, x, y, width, height, 1.6 * u)
    ctx.fillStyle = fill
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.lineWidth = Math.max(1.5, 0.25 * u)
    ctx.strokeStyle = 'rgba(139, 101, 40, 0.6)'
    ctx.stroke()
    // The button's warm glow, under the texts.
    const cx = button.x + button.width / 2, cy = button.y + button.height / 2
    const halo = ctx.createRadialGradient(cx, cy, 0.2 * button.width, cx, cy, 0.85 * button.width)
    halo.addColorStop(0, 'rgba(255, 190, 90, 0.5)')
    halo.addColorStop(1, 'rgba(255, 190, 90, 0)')
    ctx.clip()
    ctx.fillStyle = halo
    ctx.fillRect(x, y, width, height)
    ctx.restore()
}
// A title ribbon in the given colour, muted: a band with two notched tails.
function drawRibbonBand(ctx, {x, y, width, height}, color, u) {
    const drop = 1.2 * u
    ctx.save()
    ctx.globalAlpha = 0.8
    ctx.fillStyle = mutedColor(color, 0.45, 0.7)
    for (const [edge, side] of [[x, -1], [x + width, 1]]) {
        const outer = edge + side * 2.6 * u, inner = edge - side * 1.6 * u
        tracePolygon(ctx, [{x: outer, y: y + drop}, {x: inner, y: y + drop}, {x: inner, y: y + height + drop},
            {x: outer, y: y + height + drop}, {x: edge + side * 1.1 * u, y: y + height / 2 + drop}])
        ctx.fill()
    }
    ctx.globalAlpha = 1
    ctx.fillStyle = mutedColor(color, 0.78, 0.75)
    ctx.fillRect(x, y, width, height)
    const shade = ctx.createLinearGradient(0, y, 0, y + height)
    shade.addColorStop(0, 'rgba(255, 255, 255, 0.18)')
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.15)')
    ctx.fillStyle = shade
    ctx.fillRect(x, y, width, height)
    ctx.restore()
}
// A skull of the given height around (x, y).
function drawSkull(ctx, x, y, height) {
    const ink = '#1a0f06'
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(height, height)
    ctx.lineJoin = 'round'
    ctx.lineWidth = 0.13
    ctx.strokeStyle = ink
    ctx.fillStyle = '#f6ecd6'
    ctx.beginPath()
    ctx.moveTo(-0.24, 0.48)
    ctx.lineTo(-0.24, 0.26)
    ctx.bezierCurveTo(-0.56, 0.16, -0.55, -0.5, 0, -0.5)
    ctx.bezierCurveTo(0.55, -0.5, 0.56, 0.16, 0.24, 0.26)
    ctx.lineTo(0.24, 0.48)
    ctx.closePath()
    ctx.stroke()
    ctx.fill()
    ctx.fillStyle = ink
    for (const side of [-1, 1]) {
        ctx.beginPath()
        ctx.ellipse(side * 0.19, -0.06, 0.125, 0.145, 0, 0, 2 * Math.PI)
        ctx.fill()
    }
    tracePolygon(ctx, [{x: 0, y: 0.08}, {x: -0.06, y: 0.2}, {x: 0.06, y: 0.2}])
    ctx.fill()
    ctx.lineWidth = 0.045
    ctx.beginPath()
    for (const tooth of [-0.1, 0, 0.1]) {
        ctx.moveTo(tooth, 0.32)
        ctx.lineTo(tooth, 0.46)
    }
    ctx.stroke()
    ctx.restore()
}
// The screen between two turns (TASK-1948, concept E6): a muted parchment sheet with a ribbon in the seat's colour, a
// stats row (round, gold formula, time), a red line when the army cannot be paid next turn (TASK-1992), the round's turn
// order (TASK-1949) and a gold 'Start turn' button, its only bright element. A click anywhere (or Enter) starts the turn.
// Under it lies the board, blurred and dark (TASK-1950), which also hides the next seat's units and towns from the others
// at a hot seat.
class NextTurnPauseInterface {
    static INK = '#5a3e16'
    static BUTTON_INK = '#3a1f04'
    static DEBT = '#a31616'
    static BACKDROP_MS = 1000       // the board's picture is taken again this often (late images, other seats' moves)
    #visible = false
    // The blurred board, a pixel per hub unit, and when it was taken (null: not since the screen opened).
    #backdrop = null
    #takenAt = null
    constructor() {
        this.goldFormula = null
        this.debt = 0           // the gold the army's pay is short of next turn, 0: no warning
        this.seat = {index: 0, color: '#000000'}
        this.roundText = ''
        this.timeInfo = {textString: ''}
        this.layout()
    }
    // Every box from the current WIDTH/HEIGHT, the number of turn order groups and the mode, on every draw: a resize or
    // a new order keeps it right. The sheet grows by a row per group; on a screen too low for all rows they shrink.
    layout() {
        const u = this.unit = Math.min(WIDTH / 100, HEIGHT / 62), wide = WIDTH / HEIGHT > 1.75
        const order = this.visible ? preTurnOrder() : [], groups = order.length
        const ribbon = (wide ? 6.4 : 6) * u, stats = (wide ? 5 : 5.2) * u, top = (wide ? 4 : 4.5) * u
        const debt = this.debt ? 5.2 * u : 0        // the warning's line under the stats
        const button = (wide ? 5.4 : 6.2) * u, row = (wide ? 6.2 : 7) * u
        const width = wide ? 0.8 * WIDTH : Math.min(0.62 * WIDTH, 76 * u) * (gameSettings.isOnline ? 1.25 : 1)
        const height = Math.min(0.96 * HEIGHT, 2 * u + ribbon + stats + debt + top + groups * row + 2.5 * u + button + 2.2 * u)
        const x = (WIDTH - width) / 2, y = (HEIGHT - height) / 2
        this.sheet = {x, y, width, height}
        const ribbonWidth = Math.min(0.5 * width, 40 * u)
        this.ribbon = {x: (WIDTH - ribbonWidth) / 2, y: y + 2 * u, width: ribbonWidth, height: ribbon}
        this.statsY = this.ribbon.y + ribbon + stats
        const buttonWidth = (wide ? 24 : 28) * u
        this.button = {x: (WIDTH - buttonWidth) / 2, y: y + height - 2.2 * u - button, width: buttonWidth, height: button}
        this.debtY = this.statsY + debt
        const rowsTop = this.debtY + top
        this.layoutRows(order, rowsTop, groups ? Math.min(row, (this.button.y - 2.5 * u - rowsTop) / groups) : 0)
    }
    // The turn order's rows: a groove per group and its seats' medallions ({x, y, r}) in step columns, the same in every
    // row: the n-th seats of all groups stand under each other. Online a column also holds the seat's nickname.
    layoutRows(order, top, rowHeight) {
        const u = this.unit, x = this.sheet.x + 5 * u, width = this.sheet.width - 10 * u, named = gameSettings.isOnline
        const column = width / Math.max(1, ...order.map(({seats}) => seats.length))
        const r = Math.min(0.34 * rowHeight, 2.4 * u, column / (named ? 8 : 3.6)), height = 0.62 * rowHeight + 0.4 * u
        this.rows = order.map(({seats}, group) => {
            const y = top + (group + 0.5) * rowHeight
            return {x, y: y - height / 2, width, height, seats: seats.map((seat, step) =>
                ({...seat, x: x + column * step + (named ? 1.8 * r + 0.6 * u : column / 2), y, r}))}
        })
    }
    get visible() {
        return this.#visible
    }
    backToMenu() {
        // no need to update timer or info
        this.#visible = false
    }
    set visible(boolean) {
        this.#visible = boolean
        this.#takenAt = null    // never the board another seat saw
        if (boolean) {
            this.seat = {index: whooseTurn, color: players[whooseTurn].hexColor}
            this.timeInfo.textString = timer.timerText
            this.goldFormula = parseGoldFormula(goldFormulaText(players[whooseTurn].gold, players[whooseTurn].income))
            this.debt = this.hidesDebt ? 0 : -(players[whooseTurn].unpaidArmy?.total ?? 0)
            this.roundText = 'Round ' + gameRound
        }
        else {
            timer.updateLastPause()
            nextTurnButton.deactivate()
        }
    }
    // Under fog the others at a hot seat must not learn the seat's gold.
    get hidesDebt() {
        return isFogOfWar && !gameSettings.isOnline && preTurnOrder().some(({seats}) => seats.length > 1)
    }
    hideButDontUpdateTimer() {
        this.#visible = false
    }
    click() {
        if (this.visible) {
            this.visible = false
            return true
        }
        return false
    }
    font(size, weight = 700) {
        return `${weight} ${size}px ${Text.defaultFamily}`
    }
    drawText(ctx, text, x, y, font, color, align = 'left') {
        ctx.font = font
        ctx.fillStyle = color
        ctx.textAlign = align
        ctx.textBaseline = 'middle'
        ctx.fillText(text, x, y)
    }
    // Takes the board's picture from the canvases that show it, bottom first: called by the frame once they are drawn and
    // before the interface covers them. Blurred by hand: ctx.filter is missing in Safari.
    captureBoard(layers) {
        const now = performance.now(), W = Math.ceil(WIDTH / this.unit), H = Math.ceil(HEIGHT / this.unit)
        const old = this.#backdrop
        if (this.#takenAt !== null && now - this.#takenAt < NextTurnPauseInterface.BACKDROP_MS && old.width === W && old.height === H)
            return
        const scaled = (width, height, sources) => {
            const picture = document.createElement('canvas'), g = picture.getContext('2d')
            picture.width = width
            picture.height = height
            g.imageSmoothingQuality = 'medium'
            for (const source of sources)
                g.drawImage(source, 0, 0, width, height)
            return picture
        }
        // Shrunk in steps, so that every pixel of the board counts.
        let board = scaled(4 * W, 4 * H, layers)
        for (const k of [2, 1])
            board = scaled(k * W, k * H, [board])
        for (const [dx, dy] of [[1, 0], [0, 1]])
            board = this.blurred(board, dx, dy)
        const g = board.getContext('2d')
        g.globalCompositeOperation = 'saturation'
        g.fillStyle = 'rgba(128, 128, 128, 0.3)'
        g.fillRect(0, 0, W, H)
        g.globalCompositeOperation = 'source-over'
        const vignette = g.createRadialGradient(W / 2, H / 2, 0.1 * Math.min(W, H), W / 2, H / 2, 0.75 * Math.max(W, H))
        vignette.addColorStop(0, 'rgba(10, 14, 32, 0.55)')
        vignette.addColorStop(1, 'rgba(4, 6, 16, 0.92)')
        g.fillStyle = vignette
        g.fillRect(0, 0, W, H)
        this.#backdrop = board
        this.#takenAt = now
    }
    // picture blurred along (dx, dy) by a Gaussian of 2.2 pixels: the weighted mean of its shifted copies, each copy drawn with
    // its share of the weights so far.
    blurred(picture, dx, dy) {
        const result = document.createElement('canvas'), g = result.getContext('2d')
        result.width = picture.width
        result.height = picture.height
        let sum = 0
        for (const shift of [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5]) {
            const weight = Math.exp(-shift * shift / (2 * 2.2 ** 2))
            sum += weight
            g.globalAlpha = weight / sum
            g.drawImage(picture, shift * dx, shift * dy)
        }
        g.globalAlpha = 1
        return result
    }
    drawBackdrop(ctx) {
        ctx.save()
        // Opaque: the HUD drawn before lies under it; dark until the board's picture is there.
        ctx.fillStyle = '#080b1a'
        ctx.fillRect(0, 0, WIDTH, HEIGHT)
        if (this.#takenAt !== null)
            ctx.drawImage(this.#backdrop, 0, 0, WIDTH, HEIGHT)
        ctx.restore()
    }
    drawSheet(ctx) {
        drawParchmentSheet(ctx, this.sheet, this.button, this.unit)
    }
    drawRibbon(ctx) {
        const {x, y, width, height} = this.ribbon, u = this.unit
        drawRibbonBand(ctx, this.ribbon, this.seat.color, u)
        ctx.save()
        this.drawMedallion(ctx, this.seat.index, this.seat.color, x + 0.2 * u + 0.6 * height, y + height / 2, 0.58 * height)
        this.drawText(ctx, 'Your turn', WIDTH / 2 + 0.6 * height, y + 0.54 * height, this.font(0.56 * height), '#fbf3e0', 'center')
        ctx.restore()
    }
    // A seat's medallion: an ink ring, a white band and a disc in the seat's colour, lit from above, with its number.
    drawMedallion(ctx, index, color, x, y, r) {
        const disc = (radius, fill) => {
            ctx.beginPath()
            ctx.arc(x, y, radius, 0, 2 * Math.PI)
            ctx.fillStyle = fill
            ctx.fill()
        }
        ctx.save()
        ctx.shadowColor = 'rgba(0, 0, 0, 0.5)'
        ctx.shadowBlur = 0.35 * r
        ctx.shadowOffsetY = 0.12 * r
        disc(r, '#1b1424')
        ctx.shadowColor = 'transparent'
        disc(0.88 * r, '#ffffff')
        disc(0.74 * r, color)
        const shine = ctx.createLinearGradient(0, y - 0.74 * r, 0, y + 0.1 * r)
        shine.addColorStop(0, 'rgba(255, 255, 255, 0.45)')
        shine.addColorStop(1, 'rgba(255, 255, 255, 0)')
        ctx.beginPath()
        ctx.ellipse(x, y - 0.3 * r, 0.58 * r, 0.36 * r, 0, 0, 2 * Math.PI)
        ctx.fillStyle = shine
        ctx.fill()
        ctx.lineJoin = 'round'
        ctx.lineWidth = 0.16 * r
        ctx.strokeStyle = 'rgba(20, 14, 30, 0.85)'
        ctx.font = this.font(0.95 * r, 800)
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.strokeText(String(index), x, y + 0.06 * r)
        this.drawText(ctx, String(index), x, y + 0.06 * r, this.font(0.95 * r, 800), '#ffffff', 'center')
        ctx.restore()
    }
    // Two circling arrows.
    drawRoundIcon(ctx, x, y, size, color) {
        const r = 0.42 * size, c = 0.28 * size
        ctx.save()
        ctx.strokeStyle = ctx.fillStyle = color
        ctx.lineWidth = Math.max(1.2, 0.1 * size)
        ctx.lineCap = 'round'
        for (const start of [-0.35, Math.PI - 0.35]) {
            const end = start + 2.3, tangent = end + Math.PI / 2
            ctx.beginPath()
            ctx.arc(x, y, r, start, end)
            ctx.stroke()
            tracePolygon(ctx, [[-1.9, 0.55], [0, 0.5], [1.9, 0.55]].map(([turn, length]) => ({
                x: x + r * Math.cos(end) + c * length * Math.cos(tangent + turn),
                y: y + r * Math.sin(end) + c * length * Math.sin(tangent + turn)})))
            ctx.fill()
        }
        ctx.restore()
    }
    drawHourglass(ctx, x, y, height, color) {
        const w = 0.62 * height, h = height
        ctx.save()
        ctx.strokeStyle = ctx.fillStyle = color
        ctx.lineWidth = Math.max(1.2, 0.09 * h)
        ctx.lineJoin = ctx.lineCap = 'round'
        ctx.beginPath()
        for (const side of [-1, 1]) {
            const end = y + side * h / 2
            ctx.moveTo(x - w / 2, end)
            ctx.lineTo(x + w / 2, end)
            ctx.moveTo(x - 0.4 * w, end)
            ctx.quadraticCurveTo(x - 0.4 * w, y + side * 0.1 * h, x, y)
            ctx.quadraticCurveTo(x + 0.4 * w, y + side * 0.1 * h, x + 0.4 * w, end)
        }
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(x - 0.28 * w, y + 0.42 * h)
        ctx.quadraticCurveTo(x, y + 0.12 * h, x + 0.28 * w, y + 0.42 * h)
        ctx.closePath()
        ctx.fill()
        ctx.restore()
    }
    // The coin and the panels' formula 'G + I = T' (TASK-1367) from x on line y.
    drawGold(ctx, x, y, f) {
        const coin = assets.statGold
        ctx.save()
        ctx.globalAlpha = 0.85
        if (coin && coin.complete && coin.naturalWidth > 0)
            ctx.drawImage(coin, x, y - f / 2, f, f)
        drawGoldFormula(ctx, this.goldFormula, x + 1.2 * f, y, f, Infinity)
        ctx.restore()
    }
    // The stats centred on the sheet: round, gold (hidden under fog) and time; smaller when they are wider than the sheet.
    drawStats(ctx) {
        ctx.save()
        const room = this.sheet.width - 6 * this.unit, full = this.statsItems(ctx, this.unit)
        const {items, gap, width} = full.width > room ? this.statsItems(ctx, this.unit * room / full.width) : full
        let x = (WIDTH - width) / 2
        for (const item of items) {
            item.draw(x)
            x += item.width + gap
        }
        ctx.restore()
    }
    statsItems(ctx, u) {
        const y = this.statsY, f = 2.6 * u, font = this.font(f), ink = NextTurnPauseInterface.INK, gap = 5 * u
        const labelled = (icon, text) => {
            ctx.font = font
            return {width: 2.8 * u + ctx.measureText(text).width, draw: x => {
                icon.call(this, ctx, x + 1.1 * u, y, 2.4 * u, ink)
                this.drawText(ctx, text, x + 2.8 * u, y + 0.1 * u, font, ink)
            }}
        }
        const items = [labelled(this.drawRoundIcon, this.roundText), labelled(this.drawHourglass, this.timeInfo.textString)]
        if (!isFogOfWar && this.goldFormula)
            items.splice(1, 0, {width: 1.2 * f + goldFormulaWidth(ctx, this.goldFormula, f), draw: x => this.drawGold(ctx, x, y, f)})
        return {items, gap, width: items.reduce((sum, item) => sum + item.width, gap * (items.length - 1))}
    }
    // The skull and the warning, centred together; smaller when they are wider than the sheet.
    drawDebt(ctx) {
        if (!this.debt)
            return
        const text = `You can't pay your army next turn: ${this.debt} gold short`, family = MENU_TITLE_FONT_FAMILY
        ctx.save()
        ctx.font = `800 ${2.1 * this.unit}px ${family}`
        const textWidth = ctx.measureText(text).width, k = Math.min(1, (this.sheet.width - 6 * this.unit) / (textWidth + 4.2 * this.unit))
        const u = k * this.unit, x = (WIDTH - k * textWidth - 4.2 * u) / 2
        drawSkull(ctx, x + 1.7 * u, this.debtY - 0.1 * u, 3.4 * u)
        this.drawText(ctx, text, x + 4.2 * u, this.debtY, `800 ${2.1 * u}px ${family}`, NextTurnPauseInterface.DEBT)
        ctx.restore()
    }
    // The round's turn order: seats of a group play one after another, left to right; the groups play in parallel.
    drawOrder(ctx) {
        for (const row of this.rows) {
            this.drawGroove(ctx, row)
            row.seats.forEach((seat, step) => {
                const next = row.seats[step + 1], {x, y, r} = seat
                let end = x + 1.6 * r
                if (seat.nickname) {
                    // A nickname leaves room for a short chevron line, the last one for the groove's round end.
                    const room = (next ? next.x - 3.5 * r : row.x + row.width - 0.6 * r) - end
                    end += this.drawNickname(ctx, seat, end, room) + r
                }
                if (next)
                    this.drawChevron(ctx, end, next.x - 1.6 * r, y, Math.max(1.5, 0.12 * r))
                this.drawSeat(ctx, seat)
            })
        }
    }
    drawGroove(ctx, {x, y, width, height}) {
        ctx.save()
        roundedRectPath(ctx, x, y, width, height, height / 2)
        ctx.fillStyle = 'rgba(90, 62, 22, 0.1)'
        ctx.fill()
        // The light on its lower edge makes it recessed.
        ctx.lineWidth = 1
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)'
        ctx.beginPath()
        ctx.moveTo(x + 0.75 * height, y + height)
        ctx.lineTo(x + width - 0.75 * height, y + height)
        ctx.stroke()
        ctx.restore()
    }
    // A line from x to tip that ends in a chevron.
    drawChevron(ctx, x, tip, y, lineWidth) {
        const back = tip - 2.6 * lineWidth * Math.cos(0.6), side = 2.6 * lineWidth * Math.sin(0.6)
        ctx.save()
        ctx.strokeStyle = 'rgba(90, 62, 22, 0.35)'
        ctx.lineWidth = lineWidth
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.moveTo(x, y)
        ctx.lineTo(tip, y)
        ctx.stroke()
        ctx.beginPath()
        ctx.moveTo(back, y - side)
        ctx.lineTo(tip, y)
        ctx.lineTo(back, y + side)
        ctx.stroke()
        ctx.restore()
    }
    // The seat's nickname from x, cut to room; returns its width.
    drawNickname(ctx, {nickname, state, y, r}, x, room) {
        const you = state === 'you', font = this.font(0.78 * r, you ? 800 : 700)
        ctx.save()
        ctx.font = font
        const text = hubEllipsis(ctx, nickname, room), width = ctx.measureText(text).width
        if (state === 'done')
            ctx.globalAlpha = 0.45
        this.drawText(ctx, text, x, y + 0.04 * r, font, you ? NextTurnPauseInterface.BUTTON_INK : NextTurnPauseInterface.INK)
        ctx.restore()
        return width
    }
    // A medallion in its state: done is faded, playing has a dot, you a gold ring, waiting is dimmed with an hourglass.
    drawSeat(ctx, {playerIndex, state, x, y, r}) {
        const disc = (cx, cy, radius, fill) => {
            ctx.beginPath()
            ctx.arc(cx, cy, radius, 0, 2 * Math.PI)
            ctx.fillStyle = fill
            ctx.fill()
        }
        const badge = (radius, fill) => {
            disc(x + 0.7 * r, y - 0.7 * r, radius, fill)
            ctx.lineWidth = 0.07 * r
            ctx.strokeStyle = '#1b1424'
            ctx.stroke()
        }
        ctx.save()
        if (state === 'done')
            ctx.globalAlpha = 0.45
        if (state === 'playing') {
            const glow = ctx.createRadialGradient(x, y, 0.8 * r, x, y, 1.6 * r)
            glow.addColorStop(0, 'rgba(255, 255, 255, 0.35)')
            glow.addColorStop(1, 'rgba(255, 214, 140, 0)')
            disc(x, y, 1.6 * r, glow)
        }
        if (state === 'you') {
            ctx.save()
            ctx.beginPath()
            ctx.arc(x, y, 1.45 * r, 0, 2 * Math.PI)
            ctx.lineWidth = Math.max(2, 0.14 * r)
            ctx.strokeStyle = '#ffc25a'
            ctx.shadowColor = 'rgba(255, 194, 90, 0.8)'
            ctx.shadowBlur = 0.8 * r
            ctx.stroke()
            ctx.restore()
        }
        this.drawMedallion(ctx, playerIndex, players[playerIndex].hexColor, x, y, state === 'you' ? 1.1 * r : r)
        if (state === 'playing') {
            badge(0.24 * r, '#ffffff')
            disc(x + 0.7 * r, y - 0.7 * r, 0.11 * r, '#1b1424')
        }
        if (state === 'waiting') {
            disc(x, y, 0.88 * r, 'rgba(10, 14, 32, 0.3)')
            badge(0.32 * r, '#f4e6c4')
            this.drawHourglass(ctx, x + 0.7 * r, y - 0.7 * r, 0.36 * r, '#1b1424')
        }
        ctx.restore()
    }
    drawButton(ctx) {
        const {x, y, width, height} = this.button, u = this.unit, cx = x + width / 2, cy = y + height / 2
        ctx.save()
        ctx.shadowColor = 'rgba(120, 60, 0, 0.55)'
        ctx.shadowBlur = 1.2 * u
        ctx.shadowOffsetY = 0.45 * u
        const fill = ctx.createLinearGradient(0, y, 0, y + height)
        fill.addColorStop(0, '#ffe6a6')
        fill.addColorStop(0.45, '#ffc25a')
        fill.addColorStop(1, '#d9822a')
        roundedRectPath(ctx, x, y, width, height, height / 2)
        ctx.fillStyle = fill
        ctx.fill()
        ctx.shadowColor = 'transparent'
        ctx.lineWidth = Math.max(2, 0.28 * u)
        ctx.strokeStyle = '#fff4d6'
        ctx.stroke()
        const rim = 0.45 * u
        roundedRectPath(ctx, x - rim, y - rim, width + 2 * rim, height + 2 * rim, height / 2 + rim)
        ctx.lineWidth = Math.max(1.2, 0.22 * u)
        ctx.strokeStyle = '#6b3f10'
        ctx.stroke()

        const ink = NextTurnPauseInterface.BUTTON_INK, t = 0.2 * height
        this.drawText(ctx, 'Start turn', cx - 1.2 * u, cy + 0.05 * u, this.font(0.48 * height, 800), ink, 'center')
        const tip = cx + ctx.measureText('Start turn').width / 2 + 0.6 * u
        tracePolygon(ctx, [{x: tip, y: cy - t}, {x: tip + 1.5 * t, y: cy}, {x: tip, y: cy + t}])
        ctx.fill()
        ctx.restore()
    }
    draw(ctx) {
        if (!this.visible)
            return

        this.layout()
        this.drawBackdrop(ctx)
        // TASK-1868: online the turn clock (the server's, TASK-807) runs behind this screen, so its time is redrawn
        // every frame as Timer.draw does and equals the in-game timer when the screen closes. Offline and hot-seat
        // the clock is stopped while the screen is shown, so their text stays the one set when it opened.
        if (gameSettings.isOnline)
            this.timeInfo.textString = timer.timerText
        this.drawSheet(ctx)
        this.drawRibbon(ctx)
        this.drawStats(ctx)
        this.drawDebt(ctx)
        this.drawOrder(ctx)
        this.drawButton(ctx)
    }
}
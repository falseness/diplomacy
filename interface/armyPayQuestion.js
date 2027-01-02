// TASK-1991: the question before a turn ends whose unpaid wages would kill the army (Player.unpaidArmy), concept 1C: a
// parchment sheet over the dimmed board with the gold, the units that would die and two buttons. Only the player's own
// 'next turn' button and Enter ask (nextTurn.js endTurnByHand); the clock and the server end a turn without it.
// While it is open it takes every click and key and the camera waits; the turn's clock runs on. It closes by itself
// when the turn it was asked for is over, the board is another one, or the army can be paid after all.
class ArmyPayQuestion {
    static TITLE = "You can't pay your army"
    static RIBBON = '#a31616'
    static DEBT = '#a31616'
    static SLOTS = 9        // the units' row: with more units the last slot is '+N'
    // {player, round} of the turn it was asked for, null while closed.
    #asked = null
    constructor() {
        this.backButton = new HubButton('Go back', this.close, undefined, this, true)
        this.endButton = new HubButton('End turn anyway', this.endTurn, undefined, this)
    }
    get visible() {
        if (!this.#asked)
            return false
        const {player, round} = this.#asked
        if (gameExit || gameEvent.waitingMode || gameRound !== round || players[whooseTurn] !== player || !player.unpaidArmy)
            this.#asked = null
        return this.#asked !== null
    }
    // Opens the question if the turn's end would kill the army. Returns whether it is open.
    ask() {
        if (this.visible)
            return true
        // A game that is already over: the turn's end shows its result, nobody is paid any more.
        const over = gameSettings.tutorial ? tutorialResultInterface.visible || !!TutorialManager.pendingOutcome :
            !!gameSettings.coop && !gameSettings.isOnline && players[0].isGameEnded
        if (gameExit || gameEvent.waitingMode || over || !players[whooseTurn].unpaidArmy)
            return false
        this.#asked = {player: players[whooseTurn], round: gameRound}
        // As the tutorial's pause menu: a held key or the mouse at the screen's edge does not scroll on under it.
        gameEvent.resetKeyboardZoom()
        gameEvent.resetCameraInput()
        gameEvent.resetPinch()
        return true
    }
    close() {
        this.#asked = null
    }
    endTurn() {
        this.close()
        // Asked by Shift+Enter over the pre-turn screen: that screen goes with its turn.
        nextTurnPauseInterface.hideButDontUpdateTimer()
        nextTurn()
    }
    click(pos) {
        if (!this.visible)
            return false
        this.layout()
        this.backButton.click(pos) || this.endButton.click(pos)
        return true
    }
    // Escape is 'Go back'; Enter does nothing, so that pressing it twice does not kill the army.
    key(keycode) {
        if (!this.visible)
            return false
        if (keycode === Events.kEscapeKeycode)
            this.close()
        return true
    }
    // Every box from the current screen size; larger on phones, for the fingers.
    layout() {
        const u = this.unit = Math.min(WIDTH / 100, HEIGHT / 62) * (menuCompact() ? 1.35 : 1)
        const width = 55 * u, height = 32 * u, x = (WIDTH - width) / 2, y = (HEIGHT - height) / 2
        this.sheet = {x, y, width, height}
        this.ribbon = {x: WIDTH / 2 - 18 * u, y: y + 1.7 * u, width: 36 * u, height: 4.8 * u}
        const buttonWidth = 20.7 * u, buttonHeight = 4.8 * u, gap = 1.7 * u, top = y + 25 * u
        this.glow = {x: WIDTH / 2 - 9.5 * u, y: top, width: 19 * u, height: buttonHeight}
        const fontSize = 2.15 * u / hubFontScale()
        this.backButton.place(WIDTH / 2 - gap / 2 - buttonWidth, top, buttonWidth, buttonHeight, fontSize)
        this.endButton.place(WIDTH / 2 + gap / 2, top, buttonWidth, buttonHeight, fontSize)
    }
    text(ctx, text, x, y, size, color, align = 'center', weight = 800) {
        ctx.font = `${weight} ${size}px ${MENU_TITLE_FONT_FAMILY}`
        ctx.textAlign = align
        ctx.textBaseline = 'middle'
        ctx.fillStyle = color
        ctx.fillText(text, x, y)
    }
    drawTitle(ctx) {
        const {y, height} = this.ribbon, size = 2.4 * this.unit
        drawRibbonBand(ctx, this.ribbon, ArmyPayQuestion.RIBBON, this.unit)
        ctx.font = `800 ${size}px ${MENU_TITLE_FONT_FAMILY}`
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.lineJoin = 'round'
        ctx.lineWidth = 0.43 * this.unit
        ctx.strokeStyle = '#1a0f06'
        ctx.strokeText(ArmyPayQuestion.TITLE, WIDTH / 2, y + 0.52 * height)
        this.text(ctx, ArmyPayQuestion.TITLE, WIDTH / 2, y + 0.52 * height, size, '#fff6e0')
    }
    // The coin and '3 − 4 = −1', centred together.
    drawGold(ctx, {gold, income, total}) {
        const u = this.unit, y = this.sheet.y + 10.7 * u, coin = assets.statGold
        const parts = [[`${gold}  −  ${-income}  =`, 2.9 * u, NextTurnPauseInterface.INK], [`−${-total}`, 3.8 * u, ArmyPayQuestion.DEBT]]
        const widths = parts.map(([text, size]) => {
            ctx.font = `800 ${size}px ${MENU_TITLE_FONT_FAMILY}`
            return ctx.measureText(text).width
        })
        const coinSize = 3.3 * u, gap = 0.9 * u
        let x = (WIDTH - coinSize - widths[0] - widths[1] - 2 * gap) / 2
        if (coin && coin.complete && coin.naturalWidth > 0)
            ctx.drawImage(coin, x, y - 0.55 * coinSize, coinSize, coinSize)
        x += coinSize + gap
        parts.forEach(([text, size, color], i) => {
            this.text(ctx, text, x, y, size, color, 'left')
            x += widths[i] + gap
        })
    }
    drawUnits(ctx, units) {
        const u = this.unit, slots = Math.min(units.length, ArmyPayQuestion.SLOTS), step = 5.34 * u, size = 5.2 * u
        const shown = units.length > slots ? slots - 1 : slots, top = this.sheet.y + 13.6 * u
        const centre = slot => WIDTH / 2 + (slot - (slots - 1) / 2) * step
        units.slice(0, shown).forEach((unit, i) => {
            const image = grid.getEntityBodyImage(unit)
            if (image)
                ctx.drawImage(image, centre(i) - size / 2, top, size, size)
            this.drawSkull(ctx, centre(i) + 1.55 * u, top + 4.5 * u, 2.1 * u)
        })
        if (shown < units.length)
            this.text(ctx, `+${units.length - shown}`, centre(shown), top + size / 2, 2.6 * u, ArmyPayQuestion.DEBT)
    }
    // A skull of the given height around (x, y).
    drawSkull(ctx, x, y, height) {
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
    draw(ctx) {
        if (!this.visible)
            return
        this.layout()
        const army = players[whooseTurn].unpaidArmy, u = this.unit, count = army.units.length
        ctx.save()
        tutorialResultInterface.drawDim(ctx)
        drawParchmentSheet(ctx, this.sheet, this.glow, u)
        this.drawTitle(ctx)
        this.drawGold(ctx, army)
        this.drawUnits(ctx, army.units)
        this.text(ctx, `If you end the turn now, ${count === 1 ? 'your only unit' : `all ${count} units`} will die.`,
            WIDTH / 2, this.sheet.y + 21.9 * u, 2 * u, NextTurnPauseInterface.INK, 'center', 700)
        const family = Text.titleFamily
        Text.titleFamily = MENU_TITLE_FONT_FAMILY
        try {
            this.backButton.draw(ctx)
            this.endButton.draw(ctx)
        } finally {
            Text.titleFamily = family
        }
        ctx.restore()
    }
}

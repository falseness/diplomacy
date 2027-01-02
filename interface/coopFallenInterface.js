// TASK-1993: in an online co-op game a player who lost everything is told 'You have fallen' while the allies fight on, concept
// 2B: a tutorial defeat's ribbon over the dimmed board, a broken town above it, two lines and 'Watch my ally' / 'Leave game'.
// Shown once the server's board names this seat lost (onlineSeatFallen, options/onlineLogic.js) and the last moves have played
// (TASK-1961's endScreenReady rule). 'Watch my ally' closes it until the game is opened again, 'Leave game' goes to the menu:
// neither forfeits, the game goes on. The shared result screen (OnlineResultInterface) takes its place when the game ends.
class CoopFallenInterface extends TutorialResultInterface {
    // The game whose screen was closed by 'Watch my ally' in this visit.
    #watchedGameID = null
    // endScreenGate's rule with a wait of its own: its 5 s cap counts from the first ask, and the game's end, asked later,
    // has to get its full wait.
    #gate = null
    makeButtons() {
        this.watchButton = new HubButton('', this.watch, undefined, this, true)
        this.leaveButton = new HubButton('Leave game', menuBack)
    }
    get buttons() {
        return [this.watchButton, this.leaveButton]
    }
    // The game was left: its next visit shows the screen again.
    reset() {
        this.visible = false
        this.#watchedGameID = null
        this.#gate = null
    }
    // Called every frame after OnlineResultInterface.update.
    update() {
        const gameID = onlineSession.openGameID
        if (!gameSettings.isOnline || gameID === null || replayViewer || onlineResultInterface.visible ||
                !onlineSeatFallen?.() || this.#watchedGameID === gameID) {
            this.visible = false
            this.#gate = null
            return
        }
        // (a held last board: the result comes next)
        if (this.visible || gameDiffQueue.finalBoard)
            return
        if (!this.#gate) {
            this.#gate = Object.create(endScreenGate)
            this.#gate.reset()
        }
        this.visible = this.#gate.ready(gameDiffQueue.now())
    }
    watch() {
        this.#watchedGameID = onlineSession.openGameID
        this.visible = false
    }
    // The texts for one or more allies who still fight.
    words() {
        const allies = players.filter((player, i) => i !== whooseTurn && player.role === 'HUMAN' && !player.isLost).length
        return allies > 1 ? {line: 'Your allies still fight: you can win together', watch: 'Watch my allies'} :
            {line: 'Your ally still fights: you can win together', watch: 'Watch my ally'}
    }
    place() {
        const u = hubUnit(), f = u * hubFontScale(), cy = HEIGHT * 0.4, height = 7.5 * u, width = Math.min(56 * u, WIDTH - 14 * u)
        this.placeRibbon(cy, width, height)
        const {line, watch} = this.words(), bottom = this.ribbon.y + height
        const text = (text, y, size, weight, colour) => ({text, x: WIDTH / 2, y, weight, colour,
            fontSize: size * f * this.labelFit(text, WIDTH - 4 * u, size * f, weight)})
        this.town = {x: WIDTH / 2, y: this.ribbon.y - 7 * u, size: 11.7 * u}
        this.lines = [text(line, bottom + 2.8 * u, 2, 800, MENU_THEME.text),
            text('If everybody falls, the demons win', bottom + 5.6 * u, 1.6, 700, '#c9bfa8')]
        this.watchButton.text.text = watch
        const bw = 18.8 * u, bh = 4.6 * u, gap = 1.6 * u, by = bottom + 8.6 * u
        this.buttons.forEach((button, i) => button.place(WIDTH / 2 + (i ? gap / 2 : -gap / 2 - bw), by, bw, bh,
            2 * u * this.labelFit(button.text.text, bw - 2.4 * u, 2 * f)))
    }
    // As over the result screen: the menu and statistics buttons work, the board and the other buttons take no click.
    click(pos) {
        if (!this.visible || statisticsInterface.visible)
            return false
        this.place()
        this.watchButton.click(pos) || this.leaveButton.click(pos) || iButton.click(pos) || backToMenuButton.click(pos)
        return true
    }
    draw(ctx) {
        if (!this.visible || statisticsInterface.visible)
            return
        this.place()
        const colours = TutorialResultInterface.RIBBON.defeat
        ctx.save()
        this.drawDim(ctx)
        this.drawTown(ctx)
        this.drawRibbon(ctx, colours)
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        const title = {text: 'You have fallen', x: WIDTH / 2, y: this.ribbon.cy - 0.5 * hubUnit(), weight: 800, colour: colours.title,
            fontSize: this.titleFont}
        for (const line of [title, ...this.lines]) {
            ctx.font = `${line.weight} ${line.fontSize}px ${MENU_TITLE_FONT_FAMILY}`
            ctx.fillStyle = line.colour
            ctx.fillText(line.text, line.x, line.y)
        }
        ctx.restore()
        this.drawButtons(ctx)
    }
    // A grey town with a glowing crack.
    drawTown(ctx) {
        const {x, y, size} = this.town, image = cachedImages.town
        ctx.save()
        if (image) {
            ctx.filter = 'grayscale(1) brightness(0.75)'
            ctx.drawImage(image, x - size / 2, y - size / 2, size, size)
            ctx.filter = 'none'
        }
        ctx.lineJoin = 'round'
        for (const [width, colour] of [[0.07, '#1a0f06'], [0.03, '#ff8a5a']]) {
            ctx.lineWidth = width * size
            ctx.strokeStyle = colour
            ctx.beginPath()
            for (const [dx, dy] of [[-0.05, -0.36], [0.06, -0.14], [-0.07, 0.04], [0.07, 0.2], [-0.02, 0.38]])
                ctx.lineTo(x + dx * size, y + dy * size)
            ctx.stroke()
        }
        ctx.restore()
    }
}

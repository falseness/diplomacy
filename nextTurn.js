function externalNextTurn() {
    for (let i = 0; i < external.length; ++i) {
        if (external[i].killed) {
            external.splice(i--, 1)
            continue
        }
        if (external[i].isMyTurn)
            external[i].nextTurn()
    }
    for (let i = 0; i < externalProduction.length; ++i) {
        if (externalProduction[i].killed) {
            externalProduction.splice(i--, 1)
            continue
        }
        if (externalProduction[i].isMyTurn) {
            externalProduction[i].nextTurn()

            if (!externalProduction[i].isPreparingFinished()) {
                continue
            }
            if (externalProduction[i].name == 'wall' && 
                grid.getUnit(externalProduction[i].coord).notEmpty()) {
                externalProduction[i].turns++
                continue
            }
            externalProduction[i].create()
            externalProduction.splice(i--, 1)
        }
    }
}

function natureNextTurn() {
    for (let i = 0; i < nature.length; ++i) {
        if (nature[i].killed) {
            nature.splice(i--, 1)
            continue
        }
        if (nature[i].isMyTurn) {
            nature[i].nextTurn()
        }
    }
}



// Keep callbacks from advancing the human schedule while an automatic phase
// (or its save/UI callbacks) is still being processed.
let coopLocalTransitionActive = false
function offlineNextTurn() {
    if (!gameSettings.coop || gameSettings.isOnline) return advanceOfflineTurn()
    if (coopLocalTransitionActive || gameExit) return
    coopLocalTransitionActive = true
    try {
        if (gameSettings.coop.localPhase) finishCoopLocalPhase()
        else advanceOfflineTurn()
    } finally {
        coopLocalTransitionActive = false
    }
}

// Each boundary is saved with gameSettings. Random wave progression is the
// saved generation seed/version plus this round, not a process-local RNG.
function advanceCoopLocalPhase() {
    const phase = gameSettings.coop.localPhase
    if (phase.stage === 'wave') {
        spawnCoopWave(phase.round)
        phase.stage = 'demon'
    } else if (phase.stage === 'demon') {
        players[whooseTurn].nextTurn()
        players[whooseTurn].play()
        phase.stage = 'complete'
    } else if (phase.stage !== 'complete') {
        throw new Error('Invalid saved co-op local phase')
    }
}

function finishCoopLocalPhase() {
    while (gameSettings.coop.localPhase.stage !== 'complete') advanceCoopLocalPhase()
    delete gameSettings.coop.localPhase
    advanceOfflineTurn()
}

// TASK-1496: a result found on the computed board right after recorded AI turns waits for their step-by-step playback
// (options/turnPlayback.js turnPlaybackView.finishAfter): show() runs on the computed board when it ends, or at once
// when it is cut. False: no playback (off, nothing recorded, over() false); the caller checks as before.
function resultAfterPlayback(over, show) {
    if (typeof turnPlaybackView === 'undefined')
        return false
    return turnPlaybackView.finishAfter(gameSettings.tutorial ? TUTORIAL_HUMAN_SLOT : whooseTurn, over, show)
}
function tutorialResultAfterPlayback() {
    return resultAfterPlayback(() => !tutorialResultInterface.visible && !TutorialManager.pendingOutcome &&
        (TutorialManager.isPassed() || TutorialManager.isFailed()), () => TutorialManager.checkResult())
}
function endCoopGame() {
    // The ended turn cannot be undone after the game is over (as after any turn end).
    actionManager.clear()
    actionLog.clear()
    menuBack()
}

function advanceOfflineTurn() {
    if (gameExit) {
        return
    }

    // A finished tutorial stays on its result screen. Checked before the co-op end: a co-op
    // tutorial that ends during the demon phase must show its result, not return to the menu.
    if (gameSettings.tutorial && (tutorialResultAfterPlayback() || TutorialManager.checkResult())) {
        return
    }
    // Resolve the whole committed action/phase before deciding a shared result;
    // individual deaths must not preempt simultaneous elimination (e.g. flood).
    // TASK-1496: AI turns recorded just before are played back first; the game ends when the playback does.
    if (gameSettings.coop && resultAfterPlayback(() => players[0].isGameEnded, endCoopGame))
        return
    if (gameSettings.coop && players[0].isGameEnded) {
        // The ended turn cannot be undone after the game is over (as after any turn end).
        actionManager.clear()
        actionLog.clear()
        menuBack()
        return
    }

    gameEvent.nextTurn()
    // The ended turn's own attack animations stop; an AI or demon turn's stay for the next view (render/attackFx.js).
    if (typeof attackFx !== 'undefined')
        attackFx.endTurn()
    // The ended turn's heal animations stop; an AI turn's waiting ones stay for the next view (render/healFx.js).
    if (typeof healFx !== 'undefined')
        healFx.endTurn()

    timer.pauseAndSaveTime()

    whooseTurn = (whooseTurn + 1) % players.length
    actionManager.clear()
    actionLog.clear()

    // The turn player's heals are animated once its view opens (render/healFx.js: after the pass-device screen); taken
    // before externalNextTurn, which heals its walls and towers (TASK-1446). An AI's are read before it plays
    // (Player.nextTurn: healFx.healed) and shown where the viewer sees them (TASK-1447).
    const heals = typeof healFx !== 'undefined' ? healFx.before(whooseTurn) : null
    externalNextTurn() 
    natureNextTurn()
    const localDemon = !gameSettings.isOnline && gameSettings.coop &&
        whooseTurn === gameSettings.coop.demonSlot
    if (localDemon) {
        // The neutral slot advances gameRound after this phase. Wave numbering
        // starts at one for the first completed human round.
        gameSettings.coop.localPhase = {round: gameRound + 1, stage: 'wave'}
        finishCoopLocalPhase()
        return
    }
    players[whooseTurn].nextTurn()
    if (heals)
        healFx.after(heals)
    if (gameSettings.tutorial && (tutorialResultAfterPlayback() || TutorialManager.checkResult())) {
        return
    }
    if (players[whooseTurn].isLost) {
        AiRuntime.trainFromHumanCommands()
    }
    if (players[whooseTurn].isNeutral || players[whooseTurn].isLost) {
        if (coopLocalTransitionActive) advanceOfflineTurn()
        else nextTurn()
        return
    }
    // Blue has played in nextTurn above: the view stays red's and the turn passes on
    // without a pass-device screen.
    if (gameSettings.tutorial && whooseTurn !== TUTORIAL_HUMAN_SLOT) {
        if (isFogOfWar) {
            players[TUTORIAL_HUMAN_SLOT].changeFogOfWarByVision()
            if (typeof attackFx !== 'undefined')
                attackFx.setViewer(TUTORIAL_HUMAN_SLOT)
            if (typeof healFx !== 'undefined')
                healFx.setViewer(TUTORIAL_HUMAN_SLOT)
        }
        advanceOfflineTurn()
        return
    }
    if (isFogOfWar) {
        players[whooseTurn].changeFogOfWarByVision()
        // Another human's view: the effects queued for the last one are dropped (render/attackFx.js).
        if (typeof attackFx !== 'undefined')
            attackFx.setViewer(whooseTurn)
        if (typeof healFx !== 'undefined')
            healFx.setViewer(whooseTurn)
    }
    // Only a tutorial moves the camera on each turn; other games centre it once at start (focusCameraOnPlayerStart).
    if (gameSettings.tutorial)
        gameEvent.screen.moveToPlayer(players[whooseTurn]) // перемещение экрана к городам игрока

    nextTurnButton.setNextPlayerColor(players[whooseTurn].hexColor)

    
    actionManager.clear()
    actionLog.clear()

    timer.setNextTurnTime()
    // A tutorial has one human: the turn starts at once.
    const tutorial = !!gameSettings.tutorial
    const startHumanTurn = () => {
        nextTurnPauseInterface.visible = !tutorial
    }
    // TASK-1495: the AI turns just played are shown step by step first (options/turnPlayback.js turnPlaybackView: it
    // saves the computed board itself); the human's turn (pass-device screen, timer, input) starts when it ends.
    if (typeof turnPlaybackView !== 'undefined' &&
            turnPlaybackView.begin(tutorial ? TUTORIAL_HUMAN_SLOT : whooseTurn, startHumanTurn))
        return
    // after the next frame (the pass-device screen) is shown; a stand-in manager saves at once
    if (saveManager.saveAfterNextFrame) saveManager.saveAfterNextFrame()
    else saveManager.save()

    startHumanTurn()
}

function nextTurn() {
    saveManager.flush?.()
    ActionRecorder.recordEnd()
    // TASK-1495: the AI turns played from here on are the next playback's.
    if (typeof turnPlayback !== 'undefined')
        turnPlayback.turnEnded()
    if (gameSettings.isOnline) {
        onlineNextTurn();
    }
    else {
        offlineNextTurn();
    }
}

// The player's own end of turn (the button, Enter): asks first when the army would die of unpaid wages (TASK-1991,
// interface/armyPayQuestion.js). Returns whether the turn ended.
function endTurnByHand() {
    if (typeof armyPayQuestion !== 'undefined' && armyPayQuestion.ask())
        return false
    nextTurn()
    return true
}

// in case of online game we use this function in the beggining of our turn
let startTurn = offlineNextTurn;

function onlineNextTurn() {
    if (gameExit) {
        return
    }

    gameEvent.nextTurn()
    // The ended turn's own attack animations stop; an AI or demon turn's stay for the next view (render/attackFx.js).
    if (typeof attackFx !== 'undefined')
        attackFx.endTurn()

    timer.pauseAndSaveTime()
    if (typeof onlineObservation !== 'undefined')
        onlineObservation.keepOwnDamage()
    actionManager.clear()
    actionLog.clear()

    timer.setNextTurnTime()
    // A lobby game lives on the server, not in a save slot.
    if (onlineSession.openGameID === null) saveManager.save()

    SendNextTurn()
    
    gameEvent.waitingMode = true
    undoButton.disableClick()
    nextTurnButton.highlightButton = false
    nextTurnButton.disableClick()
}

class gameLogicButtons extends ImageButton {
    #highlightButton = false
    constructor(image, rect, clickFunc, parameters, text = new Empty(), canClick = true) {
        super(image, rect, clickFunc, parameters, text, canClick)
        this.highlightButton = false
    }
    setNextPlayerColor(color) {
        this.img.color = color
        this.highlightButton = false
    }
    deactivate() {
        this.unactive = true
        const interval = 1000
        clearTimeout(this.activateTimer)
        this.activateTimer = setTimeout(function(){ 
            nextTurnButton.unactive = false
        }, interval)
    }
    click(point) {
        if (this.unactive)
            return false
        return super.click(point)
    }
    set highlightButton(boolean) {
        this.#highlightButton = boolean
        // opacity determines button's brightness in our case
        if (boolean) {
            const disableOpacity = 0.0
            this.img.colorAlpha = disableOpacity
        }
        else {
            const suburbAlpha = 0.4
            this.img.colorAlpha = suburbAlpha
        }
    }
    get highlightButton() {
        return this.#highlightButton
    }
    draw(ctx) {
        if (!this.canClick) {
            return
        }
        let oldColor = this.img.color
        if (this.unactive) {
            this.img.color = 'white'
        }
        super.draw(ctx)
        this.img.color = oldColor
    }
}
// TASK-1483: follows the screen (index.html layoutCoreHud).
let nextTurnButtonSize = WIDTH * 0.1
let nextTurnButton = new gameLogicButtons(
    new TriangleImage({ x: NaN, y: NaN }, 'white', nextTurnButtonSize, 'black', 0.005 * HEIGHT, 1.0),
    new Rect(WIDTH - nextTurnButtonSize * 1.05, HEIGHT - nextTurnButtonSize * 1.05,
        nextTurnButtonSize, nextTurnButtonSize),
    endTurnByHand
)

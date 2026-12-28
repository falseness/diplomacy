'use strict'
// TASK-1749 (GPU renderer trial 1/5): a PixiJS (pixi.js@7.4.2, index.html) WebGL canvas under the main canvas, behind
// otherSettings.gpuRenderer (default off). Its world container follows the camera: scale canvas.scale, position
// -canvas.offset * canvas.scale, the transform restoreCameraTransform (render/loadassets.js) gives the main context,
// so a world point lands on the same device pixel on both canvases. The canvas has the main canvas's backing store
// size (WIDTH x HEIGHT device pixels) and CSS box. gameLoop (options/gamestart.js) calls frame() after drawAll.
// A lost WebGL context (webglcontextlost) leaves the game on Canvas 2D, which draws every frame on this trial anyway,
// until webglcontextrestored; no Pixi (the script failed or a test stubbed it) or no WebGL: Canvas 2D only.
// Off: no canvas, no WebGL context, nothing drawn; turning it off hides the canvas.
const gpuRenderer = {
    canvas: null,
    app: null,
    // The camera's container: world-space content goes here.
    world: null,
    // Test markers (setMarkers): world points drawn as squares of a fixed device-pixel size.
    markers: null,
    lost: false,
    failed: false,
    failure: '',
    // Frames rendered on the GPU canvas, frames skipped with the context lost, context losses and restores.
    frames: 0,
    lostFrames: 0,
    lostCount: 0,
    restoredCount: 0,
    available() {
        return typeof PIXI !== 'undefined' && !!PIXI && typeof PIXI.Application === 'function'
    },
    // The GPU canvas draws this frame: the setting on, Pixi up, the context there.
    active() {
        return !!(typeof otherSettings !== 'undefined' && otherSettings.gpuRenderer && this.app && !this.lost && !this.failed)
    },
    fail(reason) {
        this.failed = true
        this.failure = String(reason && reason.message || reason)
        this.hide()
        return false
    },
    // Makes the canvas and the Pixi application once; false when there is none (no Pixi, no WebGL).
    ensure() {
        if (this.app) return true
        if (this.failed) return false
        if (!this.available()) return this.fail('PixiJS not loaded')
        const view = document.createElement('canvas')
        view.id = 'gpuCanvas'
        // Under the main canvas (z-index 0), never the target of input.
        Object.assign(view.style, {position: 'absolute', left: '0', top: '0', zIndex: '-1', pointerEvents: 'none'})
        // Registered before Pixi's own handlers (which call preventDefault so the context can come back).
        view.addEventListener('webglcontextlost', () => this.contextLost(), false)
        view.addEventListener('webglcontextrestored', () => this.contextRestored(), false)
        try {
            this.app = new PIXI.Application({
                view, width: WIDTH, height: HEIGHT, resolution: 1, autoDensity: false, backgroundAlpha: 0,
                antialias: false, autoStart: false, sharedTicker: false, hello: false,
                eventFeatures: {move: false, globalMove: false, click: false, wheel: false}
            })
        } catch (e) {
            this.app = null
            return this.fail(e)
        }
        if (this.app.ticker) this.app.ticker.stop()
        this.canvas = view
        this.world = new PIXI.Container()
        this.app.stage.addChild(this.world)
        const main = typeof mainCanvas !== 'undefined' ? mainCanvas : null
        if (main && main.parentNode) main.parentNode.insertBefore(view, main)
        else document.body.appendChild(view)
        return true
    },
    contextLost() {
        this.lost = true
        this.lostCount++
        this.hide()
    },
    contextRestored() {
        this.lost = false
        this.restoredCount++
    },
    hide() {
        if (this.canvas) this.canvas.style.display = 'none'
    },
    // Backing store and CSS box as the main canvas's.
    fitSize() {
        const r = this.app.renderer
        if (r.width !== WIDTH || r.height !== HEIGHT)
            r.resize(WIDTH, HEIGHT)
        const main = typeof mainCanvas !== 'undefined' ? mainCanvas : null
        const cssW = main && main.style.width || window.innerWidth + 'px'
        const cssH = main && main.style.height || window.innerHeight + 'px'
        if (this.canvas.style.width !== cssW) this.canvas.style.width = cssW
        if (this.canvas.style.height !== cssH) this.canvas.style.height = cssH
    },
    // The camera onto the world container.
    followCamera() {
        const s = canvas.scale
        this.world.scale.set(s, s)
        this.world.position.set(-canvas.offset.x * s, -canvas.offset.y * s)
        if (this.markers)
            for (const m of this.markers.children) m.scale.set(1 / s, 1 / s)
    },
    // One frame: nothing with the setting off (the canvas hidden); else the canvas sized, the camera followed and the
    // stage rendered, unless the context is lost (the frame is the Canvas 2D one alone).
    frame() {
        if (typeof otherSettings === 'undefined' || !otherSettings.gpuRenderer) {
            this.hide()
            return false
        }
        if (!this.ensure()) return false
        if (this.lost) {
            this.lostFrames++
            return false
        }
        return this.render()
    },
    render() {
        try {
            this.fitSize()
            this.followCamera()
            this.app.renderer.render(this.app.stage)
        } catch (e) {
            return this.fail(e)
        }
        if (this.canvas.style.display === 'none') this.canvas.style.display = ''
        this.frames++
        return true
    },
    // Test aid: world points drawn as filled squares `size` device pixels wide (color 0xRRGGBB); null clears them.
    setMarkers(points, size = 6, color = 0xff00ff) {
        if (!this.ensure()) return false
        if (this.markers) {
            this.world.removeChild(this.markers)
            this.markers.destroy({children: true})
            this.markers = null
        }
        if (!points || !points.length) return true
        this.markers = new PIXI.Container()
        for (const p of points) {
            const g = new PIXI.Graphics()
            g.beginFill(color, 1)
            g.drawRect(-size / 2, -size / 2, size, size)
            g.endFill()
            g.position.set(p.x, p.y)
            this.markers.addChild(g)
        }
        this.world.addChild(this.markers)
        return true
    },
    // The WebGL renderer string (WEBGL_debug_renderer_info when there), for evidence.
    rendererInfo() {
        const gl = this.app && this.app.renderer && this.app.renderer.gl
        if (!gl) return null
        const dbg = gl.getExtension('WEBGL_debug_renderer_info')
        return {
            renderer: gl.getParameter(gl.RENDERER),
            unmasked: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
            version: gl.getParameter(gl.VERSION)
        }
    },
}

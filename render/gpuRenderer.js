'use strict'
// TASK-1749: a PixiJS (pixi.js@7.4.2, index.html) WebGL canvas under the main canvas, behind
// otherSettings.gpuRenderer (default on: TASK-1766). Its world container follows the camera: scale canvas.scale, position
// -canvas.offset * canvas.scale, the transform restoreCameraTransform (render/loadassets.js) gives the main context,
// so a world point lands on the same device pixel on both canvases. The canvas has the main canvas's backing store
// size (WIDTH x HEIGHT device pixels) and CSS box. gameLoop (options/gamestart.js) calls frame() after drawAll.
// Canvas 2D draws the board instead for the rest of the page (failed, failure: why) with no Pixi (the script failed or a
// test stubbed it), no WebGL, a software WebGL (unsupported; ?gpu=force takes it), an error or a lost WebGL context (also
// once it is restored: the picture on a restored context was wrong, artifacts/TASK-1764/data/lifecycle.json).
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
    // Frames rendered on the GPU canvas, context losses and restores.
    frames: 0,
    lostCount: 0,
    restoredCount: 0,
    available() {
        return typeof PIXI !== 'undefined' && !!PIXI && typeof PIXI.Application === 'function'
    },
    // TASK-1766: why this browser's WebGL is not used ('' when it is): none, or one drawn by the CPU (slower than Canvas 2D),
    // unless the page's address has ?gpu=force. Read from a context of its own, given back at once.
    SOFTWARE: /swiftshader|llvmpipe|softpipe|software|basic render/i,
    unsupported() {
        const probe = document.createElement('canvas'), gl = probe.getContext('webgl2') || probe.getContext('webgl')
        if (!gl) return 'no WebGL'
        const info = this.rendererInfo(gl), free = gl.getExtension('WEBGL_lose_context')
        if (free) free.loseContext()
        const forced = new URLSearchParams(location.search).get('gpu') === 'force'
        return !forced && this.SOFTWARE.test(info.unmasked || info.renderer) ? 'software' : ''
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
    // Makes the canvas and the Pixi application once; false when there is none (no Pixi, no hardware WebGL) or it failed.
    ensure() {
        if (this.failed) return false
        if (this.app) return true
        if (!this.available()) return this.fail('PixiJS not loaded')
        const unsupported = this.unsupported()
        if (unsupported) return this.fail(unsupported)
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
                // TASK-1750: multisampled, so the ground's thin grout lines cover pixels in part as the Canvas 2D strokes do.
                antialias: true, autoStart: false, sharedTicker: false, hello: false,
                eventFeatures: {move: false, globalMove: false, click: false, wheel: false}
            })
        } catch (e) {
            this.app = null
            return this.fail(e)
        }
        if (this.app.ticker) this.app.ticker.stop()
        this.makeEntityBatch()
        this.canvas = view
        this.world = new PIXI.Container()
        this.app.stage.addChild(this.world)
        // TASK-1750: the ground under everything else the world holds.
        this.groundLayer = new PIXI.Container()
        this.world.addChild(this.groundLayer)
        // TASK-1761: the slab (its shadow, underlay and sides: syncSlab) under the cells, shown and hidden with them.
        this.slabLayer = new PIXI.Container()
        this.groundLayer.addChild(this.slabLayer)
        // TASK-2016: the sea's waterfalls over its sides (syncCoast).
        this.fallsLayer = new PIXI.Container()
        this.groundLayer.addChild(this.fallsLayer)
        const main = typeof mainCanvas !== 'undefined' ? mainCanvas : null
        if (main && main.parentNode) main.parentNode.insertBefore(view, main)
        else document.body.appendChild(view)
        return true
    },
    contextLost() {
        this.lost = true
        this.lostCount++
        this.fail('context lost')
    },
    contextRestored() {
        this.lost = false
        this.restoredCount++
    },
    hide() {
        if (this.canvas) this.canvas.style.display = 'none'
        if (this.back) this.back.style.display = 'none'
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
    // stage rendered, unless there is no GPU canvas or it failed (ensure: the frame is the Canvas 2D one alone).
    frame() {
        // TASK-1752: a recording no render takes is dropped (its frame was drawn by Canvas 2D or not shown).
        const closeRecording = () => { if (this.recorder) this.recorder.open = false }
        // TASK-1753: this frame held by drawAll (holdFrame), read once whatever the path.
        const held = this.held
        this.held = false
        if (typeof otherSettings === 'undefined' || !otherSettings.gpuRenderer) {
            closeRecording()
            this.hide()
            return false
        }
        if (!this.ensure()) return closeRecording(), false
        // TASK-1753: a held frame (drawAll drew nothing: holdFrame) renders nothing either, the GPU canvas showing the picture of
        // the last drawn frame under the main canvas's overlays of that frame (a render would draw the ground at this frame's
        // camera under them); not when the setting was just turned on (nothing drawn on it yet).
        if (held && this.groundOn() && this.frames > 0 && this.canvas.style.display !== 'none') {
            closeRecording()
            this.heldFrames++
            return false
        }
        return this.render()
    },
    // TASK-1760: totals since the page loaded of the rendered frames' parts (render: syncGround, syncEntities and Pixi's
    // renderer.render ms; relaid: entity sprites given a new texture, blend, alpha or transform by layoutSprites; rasterUploads:
    // the entity raster slots' canvases uploaded again), read by the perf meter (?visualsPerf=1) as per-frame differences.
    frameWork: {syncGroundMs: 0, syncEntitiesMs: 0, renderMs: 0, relaid: 0, rasterUploads: 0},
    // TASK-1753: drawAll holds this frame (drawHeldFrame): frame() renders nothing.
    held: false,
    heldFrames: 0,
    holdFrame() {
        this.held = true
    },
    render() {
        try {
            this.fitSize()
            this.followCamera()
            // TASK-1750: the board's ground, as the frame's Canvas 2D part left it open (drawGpuBoard).
            this.frameLight = null
            // TASK-1760: the frame's parts timed for the perf meter (frameWork; render/visualsPerf.js work.gpu).
            const W = this.frameWork, t0 = performance.now()
            this.syncGround()
            const t1 = performance.now()
            // TASK-1752: the frame's recorded buildings, bloom and units (drawGpuBoard, drawAttackFx), the buildings lit.
            this.syncEntities(this.frameLight)
            const t2 = performance.now()
            this.app.renderer.render(this.app.stage)
            W.syncGroundMs += t1 - t0
            W.syncEntitiesMs += t2 - t1
            W.renderMs += performance.now() - t2
        } catch (e) {
            return this.fail(e)
        }
        if (this.canvas.style.display === 'none') this.canvas.style.display = ''
        // TASK-1752: the background canvas shown while frames draw on it (the ground on the GPU), else hidden.
        // (a held frame, nothing drawn with the ground on: as it was)
        if (this.back && (this.backUsed || !this.groundOn())) {
            const shown = this.backUsed ? '' : 'none'
            if (this.back.style.display !== shown) this.back.style.display = shown
            if (this.backUsed) {
                if (this.back.style.width !== this.canvas.style.width) this.back.style.width = this.canvas.style.width
                if (this.back.style.height !== this.canvas.style.height) this.back.style.height = this.canvas.style.height
            }
        }
        // TASK-1950: the board behind the pre-turn screen, read while the WebGL picture is still there (this task).
        if (this.groundOn() && nextTurnPauseInterface.visible)
            nextTurnPauseInterface.captureBoard(this.back ? [this.back, this.canvas] : [this.canvas])
        this.backUsed = false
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
    // TASK-1750 (GPU renderer trial 2/5): THE GROUND ON THE GPU. With the setting on and the GPU canvas up (groundOn), the board's
    // cells are drawn here and the frame's Canvas 2D part (render/draw.js drawGpuBoard) draws no ground: no surface cache, lit
    // tiles or levels are built or drawn; it draws the sky, the slab's shadow, underlay and sides (TASK-1752: on the background
    // canvas under this one; the cells' outline edges antialiased by the ground shader's cover()), then the overlays.
    // The cells are meshes in the world container (the camera a container transform), one per GROUND_TEXTURES textures
    // (TASK-1764: a mesh, so a draw call, per texture before: 45 a frame on a 6-player board): each cell a hexagon
    // whose pixels the ground shader (GROUND_FRAGMENT) paints as the Canvas 2D draw does (Grid.drawHexagons,
    // atmosphericLighting.drawGrout / drawTile): the grout fill, its core line, the lit lower lip (shifted down across the gap,
    // the lips of the cells above too) and at a distant zoom the dark joints (TILE.trim.far), then the cell's inset tile
    // (shrunk at a distant zoom) from its texture: neutral atmosphericLighting.tileVariant at the concept texture's largest
    // level (from cellImages), owned atmosphericLighting.ownedTile. Each line's and the tile's edge coverage is worked out
    // from the pixel's distance to the hexagon edges (a box filter a device pixel wide), as Canvas 2D's analytic antialiasing
    // covers them (multisampling's 4 samples left the thin lines' edges a quarter of a pixel off: p99 dE 19-24). The tile's
    // texture is sampled unpremultiplied (rgb / alpha), its silhouette the geometry's: a mipmapped texture's transparent
    // outside blurs into the grout at a distant zoom. Fogged and unknown cells: their dark grout fill (1.02 r, FOG.grout) under
    // their fog variant (atmosphericLighting.fogVariant). Textures are uploaded once per source canvas, with mipmaps
    // (trilinear, GROUND_LOD_BIAS). TASK-1751: the light map's multiply and gain on the stone cells (syncLight).
    ground: null,
    groundTextures: new Map(),
    groundWork: {syncs: 0, rebuilds: 0, uploads: 0, released: 0, cells: 0, meshes: 0},
    // The mipmap level bias of the tiles' texture reads: the Canvas 2D draw takes a texture level two to four times the drawn
    // size (TILE.cells.fit 0.5) and samples it bilinearly, one to two mipmap levels sharper than a trilinear read at the
    // drawn size (whole-board camera p99 dE 9.8 at bias -1, 8.8 at -1.5, 8.7 at -2: artifacts/TASK-1750/logs/dev-edge*).
    GROUND_LOD_BIAS: -1.5,
    // The frame draws its ground here (drawBoard's GPU branch): the setting on, atmospheric visuals, a board, the GPU canvas
    // there (made now) and its context not lost; else the Canvas 2D path draws the whole frame as before.
    groundOn() {
        if (typeof otherSettings === 'undefined' || !otherSettings.gpuRenderer || !otherSettings.atmosphericVisuals ||
                typeof grid === 'undefined' || !grid || typeof atmosphericLighting === 'undefined')
            return false
        return this.ensure() && !this.lost && !this.failed
    },
    // A mipmapped texture of a source canvas (uploaded once; dropped when no cell draws it after a rebuild).
    groundTexture(source) {
        let texture = this.groundTextures.get(source)
        if (!texture) {
            const base = new PIXI.BaseTexture(source, {mipmap: PIXI.MIPMAP_MODES.ON, scaleMode: PIXI.SCALE_MODES.LINEAR})
            texture = new PIXI.Texture(base)
            this.groundTextures.set(source, texture)
            ++this.groundWork.uploads
        }
        return texture
    },
    // The ground's state (made once per board): its layers (the tiles' meshes, the fog's meshes) and the frame's cells.
    groundState(board) {
        let g = this.ground
        if (g && g.board === board && g.radius === basis.r) return g
        this.dropGround()
        g = this.ground = {board, radius: basis.r, tiles: new PIXI.Container(), fog: new PIXI.Container(), cells: [], fogCells: [],
            sea: new PIXI.Container(), fogSea: new PIXI.Container(), seaCells: [], seaKey: '', seaBuilt: '',
            groutKey: '', fogKey: '', tilesBuilt: null, fogBuilt: null, cut: null, cutKey: ''}
        this.groundLayer.addChild(g.tiles, g.sea, g.fog, g.fogSea)
        return g
    },
    dropGround() {
        const g = this.ground
        this.ground = null
        if (!g) return
        this.dropLight(g)
        for (const layer of [g.tiles, g.sea, g.fog, g.fogSea]) {
            this.groundLayer.removeChild(layer)
            layer.destroy({children: true})
        }
        this.releaseTextures(new Set())
    },
    // Textures no cell draws any more destroyed (their GPU memory freed).
    releaseTextures(used) {
        for (const [source, texture] of this.groundTextures)
            if (!used.has(source)) {
                texture.destroy(true)
                this.groundTextures.delete(source)
                ++this.groundWork.released
            }
    },
    // A CSS colour ('#rrggbb', 'rgb(...)', 'rgba(...)') as [r, g, b] (0..1) and its alpha.
    cssColor(css) {
        const m = /rgba?\(([^)]*)\)/.exec(css)
        if (m) {
            const [r, g, b, a = 1] = m[1].split(',').map(Number)
            return {rgb: [r / 255, g / 255, b / 255], alpha: +a}
        }
        const n = parseInt(css.replace('#', ''), 16)
        return {rgb: [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255], alpha: 1}
    },
    // TASK-1765: the cells' source canvases kept by key (neutral: the variant's index, at the one level drawn; fog: its index; owned:
    // its fill and variant), so a frame asks atmosphericLighting only for a key it has not drawn (a frame asked for every cell's: about
    // 2270 lookups, 8 ms, a pan or zoom frame). A kind's sources are dropped when atmosphericLighting replaces the set they come
    // from (another hex radius, the concept textures loaded).
    groundSources: {},
    GROUND_SOURCE_SETS: {neutral: 'tileVariants', fog: 'fogVariants', owned: 'ownedTiles'},
    // The kind's kept sources ({by: key -> canvas}), an empty record when the set was replaced.
    keptSources(kind) {
        const L = atmosphericLighting, set = L[this.GROUND_SOURCE_SETS[kind]], concept = L.cellsReady(), kept = this.groundSources[kind]
        if (kept && kept.set && kept.set === set && set.radius === basis.r && kept.concept === concept) return kept
        return this.groundSources[kind] = {kind, set: null, concept, by: new Map()}
    },
    keptSource(kept, key, make) {
        let source = kept.by.get(key)
        if (!source) {
            kept.by.set(key, source = make())
            kept.set = atmosphericLighting[this.GROUND_SOURCE_SETS[kept.kind]]
        }
        return source
    },
    // What the Canvas 2D draw puts on each cell (Grid.drawHexagons / drawFogOfWar's choice): {i, j, c (centre), kind:
    // 'neutral' / 'owned' (in the grout, its tile), 'unknown' (a fog tile, no grout) or 'fog' (fogged), source (its canvas)}.
    // TASK-2015: seaCells: the flooded ones among them, what of the sea is drawn over their stone (drawSeaTile; syncSea):
    // {i, j, c, place: 0..8, depth, lighter, mist: the fog's mist, -1 in view}.
    groundCells(board) {
        const L = atmosphericLighting, T = L.TILE, cells = [], fogCells = [], seaCells = []
        let look = null // (a dry board never asks)
        const sea = (i, j, cell, c, mist) => {
            if (!L.seaShown(board, cell)) return
            const {depth, lighter} = (look ||= floodLook()).cells[i][j]
            seaCells.push({i, j, c, place: L.seaPlace(i, j), depth, lighter, mist})
        }
        const concept = L.cellsReady(), level = concept ? T.cells.levels[T.cells.levels.length - 1] : undefined
        const neutral = this.keptSources('neutral'), fog = this.keptSources('fog'), owned = this.keptSources('owned')
        const fogSource = hexagon => {
            const index = L.fogIndex(hexagon)
            return this.keptSource(fog, index, () => L.fogVariant(index))
        }
        for (let i = 0; i < board.arr.length; ++i)
            for (let j = 0; j < board.arr[i].length; ++j) {
                const cell = board.arr[i][j]
                if (cell.building.isMapEdge) continue
                const observed = board.observedHexagon(cell)
                if (isFogOfWar && !board.fogOfWar[i][j] && !observed) {
                    const c = cell.hexagon.calcPos()
                    fogCells.push({i, j, c, kind: 'fog', source: fogSource(cell.hexagon)})
                    sea(i, j, cell, c, L.fogIndex(cell.hexagon))
                    continue
                }
                const hexagon = observed || cell.hexagon, c = hexagon.calcPos()
                sea(i, j, cell, c, hexagon.unknown ? L.fogIndex(hexagon) : -1)
                if (hexagon.unknown)
                    fogCells.push({i, j, c, kind: 'unknown', source: fogSource(hexagon)})
                else if (hexagon.playerColor === 0) {
                    const index = L.neutralIndex(hexagon)
                    cells.push({i, j, c, kind: 'neutral', source: this.keptSource(neutral, index, () => L.tileVariant(index, level))})
                }
                else {
                    const index = hexagon.tileHash % T.variants, fill = L.tileFill(hexagon)
                    cells.push({i, j, c, kind: 'owned', source: this.keptSource(owned, fill + index, () => L.ownedTile(index, fill))})
                }
            }
        return {cells, fogCells, seaCells}
    },
    // The frame's cells (groundCells, once a frame: the cut and the GPU draw the same), keys of the grout's and the fog's cell
    // sets (FNV of their coordinates) and of their textures (the source canvases' numbers too).
    sourceIds: new WeakMap(),
    sourceSerial: 0,
    prepareGround(board) {
        const g = this.groundState(board), frame = typeof Grid !== 'undefined' ? Grid.frameNo : undefined
        if (g.cellsFrame === frame && frame !== undefined && g.cellsBoard === board) return g
        g.cellsFrame = frame
        g.cellsBoard = board
        const {cells, fogCells, seaCells} = this.groundCells(board)
        const key = (list, sources) => {
            let h = 0x811c9dc5
            for (const c of list) {
                h = Math.imul(Math.imul(h ^ c.i, 16777619) ^ c.j, 16777619)
                if (!sources) continue
                let id = this.sourceIds.get(c.source)
                if (!id) this.sourceIds.set(c.source, id = ++this.sourceSerial)
                h = Math.imul(h ^ id, 16777619)
            }
            return list.length + ':' + (h >>> 0)
        }
        g.cells = cells
        g.fogCells = fogCells
        g.seaCells = seaCells
        g.groutKey = key(cells, false)
        g.fogKey = key(fogCells, false)
        g.tilesKey = key(cells, true) + '|' + key(fogCells, true)
        // TASK-1752: the stone cells (the light's clip, clipLight).
        g.stoneKey = key(cells.filter(c => c.kind === 'neutral'), false)
        // (a sea tile's place is its cell's)
        g.seaKey = seaCells.length + ':' + seaCells.reduce((h, c) => Math.imul(Math.imul(Math.imul(h ^ c.i, 16777619) ^ c.j, 16777619) ^
            (c.depth << 6 | c.lighter | c.mist + 1 << 8), 16777619), 0x811c9dc5)
        this.groundWork.cells = cells.length + fogCells.length
        return g
    },
    // TASK-1585's distant-zoom joints at the camera (atmosphericLighting.farJoint on the main canvas's transform).
    farAmount() {
        const far = atmosphericLighting.TILE.trim.far, px = 2 * basis.r * canvas.scale
        return Math.min(1, Math.max(0, (far.from - px) / (far.from - far.to)))
    },
    // The ground brought to the board's state and the camera (each GPU frame): the meshes rebuilt when a cell's texture or the
    // cell sets change, the shader's zoom uniforms set.
    syncGround() {
        const board = typeof grid !== 'undefined' ? grid : null
        if (!board || !otherSettings.atmosphericVisuals || !board.arr || !board.arr.length) {
            this.groundLayer.visible = false
            return
        }
        this.groundLayer.visible = true
        ++this.groundWork.syncs
        const g = this.prepareGround(board), T = atmosphericLighting.TILE
        // TASK-1761: the slab's shadow, underlay and sides (static: rebuilt only when the slab's geometry changes).
        this.syncSlab(board)
        if (g.tilesBuilt !== g.tilesKey) {
            g.tilesBuilt = g.tilesKey
            ++this.groundWork.rebuilds
            const used = new Set()
            this.buildGround(g, g.tiles, g.cells, false, used)
            this.buildGround(g, g.fog, g.fogCells, true, used)
            this.releaseTextures(used)
        }
        this.syncSea(g)
        const k = this.farAmount(), scale = canvas.scale
        // TASK-1751: the light (the sun texture and the lamps' sprites composited, syncLight).
        const light = this.syncLight(g, board)
        // TASK-1752: the light clipped to the stone, for the buildings (syncEntities).
        if (light) light.clipped = this.clipLight(light, g)
        this.frameLight = light
        for (const layer of [g.tiles, g.fog])
            for (const mesh of layer.children) {
                const u = mesh.shader.uniforms
                if (light) {
                    u.uLightMap = light.map
                    u.uLightGain = light.gain
                    u.uLightRect = light.rect
                }
                u.uLightOn = light ? 1 : 0
                u.uScale = scale
                mesh.__sources.forEach((source, k) => { u.uTileB[2 * k + 1] = this.tileEdge(source, scale) })
                u.uShrink = 1 - T.trim.far.shrink * k
                u.uFar = T.trim.far.alpha * k
            }
        for (const layer of [g.sea, g.fogSea])
            for (const {shader: {uniforms: u}} of layer.children) {
                if (light) Object.assign(u, {uLightMap: light.map, uLightGain: light.gain, uLightRect: light.rect})
                u.uLightOn = light && layer === g.sea ? 1 : 0
                u.uScale = scale
            }
    },
    // TASK-2015: THE SEA ON THE GPU. A flooded cell stays in the ground's meshes, as Canvas 2D keeps it in the grout; over them lies a
    // mesh of the sea's hexagons (TILE.sea.radius), over the fog's one of the fogged ones: atmosphericLighting.drawSeaTile's tile, blend,
    // darkening and mist worked out at each pixel (SEA_FRAGMENT), so a draw call each however many kinds of cells there are.
    // Their two textures: the 27 tiles at the largest level (a row a depth, mipmapped as the ground's), made at the first sea cell,
    // and the fog's mists, at the first fogged one; kept from board to board (an online game has a new one every turn) until one
    // without sea.
    seaTextures: null,
    syncSea(g) {
        if (g.seaBuilt === g.seaKey) return
        g.seaBuilt = g.seaKey
        ++this.groundWork.rebuilds
        for (const layer of [g.sea, g.fogSea])
            for (const child of layer.removeChildren()) child.destroy()
        if (!g.seaCells.length || this.seaTextures?.radius !== basis.r) this.dropSeaTextures()
        for (const layer of [g.sea, g.fogSea]) {
            const list = g.seaCells.filter(c => c.mist >= 0 === (layer === g.fogSea))
            if (!list.length) continue
            layer.addChild(this.seaMesh(list, layer === g.fogSea))
            ++this.groundWork.meshes
        }
    },
    // One texture of count canvases (make(n): a raster with its hexagon's centre cx, cy), columns a row, a clear margin between them
    // for the mipmaps: {texture, at: each one's centre in it, scale: its pixels per world unit}.
    seaSheet(count, columns, make) {
        const surface = document.createElement('canvas'), at = []
        let g, step, scale
        for (let n = 0; n < count; ++n) {
            const tile = make(n), x = n % columns, y = Math.floor(n / columns)
            if (!g) {
                step = tile.width + 48
                scale = tile.rasterScale
                surface.width = columns * step
                surface.height = Math.ceil(count / columns) * step
                g = surface.getContext('2d')
            }
            g.drawImage(tile, x * step + 24, y * step + 24)
            at.push([x * step + 24 + tile.cx, y * step + 24 + tile.cy])
        }
        ++this.groundWork.uploads
        return {count, at, scale, width: surface.width, height: surface.height,
            texture: new PIXI.Texture(new PIXI.BaseTexture(surface, {mipmap: PIXI.MIPMAP_MODES.ON, scaleMode: PIXI.SCALE_MODES.LINEAR}))}
    },
    dropSeaTextures() {
        this.seaTextures?.tiles.texture.destroy(true)
        this.seaTextures?.mist?.texture.destroy(true)
        this.seaTextures = null
    },
    seaMesh(list, fogged) {
        const L = atmosphericLighting, {sea: S, cells: {levels}} = L.TILE, sheets = this.seaTextures ||= {radius: basis.r}
        // (a tile's hexagon cut a little wider than it is drawn: its edge is the shader's)
        const tiles = sheets.tiles ||= this.seaSheet(27, 9, n => L.seaTexture(n, levels[levels.length - 1], 1.05 * basis.r))
        const count = L.neutralCount()
        if (fogged && sheets.mist?.count !== count) {
            sheets.mist?.texture.destroy(true)
            sheets.mist = this.seaSheet(count, 3, n => L.seaMist(n))
        }
        const mist = fogged ? sheets.mist : null, rgb = css => css.map(v => v / 255)
        const geometry = this.hexagonGeometry(list, {
            aTile: [2, c => tiles.at[c.depth * 9 + c.place]],
            aMist: [2, c => mist ? mist.at[c.mist] : [0, 0]],
            // (its sides from the lower right on; the shader's edges, like aOpen's, from the top)
            aLighter: [1, c => [(c.lighter << 2 | c.lighter >> 4) & 63]],
            aColor: [3, c => rgb(S.blend.colors[c.depth])]
        })
        return new PIXI.Mesh(geometry, PIXI.Shader.from(this.SEA_VERTEX, this.SEA_FRAGMENT, {
            uTiles: tiles.texture, uTilesSize: [tiles.width, tiles.height, tiles.scale], uLodBias: this.GROUND_LOD_BIAS,
            uMist: mist ? mist.texture : PIXI.Texture.EMPTY, uMistSize: mist ? [mist.width, mist.height, mist.scale] : [1, 1, 1],
            uRadius: S.radius * basis.r, uCellRadius: basis.r, uScale: canvas.scale, uBlend: [S.blend.from, S.blend.reach, S.blend.alpha],
            uFog: fogged ? [...rgb(L.FOG.sea.color.split(',')), L.FOG.sea.alpha] : [0, 0, 0, 0],
            uLightMap: PIXI.Texture.WHITE, uLightGain: PIXI.Texture.EMPTY, uLightRect: [0, 0, 1, 1], uLightOn: 0}))
    },
    SEA_VERTEX: `
        precision highp float;
        attribute vec2 aCorner;
        attribute vec2 aPush;
        attribute vec2 aCenter;
        attribute float aOpen;
        attribute vec2 aTile;
        attribute vec2 aMist;
        attribute float aLighter;
        attribute vec3 aColor;
        uniform mat3 projectionMatrix;
        uniform mat3 translationMatrix;
        uniform float uRadius;
        uniform float uScale;
        varying vec2 vOffset;
        varying vec2 vWorld;
        varying float vOpen;
        varying vec2 vTile;
        varying vec2 vMist;
        varying float vLighter;
        varying vec3 vColor;
        void main() {
            vec2 d = aCorner * uRadius + aPush * (2.0 / uScale);
            gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aCenter + d, 1.0)).xy, 0.0, 1.0);
            vOffset = d;
            vWorld = aCenter + d;
            vOpen = aOpen;
            vTile = aTile;
            vMist = aMist;
            vLighter = aLighter;
            vColor = aColor;
        }`,
    SEA_FRAGMENT: `
        precision highp float;
        varying vec2 vOffset;
        varying vec2 vWorld;
        varying float vOpen;
        varying vec2 vTile;
        varying vec2 vMist;
        varying float vLighter;
        varying vec3 vColor;
        uniform sampler2D uTiles;
        uniform vec3 uTilesSize;
        uniform sampler2D uMist;
        uniform vec3 uMistSize;
        uniform float uLodBias;
        uniform float uRadius;
        uniform float uCellRadius;
        uniform float uScale;
        uniform vec3 uBlend;
        uniform vec4 uFog;
        uniform sampler2D uLightMap;
        uniform sampler2D uLightGain;
        uniform vec4 uLightRect;
        uniform float uLightOn;
        const float H = 0.8660254037844386;
        void main() {
            vec2 d = vOffset, n = vec2(0.0, -1.0);
            // Edge by edge from the top, clockwise: cov: the hexagon's cover across an edge with no sea beyond (as the ground's
            // cover()); keep: what the blend leaves of the tile (atmosphericLighting.seaBlend).
            float cov = 1.0, keep = 1.0, open = vOpen + 0.5, lighter = vLighter + 0.5;
            for (int q = 0; q < 6; ++q) {
                float x = dot(d, n);
                if (mod(floor(open), 2.0) > 0.5) cov = min(cov, clamp(0.5 - (x - uRadius * H) * uScale, 0.0, 1.0));
                if (mod(floor(lighter), 2.0) > 0.5) keep *= smoothstep(uBlend.x, uBlend.y, H - x / uCellRadius);
                open *= 0.5;
                lighter *= 0.5;
                n = vec2(0.5 * n.x - H * n.y, H * n.x + 0.5 * n.y);
            }
            vec4 t = texture2D(uTiles, (vTile + d * uTilesSize.z) / uTilesSize.xy, uLodBias);
            vec3 col = mix(t.rgb / max(t.a, 0.0001), vColor, uBlend.z * (1.0 - keep));
            // In fog: darkened (fogOver), under its mist (seaMist, premultiplied).
            col = mix(col, uFog.rgb, uFog.a);
            vec4 mist = texture2D(uMist, (vMist + d * uMistSize.z) / uMistSize.xy, uLodBias);
            if (uFog.a > 0.0) col = mist.rgb + col * (1.0 - mist.a);
            // The light, as on the stone (GROUND_FRAGMENT).
            if (uLightOn > 0.5) {
                vec2 uv = (vWorld - uLightRect.xy) / uLightRect.zw;
                col *= texture2D(uLightMap, uv).rgb;
                col = min(vec3(1.0), col / max(vec3(1.0) - texture2D(uLightGain, uv).rgb, vec3(0.0001)));
            }
            gl_FragColor = vec4(col * cov, cov);
        }`,
    // The tile edge's width in raster pixels of the raster the Canvas 2D draw takes at the zoom (tileEdge).
    TILE_EDGE_TEXELS: 1.2,
    // Device pixels the Canvas 2D draw's tile edge spans at scale: TILE_EDGE_TEXELS pixels of the raster it draws (a concept
    // cell's texture level by the drawn hex size, atmosphericLighting.cellLevel; else the variant raster's rasterScale),
    // at most a pixel and a half.
    tileEdge(source, scale) {
        const L = atmosphericLighting, T = L.TILE
        let rasterScale = source.rasterScale || T.rasterScale
        if (source.cell && L.cellsReady()) {
            const index = T.cells.textures.findIndex(t => t[0] === source.cell)
            if (index >= 0) rasterScale = T.cells.textures[index][3] * L.cellLevel(index, 2 * basis.r * scale) / basis.r
        }
        return Math.min(1.5, Math.max(0.05, this.TILE_EDGE_TEXELS * scale / rasterScale))
    },
    GROUND_VERTEX: `
        precision highp float;
        attribute vec2 aCorner;
        attribute vec2 aPush;
        attribute vec2 aCenter;
        attribute float aAbove;
        attribute float aLit;
        attribute float aOpen;
        attribute float aTile;
        uniform mat3 projectionMatrix;
        uniform mat3 translationMatrix;
        uniform float uRadius;
        uniform float uScale;
        uniform vec4 uTileA[%count%];
        uniform vec2 uTileB[%count%];
        varying float vTile;
        varying vec4 vTileA;
        varying vec2 vTileB;
        varying vec2 vOffset;
        varying float vAbove;
        varying vec2 vWorld;
        varying float vLit;
        varying float vOpen;
        void main() {
            // The hexagon's corner, pushed out two device pixels on the board's outline (a skirt: the fragment's cover() is the
            // antialiased edge there, TASK-1752); between two drawn cells the hexagons meet exactly.
            vec2 d = aCorner * uRadius + aPush * (2.0 / uScale);
            gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aCenter + d, 1.0)).xy, 0.0, 1.0);
            vOffset = d;
            vAbove = aAbove;
            vWorld = aCenter + d;
            vLit = aLit;
            vOpen = aOpen;
            vTile = aTile;
            vTileA = uTileA[int(aTile + 0.5)];
            vTileB = uTileB[int(aTile + 0.5)];
        }`,
    // TASK-1764: the ground's textures drawn by one mesh (at most 14: with the light's two, the 16 texture units every WebGL
    // device has). More make fewer draw calls (7: 7 for 45 textures; 14: 4) and a longer pick at every pixel.
    GROUND_TEXTURES: 7,
    // The ground's shaders for a mesh of n textures: a cell's parameters (uTileA: the hexagon's centre in its texture and the
    // texture's size, uTileB: its pixels per world unit and its edge) and its texture picked by the cell's index (aTile). The
    // texture is sampled at one place of the fragment shader: a software renderer runs every branch (28 samples a pixel with
    // two places: the ground 1.6 times as slow on SwiftShader).
    groundShader(n, uniforms) {
        let sample = ''
        for (let k = 0; k < n; ++k) sample += (k ? 'else ' : '') + (k < n - 1 ? `if (vTile < ${k}.5) ` : '') + `t = texture2D(uTile${k}, uv, uLodBias);\n`
        const samplers = Array.from({length: n}, (_, k) => `uniform sampler2D uTile${k};\n`).join('')
        return PIXI.Shader.from(this.GROUND_VERTEX.replace(/%count%/g, n),
            'precision highp float;\n' + samplers + this.GROUND_FRAGMENT.replace('%sample%', sample), uniforms)
    },
    GROUND_FRAGMENT: `
        varying float vTile;
        varying vec4 vTileA;
        varying vec2 vTileB;
        varying vec2 vOffset;
        varying float vAbove;
        varying vec2 vWorld;
        varying float vLit;
        varying float vOpen;
        uniform sampler2D uLightMap;
        uniform sampler2D uLightGain;
        uniform vec4 uLightRect;
        uniform float uLightOn;
        uniform float uLodBias;
        uniform float uScale;
        uniform float uRadius;
        uniform float uTileRadius;
        uniform float uShrink;
        uniform float uFar;
        uniform float uFog;
        uniform vec3 uGrout;
        uniform vec3 uShade;
        uniform vec3 uLip;
        uniform vec3 uFarColor;
        uniform float uLipAlpha;
        uniform vec4 uWidths;
        uniform float uLipShift;
        uniform float uCellRadius;
        const float H = 0.8660254037844386;
        // A flat-topped hexagon's edge distance: max over its edge normals of n . d (its apothem where d is on an edge).
        float hexD(vec2 d) {
            vec2 a = abs(d);
            return max(a.y, a.x * H + a.y * 0.5);
        }
        // A device pixel's cover (box filter across the line) by a band w wide (world) about the edge at signed distance f.
        float band(float f, float w) {
            float x = f * uScale, h = 0.5 * w * uScale;
            return clamp(min(x + 0.5, h) - max(x - 0.5, -h), 0.0, 1.0);
        }
        float bit(float flags, float b) {
            return mod(floor(flags / b), 2.0);
        }
        // TASK-1752: the pixel's cover by the cell's hexagon (radius uCellRadius) across its open edges (vOpen bits 1..32:
        // edges 0..5 with no drawn cell across: the board's outline), a box filter a device pixel wide, as Canvas 2D's
        // antialiased hexagon fill covers them (the 2D canvas over this one no longer cuts the cells out: it is transparent there).
        float cover(vec2 d) {
            float R = uCellRadius * H, c = 1.0;
            if (bit(vOpen, 1.0) > 0.5) c = min(c, clamp(0.5 - (-d.y - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 2.0) > 0.5) c = min(c, clamp(0.5 - (d.x * H - d.y * 0.5 - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 4.0) > 0.5) c = min(c, clamp(0.5 - (d.x * H + d.y * 0.5 - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 8.0) > 0.5) c = min(c, clamp(0.5 - (d.y - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 16.0) > 0.5) c = min(c, clamp(0.5 - (-d.x * H + d.y * 0.5 - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 32.0) > 0.5) c = min(c, clamp(0.5 - (-d.x * H - d.y * 0.5 - R) * uScale, 0.0, 1.0));
            return c;
        }
        void main() {
            vec2 d = vOffset;
            float cov = cover(d);
            // The cell's texture at the pixel (a fog variant: not shrunk at a distant zoom).
            vec2 uv = (vTileA.xy + d / (uFog > 0.5 ? 1.0 : uShrink) * vTileB.x) / vTileA.zw;
            vec4 t;
            %sample%
            if (uFog > 0.5) {
                // A fogged cell: its dark grout hexagon (1.02 r: the geometry) under the fog variant (premultiplied over).
                gl_FragColor = vec4(t.rgb + uGrout * (1.0 - t.a), 1.0) * cov;
                return;
            }
            // The grout and its strokes (atmosphericLighting.drawGrout): the edges of the cell's hexagon (radius r).
            float e = hexD(d) - uRadius * H;
            vec3 col = uGrout;
            col = mix(col, uShade, band(e, uWidths.x));
            // The lip: every drawn cell's hexagon edges shifted down by uLipShift; inside this cell those of the cell itself
            // and of the cells above it (vAbove bits 1, 2, 4: above, above-left, above-right) reach.
            vec2 s = d - vec2(0.0, uLipShift);
            float r = uRadius * H, lip = band(hexD(s) - r, uWidths.y);
            if (bit(vAbove, 1.0) > 0.5) lip = max(lip, band(hexD(s + vec2(0.0, 2.0 * r)) - r, uWidths.y));
            if (bit(vAbove, 2.0) > 0.5) lip = max(lip, band(hexD(s + vec2(1.5 * uRadius, r)) - r, uWidths.y));
            if (bit(vAbove, 4.0) > 0.5) lip = max(lip, band(hexD(s + vec2(-1.5 * uRadius, r)) - r, uWidths.y));
            col = mix(col, uLip, uLipAlpha * lip);
            col = mix(col, uFarColor, uFar * band(e, uWidths.z));
            // The inset tile (atmosphericLighting.drawTile), shrunk at a distant zoom; its texture unpremultiplied.
            // Its edge ramps over vTileB.y device pixels (tileEdge): the Canvas 2D draw samples the tile's raster (its clip antialiased over a
            // raster pixel) at each pixel's centre, so its edge is about a raster pixel wide (TILE_EDGE_TEXELS), not a pixel.
            float tileCover = clamp(0.5 - (hexD(d) - uTileRadius * uShrink * H) * uScale / vTileB.y, 0.0, 1.0);
            col = mix(col, t.rgb / max(t.a, 0.0001), tileCover);
            // TASK-1751: the light (atmosphericLighting.bake / draw) on a stone cell (vLit: neutral, in view): the light map
            // multiplied, then its gain colour-dodged (base / (1 - gain)), both read at the pixel's world point.
            if (uLightOn > 0.5 && vLit > 0.5) {
                vec2 uv = (vWorld - uLightRect.xy) / uLightRect.zw;
                col *= texture2D(uLightMap, uv).rgb;
                vec3 gain = texture2D(uLightGain, uv).rgb;
                col = min(vec3(1.0), col / max(vec3(1.0) - gain, vec3(0.0001)));
            }
            gl_FragColor = vec4(col * cov, cov);
        }`,
    // container's meshes for list (cells with a source canvas), one per GROUND_TEXTURES sources: each cell a hexagon (aCorner:
    // the unit corner, aCenter: the cell's centre, aAbove: which of the cells above it are in the grout, aTile: its source's
    // index in the mesh), the cells source by source; fog: the fog's cells.
    buildGround(g, container, list, fog, used) {
        for (const child of container.removeChildren()) child.destroy()
        const groups = new Map(), drawn = new Set()
        for (const c of list) {
            let group = groups.get(c.source)
            if (!group) groups.set(c.source, group = [])
            group.push(c)
            drawn.add(c.i + ',' + c.j)
        }
        const L = atmosphericLighting, T = L.TILE, trim = T.trim, gap = T.groutWidth * basis.r
        const h = Math.sqrt(3) / 2, corners = [[-0.5, -h], [0.5, -h], [1, 0], [0.5, h], [-0.5, h], [-1, 0]]
        // The cells above (i, j) in the board's layout (centres x = i offset.x, y = (2 j + (i & 1)) offset.y): above (i, j - 1),
        // above-left (i - 1, j - 1 + (i & 1)), above-right (i + 1, j - 1 + (i & 1)).
        const above = c => (drawn.has(c.i + ',' + (c.j - 1)) ? 1 : 0) + (drawn.has((c.i - 1) + ',' + (c.j - 1 + (c.i & 1))) ? 2 : 0) +
            (drawn.has((c.i + 1) + ',' + (c.j - 1 + (c.i & 1))) ? 4 : 0)
        const colour = css => this.cssColor(css).rgb
        // Every drawn cell (the grout's and the fog's): a hexagon edge with a drawn cell across it gets no skirt.
        const all = new Set([...g.cells, ...g.fogCells].map(c => c.i + ',' + c.j))
        // Across edge q (corner q to q + 1): above, above-right, below-right, below, below-left, above-left.
        const across = (c, q) => {
            const o = c.i & 1
            return [[c.i, c.j - 1], [c.i + 1, c.j - 1 + o], [c.i + 1, c.j + o], [c.i, c.j + 1], [c.i - 1, c.j + o], [c.i - 1, c.j - 1 + o]][q]
        }
        const normals = [[0, -1], [h, -0.5], [h, 0.5], [0, 1], [-h, 0.5], [-h, -0.5]]
        const radius = fog ? 1.02 : 1
        const every = [...groups]
        for (let at = 0; at < every.length; at += this.GROUND_TEXTURES) {
            const part = every.slice(at, at + this.GROUND_TEXTURES), sources = part.map(([source]) => source)
            const corner = [], push = [], centre = [], flags = [], lit = [], openFlags = [], tiles = [], index = []
            let tile = 0
            let openBits = 0
            const vertex = (c, k, q, nx, ny, a) => {
                corner.push(corners[q][0] * k, corners[q][1] * k)
                push.push(nx, ny)
                centre.push(c.c.x, c.c.y)
                flags.push(a)
                lit.push(c.kind === 'neutral' ? 1 : 0)
                openFlags.push(openBits)
                tiles.push(tile)
                return flags.length - 1
            }
            for (const source of sources) used.add(source)
            for (const [k, c] of part.flatMap(([, cells], k) => cells.map(c => [k, c]))) {
                tile = k
                const a = fog ? 0 : above(c)
                const open = [0, 1, 2, 3, 4, 5].map(q => !all.has(across(c, q).join(',')))
                openBits = open.reduce((bits, o, q) => bits + (o ? 1 << q : 0), 0)
                const v = flags.length
                for (let q = 0; q < 6; ++q) vertex(c, radius, q, 0, 0, a)
                index.push(v, v + 1, v + 2, v, v + 2, v + 3, v, v + 3, v + 4, v, v + 4, v + 5)
                for (let q = 0; q < 6; ++q) {
                    if (!open[q]) continue
                    const [nx, ny] = normals[q], q1 = (q + 1) % 6
                    const o0 = vertex(c, radius, q, nx, ny, a), o1 = vertex(c, radius, q1, nx, ny, a)
                    index.push(v + q, v + q1, o1, v + q, o1, o0)
                    // The wedge at corner q1 between this edge's skirt and the next one's.
                    if (open[q1]) {
                        const [mx, my] = normals[q1], w = vertex(c, radius, q1, mx, my, a)
                        index.push(v + q1, o1, w)
                    }
                }
            }
            const n = flags.length
            const geometry = new PIXI.Geometry()
                .addAttribute('aCorner', new Float32Array(corner), 2)
                .addAttribute('aPush', new Float32Array(push), 2)
                .addAttribute('aCenter', new Float32Array(centre), 2)
                .addAttribute('aAbove', new Float32Array(flags), 1)
                .addAttribute('aLit', new Float32Array(lit), 1)
                .addAttribute('aOpen', new Float32Array(openFlags), 1)
                .addAttribute('aTile', new Float32Array(tiles), 1)
                .addIndex(n > 65535 ? new Uint32Array(index) : new Uint16Array(index))
            const shader = this.groundShader(sources.length, {
                ...Object.fromEntries(sources.map((source, k) => ['uTile' + k, this.groundTexture(source)])),
                uTileA: new Float32Array(sources.flatMap(s => [s.cx ?? s.width / 2, s.cy ?? s.height / 2, s.width, s.height])),
                uTileB: new Float32Array(sources.flatMap(s => [s.rasterScale || T.rasterScale, 1])), uLodBias: this.GROUND_LOD_BIAS,
                uScale: canvas.scale, uRadius: basis.r, uTileRadius: L.tileRadius(), uShrink: 1, uFar: 0, uFog: fog ? 1 : 0,
                uGrout: colour(fog ? L.FOG.grout : T.grout), uShade: colour(trim.shade), uLip: colour(trim.highlight || '#000'),
                uFarColor: colour(trim.far.color), uLipAlpha: trim.highlight ? this.cssColor(trim.highlight).alpha : 0,
                uWidths: [trim.shade ? trim.shadeWidth * gap : 0, trim.highlightWidth * gap, trim.far.width * gap, 0],
                uLipShift: trim.highlightShift * gap, uLightMap: PIXI.Texture.WHITE, uLightGain: PIXI.Texture.EMPTY,
                uLightRect: [0, 0, 1, 1], uLightOn: 0, uCellRadius: radius * basis.r})
            const mesh = new PIXI.Mesh(geometry, shader)
            mesh.__sources = sources
            container.addChild(mesh)
            ++this.groundWork.meshes
        }
    },
    // TASK-1761: THE SLAB ON THE GPU. The board's slab under the cells, which Grid.drawGpuBoard drew on the background canvas
    // every frame (MapDepth.drawAtmosphericShadow, drawUnderlay, renderAtmosphericSides: 'underlay' in the perf meter), is static
    // here, in slabLayer under the ground's meshes, in the Canvas 2D draw's order:
    //  - the shadow: mapDepth.atmosphericShadow's raster (made as drawAtmosphericShadow makes it) as a quad over its world box;
    //  - the underlay: the outline filled with MapDepth.GROUND_FILL (a Graphics polygon of mapDepth.outlineLoop), then
    //    mapDepth.underlayCache (uploaded once, mipmapped as the ground's textures; an ImageBitmap from the underlay worker copied
    //    into a canvas first, so it is premultiplied on upload as a canvas is) over the cache's regions (drawCacheRegion's bands);
    //  - the sides: one mesh of the lower faces (sides 2..4, in mapDepth.faces' order) depth deep, each pixel's colour
    //    renderAtmosphericSides' three-stop vertical gradient (PRISM_FACES, PRISM_FACE_EDGE) at its world y (SIDE_FRAGMENT).
    // Built when the slab's key changes (its outline, faces, shadow raster or underlay cache: a new board, radius or map edge,
    // the underlay worker's raster coming in): slabWork.builds; nothing is uploaded or drawn on the 2D canvases per frame.
    slab: null,
    slabWork: {syncs: 0, builds: 0, uploads: 0, released: 0},
    syncSlab(board) {
        const layer = this.slabLayer, m = typeof mapDepth !== 'undefined' ? mapDepth : null
        if (!layer) return
        if (!m || !otherSettings.atmosphericVisuals) {
            layer.visible = false
            return
        }
        ++this.slabWork.syncs
        m.ensureGeometry(board)
        if (!m.outline) {
            layer.visible = false
            return
        }
        if (!m.atmosphericShadow) m.createAtmosphericShadow()
        // (the getter makes a pending worker job's raster now, as drawUnderlay's read does)
        const key = [m.outline, m.faces, m.depth, m.atmosphericShadow, m.underlayCache, m.cacheBounds]
        const s = this.slab
        if (!s || s.key.length !== key.length || s.key.some((v, i) => v !== key[i])) this.buildSlab(m, key)
        layer.visible = true
    },
    dropSlab() {
        const s = this.slab
        this.slab = null
        if (!s) return
        for (const child of this.slabLayer.removeChildren()) child.destroy()
        for (const texture of s.textures) {
            texture.destroy(true)
            ++this.slabWork.released
        }
    },
    // A quad mesh of the texture's world rectangles ({x, y, w, h, u0, v0, u1, v1}), premultiplied source-over.
    slabQuads(texture, rects) {
        const pos = [], uv = [], index = []
        for (const r of rects) {
            const v = pos.length / 2
            pos.push(r.x, r.y, r.x + r.w, r.y, r.x + r.w, r.y + r.h, r.x, r.y + r.h)
            uv.push(r.u0, r.v0, r.u1, r.v0, r.u1, r.v1, r.u0, r.v1)
            index.push(v, v + 1, v + 2, v, v + 2, v + 3)
        }
        const geometry = new PIXI.Geometry()
            .addAttribute('aPos', new Float32Array(pos), 2)
            .addAttribute('aUV', new Float32Array(uv), 2)
            .addIndex(new Uint16Array(index))
        return new PIXI.Mesh(geometry, PIXI.Shader.from(this.LIGHT_VERTEX, this.LIGHT_FRAGMENT, {uSampler: texture, uAlpha: 1}))
    },
    SIDE_VERTEX: `
        precision highp float;
        attribute vec2 aPos;
        attribute vec2 aRange;
        attribute vec3 aC0;
        attribute vec3 aC1;
        attribute vec3 aC2;
        uniform mat3 projectionMatrix;
        uniform mat3 translationMatrix;
        varying float vY;
        varying vec2 vRange;
        varying vec3 vC0;
        varying vec3 vC1;
        varying vec3 vC2;
        void main() {
            gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aPos, 1.0)).xy, 0.0, 1.0);
            vY = aPos.y;
            vRange = aRange;
            vC0 = aC0;
            vC1 = aC1;
            vC2 = aC2;
        }`,
    // A face's vertical gradient (Canvas 2D's linear gradient from vRange.x to vRange.y, padded: stops 0, uEdge, 1), opaque.
    SIDE_FRAGMENT: `
        precision highp float;
        varying float vY;
        varying vec2 vRange;
        varying vec3 vC0;
        varying vec3 vC1;
        varying vec3 vC2;
        uniform float uEdge;
        void main() {
            float t = clamp((vY - vRange.x) / (vRange.y - vRange.x), 0.0, 1.0);
            vec3 col = t < uEdge ? mix(vC0, vC1, t / uEdge) : mix(vC1, vC2, (t - uEdge) / (1.0 - uEdge));
            gl_FragColor = vec4(col, 1.0);
        }`,
    buildSlab(m, key) {
        this.dropSlab()
        const s = this.slab = {key, textures: []}, layer = this.slabLayer, W = this.slabWork
        ++W.builds
        const upload = (source, mipmap) => {
            const texture = new PIXI.Texture(new PIXI.BaseTexture(source,
                {mipmap: mipmap ? PIXI.MIPMAP_MODES.ON : PIXI.MIPMAP_MODES.OFF, scaleMode: PIXI.SCALE_MODES.LINEAR}))
            s.textures.push(texture)
            ++W.uploads
            return texture
        }
        // The shadow (drawAtmosphericShadow: drawImage of its raster over its box).
        const shadow = m.atmosphericShadow
        if (shadow)
            layer.addChild(this.slabQuads(upload(shadow.canvas, false),
                [{x: shadow.left, y: shadow.top, w: shadow.width, h: shadow.height, u0: 0, v0: 0, u1: 1, v1: 1}]))
        // The underlay (drawUnderlay): the outline's fill, then the cache over its regions.
        let cache = key[4]
        const bounds = m.cacheBounds
        if (cache && bounds) {
            if (m.outlineLoop && m.outlineLoop.length > 2) {
                const fill = new PIXI.Graphics()
                fill.beginFill(parseInt(MapDepth.GROUND_FILL.slice(1), 16), 1)
                fill.drawPolygon(m.outlineLoop.flatMap(p => [p.x, p.y]))
                fill.endFill()
                layer.addChild(fill)
            }
            if (typeof HTMLCanvasElement === 'undefined' || !(cache instanceof HTMLCanvasElement)) {
                const copy = document.createElement('canvas')
                copy.width = cache.width
                copy.height = cache.height
                copy.getContext('2d').drawImage(cache, 0, 0)
                cache = copy
            }
            const rects = []
            for (const r of m.cacheRegions) {
                if (r.right <= r.left || r.bottom <= r.top) continue
                rects.push({x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top,
                    u0: (r.left - bounds.left) / bounds.width, v0: (r.top - bounds.top) / bounds.height,
                    u1: (r.right - bounds.left) / bounds.width, v1: (r.bottom - bounds.top) / bounds.height})
            }
            if (rects.length) layer.addChild(this.slabQuads(upload(cache, true), rects))
        }
        // The sides (renderAtmosphericSides).
        const depth = m.depth, pos = [], range = [], c0 = [], c1 = [], c2 = [], index = []
        const rgb = css => this.cssColor(css).rgb
        for (const face of m.faces) {
            if (face.side < 2 || face.side > 4) continue
            const colors = MapDepth.PRISM_FACES[face.notch ? 'notch' : face.side].map(rgb)
            const y0 = Math.min(face.begin.y, face.end.y), y1 = Math.max(face.begin.y, face.end.y) + depth
            const v = pos.length / 2
            pos.push(face.begin.x, face.begin.y, face.end.x, face.end.y, face.end.x, face.end.y + depth, face.begin.x, face.begin.y + depth)
            for (let k = 0; k < 4; ++k) {
                range.push(y0, y1)
                c0.push(...colors[0])
                c1.push(...colors[1])
                c2.push(...colors[2])
            }
            index.push(v, v + 1, v + 2, v, v + 2, v + 3)
        }
        if (index.length) {
            const n = pos.length / 2
            const geometry = new PIXI.Geometry()
                .addAttribute('aPos', new Float32Array(pos), 2)
                .addAttribute('aRange', new Float32Array(range), 2)
                .addAttribute('aC0', new Float32Array(c0), 3)
                .addAttribute('aC1', new Float32Array(c1), 3)
                .addAttribute('aC2', new Float32Array(c2), 3)
                .addIndex(n > 65535 ? new Uint32Array(index) : new Uint16Array(index))
            layer.addChild(new PIXI.Mesh(geometry, PIXI.Shader.from(this.SIDE_VERTEX, this.SIDE_FRAGMENT, {uEdge: MapDepth.PRISM_FACE_EDGE})))
        }
    },
    // TASK-1751 (GPU renderer trial 3/5): THE LIGHT ON THE GPU GROUND. Canvas 2D lights the ground with the light map
    // (atmosphericLighting.buildSteps: the sun - the key light's ambient gradient times the rim's and the shafts' shade - multiplied,
    // then the gain - the key light's gain plus the shafts' and the rim's lift - colour-dodged), clipped to the stone (the
    // collected cells that are not owned), with each lit lamp's spill (drawSpill) drawn into both. Here:
    //  - the sun: the same layers drawn unclipped over the board bounds into two canvases at the light map's board resolution
    //    (atmosphericLighting.resolution without a zoom cap) and uploaded once per board (bounds, hex radius): sunLight;
    //  - the lamps: one sprite per lit lamp (atmosphericLighting.spillSprite, the Canvas 2D lamp's own composited spill) drawn
    //    with drawSpill's blend over the sun into two render textures (map: source-over, a demon portal's lift added and shade
    //    multiplied; gain: source-over, then the sun's gain again with MAX: 'lighten', exact where one lamp reaches), composited
    //    again only when the set of lit lamps changes (a town starts or ends training a unit, a mine opens: emitsLight), in
    //    the frame that shows the change;
    //  - the clip: the ground shader lights the neutral cells (aLit) and leaves owned, fogged and unknown cells unlit.
    lightWork: {sunUploads: 0, sunBoards: 0, composites: 0, lampSprites: 0, lampTextures: 0, lit: 0, lampKey: '', clips: 0},
    BLEND_MAX: 100,
    // The lit lamps in view (atmosphericLighting.collect's sources: in view, known, not killed, emitsLight) and their key.
    lightLamps(board) {
        const {sources} = atmosphericLighting.collect(board, false, false)
        return {sources, key: sources.map(s => s.x + ',' + s.y + ',' + s.name).join(';')}
    },
    // The sun's two canvases (unclipped light map and gain over bounds at scale: buildSteps' layers without the stone's clip
    // and the lamps).
    sunLight(bounds, scale) {
        const L = atmosphericLighting, w = bounds.right - bounds.left, h = bounds.bottom - bounds.top
        const W = Math.max(1, Math.ceil(w * scale)), H = Math.max(1, Math.ceil(h * scale))
        const make = () => {
            const c = document.createElement('canvas')
            c.width = W
            c.height = H
            const g = c.getContext('2d')
            g.setTransform(scale, 0, 0, scale, -bounds.left * scale, -bounds.top * scale)
            return {c, g}
        }
        const layers = L.boardLayers(bounds), map = make(), gain = make()
        map.g.fillStyle = L.keyGradient(map.g, bounds, 'ambient')
        map.g.fillRect(bounds.left, bounds.top, w, h)
        if (layers.shade) {
            map.g.globalCompositeOperation = 'multiply'
            map.g.drawImage(layers.shade, bounds.left, bounds.top, w, h)
        }
        gain.g.fillStyle = L.keyGradient(gain.g, bounds, 'gain')
        gain.g.fillRect(bounds.left, bounds.top, w, h)
        gain.g.globalCompositeOperation = 'lighter'
        gain.g.drawImage(layers.lift, bounds.left, bounds.top, w, h)
        return {map: map.c, gain: gain.c, W, H}
    },
    LIGHT_VERTEX: `
        precision highp float;
        attribute vec2 aPos;
        attribute vec2 aUV;
        uniform mat3 projectionMatrix;
        uniform mat3 translationMatrix;
        varying vec2 vUV;
        void main() {
            gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aPos, 1.0)).xy, 0.0, 1.0);
            vUV = aUV;
        }`,
    // A premultiplied texture at uAlpha (canvas drawImage at globalAlpha), blended by the mesh's state.
    LIGHT_FRAGMENT: `
        precision highp float;
        varying vec2 vUV;
        uniform sampler2D uSampler;
        uniform float uAlpha;
        void main() {
            gl_FragColor = texture2D(uSampler, vUV) * uAlpha;
        }`,
    // A quad mesh drawing texture over the world rectangle x, y, w, h at alpha with blend mode.
    lightQuad(texture, x, y, w, h, alpha, blend) {
        const geometry = new PIXI.Geometry()
            .addAttribute('aPos', new Float32Array([x, y, x + w, y, x + w, y + h, x, y + h]), 2)
            .addAttribute('aUV', new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2)
            .addIndex(new Uint16Array([0, 1, 2, 0, 2, 3]))
        const mesh = new PIXI.Mesh(geometry, PIXI.Shader.from(this.LIGHT_VERTEX, this.LIGHT_FRAGMENT, {uSampler: texture, uAlpha: alpha}))
        mesh.blendMode = blend
        return mesh
    },
    // A texture of a canvas (premultiplied on upload, linear, no mipmaps).
    lightTexture(source) {
        return new PIXI.Texture(new PIXI.BaseTexture(source, {mipmap: PIXI.MIPMAP_MODES.OFF, scaleMode: PIXI.SCALE_MODES.LINEAR}))
    },
    // The ground's light ({map, gain: render textures, rect: [left, top, w, h]}) for the board's bounds and lit lamps; null
    // without bounds.
    syncLight(g, board) {
        const L = atmosphericLighting
        mapDepth.ensureGeometry(board)
        const bounds = mapDepth.surfaceBounds
        if (!bounds || bounds.right <= bounds.left || bounds.bottom <= bounds.top) return null
        const W = this.lightWork, key = JSON.stringify(bounds) + '|' + basis.r
        let light = g.light
        if (!light || light.key !== key) {
            this.dropLight(g)
            const scale = L.resolution(bounds, Infinity), sun = this.sunLight(bounds, scale)
            const map = this.lightTexture(sun.map), gain = this.lightTexture(sun.gain)
            ++W.sunUploads
            ++W.sunBoards
            const w = bounds.right - bounds.left, h = bounds.bottom - bounds.top
            light = g.light = {key, bounds, scale, sun: {map, gain}, W: sun.W, H: sun.H, rect: [bounds.left, bounds.top, w, h],
                map: PIXI.RenderTexture.create({width: sun.W, height: sun.H}), gain: PIXI.RenderTexture.create({width: sun.W, height: sun.H}),
                lampKey: null, lamps: new Map(), spills: new Map(), mapScene: new PIXI.Container(), gainScene: new PIXI.Container()}
            light.mapScene.addChild(this.lightQuad(map, bounds.left, bounds.top, w, h, 1, PIXI.BLEND_MODES.NONE))
            light.gainScene.addChild(this.lightQuad(gain, bounds.left, bounds.top, w, h, 1, PIXI.BLEND_MODES.NONE))
            light.mapLamps = light.mapScene.addChild(new PIXI.Container())
            light.gainLamps = light.gainScene.addChild(new PIXI.Container())
            // The sun's gain again with MAX over the lamps' (source-over): 'lighten', each channel the larger.
            light.gainMax = light.gainScene.addChild(this.lightQuad(gain, bounds.left, bounds.top, w, h, 1, this.BLEND_MAX))
        }
        const lamps = this.lightLamps(board)
        if (light.lampKey !== lamps.key || light.radius !== basis.r) {
            light.lampKey = lamps.key
            light.radius = basis.r
            this.showLamps(light, lamps.sources)
            this.compositeLight(light)
        }
        W.lampKey = lamps.key
        W.lit = lamps.sources.length
        return light
    },
    // Each lit lamp's sprites made once (kept per cell and kind) and shown, the others hidden, in drawSpill's order and blend.
    showLamps(light, sources) {
        const L = atmosphericLighting
        for (const entry of light.lamps.values()) for (const m of entry.meshes) m.visible = false
        light.mapLamps.removeChildren()
        light.gainLamps.removeChildren()
        const spill = part => name => {
            const id = part + ',' + name
            let s = light.spills.get(id)
            if (!s) {
                const sprite = L.spillSprite(part, name)
                // A copy: Canvas 2D's sprite canvas is rebuilt in place for another hex radius.
                const copy = document.createElement('canvas')
                copy.width = sprite.surface.width
                copy.height = sprite.surface.height
                copy.getContext('2d').drawImage(sprite.surface, 0, 0)
                light.spills.set(id, s = {texture: this.lightTexture(copy), left: sprite.left, top: sprite.top, width: sprite.width, height: sprite.height})
                ++this.lightWork.lampTextures
            }
            return s
        }
        for (const {x, y, pos, name} of sources) {
            const id = x + ',' + y + ',' + name
            let entry = light.lamps.get(id)
            if (!entry) {
                const lamp = L.LAMP[name] || L.LAMP.goldmine, meshes = []
                const quad = (s, blend, target) => {
                    const m = this.lightQuad(s.texture, pos.x + s.left, pos.y + s.top, s.width, s.height, lamp.spill, blend)
                    m.__target = target
                    meshes.push(m)
                }
                if (lamp.like) {
                    quad(spill('map')(name), PIXI.BLEND_MODES.ADD, 'map')
                    quad(spill('gain')(name), PIXI.BLEND_MODES.MULTIPLY, 'map')
                }
                else {
                    quad(spill('map')(name), PIXI.BLEND_MODES.NORMAL, 'map')
                    quad(spill('gain')(name), PIXI.BLEND_MODES.NORMAL, 'gain')
                }
                light.lamps.set(id, entry = {meshes})
                this.lightWork.lampSprites += meshes.length
            }
            for (const m of entry.meshes) {
                m.visible = true
                ;(m.__target === 'map' ? light.mapLamps : light.gainLamps).addChild(m)
            }
        }
    },
    // The map and gain render textures composited (the sun, then the shown lamps' sprites).
    compositeLight(light) {
        const r = this.app.renderer, gl = r.gl, modes = r.state.blendModes
        const max = gl.MAX || (gl.getExtension('EXT_blend_minmax') || {}).MAX_EXT
        if (max) modes[this.BLEND_MAX] = [gl.ONE, gl.ONE, gl.ONE, gl.ONE, max, max]
        light.gainMax.visible = !!max
        const s = light.scale, transform = new PIXI.Matrix(s, 0, 0, s, -light.bounds.left * s, -light.bounds.top * s)
        r.render(light.mapScene, {renderTexture: light.map, clear: true, transform})
        r.render(light.gainScene, {renderTexture: light.gain, clear: true, transform})
        ++this.lightWork.composites
        light.composites = (light.composites || 0) + 1
    },
    dropLight(g) {
        const light = g.light
        g.light = null
        if (!light) return
        for (const scene of [light.mapScene, light.gainScene]) scene.destroy({children: true})
        for (const entry of light.lamps.values()) for (const m of entry.meshes) if (!m.destroyed) m.destroy()
        for (const t of [light.sun.map, light.sun.gain]) t.destroy(true)
        for (const s of light.spills.values()) s.texture.destroy(true)
        light.map.destroy(true)
        light.gain.destroy(true)
        const clip = light.clip
        if (clip) {
            for (const scene of [clip.mapScene, clip.gainScene]) scene.destroy({children: true})
            clip.map.destroy(true)
            clip.gain.destroy(true)
        }
    },
    // TASK-1752 (GPU renderer trial 4/5): THE ENTITIES ON THE GPU. With the ground on the GPU (groundOn) the frame's canvases are,
    // bottom to top: the background canvas (#gpuBackCanvas, Canvas 2D: the sky and hints: backContext; TASK-1761: the slab's
    // shadow, underlay and sides moved onto the GPU canvas, syncSlab),
    // this WebGL canvas (the ground, then the buildings lit, the lamps' bloom, the units, bars, silhouettes, move tweens and attack /
    // heal effects) and the main canvas, transparent over the board (the cell texts, borders, selection and interface over it).
    // The entities are not drawn by new code: Grid's own passes (drawOther 'buildings', atmosphericLighting.bloom, drawOther
    // 'units', moveTween.draw, onlineObservation / remoteEffects, attackFx / healFx) draw into a recording context (recorder:
    // a CanvasRenderingContext2D of a scratch canvas the size of the main one, every property and method forwarded), so the order
    // is Canvas 2D's by construction and a tween or effect's sprites move each frame as its draws do:
    //  - each drawImage of an image or canvas under a plain state (no clip, filter or shadow, image smoothing on; source-over,
    //    multiply, screen or lighter) is a Pixi sprite of that source's texture (uploaded once per source canvas and size;
    //    again when its contentVersion changes, and each frame an effect draws it: effect canvases are drawn into again), its
    //    source rectangle the texture's frame, its transform the context's times the destination rectangle, its alpha
    //    globalAlpha and its blend the composite operation (cached sprites of bars and texts: SpriteCache, which takes the
    //    recorder for the main canvas, are drawImage calls too);
    //  - anything else (paths, fills, strokes, texts, a drawImage under a clip or filter: an effect's arcs, a bar not yet in
    //    SpriteCache) is drawn on the scratch canvas at the camera's transform as Canvas 2D draws it, and each run of such
    //    calls between two sprites becomes one sprite of its device-pixel box (copied out of the scratch canvas: Canvas 2D's own
    //    pixels), in its place in the order.
    // The buildings are lit as Canvas 2D lights them (atmosphericLighting.draw over the terrain and buildings: the light map
    // multiplied, its gain colour-dodged; the map neutral and the gain empty off the stone): their sprites rendered into a
    // render texture the size of the canvas, then drawn through a shader that applies the light at each pixel's world point
    // from the light's map and gain clipped to the stone cells (clipLight: the stone hexagons, antialiased, over a white map and
    // an empty gain, made when the light or the cells change). The bloom (multiply, screen) and the units over that, unlit.
    back: null,
    backUsed: false,
    entityWork: {frames: 0, ops: 0, images: 0, rasters: 0, uploads: 0, reuploads: 0, released: 0, fallbacks: 0, clears: 0,
        sprites: 0, buildingOps: 0, bloomOps: 0, unitOps: 0, clips: 0},
    ENTITY_SEGMENTS: ['buildings', 'bloom', 'units'],
    // The background canvas's context for this frame (cleared, the main context's transform), the canvas made, sized and kept
    // shown by this frame's render (backUsed).
    backContext(main) {
        if (!this.back) {
            const view = document.createElement('canvas')
            view.id = 'gpuBackCanvas'
            Object.assign(view.style, {position: 'absolute', left: '0', top: '0', zIndex: '-2', pointerEvents: 'none', display: 'none'})
            const gpu = this.canvas
            if (gpu && gpu.parentNode) gpu.parentNode.insertBefore(view, gpu)
            else document.body.appendChild(view)
            this.back = view
        }
        const view = this.back, w = main.canvas.width, h = main.canvas.height
        if (view.width !== w || view.height !== h) {
            view.width = w
            view.height = h
        }
        const g = view.getContext('2d')
        if (g.reset) g.reset()
        else {
            g.setTransform(1, 0, 0, 1, 0, 0)
            g.clearRect(0, 0, w, h)
        }
        const t = main.getTransform()
        g.setTransform(t.a, t.b, t.c, t.d, t.e, t.f)
        this.backUsed = true
        return g
    },
    // The recording context (made once) reset for this frame: the scratch canvas cleared and sized as the main one, the main
    // context's transform and line joins; its segments emptied.
    beginEntities(main) {
        const rec = this.recorder || (this.recorder = this.makeRecorder())
        const real = rec.real, w = main.canvas.width, h = main.canvas.height
        if (rec.scratch.width !== w || rec.scratch.height !== h) {
            rec.scratch.width = w
            rec.scratch.height = h
        }
        if (real.reset) real.reset()
        else {
            real.setTransform(1, 0, 0, 1, 0, 0)
            real.clearRect(0, 0, w, h)
        }
        const t = main.getTransform()
        real.setTransform(t.a, t.b, t.c, t.d, t.e, t.f)
        real.lineJoin = main.lineJoin
        real.lineCap = main.lineCap
        rec.segments = {buildings: [], bloom: [], units: []}
        rec.ops = rec.segments.buildings
        rec.clips = [false]
        rec.vector = false
        rec.box = null
        rec.path = null
        rec.volatile = false
        rec.rasterIndex = 0
        rec.open = true
        rec.frameNo = typeof Grid !== 'undefined' ? Grid.frameNo : undefined
        return rec.context
    },
    // The recording context while this frame's entities are recorded (drawAttackFx draws the effects into it), else null.
    entityContext() {
        const rec = this.recorder
        return rec && rec.open && (typeof Grid === 'undefined' || rec.frameNo === Grid.frameNo) ? rec.context : null
    },
    // The next calls go to segment name ('buildings', 'bloom', 'units'); volatile: their source canvases are uploaded again
    // each frame (an effect's canvases are drawn into again).
    entitySegment(name, volatile = false) {
        const rec = this.recorder
        if (!rec || !rec.open) return
        this.flushVector(rec)
        rec.ops = rec.segments[name]
        rec.volatile = volatile
    },
    BLEND_OF: {'source-over': 'NORMAL', multiply: 'MULTIPLY', screen: 'SCREEN', lighter: 'ADD'},
    // The recording context: {context (what drawing code gets), real (the scratch canvas's 2D context), scratch, ...}.
    makeRecorder() {
        const scratch = document.createElement('canvas'), real = scratch.getContext('2d'), self = this
        const rec = {scratch, real, context: null, segments: null, ops: null, clips: [false], vector: false, box: null, path: null,
            volatile: false, rasterIndex: 0, open: false}
        const context = Object.create(null)
        const proto = Object.getPrototypeOf(real)
        for (let p = proto; p && p !== Object.prototype; p = Object.getPrototypeOf(p))
            for (const key of Object.getOwnPropertyNames(p)) {
                if (key === 'constructor' || Object.prototype.hasOwnProperty.call(context, key)) continue
                const desc = Object.getOwnPropertyDescriptor(p, key)
                if (desc.get || desc.set)
                    Object.defineProperty(context, key, {get: desc.get ? () => real[key] : undefined,
                        set: desc.set ? v => { real[key] = v } : undefined, enumerable: true, configurable: true})
                else if (typeof desc.value === 'function')
                    context[key] = (...a) => real[key](...a)
            }
        // SpriteCache draws its sprites on the main canvas only: the recorder stands for it.
        Object.defineProperty(context, 'canvas', {get: () => typeof mainCanvas !== 'undefined' && mainCanvas ? mainCanvas : scratch})
        const W = () => scratch.width, H = () => scratch.height
        // Device-space box of world points under the current transform.
        const boxOf = (points, pad = 0) => {
            const m = real.getTransform()
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
            for (let k = 0; k < points.length; k += 2) {
                const x = points[k], y = points[k + 1], X = m.a * x + m.c * y + m.e, Y = m.b * x + m.d * y + m.f
                if (X < x0) x0 = X
                if (X > x1) x1 = X
                if (Y < y0) y0 = Y
                if (Y > y1) y1 = Y
            }
            return {x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad}
        }
        const union = (a, b) => !a ? b : !b ? a : {x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1)}
        const full = () => ({x0: 0, y0: 0, x1: W(), y1: H()})
        const scaleOf = () => {
            const m = real.getTransform()
            return Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d))
        }
        // What the state adds around a drawing: its shadow; a filter: the whole canvas.
        const effects = box => {
            if (real.filter && real.filter !== 'none') return full()
            if (real.shadowColor && !/^rgba\([^)]*,\s*0\)$/.test(real.shadowColor) && (real.shadowBlur || real.shadowOffsetX || real.shadowOffsetY)) {
                const p = 2 * real.shadowBlur + 2
                box = union(box, {x0: box.x0 + real.shadowOffsetX - p, y0: box.y0 + real.shadowOffsetY - p, x1: box.x1 + real.shadowOffsetX + p,
                    y1: box.y1 + real.shadowOffsetY + p})
            }
            return box
        }
        const drawn = box => {
            if (!box) return
            rec.vector = true
            rec.box = union(rec.box, effects(box))
        }
        const addPath = (points, pad = 0) => { rec.path = union(rec.path, boxOf(points, pad)) }
        context.beginPath = () => { rec.path = null; real.beginPath() }
        context.moveTo = (x, y) => { addPath([x, y]); real.moveTo(x, y) }
        context.lineTo = (x, y) => { addPath([x, y]); real.lineTo(x, y) }
        context.rect = (x, y, w, h) => { addPath([x, y, x + w, y, x, y + h, x + w, y + h]); real.rect(x, y, w, h) }
        context.roundRect = (x, y, w, h, ...r) => { addPath([x, y, x + w, y, x, y + h, x + w, y + h]); real.roundRect(x, y, w, h, ...r) }
        context.arc = (x, y, r, ...a) => { addPath([x - r, y - r, x + r, y - r, x - r, y + r, x + r, y + r]); real.arc(x, y, r, ...a) }
        context.ellipse = (x, y, rx, ry, ...a) => {
            const r = Math.max(Math.abs(rx), Math.abs(ry))
            addPath([x - r, y - r, x + r, y - r, x - r, y + r, x + r, y + r])
            real.ellipse(x, y, rx, ry, ...a)
        }
        context.arcTo = (x1, y1, x2, y2, r) => { addPath([x1, y1, x2, y2]); real.arcTo(x1, y1, x2, y2, r) }
        context.quadraticCurveTo = (cx, cy, x, y) => { addPath([cx, cy, x, y]); real.quadraticCurveTo(cx, cy, x, y) }
        context.bezierCurveTo = (a, b, c, d, x, y) => { addPath([a, b, c, d, x, y]); real.bezierCurveTo(a, b, c, d, x, y) }
        const strokePad = () => {
            const w = real.lineWidth * scaleOf() / 2
            return (real.lineJoin === 'miter' ? w * Math.max(1, real.miterLimit) : w) + 2
        }
        const pathBox = (arg, pad) => arg && typeof arg === 'object' ? full() : rec.path && {x0: rec.path.x0 - pad, y0: rec.path.y0 - pad, x1: rec.path.x1 + pad, y1: rec.path.y1 + pad}
        context.fill = (...a) => { drawn(pathBox(a[0], 2)); real.fill(...a) }
        context.stroke = (...a) => { drawn(pathBox(a[0], strokePad())); real.stroke(...a) }
        context.fillRect = (x, y, w, h) => { drawn(boxOf([x, y, x + w, y, x, y + h, x + w, y + h], 2)); real.fillRect(x, y, w, h) }
        context.strokeRect = (x, y, w, h) => { drawn(boxOf([x, y, x + w, y, x, y + h, x + w, y + h], strokePad())); real.strokeRect(x, y, w, h) }
        const textBox = (text, x, y, maxWidth, pad) => {
            const size = parseFloat((/(\d+(\.\d+)?)px/.exec(real.font) || [0, 10])[1]) || 10
            let w = real.measureText(String(text)).width
            if (maxWidth !== undefined) w = Math.min(w, maxWidth)
            const e = w + size
            return boxOf([x - e, y - 2 * size, x + e, y - 2 * size, x - e, y + 2 * size, x + e, y + 2 * size], pad)
        }
        context.fillText = (text, x, y, maxWidth) => { drawn(textBox(text, x, y, maxWidth, 2)); maxWidth === undefined ? real.fillText(text, x, y) : real.fillText(text, x, y, maxWidth) }
        context.strokeText = (text, x, y, maxWidth) => { drawn(textBox(text, x, y, maxWidth, strokePad())); maxWidth === undefined ? real.strokeText(text, x, y) : real.strokeText(text, x, y, maxWidth) }
        context.putImageData = (data, dx, dy, ...a) => { drawn({x0: dx, y0: dy, x1: dx + data.width, y1: dy + data.height}); real.putImageData(data, dx, dy, ...a) }
        // A clear in an entity pass clears only the calls drawn on the scratch canvas (counted: none known).
        context.clearRect = (x, y, w, h) => { ++self.entityWork.clears; real.clearRect(x, y, w, h) }
        context.save = () => { rec.clips.push(rec.clips[rec.clips.length - 1]); real.save() }
        context.restore = () => { if (rec.clips.length > 1) rec.clips.pop(); real.restore() }
        context.reset = () => { rec.clips = [false]; real.reset() }
        context.clip = (...a) => { rec.clips[rec.clips.length - 1] = true; ++self.entityWork.clips; real.clip(...a) }
        context.drawImage = (image, ...a) => {
            const iw = image && (image.videoWidth || image.naturalWidth || image.width), ih = image && (image.videoHeight || image.naturalHeight || image.height)
            let sx = 0, sy = 0, sw = iw, sh = ih, dx, dy, dw = iw, dh = ih
            if (a.length === 2) [dx, dy] = a
            else if (a.length === 4) [dx, dy, dw, dh] = a
            else [sx, sy, sw, sh, dx, dy, dw, dh] = a
            const blend = self.BLEND_OF[real.globalCompositeOperation]
            const plain = iw > 0 && ih > 0 && blend && !rec.clips[rec.clips.length - 1] && (!real.filter || real.filter === 'none') &&
                real.imageSmoothingEnabled && !(real.shadowColor && !/^rgba\([^)]*,\s*0\)$/.test(real.shadowColor) &&
                (real.shadowBlur || real.shadowOffsetX || real.shadowOffsetY)) && [sx, sy, sw, sh, dx, dy, dw, dh].every(Number.isFinite)
            if (!plain) {
                if (iw > 0 && ih > 0) {
                    ++self.entityWork.fallbacks
                    drawn(boxOf([dx, dy, dx + dw, dy, dx, dy + dh, dx + dw, dy + dh], 2))
                }
                return real.drawImage(image, ...a)
            }
            // The source rectangle cut to the image (as drawImage clips it), the destination with it.
            if (sw < 0) { sx += sw; sw = -sw; dx += dw; dw = -dw }
            if (sh < 0) { sy += sh; sh = -sh; dy += dh; dh = -dh }
            const kx = dw / sw, ky = dh / sh
            if (sx < 0) { dx -= sx * kx; dw += sx * kx; sw += sx; sx = 0 }
            if (sy < 0) { dy -= sy * ky; dh += sy * ky; sh += sy; sy = 0 }
            if (sx + sw > iw) { dw -= (sx + sw - iw) * kx; sw = iw - sx }
            if (sy + sh > ih) { dh -= (sy + sh - ih) * ky; sh = ih - sy }
            if (!(sw > 0 && sh > 0) || !dw || !dh) return
            self.flushVector(rec)
            const m = real.getTransform(), ax = dw / sw, ay = dh / sh
            rec.ops.push({source: image, sx, sy, sw, sh, volatile: rec.volatile, alpha: real.globalAlpha, blend, baked: !!image.__gpuBaked,
                m: [m.a * ax, m.b * ax, m.c * ay, m.d * ay, m.a * dx + m.c * dy + m.e, m.b * dx + m.d * dy + m.f]})
        }
        // TASK-1763: SpriteCache's shapes (bars, outlined texts) drawn from their baked look (bakeShape), not at the camera.
        context.bakeShape = (shape, x, y, owner) => self.bakeShape(rec, shape, x, y, owner)
        rec.context = context
        return rec
    },
    // TASK-1763 (GPU renderer: BAKED LOOKS). A retained cell's bar of plain boxes is drawn by the bar shader (barOp: no texture).
    // Any other SpriteCache shape an entity pass draws into the recorder (a live part's bar, an outlined text, a bar barOp
    // declines) is drawn from one canvas per look (the shape's key, the
    // context's line join / cap / miter limit when it strokes, the bake scale), painted once by the owner (paintSprite) at
    // BAKE_FACTOR times the device scale of the camera's closest zoom (mapBorder.scale.max), and drawn as an image op of the
    // shape's world box: a sprite of a mipmapped texture uploaded once (entityTexture), scaled by the camera as the bodies are.
    // Before (TASK-1752..1762) a bar was a SpriteCache sprite made at the camera's scale and sub-pixel phase (a new canvas, so
    // a new upload, per camera at rest; its record re-made then: retainedStale), or, a sprite not built yet, drawn as vector
    // calls into the scratch canvas and copied out into a raster uploaded with the record (or each frame, a live part's raster
    // slot). A baked look's op is not camera-dependent (op.baked: its record is not made again at rest for it).
    // Falls back to the direct drawing (false) under a state SpriteCache would not draw a sprite in (a composite other than
    // source-over, a filter, a shadow, a line dash, a rotated or mirrored transform) or a look too large to bake.
    BAKE_FACTOR: 2,
    BAKE_MAX_SIDE: 2048,
    BAKE_MAX: 4096,
    bakes: new Map(),
    bakeWork: {bakes: 0, hits: 0, fallbacks: 0, evicted: 0, bars: 0},
    // The bake scale: device pixels per world unit at the closest zoom, times BAKE_FACTOR (t: the context's transform).
    bakeScale(t) {
        const s = typeof canvas !== 'undefined' && canvas && canvas.scale > 0 ? canvas.scale : 0
        const max = typeof mapBorder !== 'undefined' && mapBorder && mapBorder.scale && mapBorder.scale.max > 0 ? mapBorder.scale.max : 1
        // (rounded: t.a / canvas.scale differs in its last bits from frame to frame, and a new scale is a new look)
        const unit = s ? t.a / s : t.a
        return Math.round(this.BAKE_FACTOR * unit * max * 1024) / 1024
    },
    bakeShape(rec, shape, x, y, owner) {
        const real = rec.real, W = this.bakeWork
        const shadow = real.shadowColor && !/^rgba\([^)]*,\s*0\)$/.test(real.shadowColor) && (real.shadowBlur || real.shadowOffsetX || real.shadowOffsetY)
        let lines = ''
        if (shape.stroke) {
            if (real.getLineDash().length !== 0) return ++W.fallbacks, false
            lines = real.lineJoin + '|' + real.lineCap + '|' + real.miterLimit
        }
        const t = real.getTransform()
        if (real.globalCompositeOperation !== 'source-over' || real.filter && real.filter !== 'none' || shadow || t.b !== 0 || t.c !== 0 ||
                !(t.a > 0) || !(t.d > 0) || shape.text && (real.letterSpacing !== undefined && real.letterSpacing !== '0px' ||
                real.wordSpacing !== undefined && real.wordSpacing !== '0px') || !Number.isFinite(x) || !Number.isFinite(y))
            return ++W.fallbacks, false
        // A retained cell's bar of plain boxes: drawn by the bar shader at every camera (barOp), no texture.
        if (rec.own && this.barOp(rec, owner, t)) return ++W.bars, true
        const S = this.bakeScale(t), bake = this.bakedLook(shape, lines, S, real, owner)
        if (!bake) return ++W.fallbacks, false
        rec.context.drawImage(bake.canvas, x - bake.ox / S, y - bake.oy / S, bake.canvas.width / S, bake.canvas.height / S)
        return true
    },
    // The kept look of shape at bake scale S with the line styles of context real (lines: them as a key), painted when there is
    // none yet; null: too large to bake.
    bakedLook(shape, lines, S, real, owner) {
        const W = this.bakeWork
        if (!(S > 0 && Number.isFinite(S))) return null
        const key = shape.key + '#' + lines + '#' + S
        let bake = this.bakes.get(key)
        if (bake) {
            // (most recently drawn last: the oldest are dropped first)
            this.bakes.delete(key)
            this.bakes.set(key, bake)
            ++W.hits
        }
        else {
            bake = this.makeBake(shape, S, real, owner)
            if (!bake) return null
            if (this.bakes.size >= this.BAKE_MAX) {
                this.bakes.delete(this.bakes.keys().next().value)
                ++W.evicted
            }
            this.bakes.set(key, bake)
            ++W.bakes
        }
        return bake
    },
    // The look's canvas: the owner's shape painted at scale S, its anchor at (ox, oy), as SpriteCache.build paints a sprite.
    makeBake(shape, S, real, owner) {
        if (typeof document === 'undefined') return null
        const b = shape.bounds, pad = shape.halfStroke * (real.lineJoin === 'miter' ? Math.max(1, real.miterLimit) : 1)
        const ox = Math.ceil(-S * (b.x0 - pad)) + 2, oy = Math.ceil(-S * (b.y0 - pad)) + 2
        const w = ox + Math.ceil(S * (b.x1 + pad)) + 3, h = oy + Math.ceil(S * (b.y1 + pad)) + 3
        if (!(w > 0 && h > 0 && w <= this.BAKE_MAX_SIDE && h <= this.BAKE_MAX_SIDE)) return null
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        canvas.__gpuBaked = true
        const g = canvas.getContext('2d'), anchor = owner.spriteAnchor()
        g.lineJoin = real.lineJoin
        g.lineCap = real.lineCap
        g.miterLimit = real.miterLimit
        g.setTransform(S, 0, 0, S, ox - S * anchor.x, oy - S * anchor.y)
        owner.paintSprite(g)
        return {canvas, ox, oy}
    },
    // TASK-1763: A RETAINED BAR OF PLAIN BOXES (a HealthBar or Bar whose rects are square-cornered and unlit:
    // Rect.draw's fill of the box, then its stroke, round joins and caps, as the main context's lines are: draw.js) recorded as
    // one op of its boxes (world coordinates, colours) and drawn by BAR_FRAGMENT's barColor at the camera of each frame, its cover
    // as Chromium's software Canvas 2D (Skia) rasterizes Rect.draw's path: the fill's exact area; the stroke, when wider than a
    // device pixel, sampled on 4 sub-scanlines a pixel with each one's exact x cover (Skia's supersampled path scan), else as
    // a hairline whose alpha is its width (Skia draws such thin AA strokes so); the stroke composited over the fill. The bar
    // shows the pixels Canvas 2D draws it with at any scale and sub-pixel phase (but in the round corners), with no texture and
    // no record made again when the camera moves. The '+' of a pending box is four more boxes without a stroke (its dark rim, then
    // its green: HealthBar.markBoxes), after all the bar's boxes. false: not such a bar (rounded corners, other lines, an alpha):
    // baked (bakeShape).
    barOp(rec, owner, t) {
        const real = rec.real, rects = owner && owner.rects
        if (!Array.isArray(rects) || !rects.length || real.globalAlpha !== 1 || real.lineJoin !== 'round' || real.lineCap !== 'round') return false
        const boxes = [], marks = []
        for (const r of rects) {
            const c = r.cornerRadius
            if (r.light || c && (c[0] || c[1] || c[2] || c[3])) return false
            const x0 = r.x, y0 = r.y, x1 = r.x + r.width, y1 = r.y + r.height, sw = r.strokeWidth || 0
            if (![x0, y0, x1, y1, sw].every(Number.isFinite) || !(x1 >= x0 && y1 >= y0)) return false
            const fill = r.color ? this.barColor(r.color) : null, stroke = sw > 0 ? this.barColor(r.strokeColor) : null
            if (r.color && !fill || sw > 0 && !stroke) return false
            boxes.push({x0, y0, x1, y1, h: sw / 2, fill, stroke})
            if (r.pending)
                for (const b of HealthBar.markBoxes(r)) {
                    const color = this.barColor(b.color)
                    if (!color) return false
                    marks.push({x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, h: 0, fill: color, stroke: null})
                }
        }
        boxes.push(...marks)
        this.flushVector(rec)
        rec.ops.push({bar: boxes, volatile: false, m: [t.a, t.b, t.c, t.d, t.e, t.f]})
        return true
    },
    barColors: new Map(),
    // A CSS colour (named ones too: the context parses it) as [r, g, b, a] (0..1), null when not parsed.
    barColor(css) {
        let v = this.barColors.get(css)
        if (v !== undefined) return v
        const g = this.barColorContext || (this.barColorContext = document.createElement('canvas').getContext('2d'))
        g.fillStyle = '#000000'
        g.fillStyle = css
        const s = String(g.fillStyle)
        let m
        if ((m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s))) v = [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255, 1]
        else if ((m = /^rgba?\(([^)]*)\)$/.exec(s))) {
            const p = m[1].split(',').map(Number)
            v = p.length >= 3 && p.every(Number.isFinite) ? [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1] : null
        }
        else v = null
        this.barColors.set(css, v)
        return v
    },
    // TASK-1764 (THE ENTITY BATCH). The entity layers' sprites and bars drawn by one Pixi batch renderer (a BatchRenderer with
    // ENTITY_VERTEX, ENTITY_FRAGMENT and five more numbers a vertex), so a bar between two sprites ends no draw call (each bar was
    // a mesh, a draw call of its own: 54-85 a frame). A vertex: its device position, uv, colour (a sprite's tint and alpha; a
    // bar's fill), texture index (-1: a bar) and aRect (a sprite: the uv box its samples are clamped to, its image's in an atlas
    // page: entityTexture; a bar: its box in device pixels), aStroke (a bar's outline colour).
    ENTITY_VERTEX_SIZE: 11,
    // The textures a draw call picks from: the images are in a page or two, the others are the baked looks and rasters of live
    // parts (more of those: another draw call). Pixi's 32 make its fragment shader pick among 32 at every pixel.
    ENTITY_TEXTURES: 4,
    makeEntityBatch() {
        const renderer = this.app.renderer, size = this.ENTITY_VERTEX_SIZE, textures = this.ENTITY_TEXTURES, F = PIXI.TYPES.FLOAT, B = PIXI.TYPES.UNSIGNED_BYTE
        class EntityBatch extends PIXI.BatchRenderer {
            contextChange() {
                super.contextChange()
                this.maxTextures = Math.min(this.maxTextures, textures)
                this._shader = this.shaderGenerator.generateShader(this.maxTextures)
                this._tempBoundTextures = []
                this.initFlushBuffers()
            }
            packInterleavedGeometry(element, attributes, indexBuffer, aIndex, iIndex) {
                const {uint32View: u32, float32View: f32} = attributes, first = aIndex / size, {uvs, indices, vertexData} = element
                const base = element._texture.baseTexture, bar = element.bar
                const colour = bar ? 0 : PIXI.Color.shared.setValue(element._tintRGB).toPremultiplied(Math.min(element.worldAlpha, 1), base.alphaMode > 0)
                const box = base.__pageBoxes && base.__pageBoxes.get(element._texture)
                for (let k = 0; k < vertexData.length; k += 2) {
                    f32[aIndex] = vertexData[k]
                    f32[aIndex + 1] = vertexData[k + 1]
                    f32[aIndex + 2] = uvs[k]
                    f32[aIndex + 3] = uvs[k + 1]
                    if (bar) {
                        const q = k >> 3, r = q * 4
                        u32[aIndex + 4] = bar.colours[q * 2]
                        f32[aIndex + 5] = -1
                        f32[aIndex + 6] = bar.rects[r]
                        f32[aIndex + 7] = bar.rects[r + 1]
                        f32[aIndex + 8] = bar.rects[r + 2]
                        f32[aIndex + 9] = bar.rects[r + 3]
                        u32[aIndex + 10] = bar.colours[q * 2 + 1]
                    }
                    else {
                        u32[aIndex + 4] = colour
                        f32[aIndex + 5] = base._batchLocation
                        f32[aIndex + 6] = box ? box[0] : 0
                        f32[aIndex + 7] = box ? box[1] : 0
                        f32[aIndex + 8] = box ? box[2] : 1
                        f32[aIndex + 9] = box ? box[3] : 1
                        u32[aIndex + 10] = 0
                    }
                    aIndex += size
                }
                for (let k = 0; k < indices.length; ++k) indexBuffer[iIndex++] = first + indices[k]
            }
        }
        class EntityGeometry extends PIXI.Geometry {
            constructor() {
                super()
                this._buffer = new PIXI.Buffer(null, false, false)
                this._indexBuffer = new PIXI.Buffer(null, false, true)
                this.addAttribute('aVertexPosition', this._buffer, 2, false, F).addAttribute('aTextureCoord', this._buffer, 2, false, F)
                    .addAttribute('aColor', this._buffer, 4, true, B).addAttribute('aTextureId', this._buffer, 1, false, F)
                    .addAttribute('aRect', this._buffer, 4, false, F).addAttribute('aStroke', this._buffer, 4, true, B)
                    .addIndex(this._indexBuffer)
            }
        }
        // imageBatch: the buildings' and the bloom's sprites (most of the entities' pixels, never a bar among them) without the
        // bars' part of the shader, which a software renderer runs at every pixel; entityBatch: the units layer, bars and sprites.
        for (const [name, bars] of [['imageBatch', false], ['entityBatch', true]]) {
            const batch = new EntityBatch(renderer)
            batch.geometryClass = EntityGeometry
            batch.vertexSize = size
            batch.setShaderGenerator({vertex: this.ENTITY_VERTEX, fragment: this.ENTITY_FRAGMENT + (bars ? this.BAR_FRAGMENT : this.IMAGE_MAIN)})
            // TASK-2016: mipmapped images (the coast's pictures, syncCoast; an atlas page has no mipmaps, so no bias) read as sharp far
            // out as Canvas 2D's drawImage draws them, as the ground's tiles are.
            if (!bars) {
                const generator = batch.shaderGenerator, sample = generator.generateSampleSrc
                generator.generateSampleSrc = count => sample.call(generator, count).replaceAll('vTextureCoord)', `vTextureCoord, ${this.GROUND_LOD_BIAS.toFixed(1)})`)
            }
            batch.contextChange()
            renderer.plugins[name] = batch
        }
    },
    // A sprite of layer 'buildings', 'bloom' or another (the units').
    entitySprite(layer) {
        const sprite = new PIXI.Sprite()
        sprite.pluginName = layer === 'buildings' || layer === 'bloom' ? 'imageBatch' : 'entityBatch'
        return sprite
    },
    // A bar op's display object: a quad per box (the box grown by its half line width and 1.5 device pixels), put into the
    // entity batch at the camera of each frame; its transform the op's (the caller's).
    barObject(op) {
        const n = op.bar.length, rects = new Float32Array(n * 4), colours = new Uint32Array(n * 2), indices = new Uint16Array(n * 6)
        const byte = v => Math.round(v * 255), pack = c => c ? (byte(c[0]) | byte(c[1]) << 8 | byte(c[2]) << 16 | byte(c[3]) << 24) >>> 0 : 0
        op.bar.forEach((b, k) => {
            colours.set([pack(b.fill), pack(b.stroke)], k * 2)
            indices.set([0, 1, 2, 0, 2, 3].map(i => k * 4 + i), k * 6)
        })
        const element = {_texture: PIXI.Texture.WHITE, vertexData: new Float32Array(n * 8), uvs: new Float32Array(n * 8), indices,
            blendMode: PIXI.BLEND_MODES.NORMAL, worldAlpha: 1, bar: {rects, colours}}
        const object = new PIXI.Container(), f = Math.fround
        object._render = renderer => {
            const t = object.worldTransform, a = f(t.a), d = f(t.d), tx = f(t.tx), ty = f(t.ty), {vertexData: v, uvs} = element
            op.bar.forEach((b, k) => {
                const X0 = f(f(a * f(b.x0)) + tx), X1 = f(f(a * f(b.x1)) + tx), Y0 = f(f(d * f(b.y0)) + ty), Y1 = f(f(d * f(b.y1)) + ty)
                const x0 = Math.min(X0, X1), x1 = Math.max(X0, X1), y0 = Math.min(Y0, Y1), y1 = Math.max(Y0, Y1)
                const h = b.h * Math.abs(a), g = h + 1.5
                rects[k * 4] = x0; rects[k * 4 + 1] = y0; rects[k * 4 + 2] = x1; rects[k * 4 + 3] = y1
                v[k * 8] = x0 - g; v[k * 8 + 1] = y0 - g; v[k * 8 + 2] = x1 + g; v[k * 8 + 3] = y0 - g
                v[k * 8 + 4] = x1 + g; v[k * 8 + 5] = y1 + g; v[k * 8 + 6] = x0 - g; v[k * 8 + 7] = y1 + g
                // (the uv of a bar's vertex: the half line width in device pixels)
                for (let q = 0; q < 8; q += 2) uvs[k * 8 + q] = h
            })
            const plugin = renderer.plugins.entityBatch
            renderer.batch.setObjectRenderer(plugin)
            plugin.render(element)
        }
        return object
    },
    ENTITY_VERTEX: `
        precision highp float;
        attribute vec2 aVertexPosition;
        attribute vec2 aTextureCoord;
        attribute vec4 aColor;
        attribute float aTextureId;
        attribute vec4 aRect;
        attribute vec4 aStroke;
        uniform mat3 projectionMatrix;
        uniform mat3 translationMatrix;
        uniform vec4 tint;
        varying vec2 vTextureCoord;
        varying vec4 vColor;
        varying float vTextureId;
        varying vec2 vDev;
        varying vec4 vRect;
        varying vec4 vStroke;
        void main() {
            gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
            vTextureCoord = aTextureCoord;
            vTextureId = aTextureId;
            vColor = aColor * tint;
            vDev = aVertexPosition;
            vRect = aRect;
            vStroke = aStroke;
        }`,
    // A sprite: its texture (%forloop%: Pixi's pick by vTextureId, sampled at vTextureCoord, here the clamped uv) times its
    // colour. A bar (vTextureId -1): barOp's boxes.
    ENTITY_FRAGMENT: `
        precision highp float;
        varying vec2 vTextureCoord;
        varying vec4 vColor;
        varying float vTextureId;
        varying vec2 vDev;
        varying vec4 vRect;
        varying vec4 vStroke;
        uniform sampler2D uSamplers[%count%];
        vec4 spriteColor(vec2 vTextureCoord) {
            vec4 color;
            %forloop%
            return color * vColor;
        }`,
    IMAGE_MAIN: `
        void main() {
            gl_FragColor = spriteColor(clamp(vTextureCoord, vRect.xy, vRect.zw));
        }`,
    // The bars' functions and the main of the units layer's batch.
    BAR_FRAGMENT: `
        float span(float a0, float a1, float p) { return clamp(min(a1, p + 0.5) - max(a0, p - 0.5), 0.0, 1.0); }
        float box(vec4 r, vec2 p) { return r.z > r.x && r.w > r.y ? span(r.x, r.z, p.x) * span(r.y, r.w, p.y) : 0.0; }
        // The stroke's cover as Skia's supersampled path scan gives it: 4 sub-scanlines a pixel (at their centres), on each the
        // exact x cover of the stroke's span there (the box grown by h, its corners round, less the box shrunk by h).
        float strokeCover(vec4 r, float h, vec2 p) {
            float c = 0.0;
            for (int k = 0; k < 4; ++k) {
                float y = p.y - 0.5 + (float(k) + 0.5) * 0.25;
                if (y < r.y - h || y > r.w + h) continue;
                float e = h;
                if (y < r.y) e = sqrt(max(0.0, h * h - (r.y - y) * (r.y - y)));
                else if (y > r.w) e = sqrt(max(0.0, h * h - (y - r.w) * (y - r.w)));
                float cov = span(r.x - e, r.z + e, p.x);
                if (y > r.y + h && y < r.w - h && r.z - h > r.x + h) cov -= span(r.x + h, r.z - h, p.x);
                c += max(cov, 0.0) * 0.25;
            }
            return c;
        }
        // A stroke no wider than a device pixel (w), as Skia draws it: a hairline whose alpha is w (8 bits), each side of the box
        // a line one pixel wide (the two rows / columns about it at a tent's weights, its ends' pixels at their exact cover),
        // blended over each other. Round caps push the open path's two end points out by pi/8 (Skia's extend_pts): its start
        // along the top side, its end along the last segment, Rect.drawShape's closing arcTo of radius 0 (a zero-length line
        // at the top left corner, pushed out leftwards): a stub on the top side's row.
        float tent(float d) { return max(0.0, 1.0 - abs(d)); }
        float hairCover(vec4 r, float w, vec2 p) {
            const float E = 0.39269908;
            w = floor(w * 255.0 + 0.5) / 255.0;
            float k = 1.0 - min(1.0, tent(p.y - r.y) * span(r.x - E, r.z, p.x)) * w;
            k *= 1.0 - min(1.0, tent(p.x - r.z) * span(r.y, r.w, p.y)) * w;
            k *= 1.0 - min(1.0, tent(p.y - r.w) * span(r.x, r.z, p.x)) * w;
            k *= 1.0 - min(1.0, tent(p.x - r.x) * span(r.y, r.w, p.y)) * w;
            k *= 1.0 - min(1.0, tent(p.y - r.y) * span(r.x - E, r.x, p.x)) * w;
            return 1.0 - k;
        }
        vec4 barColor() {
            // (the pixel's centre: the interpolated device position is off by up to ~0.01 px at these magnitudes, enough to flip
            // a sub-scanline sample at a knife edge; snapped, it is exact)
            vec2 p = floor(vDev) + 0.5;
            vec4 r = vRect;
            float h = vTextureCoord.x;
            float f = box(r, p);
            float s = 0.0;
            if (h > 0.0 && vStroke.a > 0.0) s = clamp(2.0 * h <= 1.0 ? hairCover(r, 2.0 * h, p) : strokeCover(r, h, p), 0.0, 1.0);
            float fa = f * vColor.a, sa = s * vStroke.a;
            vec3 col = vStroke.rgb * sa + vColor.rgb * fa * (1.0 - sa);
            float al = sa + fa * (1.0 - sa);
            return vec4(col, al);
        }
        void main() {
            if (vTextureId < -0.5) gl_FragColor = barColor();
            else gl_FragColor = spriteColor(clamp(vTextureCoord, vRect.xy, vRect.zw));
        }`,
    // The scratch canvas's calls since the last sprite: one sprite of their device box, copied out (a raster slot).
    flushVector(rec) {
        if (!rec.vector) return
        rec.vector = false
        const b = rec.box
        rec.box = null
        if (!b) return
        const W = rec.scratch.width, H = rec.scratch.height
        const x0 = Math.max(0, Math.floor(b.x0)), y0 = Math.max(0, Math.floor(b.y0))
        const x1 = Math.min(W, Math.ceil(b.x1)), y1 = Math.min(H, Math.ceil(b.y1))
        if (x1 <= x0 || y1 <= y0) return
        const w = x1 - x0, h = y1 - y0
        // TASK-1762: a retained cell's raster is its own (kept while the cell's sprites are: retainedRaster).
        const slot = rec.own ? this.retainedRaster(w, h) : this.rasterSlot(rec.rasterIndex++, w, h)
        slot.g.clearRect(0, 0, w, h)
        slot.g.drawImage(rec.scratch, x0, y0, w, h, 0, 0, w, h)
        slot.dirty = true
        const real = rec.real
        real.save()
        real.setTransform(1, 0, 0, 1, 0, 0)
        real.clearRect(x0, y0, w, h)
        real.restore()
        rec.ops.push({raster: slot, x: x0, y: y0, w, h, volatile: rec.volatile})
    },
    rasterSlots: [],
    // Raster slot k: a canvas at least w x h and its texture (nearest: device pixels drawn 1:1).
    rasterSlot(k, w, h) {
        let slot = this.rasterSlots[k]
        if (!slot || slot.canvas.width < w || slot.canvas.height < h) {
            if (slot) slot.base.destroy()
            const canvas = document.createElement('canvas')
            canvas.width = Math.max(w, slot ? slot.canvas.width : 0, 16)
            canvas.height = Math.max(h, slot ? slot.canvas.height : 0, 16)
            const base = new PIXI.BaseTexture(canvas, {mipmap: PIXI.MIPMAP_MODES.OFF, scaleMode: PIXI.SCALE_MODES.NEAREST})
            slot = this.rasterSlots[k] = {canvas, g: canvas.getContext('2d'), base, texture: new PIXI.Texture(base), dirty: false}
        }
        return slot
    },
    entityBases: new Map(),
    entityFrame: 0,
    ENTITY_TEXTURE_AGE: 600,
    // TASK-1764 (ATLAS PAGES). The entity images (building and unit bodies, the lamps' shades and glows: canvases of 227 and 513
    // pixels) packed into pages of ATLAS_SIZE squared, one base texture a page, each image a rectangle of it uploaded there
    // (texSubImage2D: again when its contentVersion changes, all of them into a page's new GL texture). Samples are clamped to the
    // image's outermost texel centres (the entity batch's aRect), as a texture of its own clamps them, so no gutter is needed.
    // Not in a page: a source that is no canvas, a baked look (mipmapped), an effect's canvas (volatile: drawn again each
    // frame), a source over ATLAS_MAX_SIDE. A dropped image's rectangle is free again; an empty page is destroyed.
    ATLAS_SIZE: 2048,
    ATLAS_MAX_SIDE: 1024,
    atlasPages: [],
    atlasSlot(source, w, h) {
        let page, at = -1, best = Infinity
        for (const p of this.atlasPages) p.free.forEach((r, k) => {
            const spare = Math.min(r.w - w, r.h - h)
            if (r.w >= w && r.h >= h && spare < best) best = spare, page = p, at = k
        })
        if (!page) {
            const S = this.ATLAS_SIZE
            page = {free: [{x: 0, y: 0, w: S, h: S}], slots: new Set(), pending: new Set(), base: null}
            page.base = new PIXI.BaseTexture(this.atlasResource(page), {mipmap: PIXI.MIPMAP_MODES.OFF, scaleMode: PIXI.SCALE_MODES.LINEAR,
                wrapMode: PIXI.WRAP_MODES.CLAMP, alphaMode: PIXI.ALPHA_MODES.UNPACK})
            page.base.__pageBoxes = new WeakMap()
            this.atlasPages.push(page)
            at = 0
        }
        // The rectangle cut out of a free one, the rest of which is split along its shorter side left.
        const r = page.free.splice(at, 1)[0], across = r.w - w < r.h - h
        if (r.w > w) page.free.push({x: r.x + w, y: r.y, w: r.w - w, h: across ? h : r.h})
        if (r.h > h) page.free.push({x: r.x, y: r.y + h, w: across ? r.w : w, h: r.h - h})
        const slot = {page, source, x: r.x, y: r.y, w, h}
        page.slots.add(slot)
        return slot
    },
    atlasUpload(slot) {
        slot.page.pending.add(slot)
        slot.page.base.update()
    },
    atlasFree(slot) {
        const page = slot.page
        page.slots.delete(slot)
        page.pending.delete(slot)
        page.free.push({x: slot.x, y: slot.y, w: slot.w, h: slot.h})
        if (page.slots.size) return
        this.atlasPages.splice(this.atlasPages.indexOf(page), 1)
        page.base.destroy()
    },
    // A page's Pixi resource: its GL texture made empty at the page's size, then the images not in it yet uploaded.
    atlasResource(page) {
        const S = this.ATLAS_SIZE
        class AtlasResource extends PIXI.Resource {
            constructor() { super(S, S) }
            upload(renderer, base, glTexture) {
                const gl = renderer.gl
                gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
                let slots = page.pending
                if (glTexture.width !== S || glTexture.height !== S) {
                    glTexture.width = glTexture.height = S
                    gl.texImage2D(base.target, 0, glTexture.internalFormat, S, S, 0, base.format, glTexture.type, null)
                    slots = page.slots
                }
                for (const s of slots) gl.texSubImage2D(base.target, 0, s.x, s.y, base.format, glTexture.type, s.source)
                page.pending.clear()
                return true
            }
        }
        return new AtlasResource()
    },
    // The texture of an image op: its source's rectangle of an atlas page, or the source's own base texture (uploaded once per
    // source and size, again on a new contentVersion or, volatile, once a frame), and a frame of its source rectangle.
    entityTexture(op) {
        const source = op.source, W = this.entityWork, frame = this.entityFrame
        const w = source.videoWidth || source.naturalWidth || source.width, h = source.videoHeight || source.naturalHeight || source.height
        let e = this.entityBases.get(source)
        if (e && (e.w !== w || e.h !== h)) {
            this.dropEntityBase(source, e)
            e = null
        }
        if (!e) {
            const paged = !op.volatile && !source.__gpuBaked && w <= this.ATLAS_MAX_SIDE && h <= this.ATLAS_MAX_SIDE &&
                typeof HTMLCanvasElement !== 'undefined' && source instanceof HTMLCanvasElement
            const slot = paged ? this.atlasSlot(source, w, h) : null
            // Bilinear, no mipmaps: as Canvas 2D's drawImage samples (imageSmoothingQuality 'low'). TASK-1763: a baked look
            // (bakeShape: painted at the closest zoom's scale, drawn smaller at every other) mipmapped.
            const base = slot ? slot.page.base :
                new PIXI.BaseTexture(source, {mipmap: source.__gpuBaked ? PIXI.MIPMAP_MODES.ON : PIXI.MIPMAP_MODES.OFF, scaleMode: PIXI.SCALE_MODES.LINEAR})
            if (slot) this.atlasUpload(slot)
            this.entityBases.set(source, e = {base, slot, w, h, version: source.contentVersion, frames: new Map(), updated: frame})
            ++W.uploads
        }
        else if (e.version !== source.contentVersion || op.volatile && !op.baked && e.updated !== frame) this.reuploadEntity(source, e)
        e.used = frame
        const key = op.sx + ',' + op.sy + ',' + op.sw + ',' + op.sh
        let texture = e.frames.get(key)
        if (!texture) {
            const s = e.slot, S = this.ATLAS_SIZE
            texture = !s && op.sx === 0 && op.sy === 0 && op.sw === w && op.sh === h ? new PIXI.Texture(e.base) :
                new PIXI.Texture(e.base, new PIXI.Rectangle(op.sx + (s ? s.x : 0), op.sy + (s ? s.y : 0), op.sw, op.sh))
            if (s) e.base.__pageBoxes.set(texture, [(s.x + 0.5) / S, (s.y + 0.5) / S, (s.x + w - 0.5) / S, (s.y + h - 0.5) / S])
            e.frames.set(key, texture)
        }
        return texture
    },
    reuploadEntity(source, e) {
        if (e.slot) this.atlasUpload(e.slot)
        else e.base.update()
        e.version = source.contentVersion
        e.updated = this.entityFrame
        ++this.entityWork.reuploads
    },
    dropEntityBase(source, e) {
        this.entityBases.delete(source)
        // TASK-1762: one retained sprites still draw (their source resized) is destroyed when the last of them is (dropRecord).
        if (e.refs > 0) {
            e.orphan = true
            return
        }
        this.releaseEntity(e)
    },
    // An entity image's textures destroyed, its own base texture or its place in its page released.
    releaseEntity(e) {
        for (const t of e.frames.values()) t.destroy(false)
        if (e.slot) this.atlasFree(e.slot)
        else e.base.destroy()
        ++this.entityWork.released
    },
    // The layers (made once): the buildings' container (rendered into buildingTexture), the lit quad that draws it, the bloom's
    // and the units' containers, over the world container (the ground).
    entityLayers() {
        let L = this.entityLayer
        if (L) return L
        L = this.entityLayer = {buildings: new PIXI.Container(), bloom: new PIXI.Container(), units: new PIXI.Container(),
            texture: PIXI.RenderTexture.create({width: Math.max(1, WIDTH), height: Math.max(1, HEIGHT)}), quad: null}
        const geometry = new PIXI.Geometry()
            .addAttribute('aPos', new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2)
            .addIndex(new Uint16Array([0, 1, 2, 0, 2, 3]))
        L.quad = new PIXI.Mesh(geometry, PIXI.Shader.from(this.BUILDING_VERTEX, this.BUILDING_FRAGMENT, {uBase: L.texture,
            uSize: [WIDTH, HEIGHT], uCam: [1, 1, 0, 0], uLightMap: PIXI.Texture.WHITE, uLightGain: PIXI.Texture.EMPTY, uLightRect: [0, 0, 1, 1], uLightOn: 0}))
        // TASK-1762: each layer's root: the retained cells' world-space containers (the camera their transform: syncRetained)
        // under the frame's recorded sprites (device space: the old path's, and the live parts' over the units).
        const R = this.retainedLayers()
        L.buildingsRoot = new PIXI.Container()
        L.buildingsRoot.addChild(R.buildings, L.buildings)
        L.bloomRoot = new PIXI.Container()
        L.bloomRoot.addChild(R.bloom, L.bloom)
        L.unitsRoot = new PIXI.Container()
        L.unitsRoot.addChild(R.units, L.units, R.texts)
        const at = this.app.stage.children.indexOf(this.world) + 1
        this.app.stage.addChildAt(L.unitsRoot, at)
        this.app.stage.addChildAt(L.bloomRoot, at)
        this.app.stage.addChildAt(L.quad, at)
        return L
    },
    BUILDING_VERTEX: `
        precision highp float;
        attribute vec2 aPos;
        uniform mat3 projectionMatrix;
        uniform mat3 translationMatrix;
        uniform vec2 uSize;
        varying vec2 vPos;
        void main() {
            vPos = aPos * uSize;
            gl_Position = vec4((projectionMatrix * translationMatrix * vec3(vPos, 1.0)).xy, 0.0, 1.0);
        }`,
    // The buildings' render texture at the pixel, lit at its world point (uCam: the camera's scale x, y and offset x, y in device
    // pixels) by the stone-clipped light map (multiplied) and gain (colour-dodged), as atmosphericLighting.draw over them.
    BUILDING_FRAGMENT: `
        precision highp float;
        varying vec2 vPos;
        uniform sampler2D uBase;
        uniform sampler2D uLightMap;
        uniform sampler2D uLightGain;
        uniform vec2 uSize;
        uniform vec4 uCam;
        uniform vec4 uLightRect;
        uniform float uLightOn;
        void main() {
            vec4 b = texture2D(uBase, vPos / uSize);
            if (b.a <= 0.0) discard;
            vec3 col = b.rgb / b.a;
            if (uLightOn > 0.5) {
                vec2 uv = ((vPos - uCam.zw) / uCam.xy - uLightRect.xy) / uLightRect.zw;
                if (uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0) {
                    col *= texture2D(uLightMap, uv).rgb;
                    vec3 gain = texture2D(uLightGain, uv).rgb;
                    col = min(vec3(1.0), col / max(vec3(1.0) - gain, vec3(0.0001)));
                }
            }
            gl_FragColor = vec4(col * b.a, b.a);
        }`,
    // This frame's recorded entities as sprites (render: before the stage), or the layers hidden when the frame recorded none.
    syncEntities(light) {
        const rec = this.recorder
        const recorded = !!(rec && rec.open)
        if (!recorded) {
            // A held frame (drawAll drew nothing: the last picture stays) keeps its sprites; a Canvas 2D frame has none.
            if (this.entityLayer && !this.groundOn()) for (const k of ['quad', 'bloomRoot', 'unitsRoot']) this.entityLayer[k].visible = false
            return
        }
        this.flushVector(rec)
        rec.open = false
        const L = this.entityLayers(), W = this.entityWork
        ++this.entityFrame
        ++W.frames
        for (const slot of this.rasterSlots)
            if (slot.dirty) {
                slot.base.update()
                slot.dirty = false
                ++this.frameWork.rasterUploads
            }
        let ops = 0
        for (const name of this.ENTITY_SEGMENTS) {
            const list = rec.segments[name]
            this.layoutSprites(L[name], list, name)
            W[name === 'buildings' ? 'buildingOps' : name === 'bloom' ? 'bloomOps' : 'unitOps'] = list.length
            ops += list.length
        }
        W.images = 0
        W.rasters = 0
        for (const name of this.ENTITY_SEGMENTS) for (const op of rec.segments[name]) op.raster ? ++W.rasters : ++W.images
        // TASK-1762: plus the retained cells' ops recorded this frame (syncRetained), their sprites laid out then.
        const T = this.retained && this.retained.frame
        if (T) {
            ops += T.ops
            W.images += T.images
            W.rasters += T.rasters
        }
        W.ops = ops
        this.retainedFrameSync()
        L.bloomRoot.visible = true
        L.unitsRoot.visible = true
        // The buildings into their render texture, drawn lit by the quad.
        const r = this.app.renderer, w = r.width, h = r.height
        if (L.texture.width !== w || L.texture.height !== h) L.texture.resize(w, h)
        const has = rec.segments.buildings.length > 0 || this.retainedBuildings()
        L.quad.visible = has
        if (has) {
            r.render(L.buildingsRoot, {renderTexture: L.texture, clear: true})
            const u = L.quad.shader.uniforms, clip = light && light.clipped
            u.uSize = [w, h]
            u.uCam = [canvas.scale, canvas.scale, -canvas.offset.x * canvas.scale, -canvas.offset.y * canvas.scale]
            u.uLightOn = clip ? 1 : 0
            if (clip) {
                u.uLightMap = clip.map
                u.uLightGain = clip.gain
                u.uLightRect = light.rect
            }
        }
        // Old textures (no draw for ENTITY_TEXTURE_AGE frames) dropped.
        if (this.entityFrame % 60 === 0)
            for (const [source, e] of this.entityBases)
                if (this.entityFrame - e.used > this.ENTITY_TEXTURE_AGE && !(e.refs > 0)) this.dropEntityBase(source, e)
    },
    // container's sprites made to draw ops in order (kept from frame to frame, the extra ones hidden).
    layoutSprites(container, ops, layer) {
        const children = container.children, matrix = this.layoutMatrix || (this.layoutMatrix = new PIXI.Matrix())
        const W = this.frameWork
        let k = 0
        for (const op of ops) {
            let sprite = children[k]
            if (!sprite) {
                sprite = container.addChild(this.entitySprite(layer))
                ++this.entityWork.sprites
            }
            ++k
            sprite.visible = true
            // TASK-1760: the sprite's last layout (texture, blend, alpha, matrix and raster frame), for frameWork.relaid.
            const was = sprite.__laid || (sprite.__laid = {texture: null, blend: -1, alpha: -1, m: [0, 0, 0, 0, 0, 0], w: -1, h: -1})
            let texture, blend, alpha, w = -1, h = -1
            if (op.raster) {
                op.raster.texture.frame = new PIXI.Rectangle(0, 0, op.w, op.h)
                texture = op.raster.texture
                blend = PIXI.BLEND_MODES.NORMAL
                alpha = 1
                w = op.w
                h = op.h
                matrix.set(1, 0, 0, 1, op.x, op.y)
            }
            else {
                texture = this.entityTexture(op)
                blend = PIXI.BLEND_MODES[op.blend]
                alpha = op.alpha
                matrix.set(op.m[0], op.m[1], op.m[2], op.m[3], op.m[4], op.m[5])
            }
            sprite.texture = texture
            sprite.blendMode = blend
            sprite.alpha = alpha
            const m = was.m
            if (was.texture !== texture || was.blend !== blend || was.alpha !== alpha || was.w !== w || was.h !== h || m[0] !== matrix.a ||
                    m[1] !== matrix.b || m[2] !== matrix.c || m[3] !== matrix.d || m[4] !== matrix.tx || m[5] !== matrix.ty) {
                ++W.relaid
                was.texture = texture
                was.blend = blend
                was.alpha = alpha
                was.w = w
                was.h = h
                m[0] = matrix.a; m[1] = matrix.b; m[2] = matrix.c; m[3] = matrix.d; m[4] = matrix.tx; m[5] = matrix.ty
            }
            sprite.transform.setFromMatrix(matrix)
            sprite.__op = op
        }
        for (; k < children.length; ++k) children[k].visible = false
    },
    // TASK-1762 (GPU renderer: RETAINED ENTITIES). The buildings, bloom and units pass stay as Pixi sprites from frame to frame:
    // each cell's part of the passes (Grid.drawOtherCell for the buildings and units, its bar's building's drawBars, its town's
    // glow: Grid.drawTownGlowCell) is recorded on its own into the recorder (recordCell) and kept as sprites in world space, in
    // per-cell containers ordered as the passes visit the cells (board order), under world-space layer containers whose
    // transform is the camera's (retainedFrameSync): a camera move changes that transform alone, no op is recorded and no
    // sprite laid out. The bloom (all the lit lamps of the board) is one record, made again when its lamps change (checked when a
    // cell was recorded again); its sprites are shown when their world box meets the view, grouped by blend (TASK-1764:
    // groupByBlend; each lamp's multiply and screen was a draw call of its own: the whole board's 172 drew in 19 ms a frame on
    // SwiftShader).
    // A cell is recorded again when what it draws from changes (Grid.gpuCellValues: unitCellValues and the buildings pass's
    // inputs, compared each frame for the cells of the frame's drawRange, as unitSectorCheck compares them; an inert cell, no unit
    // and a building with no bar, production, lamp or portal, by its building, unit, fog and owner alone), and, while the
    // camera rests, when its record depends on the camera and was made at another one: its rasters (vector drawing copied
    // out of the scratch canvas) and its device-sized images (SpriteCache's bars and texts) are made at the camera's scale and
    // sub-pixel phase, and its units pass draws otherwise at a level of detail (Grid.lod); between, during a move, it shows the
    // old record scaled. The whole board is recorded once (the first frame, a new board or a change of the settings it is
    // drawn with: retainedKey), so a pan never records the cells it brings into view. Each frame the cells outside the
    // drawRange are hidden (as the pass skips them) and the production texts a recorded cell's units pass set are set
    // again (setInfoText: drawCellText draws and clears them every frame). The live parts (move tweens, observation and
    // remote effects, attack and heal effects) are recorded every frame as before, over the retained units.
    // Off (retainEntities false): every frame records the passes as before (TASK-1752).
    retainEntities: true,
    retained: null,
    retainWork: {frames: 0, records: 0, cells: 0, changed: 0, stale: 0, full: 0, bloom: 0, coast: 0, sprites: 0, rasters: 0, released: 0, bars: 0},
    // The retained layers' world-space containers (made once): buildings (the coast, then the cells'; rendered with the frame's into
    // the buildings' texture),
    // bloom, units (the units pass's cells, then the bars', then the town glows') and, over the live parts, texts (placeText).
    retainedLayers() {
        if (this.retainedRoots) return this.retainedRoots
        const R = {buildings: new PIXI.Container(), bloom: new PIXI.Container(), units: new PIXI.Container(), texts: new PIXI.Container(),
            coast: new PIXI.Container(),
            cells: {buildings: new PIXI.Container(), units: new PIXI.Container(), bars: new PIXI.Container(), glow: new PIXI.Container()}}
        R.buildings.addChild(R.coast, R.cells.buildings)
        R.units.addChild(R.cells.units, R.cells.bars, R.cells.glow)
        return this.retainedRoots = R
    },
    // The settings and board the records are drawn with: another key records the whole board again.
    retainedKey(board) {
        const o = typeof otherSettings !== 'undefined' ? otherSettings : {}
        return [board.arr.length, board.arr[0].length, basis.r, typeof assets !== 'undefined' ? assets.size : 0, !!o.alwaysDisplayHPBar,
            !!o.alwaysDisplayMovesBar, !!o.atmosphericVisuals, !!o.usePolishedSprites, typeof gameSettings !== 'undefined' && gameSettings.drawFogLandmarks === true,
            typeof isFogOfWar !== 'undefined' && !!isFogOfWar,
            typeof seaPictures !== 'undefined' && seaPictures.ready()].join('|')
    },
    RETAIN_SEGMENTS: ['buildings', 'units', 'bars', 'glow'],
    // Called by Grid.drawGpuBoard after beginEntities: the cells of range compared (all of them the first time) and recorded
    // again where needed, the bloom's lamps compared; the frame's counts in retained.frame.
    syncRetained(board, main, range) {
        const t0 = performance.now(), rec = this.recorder, t = main.getTransform()
        const RW = this.retainWork, roots = this.retainedLayers()
        let S = this.retained
        const key = this.retainedKey(board)
        if (!S || S.board !== board || S.key !== key) {
            if (S) this.dropRetained()
            S = this.retained = {board, key, cells: new Map(), bloom: null, coast: null, texts: new Map(), info: new Set(), last: null, range: null, scratch: [], frame: null}
        }
        ++RW.frames
        const cam = {a: t.a, b: t.b, c: t.c, d: t.d, e: t.e, f: t.f, lod: !!board.lod}
        const last = S.last
        const resting = !!last && last.a === cam.a && last.b === cam.b && last.c === cam.c && last.d === cam.d && last.e === cam.e && last.f === cam.f
        S.last = cam
        const F = S.frame = {ops: 0, images: 0, rasters: 0, cells: 0, changed: 0, stale: 0, relaid: 0, bloom: false, full: false, resting}
        const arr = board.arr, h = arr[0].length, out = S.scratch, at = S.at || (S.at = new Array(arr.length * h))
        const full = !S.full
        const i0 = full ? 0 : range.i0, i1 = full ? arr.length : range.i1, j0 = full ? 0 : range.j0, j1 = full ? h : range.j1
        // An inert cell (no unit; a building with no bar, production, lamp or portal: Grid.gpuCellInert) draws the same while its
        // building, unit, fog and owner do: those four compared alone (most of the board's cells), the others' values in full.
        // Not while an online observation shows buildings as last seen (observedBuilding).
        const fogOn = !!isFogOfWar, fog = board.fogOfWar
        const fast = !(typeof onlineObservation !== 'undefined' && onlineObservation.board === board)
        for (let i = i0; i < i1; ++i) {
            const col = arr[i]
            for (let j = j0; j < j1; ++j) {
                const index = i * h + j, cell = col[j]
                let c = at[index]
                if (fast && c && c.inert && cell.building === c.fb && cell.unit === c.fu && cell.building.killed === c.fk &&
                        cell.hexagon.playerColor === c.fo && (fogOn && !fog[i][j]) === c.ff) {
                    if (!resting || !this.retainedStale(c, cam)) continue
                    ++F.stale
                    this.recordCell(board, c, cam, rec)
                    continue
                }
                const n = board.gpuCellValues(i, j, out)
                let same = !!c && c.values.length === n
                for (let k = 0; k < n && same; ++k) same = Object.is(c.values[k], out[k])
                if (same) {
                    if (!resting || !this.retainedStale(c, cam)) continue
                    ++F.stale
                }
                else if (c) ++F.changed
                if (!c) {
                    c = {index, i, j, values: null, segs: null, info: null, cam: null, dep: false, lodDep: false, inert: false, fb: null, fu: null, fk: false, fo: null, ff: false}
                    S.cells.set(index, c)
                    at[index] = c
                }
                if (!same) {
                    c.values = out.slice(0, n)
                    c.fb = cell.building
                    c.fu = cell.unit
                    c.fk = cell.building.killed
                    c.fo = cell.hexagon.playerColor
                    c.ff = fogOn && !fog[i][j]
                    c.inert = board.gpuCellInert(i, j)
                }
                this.recordCell(board, c, cam, rec)
            }
        }
        if (full) {
            S.full = true
            F.full = true
            ++RW.full
        }
        // The bloom, compared when a cell was recorded again (a lamp lit or put out, built, destroyed or observed changes its cell's
        // values: Grid.gpuCellValues) or none is kept.
        if (typeof atmosphericLighting !== 'undefined' && otherSettings.atmosphericVisuals) {
            if (!S.bloom || F.changed || F.full) this.syncBloom(board, cam, rec)
        }
        else if (S.bloom) this.dropRecord(S.bloom), S.bloom = null
        this.syncCoast(board, cam, rec)
        // Visible: the cells of range, as the passes draw them (a record made this frame was shown by the range before: recordCell;
        // a new range shows and hides the cells it gained and lost).
        const was = S.range
        if (!was || F.full) {
            for (const seg of this.RETAIN_SEGMENTS)
                for (const box of roots.cells[seg].children) {
                    const c = box.__cell
                    box.visible = c.i >= range.i0 && c.i < range.i1 && c.j >= range.j0 && c.j < range.j1
                }
        }
        else if (range.i0 !== was.i0 || range.i1 !== was.i1 || range.j0 !== was.j0 || range.j1 !== was.j1) {
            const i0 = Math.min(was.i0, range.i0), i1 = Math.max(was.i1, range.i1), j0 = Math.min(was.j0, range.j0), j1 = Math.max(was.j1, range.j1)
            for (let i = i0; i < i1; ++i) {
                const rowWas = i >= was.i0 && i < was.i1, rowNow = i >= range.i0 && i < range.i1
                for (let j = j0; j < j1; ++j) {
                    const now = rowNow && j >= range.j0 && j < range.j1
                    if (now === (rowWas && j >= was.j0 && j < was.j1)) continue
                    const c = S.cells.get(i * h + j)
                    if (c && c.segs) for (const seg in c.segs) c.segs[seg].visible = now
                }
            }
        }
        S.range = {i0: range.i0, i1: range.i1, j0: range.j0, j1: range.j1}
        // The production texts the recorded cells of range set, set again (drawCellText draws and clears them).
        for (const index of S.info) {
            const c = S.cells.get(index)
            if (c && c.info && c.i >= range.i0 && c.i < range.i1 && c.j >= range.j0 && c.j < range.j1) {
                c.info.text = c.infoValue
                board.setInfoText({x: c.i, y: c.j}, c.info)
            }
        }
        // (the selected portal's panel refreshed as its preview's draw would refresh it: drawNextProduction, refreshCulledPortal)
        this.refreshSelectedPortal(board, range)
        RW.records += F.cells
        RW.changed += F.changed
        RW.stale += F.stale
        const ms = performance.now() - t0
        RW.ms = (RW.ms || 0) + ms
        this.frameWork.retainMs = (this.frameWork.retainMs || 0) + ms
    },
    // The bloom's lamps (places, names, buildings and images) compared with its record's, recorded again when they differ.
    syncBloom(board, cam, rec) {
        const L = atmosphericLighting, sources = L.collect(board, false, false).sources, parts = []
        for (const src of sources) {
            const b = L.lampBuilding(board, src)
            parts.push(src.x, src.y, src.name, src.pos && src.pos.x, src.pos && src.pos.y, b, b && cachedImages[board.getEntityBodyImageName(b)], b && b.pos)
        }
        const B = this.retained.bloom
        let same = !!B && B.values.length === parts.length
        for (let k = 0; k < parts.length && same; ++k) same = Object.is(B.values[k], parts[k])
        if (!same) this.recordBloom(board, parts, cam, rec)
    },
    // TASK-2016: THE FLOOD'S COAST (floodCoastArt: the quiet shoreline, the sea's strokes, the wave, the waterfalls) ON THE GPU. A wave
    // and a stroke reach over the cells beside their own, whose buildings they would cover as parts of a cell's record. So the whole
    // board's are one record, recorded again when what the flood shows on a cell changes (Grid.floodStates, by which the Canvas 2D
    // board follows it too: the round, the sea, fog): the coast under every building, lit with them; the waterfalls in
    // fallsLayer, over the slab's sides and under the cells. Its pictures are made once for the closest zoom and mipmapped, so no
    // camera move records it.
    syncCoast(board, cam, rec) {
        const S = this.retained, now = board.floodStates(), was = S.coast
        if (was ? was.states === now || was.states.length === now.length && now.every((number, k) => number === was.states[k]) : !now.some(Boolean)) {
            if (was) was.states = now
            return
        }
        // (the new sprites before the old ones are dropped: a picture both draw stays on the GPU)
        const C = S.coast = {states: now, segs: {}, dep: false, cam}, roots = this.retainedLayers()
        const px = basis.r * this.bakeScale(rec.real.getTransform()) / this.BAKE_FACTOR, segs = {coast: [], falls: []}
        this.flushVector(rec)
        const saved = rec.ops
        rec.own = true
        try {
            rec.ops = segs.coast
            board.drawFloodCoast(rec.context, {i0: 0, i1: board.arr.length, j0: 0, j1: board.arr[0].length}, px)
            rec.ops = segs.falls
            floodCoastArt.drawFalls(rec.context, () => false, px)
        } finally {
            rec.own = false
            rec.ops = saved
        }
        for (const [seg, parent] of [['coast', roots.coast], ['falls', this.fallsLayer]])
            if (segs[seg].length) C.segs[seg] = parent.addChild(this.retainedSprites(segs[seg], cam, 0, 0, C, 'buildings'))
        if (was) this.dropRecord(was)
        ++this.retainWork.coast
    },
    // Whether c's record (all its cells' parts) was made at a camera other than cam where that matters.
    retainedStale(c, cam) {
        const r = c.cam
        if (!r) return true
        if (c.lodDep && r.lod !== cam.lod) return true
        if (!c.dep) return false
        if (r.a !== cam.a || r.d !== cam.d || r.b !== cam.b || r.c !== cam.c) return true
        const de = r.e - cam.e, df = r.f - cam.f
        return Math.abs(de - Math.round(de)) > 1e-7 || Math.abs(df - Math.round(df)) > 1e-7
    },
    refreshSelectedPortal(board, range) {
        const portal = typeof gameEvent !== 'undefined' ? gameEvent.selected : null
        if (!portal || !portal.isDemonPortal || portal.killed || !portal.nextProduction) return
        const {x, y} = portal.coord
        if (!(x >= range.i0 && x < range.i1 && y >= range.j0 && y < range.j1)) return board.refreshCulledPortal(range)
        const cell = board.arr[x] && board.arr[x][y]
        if (!cell || cell.building !== portal) return
        const fogged = isFogOfWar && !board.fogOfWar[x][y]
        if (fogged ? board.fogPortalPreview(cell) : !board.observedBuilding(cell) && !board.lod) entityInterface.refreshPortal(portal)
    },
    // Cell c's parts recorded at camera cam (its sprites made again): each drawn with the camera's scale and sub-pixel phase but
    // moved by whole device pixels to the middle of the scratch canvas (a cell anywhere on the board is drawn there whole),
    // the ops then put back and into world space.
    recordCell(board, c, cam, rec) {
        const F = this.retained.frame, roots = this.retainedLayers()
        this.dropRecord(c)
        const g = rec.context, real = rec.real, W = rec.scratch.width, H = rec.scratch.height
        const x = c.i * basis.offset.x, y = (2 * c.j + (c.i & 1)) * basis.offset.y
        const axis = cam.b === 0 && cam.c === 0
        const dx = axis ? Math.round(W / 2 - (cam.a * x + cam.e)) : 0, dy = axis ? Math.round(H / 2 - (cam.d * y + cam.f)) : 0
        const cell = board.arr[c.i][c.j]
        this.flushVector(rec)
        const saved = rec.ops
        real.save()
        real.setTransform(cam.a, cam.b, cam.c, cam.d, cam.e + dx, cam.f + dy)
        rec.own = true
        const segs = {buildings: [], units: [], bars: [], glow: []}
        const infoCells = board.infoTextCells, h = board.arr[0].length
        infoCells.delete(c.index)
        try {
            rec.ops = segs.buildings
            board.drawOtherCell(g, c.i, c.j, true, false, null)
            this.flushVector(rec)
            rec.ops = segs.units
            const bars = []
            board.drawOtherCell(g, c.i, c.j, false, true, bars)
            this.flushVector(rec)
            rec.ops = segs.bars
            for (const b of bars) b.drawBars(g)
            this.flushVector(rec)
            rec.ops = segs.glow
            if (otherSettings.atmosphericVisuals && typeof atmosphericLighting !== 'undefined') board.drawTownGlowCell(g, c.i, c.j)
            this.flushVector(rec)
        } finally {
            rec.own = false
            real.restore()
            rec.ops = saved
        }
        c.info = infoCells.has(c.index) ? cell.infoText : null
        c.infoValue = c.info ? c.info.text : undefined
        if (c.info) this.retained.info.add(c.index)
        else this.retained.info.delete(c.index)
        c.cam = cam
        c.lodDep = board.isOverlayCell(cell) || board.fogPortalPreview(cell)
        c.dep = false
        c.segs = {}
        const visible = !this.retained.range || c.i >= this.retained.range.i0 && c.i < this.retained.range.i1 &&
            c.j >= this.retained.range.j0 && c.j < this.retained.range.j1
        for (const seg of this.RETAIN_SEGMENTS) {
            const ops = segs[seg]
            if (!ops.length) continue
            const box = this.retainedSprites(ops, cam, dx, dy, c, seg)
            box.__cell = c
            box.visible = visible
            this.insertCellBox(roots.cells[seg], box)
            c.segs[seg] = box
        }
        ++F.cells
    },
    // The bloom recorded (atmosphericLighting.bloom with every lamp of the board: no reach culling) at cam.
    recordBloom(board, values, cam, rec) {
        const S = this.retained, roots = this.retainedLayers()
        if (S.bloom) this.dropRecord(S.bloom)
        const B = S.bloom = {values, segs: {}, dep: false, cam, bloom: true}
        this.flushVector(rec)
        const saved = rec.ops, ops = []
        rec.own = true
        rec.ops = ops
        try {
            atmosphericLighting.bloom(rec.context, board, {reach: 1e9})
            this.flushVector(rec)
        } finally {
            rec.own = false
            rec.ops = saved
        }
        if (ops.length) {
            const box = this.retainedSprites(this.groupByBlend(ops), cam, 0, 0, B, 'bloom')
            roots.bloom.addChild(box)
            B.segs.bloom = box
        }
        S.frame.bloom = true
        ++this.retainWork.bloom
    },
    // TASK-1764: ops (image ops) reordered so those of a blend mode follow each other (a change of blend ends a draw call: the
    // lamps' multiply and screen by turns were two draws a lamp), the picture the same: an op goes into the first group of its
    // blend not before the last group with an op whose visible box (its source's pixels that are not transparent, two
    // texels round them: atmosphericLighting.cropBox; a transparent texel changes nothing in any of these blends) meets its own.
    groupByBlend(ops) {
        const groups = []
        for (const op of ops) {
            if (!op.source) return ops
            const s = op.source, whole = op.sx === 0 && op.sy === 0 && op.sw === s.width && op.sh === s.height
            const c = whole && typeof HTMLCanvasElement !== 'undefined' && s instanceof HTMLCanvasElement && atmosphericLighting.cropBox(s) || {x: 0, y: 0, w: op.sw, h: op.sh}
            const m = op.m, xs = [], ys = []
            for (const [x, y] of [[c.x, c.y], [c.x + c.w, c.y], [c.x, c.y + c.h], [c.x + c.w, c.y + c.h]]) {
                xs.push(m[0] * x + m[2] * y + m[4])
                ys.push(m[1] * x + m[3] * y + m[5])
            }
            const b = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
            let k = groups.length - 1
            while (k > 0 && !groups[k].boxes.some(o => o[0] < b[2] && o[2] > b[0] && o[1] < b[3] && o[3] > b[1])) --k
            k = Math.max(k, 0)
            while (k < groups.length && groups[k].blend !== op.blend) ++k
            if (k === groups.length) groups.push({blend: op.blend, ops: [], boxes: []})
            groups[k].ops.push(op)
            groups[k].boxes.push(b)
        }
        return groups.flatMap(g => g.ops)
    },
    // A container of ops' sprites in world space (ops drawn at camera cam moved by dx, dy device pixels); owner.dep set when
    // one depends on the camera (layer: entitySprite's; a raster, or an image drawn at its own pixels' size on the device).
    retainedSprites(ops, cam, dx, dy, owner, layer) {
        const box = new PIXI.Container(), F = this.retained.frame, RW = this.retainWork
        const ia = 1 / cam.a, id = 1 / cam.d, m = this.layoutMatrix || (this.layoutMatrix = new PIXI.Matrix())
        for (const op of ops) {
            if (op.bar) {
                // TASK-1763: a bar of plain boxes, drawn by its shader at the frame's camera (not camera-dependent)
                const k = op.m, bar = this.barObject(op)
                m.set(k[0] * ia, k[1] * id, k[2] * ia, k[3] * id, (k[4] - dx - cam.e) * ia, (k[5] - dy - cam.f) * id)
                bar.transform.setFromMatrix(m)
                const xs = op.bar.flatMap(b => [b.x0 - b.h, b.x1 + b.h]), ys = op.bar.flatMap(b => [b.y0 - b.h, b.y1 + b.h])
                const X = [Math.min(...xs), Math.max(...xs)].map(v => m.a * v + m.tx), Y = [Math.min(...ys), Math.max(...ys)].map(v => m.d * v + m.ty)
                bar.__box = [Math.min(...X), Math.min(...Y), Math.max(...X), Math.max(...Y)]
                bar.__bar = op.bar
                box.addChild(bar)
                ++F.ops
                ++F.relaid
                ++RW.sprites
                ++RW.bars
                continue
            }
            const sprite = this.entitySprite(layer)
            if (op.raster) {
                op.raster.texture.frame = new PIXI.Rectangle(0, 0, op.w, op.h)
                op.raster.base.update()
                op.raster.dirty = false
                ++this.frameWork.rasterUploads
                sprite.texture = op.raster.texture
                m.set(ia, 0, 0, id, (op.x - dx - cam.e) * ia, (op.y - dy - cam.f) * id)
                owner.dep = true
                ++F.rasters
                ++RW.rasters
                sprite.__raster = op.raster
            }
            else {
                const texture = this.entityTexture(op), e = this.entityBases.get(op.source)
                if (e) e.refs = (e.refs || 0) + 1
                sprite.__base = e
                sprite.texture = texture
                sprite.blendMode = PIXI.BLEND_MODES[op.blend]
                sprite.alpha = op.alpha
                const k = op.m
                m.set(k[0] * ia, k[1] * id, k[2] * ia, k[3] * id, (k[4] - dx - cam.e) * ia, (k[5] - dy - cam.f) * id)
                // (TASK-1763: not a baked look, drawn from its own scale at every camera)
                if (!op.baked && k[1] === 0 && k[2] === 0 && Math.abs(k[0] * op.sw - op.sw) < 1e-6 && Math.abs(k[3] * op.sh - op.sh) < 1e-6) owner.dep = true
                ++F.images
            }
            sprite.transform.setFromMatrix(m)
            // (its world box: the bloom's sprites are culled by it, retainedFrameSync)
            const fw = sprite.texture.frame.width, fh = sprite.texture.frame.height
            const xs = [m.tx, m.tx + m.a * fw, m.tx + m.c * fh, m.tx + m.a * fw + m.c * fh], ys = [m.ty, m.ty + m.b * fw, m.ty + m.d * fh, m.ty + m.b * fw + m.d * fh]
            sprite.__box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
            box.addChild(sprite)
            ++F.ops
            ++F.relaid
            ++RW.sprites
        }
        return box
    },
    // box put among the cell containers of parent in board order (cell index).
    insertCellBox(parent, box) {
        const list = parent.children, index = box.__cell.index
        let lo = 0, hi = list.length
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (list[mid].__cell.index < index) lo = mid + 1
            else hi = mid
        }
        parent.addChildAt(box, lo)
    },
    // A retained raster: a canvas of its own (LINEAR: drawn 1:1 at rest, scaled smoothly while the camera moves before the cell
    // is recorded again), destroyed with its sprite.
    retainedRaster(w, h) {
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const base = new PIXI.BaseTexture(canvas, {mipmap: PIXI.MIPMAP_MODES.OFF, scaleMode: PIXI.SCALE_MODES.LINEAR})
        return {canvas, g: canvas.getContext('2d'), base, texture: new PIXI.Texture(base), dirty: false, own: true}
    },
    // A record's sprites destroyed: its rasters' textures released, its images' sources' references dropped.
    dropRecord(c) {
        if (!c.segs) return
        for (const box of Object.values(c.segs)) {
            for (const sprite of box.children) {
                if (sprite.__raster) {
                    sprite.__raster.texture.destroy(false)
                    sprite.__raster.base.destroy()
                    ++this.retainWork.released
                }
                else if (sprite.__base) {
                    const e = sprite.__base
                    e.refs = Math.max(0, (e.refs || 0) - 1)
                    if (e.orphan && !e.refs) this.releaseEntity(e)
                }
            }
            if (box.parent) box.parent.removeChild(box)
            box.destroy({children: true})
        }
        c.segs = null
    },
    dropRetained() {
        const S = this.retained
        if (!S) return
        for (const c of S.cells.values()) this.dropRecord(c)
        if (S.bloom) this.dropRecord(S.bloom)
        if (S.coast) this.dropRecord(S.coast)
        for (const text of S.texts.values()) this.dropRecord(text)
        this.retained = null
    },
    // TASK-1765: THE CELLS' OUTLINED TEXTS (Grid.drawCellText: a production's turns) WHILE THE CAMERA MOVES. On the main canvas
    // each was a SpriteCache sprite made at the camera's scale and sub-pixel phase: a zoom frame built up to 64 for the scale of
    // the frame before (never drawn again), a pan frame those of new phases. While the camera moves (SpriteCache.moving) a text
    // is a retained sprite in world space instead, over the units and effects: its baked look (bakedLook: painted once per text,
    // uploaded once, whatever the camera). At rest the texts are drawn on the main canvas, exact, as before; their sprites are
    // made then too (hidden), so a gesture's first frame finds them.
    // beginTexts: null when this frame's texts are all the main canvas's (nothing retained, debug's texts, a level of detail:
    // no text), else {shown: the camera moves, main, S: the bake scale, lines}, every text hidden until placed.
    beginTexts(board, main) {
        const S = this.retained
        if (!S || S.board !== board) return null
        for (const text of S.texts.values()) if (text.segs) text.segs.texts.visible = false
        if (!this.retainEntities || !S.frame || board.lod || debug || typeof SpriteCache === 'undefined' || !SpriteCache.enabled)
            return null
        const t = main.getTransform()
        if (t.b !== 0 || t.c !== 0 || !(t.a > 0) || !(t.d > 0)) return null
        return {shown: SpriteCache.moving, main, S: this.bakeScale(t), lines: main.lineJoin + '|' + main.lineCap + '|' + main.miterLimit}
    },
    // Cell index's text: its sprite kept while its look and place are, shown when the camera moves. False: the caller draws the
    // text on the main canvas (at rest; a text without an outline or too large to bake).
    placeText(texts, index, text) {
        const shape = text.strokeWidth && text.text !== '' && text.text !== undefined && text.text !== null ? text.spriteShape() : null
        if (!shape || shape.dead) return false
        const {S, lines, main} = texts, R = this.retained, {x, y} = text.pos, key = shape.key + '#' + lines + '#' + S
        let kept = R.texts.get(index)
        if (!kept || kept.key !== key || kept.x !== x || kept.y !== y) {
            if (kept) this.dropRecord(kept)
            R.texts.set(index, kept = {key, x, y, segs: null})
            const bake = this.bakedLook(shape, lines, S, main, text), cam = R.last
            if (bake) {
                const {width, height} = bake.canvas
                const box = this.retainedSprites([{source: bake.canvas, sx: 0, sy: 0, sw: width, sh: height, volatile: false, alpha: 1, blend: 'NORMAL', baked: true,
                    m: [cam.a / S, 0, 0, cam.d / S, cam.a * (x - bake.ox / S) + cam.e, cam.d * (y - bake.oy / S) + cam.f]}], cam, 0, 0, kept, 'units')
                this.retainedRoots.texts.addChild(box)
                kept.segs = {texts: box}
            }
        }
        if (!kept.segs) return false
        kept.segs.texts.visible = texts.shown
        return texts.shown
    },
    // Whether the retained buildings draw anything this frame.
    retainedBuildings() {
        const roots = this.retainedRoots
        return !!(roots && this.retained && this.retainEntities && (this.retained.coast?.segs.coast || roots.cells.buildings.children.some(b => b.visible)))
    },
    // syncEntities, each recorded frame: the retained layers follow the camera (shown only while retainEntities), the images
    // their sprites draw re-uploaded when their sources were drawn again (contentVersion), the frame's laid sprites counted.
    retainedFrameSync() {
        const roots = this.retainedRoots, S = this.retained
        if (!roots) return
        // (the main context's transform the frame recorded with: the ops were put into world space by it)
        const on = !!(this.retainEntities && S && S.frame), t = S && S.last
        for (const k of ['buildings', 'bloom', 'units', 'texts']) {
            const box = roots[k]
            box.visible = on
            if (!on) continue
            box.transform.setFromMatrix(new PIXI.Matrix(t.a, t.b, t.c, t.d, t.e, t.f))
        }
        this.fallsLayer.visible = on
        if (!on) return
        // The bloom's and the coast's sprites shown when their world box meets the view (the whole board's are recorded: the pass
        // draws only those within reach of the canvas).
        const r = this.app.renderer, x0 = -t.e / t.a, y0 = -t.f / t.d, x1 = (r.width - t.e) / t.a, y1 = (r.height - t.f) / t.d
        for (const all of [S.bloom?.segs?.bloom, S.coast?.segs.coast, S.coast?.segs.falls]) {
            if (!all) continue
            for (const sprite of all.children) {
                const b = sprite.__box
                sprite.visible = b[2] >= x0 && b[0] <= x1 && b[3] >= y0 && b[1] <= y1
            }
        }
        for (const [source, e] of this.entityBases)
            if (e.refs > 0 && e.version !== source.contentVersion) this.reuploadEntity(source, e)
        this.frameWork.relaid += S.frame.relaid
        this.frameWork.retainedCells = (this.frameWork.retainedCells || 0) + S.frame.cells
        S.frame = null
    },
    // TASK-1752: the light's map and gain clipped to the stone cells (the neutral cells drawn: aLit), as the Canvas 2D light map
    // is built clipped to them: the stone hexagons (antialiased across their edges with no stone cell beyond) drawn over a white
    // map and an empty gain at the light's resolution, sampling the light's map and gain. Made again when the light is composited
    // again or the stone cells change.
    clipLight(light, g) {
        const key = light.composites + '|' + g.stoneKey
        if (light.clip && light.clip.key === key) return light.clip
        let clip = light.clip
        if (!clip) {
            clip = light.clip = {map: PIXI.RenderTexture.create({width: light.W, height: light.H}),
                gain: PIXI.RenderTexture.create({width: light.W, height: light.H}), meshKey: null, mapScene: new PIXI.Container(),
                gainScene: new PIXI.Container(), mapMesh: null, gainMesh: null}
            const w = light.rect[2], h = light.rect[3]
            clip.mapScene.addChild(this.lightQuad(PIXI.Texture.WHITE, light.rect[0], light.rect[1], w, h, 1, PIXI.BLEND_MODES.NONE))
        }
        clip.key = key
        if (clip.meshKey !== g.stoneKey) {
            clip.meshKey = g.stoneKey
            for (const m of [clip.mapMesh, clip.gainMesh]) if (m) m.destroy()
            const geometry = this.hexagonGeometry(g.cells.filter(c => c.kind === 'neutral'))
            const make = mode => new PIXI.Mesh(geometry, PIXI.Shader.from(this.STONE_VERTEX, this.STONE_FRAGMENT, {uLightMap: light.map,
                uLightGain: light.gain, uLightRect: light.rect, uScale: light.scale, uRadius: basis.r, uMode: mode}))
            clip.mapMesh = clip.mapScene.addChild(make(0))
            clip.gainMesh = clip.gainScene.addChild(make(1))
        }
        const r = this.app.renderer, s = light.scale
        const transform = new PIXI.Matrix(s, 0, 0, s, -light.bounds.left * s, -light.bounds.top * s)
        r.render(clip.mapScene, {renderTexture: clip.map, clear: true, transform})
        r.render(clip.gainScene, {renderTexture: clip.gain, clear: true, transform})
        ++this.lightWork.clips
        return clip
    },
    // The hexagons of cells ({i, j, c}), with skirts of two pixels on their open edges (none of cells across); extra: more
    // attributes by name: [size, its values for a cell].
    hexagonGeometry(cells, extra = {}) {
        const h = Math.sqrt(3) / 2, corners = [[-0.5, -h], [0.5, -h], [1, 0], [0.5, h], [-0.5, h], [-1, 0]]
        const normals = [[0, -1], [h, -0.5], [h, 0.5], [0, 1], [-h, 0.5], [-h, -0.5]]
        const set = new Set(cells.map(c => c.i + ',' + c.j))
        const across = (c, q) => {
            const o = c.i & 1
            return [[c.i, c.j - 1], [c.i + 1, c.j - 1 + o], [c.i + 1, c.j + o], [c.i, c.j + 1], [c.i - 1, c.j + o], [c.i - 1, c.j - 1 + o]][q]
        }
        const corner = [], push = [], centre = [], open = [], index = []
        const more = Object.entries(extra).map(([name, [size, of]]) => ({name, size, of, now: null, values: []}))
        let bits = 0
        const vertex = (c, q, nx, ny) => {
            corner.push(corners[q][0], corners[q][1])
            push.push(nx, ny)
            centre.push(c.c.x, c.c.y)
            open.push(bits)
            for (const {values, now} of more) values.push(...now)
            return open.length - 1
        }
        for (const c of cells) {
            for (const attribute of more) attribute.now = attribute.of(c)
            const o = [0, 1, 2, 3, 4, 5].map(q => !set.has(across(c, q).join(',')))
            bits = o.reduce((b, x, q) => b + (x ? 1 << q : 0), 0)
            const v = open.length
            for (let q = 0; q < 6; ++q) vertex(c, q, 0, 0)
            index.push(v, v + 1, v + 2, v, v + 2, v + 3, v, v + 3, v + 4, v, v + 4, v + 5)
            for (let q = 0; q < 6; ++q) {
                if (!o[q]) continue
                const q1 = (q + 1) % 6, a = vertex(c, q, ...normals[q]), b = vertex(c, q1, ...normals[q])
                index.push(v + q, v + q1, b, v + q, b, a)
                if (o[q1]) index.push(v + q1, b, vertex(c, q1, ...normals[q1]))
            }
        }
        const geometry = new PIXI.Geometry()
            .addAttribute('aCorner', new Float32Array(corner), 2)
            .addAttribute('aPush', new Float32Array(push), 2)
            .addAttribute('aCenter', new Float32Array(centre), 2)
            .addAttribute('aOpen', new Float32Array(open), 1)
            .addIndex(open.length > 65535 ? new Uint32Array(index) : new Uint16Array(index))
        for (const {name, size, values} of more) geometry.addAttribute(name, new Float32Array(values), size)
        return geometry
    },
    STONE_VERTEX: `
        precision highp float;
        attribute vec2 aCorner;
        attribute vec2 aPush;
        attribute vec2 aCenter;
        attribute float aOpen;
        uniform mat3 projectionMatrix;
        uniform mat3 translationMatrix;
        uniform float uRadius;
        uniform float uScale;
        varying vec2 vOffset;
        varying vec2 vWorld;
        varying float vOpen;
        void main() {
            vec2 d = aCorner * uRadius + aPush * (2.0 / uScale);
            gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aCenter + d, 1.0)).xy, 0.0, 1.0);
            vOffset = d;
            vWorld = aCenter + d;
            vOpen = aOpen;
        }`,
    // uMode 0: the light map (over white), 1: its gain (over nothing), times the hexagon's cover (as the ground's cover()).
    STONE_FRAGMENT: `
        precision highp float;
        varying vec2 vOffset;
        varying vec2 vWorld;
        varying float vOpen;
        uniform sampler2D uLightMap;
        uniform sampler2D uLightGain;
        uniform vec4 uLightRect;
        uniform float uScale;
        uniform float uRadius;
        uniform float uMode;
        const float H = 0.8660254037844386;
        float bit(float flags, float b) {
            return mod(floor(flags / b), 2.0);
        }
        void main() {
            vec2 d = vOffset;
            float R = uRadius * H, c = 1.0;
            if (bit(vOpen, 1.0) > 0.5) c = min(c, clamp(0.5 - (-d.y - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 2.0) > 0.5) c = min(c, clamp(0.5 - (d.x * H - d.y * 0.5 - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 4.0) > 0.5) c = min(c, clamp(0.5 - (d.x * H + d.y * 0.5 - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 8.0) > 0.5) c = min(c, clamp(0.5 - (d.y - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 16.0) > 0.5) c = min(c, clamp(0.5 - (-d.x * H + d.y * 0.5 - R) * uScale, 0.0, 1.0));
            if (bit(vOpen, 32.0) > 0.5) c = min(c, clamp(0.5 - (-d.x * H - d.y * 0.5 - R) * uScale, 0.0, 1.0));
            vec2 uv = (vWorld - uLightRect.xy) / uLightRect.zw;
            vec3 v = uMode < 0.5 ? texture2D(uLightMap, uv).rgb : texture2D(uLightGain, uv).rgb;
            gl_FragColor = vec4(v * c, c);
        }`,
    // The WebGL renderer strings (WEBGL_debug_renderer_info when there) of a context, the GPU canvas's by default.
    rendererInfo(gl = this.app && this.app.renderer && this.app.renderer.gl) {
        if (!gl) return null
        const dbg = gl.getExtension('WEBGL_debug_renderer_info')
        return {
            renderer: gl.getParameter(gl.RENDERER),
            unmasked: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
            version: gl.getParameter(gl.VERSION)
        }
    },
}

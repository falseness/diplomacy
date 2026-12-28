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
                // TASK-1750: multisampled, so the ground's thin grout lines cover pixels in part as the Canvas 2D strokes do.
                antialias: true, autoStart: false, sharedTicker: false, hello: false,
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
        // TASK-1750: the ground under everything else the world holds.
        this.groundLayer = new PIXI.Container()
        this.world.addChild(this.groundLayer)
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
            // TASK-1750: the board's ground, as the frame's Canvas 2D part left it open (drawGpuBoard).
            this.syncGround()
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
    // TASK-1750 (GPU renderer trial 2/5): THE GROUND ON THE GPU. With the setting on and the GPU canvas up (groundOn), the board's
    // cells are drawn here and the frame's Canvas 2D part (render/draw.js drawGpuBoard) draws no ground: no surface cache, lit
    // tiles or levels are built or drawn; it draws the sky, the slab's shadow, underlay and sides, then clears the cells'
    // hexagons (cutGround), so this canvas under it shows there, then the buildings, units and overlays as before.
    // The cells are meshes in the world container (the camera a container transform), one per texture: each cell a hexagon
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
            groutKey: '', fogKey: '', tilesBuilt: null, fogBuilt: null, cut: null, cutKey: ''}
        this.groundLayer.addChild(g.tiles, g.fog)
        return g
    },
    dropGround() {
        const g = this.ground
        this.ground = null
        if (!g) return
        this.dropLight(g)
        for (const layer of [g.tiles, g.fog]) {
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
    // What the Canvas 2D draw puts on each cell (Grid.drawHexagons / drawFogOfWar's choice): {i, j, c (centre), kind:
    // 'neutral' / 'owned' (in the grout, its tile), 'unknown' (a fog tile, no grout) or 'fog' (fogged), source (its canvas)}.
    groundCells(board) {
        const L = atmosphericLighting, T = L.TILE, cells = [], fogCells = []
        const concept = L.cellsReady(), level = concept ? T.cells.levels[T.cells.levels.length - 1] : undefined
        for (let i = 0; i < board.arr.length; ++i)
            for (let j = 0; j < board.arr[i].length; ++j) {
                const cell = board.arr[i][j]
                if (cell.building.isMapEdge) continue
                const observed = board.observedHexagon(cell)
                if (isFogOfWar && !board.fogOfWar[i][j] && !observed) {
                    fogCells.push({i, j, c: cell.hexagon.calcPos(), kind: 'fog', source: L.fogVariant(L.fogIndex(cell.hexagon))})
                    continue
                }
                const hexagon = observed || cell.hexagon, c = hexagon.calcPos()
                if (hexagon.unknown)
                    fogCells.push({i, j, c, kind: 'unknown', source: L.fogVariant(L.fogIndex(hexagon))})
                else if (hexagon.playerColor === 0)
                    cells.push({i, j, c, kind: 'neutral', source: L.tileVariant(L.neutralIndex(hexagon), level)})
                else
                    cells.push({i, j, c, kind: 'owned', source: L.ownedTile(hexagon.tileHash % T.variants, L.tileFill(hexagon))})
            }
        return {cells, fogCells}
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
        const {cells, fogCells} = this.groundCells(board)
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
        g.groutKey = key(cells, false)
        g.fogKey = key(fogCells, false)
        g.tilesKey = key(cells, true) + '|' + key(fogCells, true)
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
        if (g.tilesBuilt !== g.tilesKey) {
            g.tilesBuilt = g.tilesKey
            ++this.groundWork.rebuilds
            const used = new Set()
            this.buildGround(g, g.tiles, g.cells, false, used)
            this.buildGround(g, g.fog, g.fogCells, true, used)
            this.releaseTextures(used)
        }
        const k = this.farAmount(), scale = canvas.scale
        // TASK-1751: the light (the sun texture and the lamps' sprites composited, syncLight).
        const light = this.syncLight(g, board)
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
                u.uEdge = this.tileEdge(mesh.__source, scale)
                u.uShrink = 1 - T.trim.far.shrink * k
                u.uFar = T.trim.far.alpha * k
            }
    },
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
        uniform mat3 projectionMatrix;
        uniform mat3 translationMatrix;
        uniform float uRadius;
        uniform float uScale;
        varying vec2 vOffset;
        varying float vAbove;
        varying vec2 vWorld;
        varying float vLit;
        void main() {
            // The hexagon's corner, pushed out two device pixels on the board's outline (a skirt: the main canvas's cut, its
            // antialiased edge, is the board's edge there); between two drawn cells the hexagons meet exactly.
            vec2 d = aCorner * uRadius + aPush * (2.0 / uScale);
            gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aCenter + d, 1.0)).xy, 0.0, 1.0);
            vOffset = d;
            vAbove = aAbove;
            vWorld = aCenter + d;
            vLit = aLit;
        }`,
    GROUND_FRAGMENT: `
        precision highp float;
        varying vec2 vOffset;
        varying float vAbove;
        varying vec2 vWorld;
        varying float vLit;
        uniform sampler2D uSampler;
        uniform sampler2D uLightMap;
        uniform sampler2D uLightGain;
        uniform vec4 uLightRect;
        uniform float uLightOn;
        uniform vec2 uTexCenter;
        uniform vec2 uTexSize;
        uniform float uTexScale;
        uniform float uLodBias;
        uniform float uScale;
        uniform float uRadius;
        uniform float uTileRadius;
        uniform float uShrink;
        uniform float uEdge;
        uniform float uFar;
        uniform float uFog;
        uniform vec3 uGrout;
        uniform vec3 uShade;
        uniform vec3 uLip;
        uniform vec3 uFarColor;
        uniform float uLipAlpha;
        uniform vec4 uWidths;
        uniform float uLipShift;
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
        void main() {
            vec2 d = vOffset;
            if (uFog > 0.5) {
                // A fogged cell: its dark grout hexagon (1.02 r: the geometry) under the fog variant (premultiplied over).
                vec4 t = texture2D(uSampler, (uTexCenter + d * uTexScale) / uTexSize, uLodBias);
                gl_FragColor = vec4(t.rgb + uGrout * (1.0 - t.a), 1.0);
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
            // Its edge ramps over uEdge device pixels: the Canvas 2D draw samples the tile's raster (its clip antialiased over a
            // raster pixel) at each pixel's centre, so its edge is about a raster pixel wide (TILE_EDGE_TEXELS), not a pixel.
            float tileCover = clamp(0.5 - (hexD(d) - uTileRadius * uShrink * H) * uScale / uEdge, 0.0, 1.0);
            if (tileCover > 0.0) {
                vec4 t = texture2D(uSampler, (uTexCenter + d / uShrink * uTexScale) / uTexSize, uLodBias);
                col = mix(col, t.rgb / max(t.a, 0.0001), tileCover);
            }
            // TASK-1751: the light (atmosphericLighting.bake / draw) on a stone cell (vLit: neutral, in view): the light map
            // multiplied, then its gain colour-dodged (base / (1 - gain)), both read at the pixel's world point.
            if (uLightOn > 0.5 && vLit > 0.5) {
                vec2 uv = (vWorld - uLightRect.xy) / uLightRect.zw;
                col *= texture2D(uLightMap, uv).rgb;
                vec3 gain = texture2D(uLightGain, uv).rgb;
                col = min(vec3(1.0), col / max(vec3(1.0) - gain, vec3(0.0001)));
            }
            gl_FragColor = vec4(col, 1.0);
        }`,
    // container's meshes for list (cells with a source canvas), one per source: each cell a hexagon (aCorner: the unit
    // corner, aCenter: the cell's centre, aAbove: which of the cells above it are in the grout), fog: the fog's cells.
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
        for (const [source, cells] of groups) {
            used.add(source)
            const texture = this.groundTexture(source)
            const corner = [], push = [], centre = [], flags = [], lit = [], index = []
            const vertex = (c, k, q, nx, ny, a) => {
                corner.push(corners[q][0] * k, corners[q][1] * k)
                push.push(nx, ny)
                centre.push(c.c.x, c.c.y)
                flags.push(a)
                lit.push(c.kind === 'neutral' ? 1 : 0)
                return flags.length - 1
            }
            for (const c of cells) {
                const a = fog ? 0 : above(c), v = flags.length
                for (let q = 0; q < 6; ++q) vertex(c, radius, q, 0, 0, a)
                index.push(v, v + 1, v + 2, v, v + 2, v + 3, v, v + 3, v + 4, v, v + 4, v + 5)
                const open = [0, 1, 2, 3, 4, 5].map(q => !all.has(across(c, q).join(',')))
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
                .addIndex(n > 65535 ? new Uint32Array(index) : new Uint16Array(index))
            const scale = source.rasterScale || T.rasterScale
            const shader = PIXI.Shader.from(this.GROUND_VERTEX, this.GROUND_FRAGMENT, {
                uSampler: texture, uTexCenter: [source.cx ?? source.width / 2, source.cy ?? source.height / 2],
                uTexSize: [source.width, source.height], uTexScale: scale, uLodBias: this.GROUND_LOD_BIAS,
                uScale: canvas.scale, uRadius: basis.r, uTileRadius: L.tileRadius(), uShrink: 1, uEdge: 1, uFar: 0, uFog: fog ? 1 : 0,
                uGrout: colour(fog ? L.FOG.grout : T.grout), uShade: colour(trim.shade), uLip: colour(trim.highlight || '#000'),
                uFarColor: colour(trim.far.color), uLipAlpha: trim.highlight ? this.cssColor(trim.highlight).alpha : 0,
                uWidths: [trim.shade ? trim.shadeWidth * gap : 0, trim.highlightWidth * gap, trim.far.width * gap, 0],
                uLipShift: trim.highlightShift * gap, uLightMap: PIXI.Texture.WHITE, uLightGain: PIXI.Texture.EMPTY,
                uLightRect: [0, 0, 1, 1], uLightOn: 0})
            const mesh = new PIXI.Mesh(geometry, shader)
            mesh.__source = source
            container.addChild(mesh)
            ++this.groundWork.meshes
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
    lightWork: {sunUploads: 0, sunBoards: 0, composites: 0, lampSprites: 0, lampTextures: 0, lit: 0, lampKey: ''},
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
    },
    // The cells the GPU draws cleared on the frame's Canvas 2D canvas (ctx: the camera's transform), so this canvas under it
    // shows there: the drawn known cells' hexagons and the fogged cells' grout hexagons (1.02 r), one fill.
    cutGround(ctx, board) {
        const g = this.prepareGround(board), key = g.groutKey + '|' + g.fogKey
        if (!g.cut || g.cutKey !== key) {
            g.cutKey = key
            g.cut = new Path2D()
            for (const c of g.cells) atmosphericLighting.hexagonPath(g.cut, c.c.x, c.c.y, basis.r)
            for (const c of g.fogCells) atmosphericLighting.hexagonPath(g.cut, c.c.x, c.c.y, 1.02 * basis.r)
        }
        ctx.save()
        ctx.globalCompositeOperation = 'destination-out'
        ctx.fillStyle = '#000'
        ctx.fill(g.cut)
        ctx.restore()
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

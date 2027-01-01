// TASK-2006: what the flood shows on each cell, as in artifacts/concepts/flood/codex/capture.js,
// and the coast's drawing (floodCoastArt).
// The pictures are assets/atmosphere/sea (ground by depth), sea-art (strokes, bubbles) and surf (the breaking wave).

// TASK-2007: those pictures, requested once the game's own sprites are there (render/loadassets.js) and never waited for. All of
// them or none: until ready(), and for good when one failed (after retryImage's tries), the sea is drawn as its icon.
const seaPictures = {
    DIR: 'assets/atmosphere/',
    // Requests at a time: a slow host holds up only these, not the other files the page asks it for (a browser has 6 at a time).
    PARALLEL: 4,
    state: 'idle', // 'loading', 'ready' or 'failed'
    images: null, // by name once ready: 'sea/sea-00@1x', 'sea-art/swirl', 'surf/surf-201'
    names() {
        const names = []
        for (let tile = 0; tile < 27; ++tile)
            for (const level of [1, 2, 4]) names.push(`sea/sea-${String(tile).padStart(2, '0')}@${level}x`)
        for (const kind of ['surf', 'edge'])
            for (let place = 0; place < 5; ++place)
                for (const corners of ['00', '01', '10', '11']) names.push(`surf/${kind}-${place}${corners}`)
        for (const [name] of [...FLOOD_STROKES, ...FLOOD_BUBBLES, ['fall']]) names.push('sea-art/' + name)
        return names
    },
    load() {
        if (this.state !== 'idle' || !otherSettings.atmosphericVisuals || typeof Image !== 'function') return
        this.state = 'loading'
        const names = this.names(), images = {}
        let next = 0, left = names.length
        const request = () => {
            if (next === names.length) return
            const name = names[next++], image = new Image()
            image.onload = () => {
                if (this.state !== 'loading') return
                imageLoaded(image)
                images[name] = image
                if (--left) return request()
                this.images = images
                this.state = 'ready'
                // The board is drawn again (the GPU renderer's records: gpuRenderer.retainedKey).
                if (typeof grid !== 'undefined' && grid) grid.surfaceCacheState = undefined
            }
            image.onerror = () => {
                if (this.state === 'loading' && !retryImage(image)) this.state = 'failed'
            }
            image.src = this.DIR + name + '.webp'
        }
        for (let i = 0; i < this.PARALLEL; ++i) request()
    },
    ready() {
        return this.state === 'ready'
    }
}

// The step over side k of a cell in axial coordinates [q, s]; side k runs clockwise from the corner at k * 60 degrees.
const FLOOD_SIDES = [[1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]]
const FLOOD_LAND = 0, FLOOD_SEA = 1, FLOOD_END = 2
// [name, width, height] in hex radii: the pictures of sea-art have 200 pixels a radius, the strokes are drawn at 0.95.
const FLOOD_STROKES = [['swirl', 255, 186], ['wisp', 469, 128], ['sail', 314, 122], ['hook', 458, 141], ['twin', 488, 159], ['fork', 280, 98]]
    .map(([name, width, height]) => [name, width * 0.95 / 200, height * 0.95 / 200])
const FLOOD_BUBBLES = [['bubbles-0', 93, 62], ['bubbles-1', 73, 58], ['bubbles-2', 109, 110]]
    .map(([name, width, height]) => [name, width / 200, height / 200])

// The answer for the whole board: cells[x][y] is null where the flood shows nothing, else
//   a sea cell: {depth, lighter, stroke}: depth 0 beside land, 1 two or three steps from it, 2 further out; lighter: bit k set
//     when over side k is land (depth 0) or a shallower sea cell, towards which the water gets lighter; stroke null or
//     {name, x, y, width, height}: a picture of sea-art, its centre from the cell's centre and its size in hex radii;
//   a land cell that goes under at this round's end: {waves}: for each side k the picture of surf on it, or null where the
//     land goes on. 'surf-...' faces the sea, 'edge-...' the map's end; drawn turned by (k - 3) * 60 degrees.
// shores[x][y]: of a land cell that stays this round, the sides (bits) the sea is over: the quiet shoreline (TASK-2009).
// Lakes and mountains are land. Only the sea, the map's shape and the round count, never what else stands on a cell, so
// fog gives nothing away. Each call compares every cell with the last answer's, so call it once a pass, not once a cell;
// while nothing changed it is the same object.
function floodLook() {
    const arr = grid.arr, rows = arr[0].length, size = arr.length * rows
    const board = [gameRound, currentSuddenDeathRound(), arr.length, rows, gameSettings.mapShape?.radius].join()
    let last = floodLook.last, same = last?.board === board
    if (last?.kinds.length !== size) last = {kinds: new Uint8Array(size), buildings: new Array(size)}
    const {kinds, buildings} = last
    for (let x = 0, i = 0; x < arr.length; ++x) {
        const column = arr[x]
        for (let y = 0; y < rows; ++y, ++i) {
            // (the stored board asks several times a frame: a building is looked at once, its kind never changes)
            const building = column[y].building
            if (building === buildings[i]) continue
            buildings[i] = building
            const kind = building instanceof Sea ? FLOOD_SEA : building.isMapEdge ? FLOOD_END : FLOOD_LAND
            if (kind !== kinds[i]) same = false
            kinds[i] = kind
        }
    }
    if (!same) floodLook.last = {board, kinds, buildings, look: makeFloodLook(kinds, arr.length, rows)}
    return floodLook.last.look
}

function makeFloodLook(kinds, columns, rows) {
    // A cell's index by its axial coordinates (q = x, s = y - floor(x / 2)), -1 past the map.
    const index = (q, s) => {
        const y = s + (q >> 1)
        return q >= 0 && q < columns && y >= 0 && y < rows ? q * rows + y : -1
    }
    const axial = i => {
        const q = Math.floor(i / rows)
        return [q, i % rows - (q >> 1)]
    }
    const beside = (i, k) => { // the cell over side k
        const [q, s] = axial(i)
        return index(q + FLOOD_SIDES[k][0], s + FLOOD_SIDES[k][1])
    }
    const kindAt = (q, s) => kinds[index(q, s)] ?? FLOOD_END
    const cells = Array.from({length: columns}, () => Array(rows).fill(null))
    const shores = Array.from({length: columns}, () => Array(rows).fill(0))
    const show = (i, what) => cells[Math.floor(i / rows)][i % rows] = what

    // Steps from the nearest land, ring by ring.
    const steps = new Uint16Array(kinds.length)
    let front = []
    kinds.forEach((kind, i) => { if (kind === FLOOD_LAND) front.push(i) })
    for (let step = 1; front.length; ++step) {
        const next = []
        for (const i of front)
            for (let k = 0; k < 6; ++k) {
                const j = beside(i, k)
                if (kinds[j] === FLOOD_SEA && !steps[j]) {
                    steps[j] = step
                    next.push(j)
                }
            }
        front = next
    }
    const depthOf = i => steps[i] === 1 ? 0 : steps[i] && steps[i] <= 3 ? 1 : 2 // (no step: no land is left)
    kinds.forEach((kind, i) => {
        if (kind !== FLOOD_SEA) return
        const depth = depthOf(i)
        let lighter = 0
        for (let k = 0; k < 6; ++k) {
            const j = beside(i, k)
            if (kinds[j] === FLOOD_LAND || kinds[j] === FLOOD_SEA && depthOf(j) < depth) lighter |= 1 << k
        }
        show(i, {depth, lighter, stroke: depth === 0 ? null : floodStroke(...axial(i), kindAt)})
    })

    const going = []
    kinds.forEach((kind, i) => {
        if (kind !== FLOOD_LAND) return
        if (suddenDeathFloodRound(Math.floor(i / rows), i % rows) === gameRound + 1) going.push(i)
        else
            for (let k = 0; k < 6; ++k)
                if (kinds[beside(i, k)] === FLOOD_SEA) shores[Math.floor(i / rows)][i % rows] |= 1 << k
    })
    if (going.length) {
        const places = floodCoast(kinds, beside)
        for (const i of going) {
            const waves = FLOOD_SIDES.map((_, k) => places.has(i * 6 + k) ?
                (kinds[beside(i, k)] === FLOOD_SEA ? 'surf-' : 'edge-') + places.get(i * 6 + k) : null)
            if (waves.some(Boolean)) show(i, {waves})
        }
    }
    return {cells, shores}
}

// The coast: every side of land that faces the sea or the map's end, followed clockwise and numbered, so that the surf's
// ribbon goes on from side to side. Map from cell * 6 + side to '<place><c0><c1>', the end of a picture's name: place 0 1 2 3
// 0 1 ... along the chain, c0 / c1 = 1 when the side before / after is the same cell's. A chain always has an even number of
// sides; the last of 4n + 2 has place 4, which lies between two 0.
function floodCoast(kinds, beside) {
    const open = (i, k) => kinds[i] === FLOOD_LAND && kinds[beside(i, k)] !== FLOOD_LAND
    const places = new Map()
    const follow = (i, k) => {
        let n = 0, last
        while (!places.has(i * 6 + k)) {
            const after = (k + 1) % 6, corner = open(i, after)
            last = i * 6 + k
            places.set(last, `${n++ % 4}${+open(i, (k + 5) % 6)}${+corner}`)
            if (corner) k = after
            else {
                i = beside(i, after)
                k = (k + 5) % 6
            }
        }
        if (n % 4 === 2) places.set(last, '4' + places.get(last).slice(1))
    }
    // A chain begins at a cell's first side where it can, so that place 4 ends between two cells.
    for (const anywhere of [false, true])
        for (let i = 0; i < kinds.length; ++i)
            for (let k = 0; k < 6; ++k)
                if (open(i, k) && !places.has(i * 6 + k) && (anywhere || !open(i, (k + 5) % 6) && open(i, (k + 1) % 6)))
                    follow(i, k)
    return places
}

// The stroke or bubbles of the sea cell [q, s], or null: chosen by its place alone, so that it stays where it is while the sea
// grows, and left out where the picture would reach land or the map's end.
function floodStroke(q, s, kindAt) {
    let hash = Math.imul(q + 50, 0x9e3779b1) ^ Math.imul(s + 90, 0x85ebca6b)
    hash = Math.imul(hash ^ hash >>> 15, 0xc2b2ae35)
    hash = (hash ^ hash >>> 13) >>> 0
    const pick = (hash >>> 8) % 97
    let picture, x, y
    if (pick % 3 === 0) {
        picture = FLOOD_BUBBLES[(hash >>> 3) % 3]
        x = ((hash >>> 4) % 9 - 4) * 0.07
        y = ((hash >>> 12) % 9 - 4) * 0.06
    }
    else if ((q - s) % 3 === 0) {
        picture = FLOOD_STROKES[(hash >>> 3) % 6]
        x = ((hash >>> 9) % 11 - 5) * 0.08
        y = ((hash >>> 15) % 11 - 5) * 0.13
    }
    else return null
    const [name, width, height] = picture
    // No picture reaches further than two steps.
    for (let dq = -2; dq <= 2; ++dq)
        for (let ds = Math.max(-2, -2 - dq); ds <= Math.min(2, 2 - dq); ++ds)
            if (kindAt(q + dq, s + ds) !== FLOOD_SEA &&
                floodBoxMeetsCell(dq * 1.5 - x, (ds + dq / 2) * Math.sqrt(3) - y, width / 2, height / 2))
                return null
    return {name, x, y, width, height}
}

// Whether an upright box round (0, 0) and the cell with its centre at (x, y) overlap; in hex radii, halves of the box's size.
// Two convex shapes are apart when they are along x or along the normal of one of their sides.
function floodBoxMeetsCell(x, y, halfWidth, halfHeight) {
    const c = Math.sqrt(3) / 2
    return Math.abs(x) < 1 + halfWidth && Math.abs(y) < c + halfHeight &&
        Math.abs(x * c) + Math.abs(y / 2) < c + halfWidth * c + halfHeight / 2
}

// TASK-2009: where the wave's pictures lie, from assets/atmosphere/surf/offsets.json: [x, y, width, height] in the files' pixels, 150
// a hex radius, with the cell's centre at (300, 300), for side 3.
const FLOOD_SURF = {
    'edge-000': [77, 167, 204, 163], 'edge-001': [81, 108, 211, 224], 'edge-010': [56, 168, 225, 134], 'edge-011': [59, 108, 232, 195],
    'edge-100': [76, 167, 223, 182], 'edge-101': [75, 107, 226, 243], 'edge-110': [56, 168, 248, 134], 'edge-111': [78, 127, 222, 176],
    'edge-200': [74, 167, 209, 198], 'edge-201': [87, 89, 200, 275], 'edge-210': [56, 168, 243, 134], 'edge-211': [80, 88, 219, 215],
    'edge-300': [74, 167, 186, 174], 'edge-301': [65, 97, 216, 244], 'edge-310': [56, 168, 215, 134], 'edge-311': [56, 106, 224, 198],
    'edge-400': [76, 167, 184, 182], 'edge-401': [75, 97, 206, 251], 'edge-410': [56, 168, 234, 134], 'edge-411': [78, 106, 202, 197],
    'surf-000': [81, 167, 179, 137], 'surf-001': [82, 114, 200, 194], 'surf-010': [76, 168, 184, 134], 'surf-011': [79, 113, 202, 190],
    'surf-100': [79, 167, 217, 166], 'surf-101': [79, 124, 220, 211], 'surf-110': [76, 168, 231, 134], 'surf-111': [85, 143, 213, 160],
    'surf-200': [76, 167, 191, 194], 'surf-201': [117, 106, 155, 255], 'surf-210': [76, 168, 220, 134], 'surf-211': [99, 105, 197, 198],
    'surf-300': [75, 168, 154, 149], 'surf-301': [74, 114, 191, 203], 'surf-310': [76, 168, 168, 134], 'surf-311': [76, 115, 189, 188],
    'surf-400': [79, 168, 168, 161], 'surf-401': [79, 114, 186, 215], 'surf-410': [76, 168, 200, 134], 'surf-411': [85, 115, 193, 188]
}
// The pictures of the coast: a wave's, turned to its side, and the quiet shoreline of a cell, each made once for a drawn size.
const floodCoastArt = {
    // Pixels a hex radius: the smallest at least as large as drawn, so that a far board's foam is not sampled with gaps.
    LEVELS: [37.5, 75, 150],
    // The shoreline, in hex radii inland from the side: its water reaches base, more along the side's middle (amp); layers
    // [further inland than that, colour], each over the last: the wet sand's shade, the dark rim, the white line, the water.
    SHORE: {base: 0.07, amp: 0.02, layers: [[0.1, 'rgba(60, 30, 12, 0.13)'], [0.07, 'rgba(60, 30, 12, 0.13)'], [0.045, 'rgba(60, 30, 12, 0.13)'],
        [0.02, 'rgb(30, 22, 16)'], [0, 'rgb(250, 246, 228)'], [-0.04, 'rgb(40, 140, 164)']]},
    look: null,
    pictures: new Map(),
    // The picture of key at the level for cells px device pixels a radius; kept while look (floodLook()'s answer) is the same.
    picture(look, key, px, make) {
        if (this.look !== look) {
            this.look = look
            this.pictures.clear()
        }
        const level = this.LEVELS.find(level => level >= 0.9 * px) || this.LEVELS.at(-1), id = key + '@' + level
        let picture = this.pictures.get(id)
        if (!picture) this.pictures.set(id, picture = make(level))
        return picture
    },
    // A canvas for the box [x0, y0, x1, y1] round a cell's centre (hex radii), its context's unit a hex radius there.
    canvas([x0, y0, x1, y1], level) {
        const left = Math.floor(x0 * level) - 1, top = Math.floor(y0 * level) - 1, canvas = document.createElement('canvas')
        canvas.width = Math.ceil(x1 * level) + 1 - left
        canvas.height = Math.ceil(y1 * level) + 1 - top
        const g = canvas.getContext('2d')
        g.setTransform(level, 0, 0, level, -left, -top)
        return {g, picture: {canvas, x: left / level, y: top / level, width: canvas.width / level, height: canvas.height / level}}
    },
    // Where the wave's picture name lies on side: [left, top, width, height] before its turn, and the box it takes turned.
    waveBox(name, side) {
        const [left, top, width, height] = FLOOD_SURF[name].map((v, i) => (i < 2 ? v - 300 : v) / 150)
        const turn = (side - 3) * Math.PI / 3, c = Math.cos(turn), s = Math.sin(turn)
        const corners = [[left, top], [left + width, top], [left, top + height], [left + width, top + height]].map(([x, y]) => [x * c - y * s, x * s + y * c])
        const xs = corners.map(p => p[0]), ys = corners.map(p => p[1])
        return {left, top, width, height, turn, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]}
    },
    wave(name, side, level) {
        const {left, top, width, height, turn, box} = this.waveBox(name, side), {g, picture} = this.canvas(box, level)
        g.rotate(turn)
        g.imageSmoothingQuality = 'high'
        g.drawImage(seaPictures.images['surf/' + name], left, top, width, height)
        return picture
    },
    // The shoreline of a cell with the sea over sides (bits). At a side's ends it has one width, and goes round the corner to the
    // next cell's.
    shore(sides, level) {
        const {base, amp, layers} = this.SHORE, apothem = Math.sqrt(3) / 2, {g, picture} = this.canvas([-1.02, -0.89, 1.02, 0.89], level)
        const corner = k => [Math.cos(k * Math.PI / 3), Math.sin(k * Math.PI / 3)]
        g.beginPath()
        for (let k = 0; k < 6; ++k) g.lineTo(...corner(k).map(v => 1.01 * v))
        g.clip()
        const end = base - 0.35 * amp
        for (const [more, colour] of layers) {
            g.beginPath()
            for (let k = 0; k < 6; ++k) {
                if (!(sides >> k & 1)) continue
                const [ax, ay] = corner(k), [bx, by] = corner(k + 1), nx = (ax + bx) / 2 / apothem, ny = (ay + by) / 2 / apothem
                g.moveTo(ax + 0.02 * nx, ay + 0.02 * ny)
                for (let i = 0; i <= 24; ++i) {
                    const t = i / 24, w = Math.sin(Math.PI * t), d = base + more + amp * (1.5 * w * w - 0.35 + 0.35 * Math.sin(4 * Math.PI * t) * w)
                    g.lineTo(ax + (bx - ax) * t - d * nx, ay + (by - ay) * t - d * ny)
                }
                g.lineTo(bx + 0.02 * nx, by + 0.02 * ny)
                g.closePath()
                for (const [x, y] of [[ax, ay], [bx, by]]) {
                    g.moveTo(x + end + more, y)
                    g.arc(x, y, end + more, 0, 2 * Math.PI, true)
                }
            }
            g.fillStyle = colour
            g.fill()
        }
        return picture
    },
    // Whether the coast of board's cell (i, j) is drawn on its side k: where the sea itself is shown or the map ends ('edge-').
    coastShown(board, look, i, j, k) {
        const names = look.cells[i][j]?.waves
        if (!(names ? names[k] : look.shores[i][j] >> k & 1)) return false
        if (names?.[k].startsWith('edge-')) return true
        const [q, s] = FLOOD_SIDES[k], x = i + q, over = board.arr[x]?.[j - (i >> 1) + s + (x >> 1)]
        return !!over && atmosphericLighting.seaShown(board, over)
    },
    // TASK-2011: what the flood shows on each of board's cells, a number a cell in board order (0: nothing), for the stored board to
    // compare (Grid.floodStates): equal numbers are drawn alike. shown[number]: {box: how far its waves reach from the cell's centre, in
    // hex radii, or null; edge: one of them lies past the map's end}. observed(i, j): whether an online observation holds the cell as
    // it was (null: none does). A wave past the map's end is not on a fogged cell: its place is not in a cell's own picture,
    // so its coming and going with the fog has to be seen here; any other goes with the cell's own fog.
    shown: [{box: null, edge: false}],
    numbers: new Map(),
    states(board, observed) {
        const look = floodLook(), rows = board.arr[0].length
        if (!look.states || look.board !== board || observed) {
            const states = new Uint32Array(board.arr.length * rows), edges = []
            for (let i = 0, index = 0; i < board.arr.length; ++i)
                for (let j = 0; j < rows; ++j, ++index) {
                    if (!look.cells[i][j] && !look.shores[i][j] || observed?.(i, j)) continue
                    states[index] = this.number(board, look, i, j)
                    if (this.shown[states[index]].edge) edges.push(index)
                }
            if (observed) return this.hideFogged(board, states, edges)
            Object.assign(look, {states, edges, board})
        }
        return this.hideFogged(board, look.states, look.edges)
    },
    hideFogged(board, states, edges) {
        const rows = board.arr[0].length, hidden = !isFogOfWar ? [] : edges.filter(index => !board.fogOfWar[Math.floor(index / rows)][index % rows])
        if (!hidden.length) return states
        states = states.slice()
        for (const index of hidden) states[index] = 0
        return states
    },
    number(board, look, i, j) {
        const cell = look.cells[i][j], sides = []
        let key
        if (cell && !cell.waves) {
            if (!atmosphericLighting.seaShown(board, board.arr[i][j])) return 0
            key = cell.depth + ',' + cell.lighter
        }
        else {
            for (let k = 0; k < 6; ++k) if (this.coastShown(board, look, i, j, k)) sides.push(k)
            if (!sides.length) return 0
            key = sides.map(k => cell ? k + cell.waves[k] : k).join()
            key = (cell ? 'waves ' : 'shore ') + key
        }
        let number = this.numbers.get(key)
        if (number === undefined) {
            const boxes = cell?.waves ? sides.map(k => this.waveBox(cell.waves[k], k).box) : []
            number = this.shown.push({box: boxes.length ? [0, 1, 2, 3].map(n => Math[n < 2 ? 'min' : 'max'](...boxes.map(box => box[n]))) : null,
                edge: sides.some(k => cell?.waves[k].startsWith('edge-'))}) - 1
            this.numbers.set(key, number)
        }
        return number
    },
    // The coast of board's cells (x, y) from show(x, y), for the sides where the sea itself is shown or the map ends ('edge-', the first
    // flood's: TASK-2010): every quiet shoreline, then every wave.
    draw(ctx, board, range, show) {
        const look = floodLook(), r = basis.r, t = ctx.getTransform(), px = r * Math.hypot(t.a, t.b), waves = []
        const put = (c, {canvas, x, y, width, height}) => ctx.drawImage(canvas, c.x + x * r, c.y + y * r, width * r, height * r)
        for (let i = range.i0; i < range.i1; ++i)
            for (let j = range.j0; j < range.j1; ++j) {
                const names = look.cells[i][j]?.waves, shores = look.shores[i][j]
                if (!names && !shores || !show(i, j)) continue
                const c = board.arr[i][j].hexagon.calcPos()
                let sides = 0
                for (let k = 0; k < 6; ++k) {
                    if (!this.coastShown(board, look, i, j, k)) continue
                    if (names) waves.push([c, names[k], k])
                    else sides |= 1 << k
                }
                if (sides) put(c, this.picture(look, 'shore-' + sides, px, level => this.shore(sides, level)))
            }
        for (const [c, name, k] of waves) put(c, this.picture(look, name + '/' + k, px, level => this.wave(name, k, level)))
    }
}

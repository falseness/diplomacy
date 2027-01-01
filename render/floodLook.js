// TASK-2006: what the flood shows on each cell, as in artifacts/concepts/flood/codex/capture.js. Nothing is drawn here.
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
// Lakes and mountains are land. Only the sea, the map's shape and the round count, never what else stands on a cell, so
// fog gives nothing away. Each call compares every cell with the last answer's, so call it once a pass, not once a cell;
// while nothing changed it is the same object.
function floodLook() {
    const arr = grid.arr, rows = arr[0].length, last = floodLook.last
    const board = [gameRound, currentSuddenDeathRound(), arr.length, rows, gameSettings.mapShape?.radius].join()
    const kinds = new Uint8Array(arr.length * rows)
    let same = last?.board === board
    for (let x = 0, i = 0; x < arr.length; ++x)
        for (let y = 0; y < rows; ++y, ++i) {
            const building = arr[x][y].building
            kinds[i] = building instanceof Sea ? FLOOD_SEA : building.isMapEdge ? FLOOD_END : FLOOD_LAND
            if (same && kinds[i] !== last.kinds[i]) same = false
        }
    if (!same) floodLook.last = {board, kinds, look: makeFloodLook(kinds, arr.length, rows)}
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
        if (kind === FLOOD_LAND && suddenDeathFloodRound(Math.floor(i / rows), i % rows) === gameRound + 1) going.push(i)
    })
    if (going.length) {
        const places = floodCoast(kinds, beside)
        for (const i of going) {
            const waves = FLOOD_SIDES.map((_, k) => places.has(i * 6 + k) ?
                (kinds[beside(i, k)] === FLOOD_SEA ? 'surf-' : 'edge-') + places.get(i * 6 + k) : null)
            if (waves.some(Boolean)) show(i, {waves})
        }
    }
    return {cells}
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

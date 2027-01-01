// TASK-1885: a failed image request (a 503 of the static host) is made again: IMAGE_TRIES requests in all, the waits
// between them IMAGE_RETRY_MS, then three times that. image -> {src, tries, waiting}, per source (a theme switch during the
// wait starts anew).
const IMAGE_TRIES = 3
const IMAGE_RETRY_MS = 500
const imageRetries = new WeakMap()
// Called by an image's onerror: true when it will be requested again, false when that was its last try (failed for good).
function retryImage(image) {
    const src = image.src
    let retry = imageRetries.get(image)
    if (!retry || retry.src !== src) {
        retry = {src, tries: 1, waiting: false}
        imageRetries.set(image, retry)
    }
    if (retry.tries >= IMAGE_TRIES) {
        imageRetries.delete(image)
        return false
    }
    retry.waiting = true
    setTimeout(() => {
        retry.waiting = false
        if (imageRetries.get(image) === retry && image.src === src)
            image.src = src
    }, IMAGE_RETRY_MS * 3 ** (retry.tries++ - 1))
    return true
}
// Called by an image's onload: a later request of it has all its tries again.
function imageLoaded(image) {
    imageRetries.delete(image)
}
// Whether an image may still load: its request is under way, or failed and waits to be made again (the browser calls
// the broken image complete meanwhile).
function imagePending(image) {
    return !image.complete || !!imageRetries.get(image)?.waiting && imageRetries.get(image).src === image.src
}
// Whether an image's last request failed: a canvas's drawImage throws on it (InvalidStateError). Never for a canvas.
function imageBroken(image) {
    return !!image && image.complete === true && image.naturalWidth === 0
}
function drawImage(ctx, img, pos, w = assets.size, h = assets.size) {
    if (imageBroken(assets[img]))
        return
    ctx.drawImage(assets[img], pos.x - w / 2, pos.y - h / 2, w, h)
}

function drawImageWithOpacity(ctx, img, pos, opactity, w = assets.size, h = assets.size) {
    ctx.globalAlpha = opactity
    drawImage(ctx, img, pos, w, h)
    ctx.globalAlpha = 1.0
}
function drawCachedImage(ctx, cachedImage, pos) {
    ctx.drawImage(cachedImage, pos.x, pos.y)
}
function drawCachedImageWithOpacity(ctx, cachedImage, pos, opacity = 0.5) {
    ctx.globalAlpha = opacity
    drawCachedImage(ctx, cachedImage, pos)
    ctx.globalAlpha = 1.0
}
// @ts-nocheck
/**
 * @module snow/looks
 * @packageDocumentation
 *
 * Visual appearance and physics for snowballs, snowmen, faces, and ground shading.
 *
 * Split into two halves:
 * - Rendering: look/palette generation, flake sprite sheets, stippled sprites,
 *   outlines, snowman faces/scarves, slumped piles, wisps, and crumbs.
 * - Simulation: {@link Simulation} and its `Balls`, `BallStack`, `SlumpedSnowman`,
 *   and `Tug` helpers, which track mass, stacking, merging, rolling, and
 *   plopping in composer-relative coordinates (`x` from left, `z` upward).
 *
 * All coordinates and masses are in CSS pixels / pixel-equivalent units; the
 * caller flips the canvas Y axis when drawing.
 */

import { SNOW_PERF } from './perf';
import { clamp, lerp } from './stubs';
import { drawGrain, drawFlake, noise1D, smoothstep, addHills, hash, noise2D, maxOf, taper } from './ground';
// Smoothly ramp hill amplitude as the snow bank gets deeper.
function hillAmount(depth) {
    return 0.55 * smoothstep(2.5, 12, depth) + 0.45 * smoothstep(10, 30, depth);
}
// Small harmonic perturbation so balls are not perfect circles.
function wobbleShape(angle) {
    return 1 + 0.025 * Math.sin(3 * angle) + 0.018 * Math.sin(5 * angle + 1);
}
// Total vertical span of the stack a ball belongs to.
function stackHeight(ball) {
    return stackOf(ball).reduce((total, member) => total + (member.on ? stackDist(member, member.on) : 0), 0);
}
/** Radius of a snowball derived from its mass (constant snow density). @public */
function radiusOf(ball) {
    return Math.sqrt(ball.mass / 1.6 / Math.PI);
}
// Whether any column is tall enough to need a shaded head drawn above it.
function hasTallHead(heights) {
    return heights.some((height) => height > oldRepaintTolerance);
}
function isSliding(ball) {
    return !ball.carrying && Math.abs(ball.vx) > 25;
}
/** Proximity test with a 2.25px forgiveness margin. @public */
function isNear(distance, reach) {
    return distance < reach + 2.25;
}
function noiseColor(x, y) {
    var scale = 158 / 256;
    return smoothstep(0.12, 0.88, noise2D(x * scale, y * scale, 158));
}
// Resting center-to-center distance of two stacked balls; settled stacks
// compress slightly under their own weight.
function stackDist(lowerBall, upperBall) {
    var { settled: upperSettled = 0 } = lowerBall.z > upperBall.z ? lowerBall : upperBall;
    return (radiusOf(lowerBall) + radiusOf(upperBall)) * lerp(0.88, 0.81, upperSettled);
}
/**
 * Stroke the current path with a soft double-width edge and a thin outline.
 * @public
 */
function drawOutline(ctx, { edge: edgeColor, outline: outlineColor }) {
    if (edgeColor) {
        ctx.strokeStyle = edgeColor;
        ctx.lineJoin = "round";
        for (var lineWidth of [13, 7]) {
            ctx.lineWidth = lineWidth;
            ctx.stroke();
        }
    }
    if (outlineColor) {
        ctx.strokeStyle = outlineColor;
        ctx.lineWidth = 1.6;
        ctx.stroke();
    }
}
/**
 * Build a themed rendering bundle in small, yield-separated chunks.
 *
 * @remarks
 * The generator intentionally runs two passes and skips the first; during the
 * second pass it yields after every 3 rows of the flake sprite sheet and every
 * 8192 entries of the 256x256 stipple noise table. Spreading the work across
 * frames avoids a long initial stall while keeping the exact resulting bundle:
 * `{ look, stampFlake, stipple(x, y, depth) }`.
 *
 * @param look - Palette/scale descriptor returned by {@link themeLook}.
 * @returns A generator yielding control periodically and returning the bundle.
 * @public
 */
function* makeLook(look) {
    for (let pass = 2; pass--;) {
        if (pass)
            continue;
        var flakeScale = look.flakeScale?.size ?? 1;
        let cellSize = Math.ceil(10 * flakeScale), flakeRadius = 2.4 * flakeScale, flakeCtx = new OffscreenCanvas(48 * cellSize, 12 * cellSize).getContext("2d");
        if (!flakeCtx)
            return;
        flakeCtx.fillStyle = look.flake;
        for (var row = 0; row < 12; row++) {
            for (var column = 0; column < 48; column++)
                drawFlake(flakeCtx, (column + 0.5) * cellSize, (row + 0.5) * cellSize, flakeRadius, row, (column / 48) * 2 * Math.PI, 1);
            (row + 1) % 3 == 0 && (yield);
        }
        let stampFlake = (ctx, centerX, centerY, radius, rowIndex, angle) => {
            ;
            ((angle = angle / (2 * Math.PI)), (radius = (cellSize * radius) / flakeRadius));
            ctx.drawImage(flakeCtx.canvas, Math.floor((angle - Math.floor(angle)) * 48) * cellSize, Math.floor(rowIndex * 12) * cellSize, cellSize, cellSize, centerX - radius / 2, centerY - radius / 2, radius, radius);
        };
        let { shadeSpread: spread = 3, grain: grainAmount = 1 } = look;
        let shade = (depthFactor, texelValue) => {
            ;
            ((depthFactor = Math.min(1, depthFactor * spread)), (texelValue = clamp((depthFactor - texelValue) * 5 + 0.2, 0, 1)));
            return grainAmount * texelValue + (1 - grainAmount) * depthFactor;
        };
        let noiseTable = new Uint8Array(65536);
        for (var noiseIndex = 0; noiseIndex < noiseTable.length; noiseIndex++)
            ((noiseTable[noiseIndex] = noiseColor(noiseIndex % 256, Math.floor(noiseIndex / 256)) * 127),
                noiseIndex % 8192 == 0 && (yield));
        var pixels = new Uint8ClampedArray(65536);
        for (var pixelIndex = 0; pixelIndex < 16384; pixelIndex++)
            (pixels.set(look.ink, pixelIndex * 4),
                (pixels[pixelIndex * 4 + 3] =
                    255 * look.inkAlpha * shade(Math.floor(pixelIndex / 128) / 128, (pixelIndex % 128) / 128)));
        let colors = new Uint32Array(pixels.buffer);
        return {
            look: look,
            stampFlake: stampFlake,
            stipple: (x, y, depth) => colors[Math.min(127, Math.floor(depth * 128)) * 128 +
                noiseTable[(y & 255) * 256 + (x & 255)]],
        };
    }
}
// Fill a polygon with rounded corners, with `mapCorner` transforming unit
// coordinates into canvas space.
function roundedPolygon(ctx, corners, rounding, mapCorner) {
    var scaledCorners = corners.map(([x, y]) => mapCorner(x, y));
    ctx.beginPath();
    for (let [index, [x, y]] of scaledCorners.entries()) {
        var nearPoint = (offset) => {
            var [nearX, nearY] = scaledCorners[(index + offset + scaledCorners.length) % scaledCorners.length];
            return [x + ((nearX - x) * rounding) / 2, y + ((nearY - y) * rounding) / 2];
        };
        (ctx.lineTo(...nearPoint(-1)), ctx.quadraticCurveTo(x, y, ...nearPoint(1)));
    }
    ctx.fill();
}
// Compute where a ball touches its support and how strongly, used for both
// sprite shading and the drawn contact shadow.
function contact(ball, support) {
    if (!ball?.settled || !support)
        return { at: -2, a: 1 };
    var ballRadius = radiusOf(ball), contactDistance = (ballRadius + radiusOf(support)) * 0.87, contactRatio = (radiusOf(support) ** 2 - contactDistance ** 2 - ballRadius ** 2) / (2 * contactDistance * ballRadius);
    return { at: Math.min(-0.3, contactRatio), a: 1 - 0.5 * ball.settled };
}
// Generate (and WeakMap-cache) the stippled shading sprite for one ball,
// including contact darkening from its support.
function ballSprite(ball, support, { stipple, look }) {
    var ballRadius = Math.max(1, Math.ceil(radiusOf(ball))), supportRadius = support ? Math.round(radiusOf(support)) : 0, stackOffset = support ? Math.round(stackDist(support, ball)) : 0;
    var contactInfo = contact(support, ball);
    var cacheKey = `${ballRadius} ${supportRadius} ${stackOffset} ${Math.round(contactInfo.a * 20)} ${look.body}`;
    var cached = spriteCache.get(ball);
    if (cached?.key === cacheKey)
        return cached.canvas;
    var size = ballRadius * 4 + 16, imageData = new ImageData(size, size), pixels = new Uint32Array(imageData.data.buffer);
    for (var pixelIndex = 0; pixelIndex < pixels.length; pixelIndex++) {
        var dx = ((pixelIndex % size) - size / 2) / 2, dy = (Math.floor(pixelIndex / size) - size / 2) / 2, shade = Math.hypot(dx / ballRadius + 0.36, dy / ballRadius - 0.27), shade = 0.22 * smoothstep(0.92, 1.14, shade) + 0.16 * smoothstep(1.05, 1.4, shade), contactShade = (dy - stackOffset + 2.5 * (1 - contactInfo.a)) / supportRadius, contactShade = Math.min(contactShade, contactInfo.at + (contactShade - contactInfo.at) / contactInfo.a), contactShade = Math.hypot(dx - supportRadius * 0.2, contactShade * supportRadius), contactShade = supportRadius ? 0.42 * (1 - smoothstep(1.12, 1.34, contactShade / supportRadius)) : 0;
        pixels[pixelIndex] = stipple(dx * 2, dy * 2, 0.012 + Math.max(shade, contactShade));
    }
    var canvas = new OffscreenCanvas(size, size);
    return (canvas.getContext("2d")?.putImageData(imageData, 0, 0),
        spriteCache.set(ball, { key: cacheKey, canvas: canvas }),
        canvas);
}
/**
 * Draw a single wobbling, stipple-shaded snowball and its contact shadow.
 *
 * @remarks
 * `outlinePoints` and `angle` are local to this call so drawing a ball's shadow
 * outline never leaks into module-scope state.
 *
 * @param ctx - Canvas context with Y already flipped (positive `z` is up).
 * @param lookBundle - Bundle returned by {@link makeLook}.
 * @param ball - Ball to draw.
 * @param support - Ball immediately below it, used for contact shading.
 * @param initialSupport - Support used for the shadow outline (defaults to `ball.on`).
 * @public
 */
function drawBall(ctx, lookBundle, ball, support, initialSupport = ball.on) {
    var ballRadius = radiusOf(ball);
    var contactInfo = contact(ball, initialSupport);
    var outlinePoints = [];
    ctx.beginPath();
    for (var angle = 0; angle < 2 * Math.PI; angle += 0.15) {
        var edgeRadius = ballRadius * wobbleShape(angle + ball.angle), vertical = Math.sin(angle), overlap = contactInfo.at * ballRadius - vertical * edgeRadius, lift = Math.max(0, overlap) * (1 - contactInfo.a), x = ball.x + Math.cos(angle) * edgeRadius * (1 + ball.flatness * 0.35 * (1 - vertical)), y = ball.z + vertical * edgeRadius + lift - ball.flatness * 2.4 * (1 + vertical);
        (ctx.lineTo(x, y), overlap > -0.1 * ballRadius && outlinePoints.push({ a: x, b: y }));
    }
    ;
    (ctx.closePath(), (ctx.fillStyle = lookBundle.look.body), ctx.fill());
    var sprite = ballSprite(ball, support, lookBundle);
    var spriteSize = sprite.width / 2;
    (ctx.save(),
        ctx.clip(),
        drawOutline(ctx, lookBundle.look),
        (ctx.globalAlpha = 0.82),
        (ctx.imageSmoothingEnabled = ctx.getTransform().a !== 2),
        ctx.drawImage(sprite, ball.x - spriteSize / 2, ball.z - spriteSize / 2, spriteSize, spriteSize));
    var { ink, inkAlpha } = lookBundle.look;
    ctx.beginPath();
    for (var { a: edgeX, b: edgeY } of outlinePoints)
        ctx.lineTo(edgeX, edgeY);
    ((ctx.strokeStyle = `rgb(${ink.join(" ")} / ${(0.25 + inkAlpha) * (1 - contactInfo.a)})`),
        (ctx.lineWidth = 1.6),
        ctx.stroke(),
        ctx.restore());
}
// Apply the short topple/wobble transform to an individual face feature when a
// snowman slumps over.
function wobbleTransform(ctx, snowman, origin, timing) {
    var { middle: centerX, radius, ground: groundY, secondsLanded } = snowman, direction = Math.sign(timing);
    (ctx.beginPath(),
        ctx.rect(centerX - 2e3, groundY + 2, 4e3, 2e3),
        ctx.clip(),
        ctx.translate(origin.a + (direction * 70 + timing * Math.min(radius, 22)) * secondsLanded, origin.b - 210 * secondsLanded - 40 * secondsLanded ** 2),
        ctx.rotate(-direction * 8 * secondsLanded),
        ctx.translate(-origin.a, -origin.b));
}
// Draw the eyes, carrot nose, scarf, and swinging twig arms on a snowman head
// once it has been a head for HEAD_SECONDS.
function drawFace(ctx, head, body, plop = undefined) {
    ctx.save();
    var beginFacePart = (x, z, timing) => {
        ;
        (ctx.restore(), ctx.save(), plop && wobbleTransform(ctx, plop, { a: x, b: z }, timing));
    }, headAge = head.secondsAsHead - HEAD_SECONDS, popIn = 1 - Math.exp(-7 * headAge) * Math.cos(14 * headAge), headRadius = radiusOf(head), gaze = { a: 0.6 + (head.gaze.x - 0.6) * 0.79, b: head.gaze.z * 0.79 }, faceX = head.x + gaze.a * headRadius * 0.25, featureSize = Math.min(headRadius, 6 + headRadius * 0.45) * popIn, eyeSize = featureSize * 0.125 * (1 - smoothstep(0, 0.12, plop?.slumped ?? 0)), eyeY = head.z + headRadius * (0.34 + 0.11 * gaze.b);
    for (let side of [-1, 1])
        (beginFacePart(faceX + side * headRadius * 0.32, eyeY, side * faceTimings.d),
            (ctx.fillStyle = faceInk.a),
            roundedPolygon(ctx, side < 0 ? leftEye : rightEye, 0.7, (offsetX, offsetY) => [
                faceX + side * headRadius * 0.32 + offsetX * eyeSize,
                eyeY + offsetY * eyeSize,
            ]));
    var carrotSize = featureSize * 0.03, carrotY = head.z + headRadius * (0.12 * gaze.b + 0.02), carrotFlip = gaze.a < 0 ? -1 : 1, carrotWiden = Math.max(0.14, Math.abs(gaze.a), plop?.slumped ?? 0);
    (beginFacePart(faceX, carrotY, faceTimings.a),
        (ctx.fillStyle = faceInk.b),
        roundedPolygon(ctx, carrot, 0.7, (offsetX, offsetY) => [
            faceX + carrotFlip * offsetX * (offsetX > 0 ? carrotWiden : 1) * carrotSize,
            carrotY + (offsetY + offsetX * (0.07 + 0.16 * gaze.b)) * carrotSize,
        ]),
        beginFacePart(head.x, head.z - headRadius, faceTimings.b),
        (ctx.globalAlpha = Math.min(1, 2 * smoothstep(0.3, 0.6, head.secondsAsHead))));
    for (var { color, corners, rounding } of head.hasScarf ? scarf : [])
        ((ctx.fillStyle = color), roundedPolygon(ctx, corners, rounding, (offsetX, offsetY) => [head.x + offsetX * headRadius, head.z + offsetY * headRadius]));
    var bodyRadius = radiusOf(body), armReach = (4.05 + bodyRadius * 0.37) * popIn, swing = Math.sin(Math.min(1, headAge / 1.9) * Math.PI) *
        (0.3 + 0.27 * Math.sin(headAge * 15));
    for (let side of [-1, 1]) {
        let armAngle = 0.52 + (side > 0 ? swing : 0);
        let armPoint = (along, offset = 0): [number, number] => {
            var angle = 0.145 * (along - 0.8) + 0.038 * Math.sin(along * 9 + side);
            offset = armAngle + offset + angle;
            return [
                body.x + side * (bodyRadius * 0.85 + Math.cos(offset) * armReach * along),
                body.z + bodyRadius * 0.24 + Math.sin(offset) * armReach * along,
            ];
        };
        (beginFacePart(...armPoint(0), side * faceTimings.c), ctx.beginPath(), ctx.moveTo(...armPoint(0)));
        for (var segment = 1; segment <= 12; segment++)
            ctx.lineTo(...armPoint(segment / 12));
        (ctx.moveTo(...armPoint(0.65)),
            ctx.lineTo(...armPoint(0.9, 0.28)),
            (ctx.strokeStyle = faceInk.c),
            (ctx.lineWidth = 1.75),
            (ctx.lineCap = "round"),
            ctx.stroke());
    }
    ctx.restore();
}
/**
 * Combine composer drift, hand-gathered bank, and full-page ground depths into
 * the single height profile used for painting shadows and outlines.
 * @public
 */
function mergeGroundDepths({ drift, bank }, ground) {
    return ground.depth.map((depth, index) => {
        var merged = Math.max(drift.depth[index], bank.depth[index]);
        return (merged +
            (7 * taper(Math.min(index, drift.width - 1 - index), 26) - merged) * Math.min(1, depth / 30) +
            depth);
    });
}
/** Draw scattered snow crumbs resting on the composer drift. @public */
function drawCrumbs(ctx, color, { drift }) {
    ctx.fillStyle = color;
    for (var crumb of drift.crumbs) {
        var grainSize = 0.95 * Math.min(1, 1 + crumb.z / 110);
        drawGrain(ctx, crumb.x, crumb.z, grainSize, crumb);
    }
}
// Render a snowman that has collapsed into a soft, shaded heap.
function drawSlumped(ctx, lookBundle, plop, groundWidth) {
    var { balls: plopBalls, middle, radius, reach: plopReach, slumped } = plop, topEdge = Math.min(...plopBalls.map((ball) => ball.z - radiusOf(ball))), bottomEdge = Math.max(...plopBalls.map((ball) => ball.z + radiusOf(ball))), slumpAmount = smoothstep(0, 0.5, slumped), activeRadius = lerp(radius * 2.2, plopReach * 0.95, slumpAmount), softClamp = (value, limit) => value / (1 + (value / limit) ** 4) ** 0.25, leftEdge = lerp(topEdge, Math.min(topEdge, plop.topAt(middle - activeRadius), plop.topAt(middle + activeRadius)) - 6, slumpAmount), rightEdge = lerp(bottomEdge, plop.topAt(middle) - 3, slumped ** 0.8), leftProfile = [], rightProfile = [];
    for (var step = 0; step <= 80; step++) {
        var blend = smoothstep(0, 80, step);
        let scanY = lerp(topEdge + 0.01, bottomEdge - 0.01, blend);
        var spans = plopBalls.flatMap((ball) => {
            var halfWidthSq = radiusOf(ball) ** 2 - (scanY - ball.z) ** 2;
            return halfWidthSq > 0 ? [ball.x - Math.sqrt(halfWidthSq), ball.x + Math.sqrt(halfWidthSq)] : [];
        });
        if (spans.length) {
            var spread = activeRadius * Math.sqrt(1 - blend ** 0.75), y = lerp(leftEdge, rightEdge, blend);
            (leftProfile.push({
                a: lerp(Math.min(...spans), middle - softClamp(spread, Math.max(1, middle - 4)), slumpAmount),
                b: y,
            }),
                rightProfile.unshift({
                    a: lerp(Math.max(...spans), middle + softClamp(spread, Math.max(1, groundWidth - middle - 4)), slumpAmount),
                    b: y,
                }));
        }
    }
    ctx.beginPath();
    for (var { a: pointX, b: pointY } of [...leftProfile, ...rightProfile])
        ctx.lineTo(pointX, pointY);
    ((ctx.fillStyle = lookBundle.look.body), ctx.fill(), ctx.clip(), drawOutline(ctx, lookBundle.look));
    var { ink, inkAlpha } = lookBundle.look, gradient = ctx.createLinearGradient(middle - activeRadius * 0.2, 0, middle + activeRadius * 0.3, 0);
    (gradient.addColorStop(0, `rgb(${ink.join(" ")} / 0.02)`),
        gradient.addColorStop(1, `rgb(${ink.join(" ")} / ${inkAlpha})`),
        (ctx.globalAlpha = 0.7),
        (ctx.fillStyle = gradient),
        ctx.fill());
}
// Render either an upright stacked snowman or its slumped-heap form.
function drawSnowman(ctx, lookBundle, plop, groundWidth) {
    var { balls: snowmanBalls, middle } = plop;
    if ((ctx.save(),
        ctx.beginPath(),
        ctx.rect(middle - 2e3, 0, 4e3, 4e3),
        ctx.clip(),
        plop.slumped))
        drawSlumped(ctx, lookBundle, plop, groundWidth);
    else
        for (var [index, ball] of snowmanBalls.entries())
            drawBall(ctx, lookBundle, ball, snowmanBalls.at(index + 1), snowmanBalls[index - 1]);
    ctx.restore();
}
/** Draw faces for all snowmen whose heads have finished popping in. @public */
function drawHeads(ctx, snowmen) {
    for (var snowman of snowmen) {
        var { balls: snowmanBalls } = snowman, headIndex = snowmanBalls.findIndex((ball) => ball.secondsAsHead > HEAD_SECONDS);
        headIndex > 0 && drawFace(ctx, snowmanBalls[headIndex], snowmanBalls[headIndex - 1], snowman);
    }
}
/**
 * Draw every snowman, loose ball (back-to-front by `z`), and standalone head.
 * @public
 */
function drawBalls(ctx, lookBundle, { balls: stacks, drift }) {
    for (var plop of stacks.plops)
        drawSnowman(ctx, lookBundle, plop, drift.width);
    for (let ball of stacks.all.toSorted((first, second) => first.z - second.z))
        drawBall(ctx, lookBundle, ball, stacks.all.find((candidate) => candidate.on === ball));
    for (var ball of stacks.all)
        ball.on && ball.secondsAsHead > HEAD_SECONDS && drawFace(ctx, ball, ball.on);
}
// Base palette shared by both themes: flake/spray/wisp/body colors and ink.
function baseLook(theme): Record<string, any> {
    return theme === "dark"
        ? {
            flake: "#ffffff",
            farAlpha: 0.4,
            nearAlpha: 0.67,
            spray: "#e9e9e8",
            wisp: "#e9e9e8",
            clump: "#e7e7e7",
            body: "#e9e9e8",
            ink: [139, 140, 142],
            inkAlpha: 0.11,
        }
        : {
            flake: "#afbfd2",
            farAlpha: 1,
            nearAlpha: 1,
            spray: "#eff3f7",
            wisp: "#eff3f7",
            clump: "#dde4ee",
            body: "#f9fbfc",
            edge: "rgb(179 196 218 / 0.015)",
            ink: [179, 196, 218],
            inkAlpha: 0.2,
        };
}
/**
 * Resolve the palette and flake scale parameters for a theme.
 *
 * @param theme - `'light'` or `'dark'`.
 * @returns A descriptor consumed by {@link makeLook}, the flake renderer, and
 *   the sprite/shading routines.
 * @public
 */
function themeLook(theme): Record<string, any> {
    return theme === "dark"
        ? baseLook(theme)
        : {
            ...baseLook(theme),
            flake: "#aac5e6",
            flakeScale: { size: 1.26, speed: 1.66, amount: 2.2 },
            spray: "#ddeaf9",
            wisp: "#ddeaf9",
            clump: "#d8e5f7",
            body: "#ffffff",
            outline: "rgb(135 176 229 / 0.05)",
            ink: [170, 201, 240],
            inkAlpha: 0.3,
            shadeSpread: 2.37,
            grain: 0.55,
        };
}
// Position a ball on a support at `angle` radians from vertical and zero its velocity.
function placeOn(ball, support, angle) {
    var distance = stackDist(ball, support);
    ((ball.x = support.x + Math.sin(angle) * distance),
        (ball.z = support.z + Math.cos(angle) * distance),
        (ball.vx = 0),
        (ball.vz = 0));
}
// Return the full stack from bottommost ball up to `ball`.
function stackOf(ball) {
    var stack = [ball];
    for (ball = ball.on; ball && !stack.includes(ball); ball = ball.on)
        stack.unshift(ball);
    return stack;
}
// Ease each ball's `settled` factor toward its support state and compensate
// stack heights so stacked balls compress smoothly without popping.
function settleStacks(step, balls) {
    var heightsBefore = balls.map(stackHeight);
    for (var ball of balls) {
        var { settled: settledBefore = 0 } = ball;
        ball.settled = settledBefore + (((ball.on ?? ball.carrying) ? 1 : 0) - settledBefore) * 14 * step;
    }
    var heightsAfter = balls.map(stackHeight);
    for (var [index, ball] of balls.entries())
        ball.z += heightsAfter[index] - heightsBefore[index];
}
// Damp the decaying lean oscillation of balls riding on a wobbling stack.
function stepRiding(step, balls, held) {
    for (var ball of balls) {
        var { riding, on: support } = ball;
        riding && support?.mass && ball !== held && riding.seconds < 1.3
            ? ((riding.seconds += step),
                placeOn(ball, support, riding.lean *
                    Math.exp(-2.6 * riding.seconds) *
                    Math.cos(12 * riding.seconds ** 2)))
            : (ball.riding = void 0);
    }
}
// Spring a carried ball toward the lean angle induced by its carrier's motion.
function stepCarried(ball, carrier, lean, timeStep) {
    ball.carried ??= { lean: Math.atan2(ball.x - carrier.x, ball.z - carrier.z), spin: 0 };
    var { carried: carryState } = ball, targetLean = lean + (carrier.carried?.lean ?? 0) * 0.55;
    ((carryState.spin += ((targetLean - carryState.lean) * 170 - carryState.spin * 8) * timeStep),
        (carryState.lean = clamp(carryState.lean + carryState.spin * timeStep, -0.55, 0.55)),
        placeOn(ball, carrier, carryState.lean),
        (ball.vx = carrier.vx * 0.9),
        (ball.vz = carrier.vz));
}
// Maintain `carrying`/`carried` chains when a stack is lifted or dropped,
// releasing carries that have been grounded or moved too fast.
function clearSupports(step, balls, grabbed, tugLean = 0) {
    var supportersOf = (carrier) => balls.filter((ball) => ball.on === carrier && ball !== grabbed);
    grabbed && supportersOf(grabbed).length && (grabbed.carrying = { held: !0, secondsDown: 0 });
    var moved = new Set(), propagate = (carrier, lean) => {
        for (var ball of supportersOf(carrier).filter((candidate) => !moved.has(candidate)))
            (moved.add(ball), stepCarried(ball, carrier, lean, step), propagate(ball, lean));
    };
    for (var ball of balls) {
        var { carrying } = ball;
        if (!carrying)
            continue;
        var isGrabbed = ball === grabbed, isFast = carrying.held && !isGrabbed && Math.hypot(ball.vx, ball.vz) > 1e3, isGrounded = !isGrabbed && (!!(ball.on ?? ball.wedged) || ball.grounded);
        ((carrying.held = isGrabbed),
            (carrying.secondsDown = isGrounded ? carrying.secondsDown + step : 0),
            isGrounded && (ball.vx *= Math.exp(-22 * step)),
            isFast || carrying.secondsDown > 0.7 || !supportersOf(ball).length || ball.riding
                ? (ball.carrying = void 0)
                : propagate(ball, clamp(-ball.vx / 900, -0.2, 0.2) + (isGrabbed ? tugLean : 0)));
    }
    for (ball of balls)
        moved.has(ball) || (ball.carried = void 0);
}
// Move mass from a ball being absorbed into the larger ball it merged with.
function transferMass(source, target, step) {
    var amount = source.mass < 30 ? source.mass : source.mass * 11 * step;
    ((source.mass -= amount),
        (target.mass += amount),
        (source.x += (target.vx * 0.6 + (target.x - source.x) * 2) * step));
}
// Linear interpolation over an array at a fractional index, clamped at ends.
function interp(values, position) {
    var last = values.length - 1;
    if (position <= 0 || position >= last)
        return values[position <= 0 ? 0 : last];
    var index = position | 0;
    return values[index] + (values[index + 1] - values[index]) * (position - index);
}
// Two passes of box smoothing over a clamped neighborhood.
function smoothTwice(values, radius) {
    var pass = (input) => input.map((value, index) => {
        value = 0;
        for (var offset = index - radius; offset <= index + radius; offset++)
            value += input[clamp(offset, 0, input.length - 1)];
        return value / (2 * radius + 1);
    });
    return pass(pass(values));
}
// Add organic, seeded hill undulations on top of smoothed depth columns.
function hillNoise(depths, scale) {
    var smoothed = smoothTwice(depths.map((height, index) => {
        height = index / scale + 0.42 * noise1D(index / scale / 1.5, 3) + 5;
        var cell = Math.floor(height);
        return ((0.4 + 0.6 * hash(cell, 11)) * Math.sin((height - cell) * Math.PI) ** 0.8 - 0.42);
    }), 2);
    return depths.map((height, index) => {
        var detail = 0.7 * noise1D(index / 13, 21) + 0.3 * noise1D(index / 5.5, 22);
        return (height +
            Math.sin(index / 19 + 1.4 * Math.sin(index / 53)) *
                smoothstep(2, 24, height) *
                (2 - 1.5 * smoothstep(40, 70, height)) +
            smoothed[index] * 0.6 * Math.tanh(height / 9) +
            detail * 0.34 * smoothstep(0, 12, height));
    });
}
// Insert midpoints along long outline segments for smoother curves.
function subdivide(points) {
    return points.flatMap((point, index) => {
        var next = points[(index + 1) % points.length];
        return (Math.hypot(next.x - point.x, next.z - point.z) > 3 ? [0.25, 0.75] : [0.5]).map((fraction) => ({ x: point.x + (next.x - point.x) * fraction, z: point.z + (next.z - point.z) * fraction }));
    });
}
// Build the top/bottom silhouette of a snow bank or full-page ground.
function groundOutline(heights, depths) {
    var last = heights.length - 1, smoothed = smoothTwice(heights, 9), isBox = +!!depths, top = [], bottom = [];
    for (var index = 0; index <= last; index += Math.min(index, last - index) < 24 ? 1 : 2) {
        var edgeDistance = Math.min(index, last - index), side = index < last / 2 ? -1 : 1, depth = depths?.[index] ?? 0, edgeHeight = smoothed[clamp(side < 0 ? 34 : last - 34, 0, last)], hillWave = Math.sin(clamp(heights[index] / (edgeHeight * 1.15 + 1), 0, 1) ** 0.62 * Math.PI), lipHeight = side * isBox * (1 - smoothstep(0, 90, edgeDistance)) * (3 * smoothstep(3, 20, edgeHeight) + edgeHeight * 0.11 * hillWave), hillScale = isBox * hillAmount(edgeHeight), xPos = index + side * 5.5 * hillScale * (1 - smoothstep(0, 46, edgeDistance)), crest = 9.5 * hillScale * taper(edgeDistance, 14), groundDrop = crest +
            (isBox *
                hillAmount(Math.max(smoothed[index], edgeHeight * (1 - smoothstep(0, 20, edgeDistance)))) *
                (5.46 +
                    1.76 * Math.sin(index / 21 + 1.3 * Math.sin(index / 67) + 1.9) +
                    1.1 * Math.sin(index / 47 + 2.4)) -
                crest) *
                smoothstep(8, 62, edgeDistance);
        (top.push({ x: xPos + lipHeight * 0.26, z: depth + heights[index] }),
            bottom.push({ x: xPos + lipHeight * 0.06, z: depth - Math.min(1, heights[index] / 2) - groundDrop }));
    }
    var outline = [...top, ...bottom.toReversed().slice(1, -1)];
    return depths ? subdivide(subdivide(outline)) : outline;
}
// Convert surface slopes into a running-shading factor with peak persistence.
function slopeShade(heights, bias) {
    var last = heights.length - 1, run = 0, peak = 0;
    return heights.map((slope, index) => {
        ;
        ((slope = (heights[Math.max(0, index - 2)] - heights[Math.min(last, index + 2)]) / 4),
            (slope = smoothstep(-0.02, 0.1, slope - bias)));
        return ((run = slope > 0.5 ? run + 1 : run * 0.9),
            (peak = Math.max(peak * 0.972, slope * (0.45 + 0.55 * Math.exp(-run / 40)))));
    });
}
// Fill a 2x-resolution stipple/shade image for the cached ground silhouette.
function shadeGround(shadeImage, { stipple }, heights, { boxFloor, pageHeight }) {
    var { width, height } = shadeImage;
    var pixels = new Uint32Array(shadeImage.data.buffer).fill(0);
    var last = heights.length - 1, smoothed = smoothTwice(heights, 7), slope = slopeShade(smoothed, boxFloor ? 0 : 0.8), profile = boxFloor
        ? smoothed.map((height, index) => Math.max(height, smoothed[clamp(index, Math.min(26, last), last - 26)]))
        : smoothed, baseline = Float64Array.from({ length: height / 2 }, (_unused, row) => row * 0.7 + row * row * 0.009 - 17 * Math.sin(row / 13) * Math.exp(-row / 60)), hills = new Float64Array(heights.length), noiseRow = new Float64Array(Math.ceil(width / 2 / 23) + 1), noiseColumn = Float64Array.from({ length: width / 2 }, (_unused, column) => {
        var position = column / 23;
        return Math.floor(position) + smoothstep(0, 1, position % 1);
    });
    for (var y = -18; y < height / 2 - 30; y++) {
        pageHeight && addHills(hills.fill(0), y, smoothed, pageHeight);
        var rowStart = (y + 30) * 2;
        for (var noiseIndex = 0; noiseIndex < noiseRow.length; noiseIndex++)
            noiseRow[noiseIndex] = 0.54 * (noise2D(noiseIndex, (y + 99) / 13, 4096) - 0.5);
        for (var x = 0; x < width; x += 2) {
            var column = clamp(x / 2 - 30, 0, last), profileHeight = profile[column];
            if (y > Math.max(profileHeight, heights[column]) + 8)
                continue;
            var aboveGround = Math.max(0, profileHeight - y), noiseOffset = interp(noiseRow, noiseColumn[x / 2]), slopeDepth = interp(slope, column + (interp(baseline, aboveGround) + noiseOffset * 46)) / (1 + (aboveGround * aboveGround) / 4500), edgeFade = 1 - smoothstep(-10, 4 + profileHeight * (boxFloor ? 0.42 : 0.8), y + noiseOffset * 12), shade = smoothstep(3, 26, profileHeight) * (0.54 * Math.max(hills[column], slopeDepth) + 0.16 * edgeFade) + 0.012;
            for (var row = rowStart; row < rowStart + 2; row++)
                for (var col = x; col < x + 2; col++)
                    pixels[row * width + col] = stipple(col, row, shade);
        }
    }
}
// Push two overlapping balls apart along their center line, returning their
// closing speed (used to decide whether a collision bursts them).
var attemptMerge = function (first, second, distance) {
    var gap = Math.hypot(first.x - second.x, first.z - second.z);
    if (!gap || gap >= distance)
        return 0;
    var nx = (first.x - second.x) / gap, nz = (first.z - second.z) / gap, approach = Math.max(0, -first.vx * nx - first.vz * nz);
    return ((first.x = second.x + nx * distance),
        (first.z = second.z + nz * distance),
        (first.vx += approach * nx),
        (first.vz += approach * nz),
        approach);
};
// Normalized polygon shapes for snowman eyes, carrot nose, and scarf pieces.
var faceInk = { a: "#3d3d3a", b: "#d97757", c: "#3d3d3a" }, leftEye = [
    [-1, 0.35],
    [-0.25, 1.1],
    [0.85, 0.75],
    [1, -0.45],
    [0.1, -1.05],
    [-0.85, -0.7],
], rightEye = [
    [-0.85, 0.85],
    [0.5, 1.05],
    [1.1, -0.1],
    [0.4, -1.05],
    [-0.95, -0.55],
], carrot = [
    [28.8, 3.3],
    [22.4, 3.4],
    [19.6, 3.5],
    [12.8, 4.3],
    [0.2, 4.7],
    [-3.1, 3],
    [-5, 0.6],
    [-4.7, -1.5],
    [0.4, -4.6],
    [7.2, -3.8],
    [23.2, -1.8],
    [28.6, -1],
], scarf = [
    {
        color: "#c66146",
        rounding: 0.28,
        corners: [
            [0.14, -0.95],
            [0.66, -0.9],
            [0.93, -2.08],
            [0.33, -2.21],
        ],
    },
    {
        color: "#d97757",
        rounding: 0.47,
        corners: [
            [-0.85, -0.57],
            [0, -0.72],
            [0.86, -0.54],
            [0.9, -1],
            [0.05, -1.21],
            [-0.88, -1.04],
        ],
    },
], HEAD_SECONDS = 0.25, faceTimings = { a: 0.55, b: -0.35, c: 1.35, d: 0.7 };
// Shading sprites are keyed by ball object and invalidated when geometry changes.
var spriteCache = new WeakMap();
/** Accumulated snow gathered by dragging a hand horizontally. @internal */
var BallStack = class {
    mass;
    way;
    back;
    halfWidth;
    height;
    depthAhead;
    lumpShift;
    strain;
    jolt;
    squash;
    drift;
    depth;
    constructor(drift) {
        ;
        ((this.mass = 0),
            (this.way = 1),
            (this.back = 0),
            (this.halfWidth = 0),
            (this.height = 0),
            (this.depthAhead = 0),
            (this.lumpShift = 0),
            (this.strain = 0),
            (this.jolt = 0),
            (this.squash = 0),
            (this.drift = drift),
            (this.depth = new Float64Array(drift.width)));
    }
    clear() {
        ;
        (this.depth.fill(0),
            (this.mass = 0),
            (this.height = 0),
            (this.halfWidth = 0));
    }
    letGo() {
        if (this.mass) {
            for (var [index, depth] of this.depth.entries())
                this.drift.add(index, Math.max(0, depth - this.drift.depth[index]), 1.2);
            this.clear();
        }
    }
    touch(point, handStep, speed) {
        var isLarge = this.mass > 40;
        if (point.z < (isLarge ? -20 : -9) || point.z > 38) {
            this.letGo();
            return;
        }
        if (!isLarge && -handStep.z > Math.abs(handStep.x) * 1.5) {
            this.dent(point);
            return;
        }
        ;
        ((point.x - this.back) * this.way < -5 && this.letGo(),
            this.mass ||
                ((this.way = handStep.x < 0 ? -1 : 1),
                    (this.back = point.x - handStep.x),
                    (this.depthAhead = Math.min(8, this.drift.depthAt(point.x + this.way * 8)))));
        var ahead = (point.x - this.back) * this.way;
        ahead > 0 && this.plow(point, ahead, Math.min(1100, speed));
    }
    dent({ x: contactX, z: contactZ }) {
        var { drift } = this;
        (drift.around(contactX, 11, (index) => {
            this.strain += 2.5 * drift.pack(index, contactZ + ((index - contactX) / 5.6) ** 4 - drift.floor[index]);
        }),
            this.strain > 80 &&
                ((this.strain = 0),
                    drift.spray(7, { x: contactX, z: contactZ + 7, vx: 0, vz: 70 }, 6, 40)));
    }
    plow({ x: pointX, z: pointZ }, distance, speed) {
        var { drift, way, halfWidth, height } = this, maxDepth = Math.max(0, Math.min(pointZ - 7, 30 - this.mass * 0.4)), cutTotal = 0;
        if ((drift.around(pointX, 12, (index) => {
            cutTotal += drift.cut(index, Math.max(0.9, maxDepth - drift.floor[index]) + (index - pointX) ** 2 * 0.22);
        }),
            (this.back = pointX),
            (this.lumpShift += distance * 0.16),
            (this.mass += cutTotal * Math.max(0, 1 - this.mass / 1100)),
            !this.mass))
            return;
        var aheadX = pointX + way * halfWidth * 1.8;
        this.depthAhead +=
            (Math.min(8, drift.depthAt(aheadX + way * 4)) - this.depthAhead) * distance * 0.03;
        var sprayMass = this.mass * distance * 0.035 * clamp((speed - 450) / 650, 0, 1) ** 2;
        if (((this.mass -= sprayMass),
            drift.spray(sprayMass, { x: pointX + way * halfWidth, z: height, vx: way * speed * 0.6, vz: 70 + speed * 0.2 }, 4, 40),
            way > 0 ? aheadX > drift.width : aheadX < 0)) {
            ;
            ((aheadX = way > 0 ? drift.width : 0),
                (sprayMass = Math.min(this.mass, distance * (3 + this.mass / Math.max(8, (aheadX - pointX) * way)))));
            ((this.mass -= sprayMass),
                drift.spray(sprayMass, {
                    x: aheadX + way * 10,
                    z: height * 0.35,
                    vx: way * Math.min(150, 30 + speed / 2),
                    vz: 0,
                }, 6, 14));
        }
        if (((this.strain += cutTotal + (distance * this.mass) / 250), this.strain > 80)) {
            var joltScale = 0.3 + Math.min(0.7, this.mass / 900);
            ((this.strain = Math.random() * 45),
                (this.jolt = 1),
                drift.spray(5 + joltScale * 12, {
                    x: pointX + way * halfWidth * 1.4,
                    z: height * 0.9 + 1,
                    vx: way * (speed * 1.15 + 30),
                    vz: 75,
                }, 3, 25));
        }
        this.mass < 0.01 && this.clear();
    }
    shape(step) {
        if (((this.jolt *= Math.exp(-14 * step)),
            (this.squash += (this.jolt - this.squash) * (1 - Math.exp(-30 * step))),
            !this.mass))
            return !1;
        var { drift, way } = this, massFactor = Math.min(1, this.mass / 30), spread = Math.sqrt(this.mass * 0.2);
        ((this.height =
            (this.depthAhead * 0.75 * massFactor + spread) * (1 - 0.1 * this.squash)),
            (this.halfWidth = (4 * massFactor + spread * 1.25) * (1 + 0.08 * this.squash)));
        var centerX = this.back + way * (2 + this.halfWidth);
        return (this.depth.fill(0),
            drift.around(centerX, this.halfWidth, (index) => {
                var bell = Math.max(0, 1 - Math.abs((index - centerX) / this.halfWidth) ** 2.3) **
                    0.6, offset = (index - centerX) * way - this.lumpShift, wave = Math.abs(Math.sin(offset / 3.7 + Math.sin(offset / 7.3))), waveFine = Math.abs(Math.sin(offset / 1.45 + 1.7 * Math.sin(offset / 4.1))), lump = (1.9 * wave + 0.8 * waveFine - 1.5) * Math.min(1, spread / 7);
                this.depth[index] =
                    (this.height * bell + lump * Math.sqrt(bell)) *
                        taper(Math.min(index, drift.width - 1 - index), 12);
            }),
            this.squash > 0.01);
    }
};
/** A collapsing snowman that falls, splashes, and heaps its mass into snow. @internal */
var SlumpedSnowman = class {
    slumped;
    secondsLanded;
    fallSpeed;
    balls;
    middle;
    radius;
    reach;
    drift;
    pile;
    ground;
    constructor(balls, drift, pile) {
        ;
        ((this.slumped = 0), (this.secondsLanded = 0), (this.fallSpeed = 0));
        var span = balls[balls.length - 1].x - balls[0].x, launchLean = clamp(balls[0].vx, -300, 300) / 9;
        ((this.balls = balls.map((ball) => ({ ...ball }))),
            (this.middle = clamp(balls[0].x + span + launchLean, 44, drift.width - 44)),
            (this.radius = Math.max(...balls.map(radiusOf))),
            (this.reach = this.radius * 3.2),
            (this.drift = drift),
            (this.pile = pile),
            (this.ground = this.topAt(this.middle)));
    }
    topAt(x) {
        var pileDepth = this.pile.depth[Math.round(x)] || 0;
        return pileDepth + lerp(this.drift.depthAt(x), 7, Math.min(1, pileDepth / 30));
    }
    step(step) {
        var { balls: snowmanBalls } = this;
        if (!this.secondsLanded) {
            if (snowmanBalls[0].z - radiusOf(snowmanBalls[0]) > this.topAt(snowmanBalls[0].x) + 2) {
                this.fallSpeed += 1100 * step;
                for (var ball of snowmanBalls)
                    ball.z -= this.fallSpeed * step;
                return !0;
            }
            this.splash();
        }
        this.secondsLanded += step;
        var secondsDown = this.secondsLanded, slumpCurve = 1 - (1 + 7.8 * secondsDown) * Math.exp(-9 * secondsDown), weightedRadius = snowmanBalls.reduce((total, ball, index) => total + radiusOf(ball) * 0.85 ** index, 0);
        return (this.heap(weightedRadius * (slumpCurve - this.slumped)), (this.slumped = slumpCurve), secondsDown < 1);
    }
    splash() {
        var { middle, radius } = this;
        for (var side of [-1, 1]) {
            var spraySpec = {
                x: middle + side * radius * 1.3,
                z: this.topAt(middle) + radius * 0.8,
                vx: side * 520,
                vz: 560,
            };
            this.drift.spray(radius * 26, spraySpec, 8, 170);
        }
    }
    heap(volume) {
        var { drift, pile, middle, reach } = this;
        drift.around(middle, reach, (index) => {
            var spread = volume *
                (1 - ((index - middle) / reach) ** 2) ** 2 *
                taper(Math.min(index, drift.width - 1 - index), 40), onPile = spread * smoothstep(8, 22, pile.depth[index]), onDrift = 1 - smoothstep(38, 60, drift.depth[index]);
            (pile.add(index, onPile), drift.add(index, (spread - onPile) * onDrift, 0.6));
        });
    }
}, handParams = { a: 2, b: 2 },
/** Short drag/tug offset applied when pulling a snowman by its base. @internal */
Tug = class {
    seconds;
    lean;
    atEnd;
    stack;
    from;
    giveX;
    pointerFrom;
    constructor(stack, ball) {
        ;
        ((this.seconds = 0),
            (this.lean = 0),
            (this.atEnd = !1),
            (this.stack = stack),
            (this.from = { x: ball.x, z: ball.z }),
            (this.giveX = Math.min(handParams.a * 0.75, radiusOf(ball) / 2)));
    }
    isOver() {
        return this.atEnd || this.seconds > 0.06;
    }
    step(step, pointer, width) {
        var { from } = this;
        this.pointerFrom ??= pointer;
        var dx = pointer.x - this.pointerFrom.x, dz = pointer.z - this.pointerFrom.z;
        (this.seconds || Math.abs(dx) > handParams.a || Math.abs(dz) > handParams.b) &&
            (this.seconds += step);
        var sway = Math.tanh(dx / handParams.a);
        var targetX = from.x + sway * this.giveX;
        return ((this.lean = -sway * 0.26),
            (this.atEnd = this.seconds > 0 && Math.min(targetX, width - targetX) < 70),
            { x: targetX, z: from.z + clamp(dz, -handParams.b, handParams.b) });
    }
}, NATIVE_MAX = 5300;
/** Maximum mass of a single snowball; heavier balls plop into a heap. @internal */
var Balls = class {
    all;
    plops;
    ploppedInHand;
    pushWay;
    drift;
    pile;
    pushed;
    tug;
    held;
    constructor(drift, pile) {
        ;
        ((this.all = []),
            (this.plops = []),
            (this.ploppedInHand = !1),
            (this.pushWay = 1),
            (this.drift = drift),
            (this.pile = pile));
    }
    takeFrom(other) {
        this.all = other.all;
        var widthShift = this.drift.width - other.drift.width, span = Math.max(1, other.drift.width - 80);
        for (var ball of this.all)
            ball.x += widthShift * clamp((ball.x - 40) / span, 0, 1);
    }
    make(spec, mass, flatness) {
        var ball = {
            ...spec,
            mass: mass,
            angle: Math.random() * 6,
            flatness: flatness,
            secondsAsHead: 0,
            gaze: { x: 0, z: 0 },
        };
        return (this.all.push(ball) > 12 && this.burst(this.all[0], 0), ball);
    }
    near({ x: targetX, z: targetZ }, margin) {
        return this.all.findLast((ball) => Math.hypot(ball.x - targetX, ball.z - targetZ) < radiusOf(ball) + margin);
    }
    isSlumpingAt(x) {
        return this.plops.some((plop) => Math.abs(plop.middle - x) < plop.radius * 4);
    }
    push(ball, way) {
        ;
        ((this.pushed = ball), (this.pushWay = way));
    }
    hold(ball) {
        ;
        ((this.tug = this.tugOn(ball)), (this.held = ball), clearSupports(0, this.all, ball));
    }
    isPlanted(ball) {
        return ball !== this.held && this.carries(ball);
    }
    drop() {
        ;
        ((this.ploppedInHand = !1),
            this.held && this.held.mass < 20 && this.burst(this.held, 0),
            (this.held = void 0));
    }
    sinkWithPile(pileDepths) {
        var sinks = this.all.map((ball) => {
            var [base] = stackOf(ball), index = Math.round(base.x);
            if (!base.grounded || !this.drift.has(index))
                return 0;
            var bottom = Math.min(base.z - radiusOf(base), pileDepths[index]);
            return Math.max(0, bottom - this.pile.depth[index]);
        });
        for (var [index, ball] of this.all.entries())
            ball.z -= sinks[index];
    }
    wobbleHeads(strength) {
        for (var ball of this.all)
            ball.secondsAsHead &&
                !ball.carried &&
                !ball.riding &&
                (ball.riding = { lean: strength * 0.1, seconds: -0.36 });
    }
    followHand(pointer, hand, delta) {
        var candidate = this.pushed;
        if (candidate) {
            var radius = radiusOf(candidate), inDepth = pointer.z > -20 && pointer.z < candidate.z + radius + 40, inReach = Math.abs((candidate.x - pointer.x) * this.pushWay + 10) < radius + 32;
            if (!this.held && candidate.mass && candidate.z > -6 && inDepth && inReach)
                return;
            this.pushed = void 0;
        }
        if (this.held || Math.abs(delta.x) <= Math.abs(delta.z) || pointer.z < -9)
            return;
        var way = Math.sign(delta.x), pushBall = this.all.find((ball) => {
            var radius = radiusOf(ball), ahead = (ball.x - hand.x) * way;
            return (!ball.on &&
                !this.carries(ball) &&
                ball.grounded &&
                pointer.z > ball.z - radius - 20 &&
                pointer.z < ball.z + radius &&
                ahead > 0 &&
                ahead < radius + 3 + Math.abs(delta.x));
        });
        this.push(pushBall, way);
    }
    step(step, pointer, groundWidth) {
        var positions = this.all.map(({ x, z }) => ({ x: x, z: z }));
        (!this.held && !this.tug?.seconds && (this.tug = void 0),
            (this.tug ??= this.held && this.tugOn(this.held)));
        var targetPoint = this.tug?.step(step, pointer, this.drift.width) ?? pointer, substeps = Math.ceil(step * 240);
        for (var substep = 0; substep < substeps; substep++)
            for (var ball of this.all)
                ball.mergingInto?.mass
                    ? transferMass(ball, ball.mergingInto, step / substeps)
                    : ball.mass &&
                        (ball === this.held || !(ball.carried ?? ball.riding)) &&
                        ((ball.mergingInto = void 0), this.move(ball, step / substeps, targetPoint, groundWidth));
        this.stepPlops(step);
        var changed = this.all.some((ball, index) => ball.flatness > 0.01 ||
            !!(ball.mergingInto ?? ball.carrying ?? ball.riding) ||
            Math.hypot(ball.x - positions[index].x, ball.z - positions[index].z) > step);
        ((this.all = this.all.filter((ball) => ball.mass && (ball.z > -1200 || stackOf(ball)[0] === this.held))),
            settleStacks(step, this.all),
            stepRiding(step, this.all, this.held),
            clearSupports(step, this.all, this.held, this.tug?.lean));
        for (var ball of this.all)
            ball.grounded &&
                this.isPlanted(ball) &&
                this.pile.spare(ball.x, radiusOf(ball) + 8, ball.z - radiusOf(ball) - 1);
        for (ball of this.all) {
            var isSupported = ball.on && !this.carries(ball), headSeconds = isSupported && (ball.secondsAsHead > 0 || radiusOf(stackOf(ball)[0]) >= 10.5)
                ? Math.min(2.2, ball.secondsAsHead + step)
                : 0;
            if (((changed ||= headSeconds !== ball.secondsAsHead),
                (ball.secondsAsHead = headSeconds),
                (ball.secondsFaceless =
                    (ball.wedged && Math.hypot(ball.vx, ball.vz) < 25) || (isSupported && !headSeconds)
                        ? (ball.secondsFaceless ?? 0) + step
                        : 0),
                (ball.hasScarf = headSeconds > 0 && (!!ball.on?.on || ball.hasScarf)),
                headSeconds && ball.on)) {
                ball.mass += Math.max(0, ball.on.mass * 0.45 - ball.mass) * 7 * step;
                var gazeY = ball.z + radiusOf(ball) / 4, gazeDx = clamp((pointer.x - ball.x) / 60, -1, 1) - ball.gaze.x, gazeDz = clamp((pointer.z - gazeY) / 70, -1, 1) - ball.gaze.z;
                ((changed ||= Math.hypot(gazeDx, gazeDz) > 0.02),
                    (ball.gaze.x += gazeDx * 9 * step),
                    (ball.gaze.z += gazeDz * 9 * step));
            }
        }
        return changed || this.plops.length > 0;
    }
    countNewSnowman() {
        var fresh = this.all
            .filter((ball) => ball.secondsAsHead > 0.5)
            .map(stackOf)
            .find((stack) => !stack.some((ball) => ball.counted));
        for (var ball of fresh ?? [])
            ball.counted = !0;
        return !!fresh;
    }
    snowmen() {
        return this.all.filter((ball) => ball.on && ball.secondsAsHead).map(stackOf);
    }
    tugOn(ball) {
        var stack = this.snowmen().find((candidate) => candidate.slice(0, -1).includes(ball));
        return stack && new Tug(stack, ball);
    }
    stepPlops(step) {
        this.tug?.isOver() && (this.plop(this.tug.stack), (this.tug = void 0));
        for (var ball of this.all.filter((candidate) => !this.carries(candidate))) {
            var stack = stackOf(ball), tooLarge = ball.on &&
                ball.on !== this.held &&
                radiusOf(ball) > radiusOf(ball.on) * 1.2 &&
                ball.on.mass > 0, faceless = (ball.secondsFaceless ?? 0) > 0.1;
            (stack.length > 3 || tooLarge || faceless) && this.plop(stack);
        }
        for (stack of this.snowmen())
            this.drift.has(Math.round(stack[0].x)) || this.plop(stack);
        for (var heavy of this.all.filter((candidate) => candidate.mass >= NATIVE_MAX))
            ((heavy.mass = NATIVE_MAX), heavy.grounded && !this.carries(heavy) && this.plop([heavy]));
        this.plops = this.plops.filter((plop) => plop.step(step));
    }
    plop(stack) {
        var alive = stack.filter((ball) => ball.mass);
        alive.length && this.plops.push(new SlumpedSnowman(alive, this.drift, this.pile));
        for (var ball of alive)
            ((ball.mass = 0),
                ball === this.held &&
                    ((this.held = void 0), (this.ploppedInHand = !0)));
    }
    carries(ball) {
        return this.all.some((candidate) => candidate.on === ball);
    }
    reachAbove(ball) {
        var carried = this.all.find((candidate) => candidate.carried && candidate.on === ball);
        return carried ? stackDist(ball, carried) + this.reachAbove(carried) : radiusOf(ball);
    }
    move(ball, step, target, groundWidth) {
        var { drift } = this, { x: startX, z: startZ } = ball, radius = radiusOf(ball), isHeld = ball === this.held;
        if (((ball.grounded = !1), isHeld)) {
            var spring = 1700 / (1 + ball.mass / 600), damping = 1.7 * Math.sqrt(spring);
            ((ball.vx += ((target.x - ball.x) * spring - ball.vx * damping) * step),
                (ball.vz += ((target.z - ball.z) * spring - ball.vz * damping) * step));
        }
        else if (ball === this.pushed) {
            spring = 1500 / (1 + ball.mass / 1500);
            var pushReach = Math.max(0, (target.x - ball.x) * this.pushWay + radius + 3);
            ball.vx += (this.pushWay * pushReach * spring - ball.vx * 1.8 * Math.sqrt(spring)) * step;
        }
        else
            ball.vx -= ball.vx * 0.5 * step;
        ((ball.vz -= 1500 * step),
            (ball.x += ball.vx * step),
            (ball.z += ball.vz * step),
            (ball.flatness *= 1 - 7 * step),
            isHeld &&
                ball.mass < 230 &&
                Math.abs(ball.z) < 26 &&
                drift.around(ball.x, 22, (index) => {
                    ball.mass += drift.cut(index, drift.depth[index] - 60 * step * (1 - ((index - ball.x) / 22) ** 2), 0.4);
                }));
        var column = Math.round(ball.x);
        if (drift.has(column) && startZ > drift.floor[column] - 3)
            this.meetDrift(ball, column, step, { x: startX, z: startZ });
        else {
            let stackHeight = this.reachAbove(ball) - radius, clampToEdges = ({ x: candidateX, z: candidateZ }) => ({
                x: clamp(candidateX, 11, drift.width - 12),
                z: clamp(candidateZ, 14 - groundWidth - stackHeight, -14),
            });
            var inBounds = (candidate) => clampToEdges(candidate).x === candidate.x && clampToEdges(candidate).z === candidate.z;
            (isHeld &&
                inBounds(ball) &&
                !inBounds({ x: startX, z: startZ }) &&
                Object.assign(ball, { x: startX, z: startZ, vx: 0, vz: 0 }),
                attemptMerge(ball, clampToEdges(ball), radius + 13) > 470 && !isHeld && !ball.carrying && this.burst(ball, 0));
        }
        ;
        (this.meetOthers(ball, startX, step),
            ball.carrying ||
                (ball.angle +=
                    ((ball.x - startX) / Math.max(radius, 6)) * (ball.grounded ? 1 : 0.15)));
    }
    meetDrift(ball, column, step, previous) {
        var { drift } = this, radius = radiusOf(ball), notHeld = ball !== this.held, horizontalOffset = Math.abs(ball.x - previous.x), groundTop = drift.floor[column] + drift.packedDepth(column) + radius - 1, landingDepth = Math.min(this.pile.depth[column], Math.max(0, previous.z - groundTop) + horizontalOffset * 1.2), targetZ = groundTop + (ball.on ? 0 : landingDepth);
        if (ball === this.pushed) {
            var pushSlope = Math.min(1, drift.depthAt(ball.x + this.pushWay * (radius + 2)) / 7);
            ball.mass += horizontalOffset * (3 - 2.2 * pushSlope) * Math.max(0, 1 - ball.mass / 2500);
        }
        if (ball.z < targetZ) {
            if (((ball.z = targetZ), (ball.grounded = !0), isSliding(ball))) {
                var slideVolume = ((horizontalOffset * 4) / radius) * Math.max(0, 1 - ball.mass / 6e3);
                drift.around(ball.x, radius, (index) => {
                    ball.mass += this.pile.take(index, slideVolume * (1 - ((index - ball.x) / radius) ** 2));
                });
            }
            if (notHeld && !ball.carrying && ball.vz < -470) {
                this.burst(ball, 0.45);
                return;
            }
            if (((ball.vz = 0), notHeld)) {
                var slope = drift.floor[Math.min(drift.width - 1, column + 1)] -
                    drift.floor[Math.max(0, column - 1)];
                ball.vx -= clamp(ball.vx, -90 * step, 90 * step) + slope * 400 * step;
            }
        }
        var sliding = isSliding(ball), cutTotal = 0;
        (drift.around(ball.x, radius, (index) => {
            var depth = ball.z - Math.sqrt(Math.max(0, radius ** 2 - (index - ball.x) ** 2)) - drift.floor[index];
            sliding ? (cutTotal += drift.cut(index, Math.max(0.25, depth - 1), 0.5)) : drift.pack(index, depth + 1.5);
        }),
            (ball.vx *= ball.mass / (ball.mass + cutTotal)),
            (ball.mass += cutTotal));
    }
    meetOthers(ball, startX, step) {
        var notHeld = ball !== this.held, previousSupport = ball.on && ball.on !== this.held ? this.held : void 0;
        ball.on = void 0;
        var wedged = !1;
        for (var other of this.all) {
            var dx = ball.x - other.x, dz = ball.z - other.z, distance = Math.hypot(dx, dz), contactDistance = stackDist(ball, other);
            if (!(other === ball ||
                other === previousSupport ||
                !ball.mass ||
                !other.mass ||
                other.carried ||
                other.carrying?.held ||
                other.mergingInto ||
                distance >= contactDistance ||
                dz < -distance / 2)) {
                if (notHeld &&
                    other !== this.held &&
                    !ball.carrying &&
                    !other.carrying &&
                    Math.hypot(ball.vx - other.vx, ball.vz - other.vz) > 470) {
                    ;
                    (this.burst(other, 0), this.burst(ball, 0));
                    return;
                }
                this.shove(ball, other, contactDistance - distance) ||
                    (attemptMerge(ball, other, contactDistance),
                        (wedged ||= notHeld && dz > 0),
                        notHeld &&
                            dz > 0.6 * distance &&
                            !this.carries(other) &&
                            !other.wedged &&
                            ((ball.x = startX - dx * 6 * step), (ball.vx = 0), (ball.vz = 0), (ball.on = other)));
            }
        }
        ball.wedged = wedged && !ball.on && !ball.grounded;
    }
    shove(ball, other, overlap) {
        var verticalGap = ball.z - radiusOf(ball) - (other.z - radiusOf(other));
        if (!(Math.abs(verticalGap) < Math.min(radiusOf(ball), radiusOf(other)) * 0.9) ||
            (!ball.grounded && !other.grounded))
            return !1;
        var direction = ball.x < other.x ? -1 : 1, muchHeavier = ball.mass > other.mass * 3, isActive = ball === this.held || ball === this.pushed, otherPlanted = this.isPlanted(other);
        if ((otherPlanted && ball === this.pushed && (this.pushed = void 0),
            muchHeavier &&
                !ball.carrying &&
                !otherPlanted &&
                other !== this.held &&
                ball.vx * direction < (isActive ? -20 : -90)))
            return ((other.mergingInto = ball),
                (other.on = void 0),
                this.drift.spray(14, { x: other.x, z: other.z + 4, vx: ball.vx * 0.6, vz: 80 }, 4, 45),
                !0);
        var massRatio = other.mass > ball.mass * 3 ? 1 : other.mass / (ball.mass + other.mass), share = muchHeavier ? 0 : massRatio, closingSpeed = 0;
        ((share = otherPlanted === this.isPlanted(ball) ? share : Number(otherPlanted)),
            (closingSpeed = Math.min(0, (ball.vx - other.vx) * direction)));
        return ((ball.x += direction * overlap * share),
            (other.x -= direction * overlap * (1 - share)),
            (ball.vx -= direction * closingSpeed * share),
            (other.vx += direction * closingSpeed * (1 - share)),
            !0);
    }
    burst(ball, heapShare) {
        var radius = radiusOf(ball);
        (heapShare && this.drift.heap(ball.mass * heapShare, ball.x, radius * 2.1, 1.2),
            this.drift.spray(ball.mass * (1 - heapShare), { x: ball.x, z: ball.z + 2, vx: ball.vx / 2, vz: 110 }, radius, 170),
            (ball.mass = 0));
    }
},
/**
 * Top-level snowball/snowman physics simulation.
 *
 * @remarks
 * Call {@link Simulation.point} when the pointer moves, {@link Simulation.grab}
 * to pick up snow, and {@link Simulation.step} once per frame. The simulation
 * owns a {@link Drift} bank and `PileManager.onBox` depth field supplied by the
 * caller, so snow thrown by bursting balls lands back in the scene.
 *
 * @public
 */
Simulation = class {
    pointer;
    lastPointer;
    hand;
    speed;
    gathered;
    drift;
    pile;
    bank;
    balls;
    constructor(drift, pile) {
        ;
        ((this.pointer = { x: 0, z: 1e3 }),
            (this.lastPointer = this.pointer),
            (this.hand = this.pointer),
            (this.speed = 0),
            (this.gathered = 0),
            (this.drift = drift),
            (this.pile = pile),
            (this.bank = new BallStack(drift)),
            (this.balls = new Balls(drift, pile)));
    }
    point(pointer, isDown) {
        ;
        ((this.pointer = pointer),
            isDown &&
                (this.bank.letGo(),
                    (this.balls.pushed = void 0),
                    (this.hand = pointer),
                    (this.lastPointer = pointer)));
    }
    isOverBall() {
        return !!this.balls.near(this.pointer, 0);
    }
    ballUnderFinger() {
        var { x: pointerX, z: pointerZ } = this.pointer, distance = (ball) => Math.max(0, Math.hypot(ball.x - pointerX, ball.z - pointerZ) - radiusOf(ball));
        return this.balls.all
            .toSorted((first, second) => distance(first) - distance(second) || second.z - first.z)
            .find((ball) => distance(ball) < 14);
    }
    canGrab() {
        var { pointer, balls, drift } = this, deepEnough = [-20, 0, 20].some((offset) => drift.depthAt(pointer.x + offset) > Math.max(1.5, pointer.z - 12));
        return !!(balls.near(pointer, 5) ?? balls.pushed) || (pointer.z > -4 && deepEnough);
    }
    grab() {
        var { pointer, balls } = this;
        (this.bank.letGo(),
            balls.hold((balls.near(pointer, 5) && this.ballUnderFinger()) ??
                balls.pushed ??
                balls.make({ ...pointer, vx: 0, vz: 0 }, 0.01, 0)));
    }
    step(rawStep, groundWidth) {
        var { pointer, lastPointer, hand, drift, bank, balls, } = this, step = clamp(rawStep, 0.002, 1 / 30), dx = pointer.x - hand.x, delta = {
            x: dx *
                (bank.mass && dx * bank.way > 0
                    ? 1 - Math.exp(-step / (0.008 + bank.mass / 16e3))
                    : 1),
            z: pointer.z - hand.z,
        }, pointerSpeed = Math.hypot(pointer.x - lastPointer.x, pointer.z - lastPointer.z) / step;
        if (((this.speed += (Math.min(1500, pointerSpeed) - this.speed) * 20 * step),
            (this.lastPointer = pointer),
            balls.followHand(pointer, hand, delta),
            balls.held ?? balls.pushed ?? (balls.ploppedInHand || balls.isSlumpingAt(pointer.x))))
            bank.letGo();
        else if (!balls.near(pointer, 8)) {
            var substeps = Math.ceil(Math.hypot(delta.x, delta.z) / 2);
            for (var substep = 1; substep <= substeps; substep++) {
                var stepVec = { x: delta.x / substeps, z: delta.z / substeps };
                bank.touch({ x: hand.x + stepVec.x * substep, z: hand.z + stepVec.z * substep }, stepVec, this.speed);
            }
        }
        ;
        (this.gather(delta),
            (this.hand = { x: hand.x + delta.x, z: pointer.z }),
            bank.mass > 300 && this.speed < 600 && this.curl());
        var changed = balls.step(step, pointer, groundWidth);
        drift.stepCrumbs(step, {
            ...this.hand,
            vx: clamp(delta.x / step, -900, 900),
            vz: clamp(delta.z / step, -900, 900),
        });
        var bankChanged = bank.shape(step), driftChanged = drift.round(step), moving = bank.mass > 0 && Math.abs(dx) > 0.05;
        return changed || bankChanged || driftChanged || moving || drift.crumbs.length > 0;
    }
    gather(delta) {
        if (Math.abs(delta.x) < 0.05)
            return;
        var { pointer, drift, pile, bank, balls } = this, way = Math.sign(delta.x), depthAt = (offset) => pile.depth[clamp(Math.round(pointer.x + way * offset), 0, pile.width - 1)], onGround = drift.has(pointer.x) && pointer.z > -10 && Math.max(depthAt(12), depthAt(40)) > pointer.z - 22, activeBall = balls.pushed ?? balls.held ?? balls.near(pointer, 30), plantedAhead = balls.all.some((ball) => {
            var ahead = (ball.x - pointer.x) * way;
            return ahead > 0 && ahead < 110 && balls.isPlanted(ball);
        });
        if (activeBall ||
            balls.ploppedInHand ||
            balls.isSlumpingAt(pointer.x) ||
            plantedAhead ||
            !onGround ||
            this.speed > 600 ||
            this.gathered * way < 0)
            this.gathered = 0;
        else if ((Math.abs(delta.z) <= Math.abs(delta.x) * 1.5 && (this.gathered += delta.x),
            Math.abs(this.gathered) >= 44)) {
            var mass = Math.max(bank.mass + 40, 90 + Math.min(110, depthAt(40) * 10)), spec = {
                x: pointer.x + way * 10,
                z: depthAt(10) + radiusOf({ mass: mass }) + 1,
                vx: way * this.speed,
                vz: 0,
            };
            (balls.push(balls.make(spec, mass, 1), way), bank.clear(), (this.gathered = 0));
        }
    }
    curl() {
        var { drift, bank, balls } = this, span = 2 + bank.halfWidth, spec = { x: bank.back + bank.way * span, z: 7.5, vx: bank.way * this.speed, vz: 0 };
        (balls.push(balls.make(spec, bank.mass + 90, 1), bank.way),
            drift.around(bank.back + (bank.way * (span - 6)) / 2, (span + 6) / 2, (index) => drift.cut(index, 0.9)),
            bank.clear());
    }
}, oldRepaintTolerance = 0.15;
/**
 * Cached stippled ground/shadow sheet keyed by a depth profile.
 *
 * @remarks
 * Repaints only when the profile changes by more than the tolerance in
 * {@link SNOW_PERF} (`boxRepaintTolerance` or `groundRepaintTolerance`), and
 * hides itself when no column is tall enough to need a head.
 *
 * @public
 */
var PaintedDepth = class {
    sheet;
    shadow;
    shade;
    painted;
    showing;
    constructor() {
        ;
        ((this.sheet = new OffscreenCanvas(1, 1).getContext("2d")),
            (this.shadow = new OffscreenCanvas(1, 1).getContext("2d", {
                willReadFrequently: !0,
            })),
            (this.shade = new ImageData(1, 1)),
            (this.painted = new Float64Array()),
            (this.showing = !1));
    }
    hasChanged(heights, options) {
        return hasTallHead(heights) ? !this.showing || this.isStale(heights, options) : this.showing;
    }
    draw(ctx, lookBundle, heights, options) {
        var { sheet } = this;
        ((this.showing = hasTallHead(heights)),
            sheet &&
                this.showing &&
                (this.isStale(heights, options) &&
                    ((this.painted = heights.slice()), this.repaint(lookBundle, heights, options)),
                    (ctx.imageSmoothingEnabled = ctx.getTransform().a !== 2),
                    ctx.drawImage(sheet.canvas, -30, -30, sheet.canvas.width / 2, sheet.canvas.height / 2)));
    }
    isStale(heights, options) {
        var { painted } = this, tolerance = options.boxFloor ? SNOW_PERF.boxRepaintTolerance : SNOW_PERF.groundRepaintTolerance;
        return (heights.length !== painted.length || heights.some((height, index) => Math.abs(height - painted[index]) > tolerance));
    }
    repaint(lookBundle, heights, options) {
        var { sheet, shadow } = this;
        if (!sheet || !shadow)
            return;
        var width = heights.length + 60, height = (Math.ceil((Math.max(...heights) + 8) / 30) + 1) * 30;
        if (this.shade.width !== width * 2 || this.shade.height !== height * 2) {
            this.shade = new ImageData(width * 2, height * 2);
            for (var { canvas } of [sheet, shadow])
                ((canvas.width = width * 2), (canvas.height = height * 2));
        }
        ;
        (shadeGround(this.shade, lookBundle, heights, options), shadow.putImageData(this.shade, 0, 0));
        var outline = groundOutline(hillNoise(heights, options.boxFloor ? 38 : 68.4), options.boxFloor);
        (sheet.setTransform(2, 0, 0, 2, 60, 60),
            (sheet.globalCompositeOperation = "source-over"),
            sheet.clearRect(-30, -30, width, height),
            sheet.beginPath());
        for (var { x, z } of outline)
            sheet.lineTo(x, z);
        ((sheet.fillStyle = lookBundle.look.body),
            sheet.fill(),
            (sheet.globalCompositeOperation = "source-atop"),
            sheet.drawImage(shadow.canvas, -30, -30, width, height),
            drawOutline(sheet, lookBundle.look));
    }
},
/** Small drifting snow motes lifted off deep snow banks. @public */
Wisps = class {
    all;
    constructor() {
        this.all = [];
    }
    step(heights, rawStep, phase) {
        var clampedStep = Math.min(rawStep, 0.05), peakHeight = maxOf(heights), spawnRate = peakHeight > 28 ? smoothstep(-0.3, 1, Math.sin(phase * 0.9)) : 0;
        for (var spawnsLeft = clampedStep * 18 * spawnRate; Math.random() < spawnsLeft; spawnsLeft--) {
            var index = Math.max(0, Math.floor(heights.indexOf(peakHeight) - Math.random() * 16));
            this.all.push({
                x: index,
                z: heights[index] + 1,
                vx: 22 + Math.random() * 36,
                vz: 2 + Math.random() * 12,
                secondsLeft: 0.6 + Math.random() * 1.7,
                seed: Math.random(),
            });
        }
        this.all = this.all.filter((wisp) => ((wisp.vz -= 13 * clampedStep),
            (wisp.x += wisp.vx * clampedStep),
            (wisp.z += wisp.vz * clampedStep),
            (wisp.secondsLeft -= clampedStep),
            wisp.secondsLeft > 0));
    }
    draw(ctx, color, alpha) {
        ctx.fillStyle = color;
        for (var { x, z, secondsLeft, seed } of this.all)
            ((ctx.globalAlpha = Math.min(0.9, secondsLeft) * alpha),
                drawFlake(ctx, x, z, 0.54 * 2 ** (1.6 * seed), seed * 7, secondsLeft * (seed - 0.5) * 8.4, 1.3));
        ctx.globalAlpha = 1;
    }
};
// Preserve warm-up hook used by host runtimes that compile idle functions lazily.
(globalThis.__idleCompile ??= []).push(() => [attemptMerge]);
export { radiusOf, themeLook, rightEye, drawBall, drawBalls, drawOutline, makeLook, isNear, scarf, drawHeads, PaintedDepth, carrot, drawCrumbs, Simulation, leftEye, Wisps, mergeGroundDepths };

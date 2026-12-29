// @ts-nocheck
/**
 * @module snow/ground
 * @packageDocumentation
 *
 * Noise, shape primitives, depth fields, and DOM layout measurement for the
 * snow ground and composer bank.
 *
 * Two independent snow fields are managed by {@link PileManager}:
 * - `onBox`: a narrow {@link Drift}/`DepthField` resting on the composer card.
 * - `ground`: a full-page `DepthField` whose height comes from the viewport's
 *   available space below page content.
 *
 * Depth columns are stored in CSS pixels; `x` is horizontal and `depth` is
 * measured upward from each field's floor.
 */

import { SNOW_PERF } from './perf';
import { clamp, lerp } from './stubs';
/** Deterministic integer hash returning a float in `[0, 1)`. @public */
function hash(valueA, valueB) {
    let hashValue = (Math.imul(valueA, 374761393) + Math.imul(valueB, 668265263)) | 0;
    hashValue = Math.imul(hashValue ^ (hashValue >>> 13), 0x4bf19f61);
    return ((hashValue ^ (hashValue >>> 16)) >>> 0) / 2 ** 32;
}
/** Cubic Hermite ramp from 0 to 1 between `edgeStart` and `edgeEnd`. @public */
function smoothstep(edgeStart, edgeEnd, value) {
    const normalizedValue = clamp((value - edgeStart) / (edgeEnd - edgeStart), 0, 1);
    return normalizedValue * normalizedValue * (3 - 2 * normalizedValue);
}
/** Signed 1D value noise in `[-1, 1]`, deterministically seeded. @public */
function noise1D(position, seed) {
    const leftIndex = Math.floor(position);
    const leftValue = hash(leftIndex, seed);
    const rightValue = hash(leftIndex + 1, seed);
    const blend = smoothstep(0, 1, position - leftIndex);
    return (leftValue + (rightValue - leftValue) * blend) * 2 - 1;
}
/** Smooth 2D value noise in `[0, 1]` with a periodic wrap size. @public */
function noise2D(xPosition, yPosition, wrapSize) {
    const xIndex = Math.floor(xPosition);
    const yIndex = Math.floor(yPosition);
    const xBlend = smoothstep(0, 1, xPosition - xIndex);
    const sampleAtY = (yGridIndex) => hash(xIndex % wrapSize, yGridIndex % wrapSize) * (1 - xBlend) +
        hash((xIndex + 1) % wrapSize, yGridIndex % wrapSize) * xBlend;
    const bottomValue = sampleAtY(yIndex);
    const topValue = sampleAtY(yIndex + 1);
    const yBlend = smoothstep(0, 1, yPosition - yIndex);
    return bottomValue + (topValue - bottomValue) * yBlend;
}
// Turn a snow area into a random grain shape/size descriptor; tiny areas are skipped.
function grainInfo(area) {
    if (area < 2)
        return undefined;
    return {
        shape: Math.floor(Math.random() * 12),
        size: Math.sqrt(area) * 1.55 * 2 ** (0.35 * (2 * Math.random() - 1)),
    };
}
/** Draw one irregular snow grain, using a fast `fillRect` for sub-pixel grains. @public */
function drawGrain(context, xPosition, yPosition, alpha, { shape, size }) {
    const grainRadius = alpha * size;
    if (grainRadius < 1.5) {
        context.fillRect(xPosition, yPosition, grainRadius, grainRadius);
        return;
    }
    context.beginPath();
    for (let angle = 0; angle < 2 * Math.PI; angle += 0.3) {
        let wobble = 1;
        for (const harmonic of [2, 3, 5]) {
            wobble += (0.2 / harmonic) * Math.sin(harmonic * angle + hash(shape, harmonic) * 7);
        }
        const radius = grainRadius * 0.56 * wobble;
        context.lineTo(xPosition + Math.cos(angle) * radius, yPosition + Math.sin(angle) * radius);
    }
    context.fill();
}
/** Draw a 14-point irregular snowflake with harmonic wobble. @public */
function drawFlake(context, xPosition, yPosition, radius, seed, rotation, wobbleAmount) {
    context.beginPath();
    for (let pointIndex = 0; pointIndex < 14; pointIndex++) {
        const angle = (pointIndex / 14) * 2 * Math.PI;
        const wobble = radius *
            (1 +
                wobbleAmount *
                    (0.26 * Math.sin(2 * angle + seed * 9) +
                        0.2 * Math.sin(seed * 31) * Math.sin(3 * angle + seed * 17)));
        context.lineTo(xPosition + Math.cos(angle + rotation) * wobble, yPosition + Math.sin(angle + rotation) * wobble);
    }
    context.fill();
}
var clumpDrag = 1.3, clumpGravity = 1.6;
/** Smooth edge falloff from 0 at the boundary to 1 at `reach` inward. @public */
function taper(distance, reach) {
    const normalized = Math.min(1, distance / reach);
    return Math.sqrt(normalized * (2 - normalized));
}
/**
 * Per-column snowbank resting on the composer card.
 *
 * @remarks
 * Tracks loose depth (`depth`), packed mass (`mass`), and a `loose` flag used
 * by {@link Drift.round} to relax dug walls. Also emits airborne crumbs via
 * {@link Drift.spray} and steps their ballistic motion in {@link Drift.stepCrumbs}.
 *
 * @public
 */
var Drift = class {
    crumbs;
    unthrownMass;
    clusterSize;
    seconds;
    width;
    floor;
    fullDepth;
    depth;
    mass;
    loose;
    constructor(boxWidth, cornerRadius, fillFraction) {
        this.crumbs = [];
        this.unthrownMass = 0;
        this.clusterSize = 6;
        this.seconds = 0;
        this.width = Math.max(0, Math.floor(boxWidth) - 6 + 1);
        const edgeDistance = Float64Array.from({ length: this.width }, (unused, column) => Math.min(column, this.width - 1 - column));
        this.floor = edgeDistance.map((distance) => 1 - cornerRadius + Math.sqrt(cornerRadius ** 2 - Math.max(0, cornerRadius - 3 - distance) ** 2));
        this.fullDepth = edgeDistance.map((distance, column) => 10 *
            (0.72 +
                (0.16 * Math.sin(column / 31) +
                    0.09 * Math.sin(column / 13 + 2) +
                    0.03 * Math.sin(column / 5.3))) *
            taper(distance, 26));
        this.depth = this.fullDepth.map((depth) => depth * fillFraction);
        this.mass = this.depth.slice();
        this.loose = new Float64Array(this.width);
    }
    fill() {
        var sum = (values) => values.reduce((total, value) => total + value, 0);
        return Math.min(1, sum(this.depth) / (sum(this.fullDepth) || 1));
    }
    has(index) {
        return index >= 0 && index < this.width;
    }
    depthAt(position) {
        return this.has(Math.round(position)) ? this.depth[Math.round(position)] : 0;
    }
    packedDepth(index) {
        return Math.min(this.depth[index], this.mass[index] / 3.4);
    }
    around(center, radius, visit) {
        var endIndex = Math.min(this.width, center + radius);
        for (var column = Math.max(0, Math.ceil(center - radius)); column < endIndex; column++)
            visit(column);
    }
    cut(index, amount, looseAmount = 0) {
        var actualCut = this.depth[index] - Math.max(0, amount);
        if (actualCut <= 0)
            return 0;
        var removedMass = (this.mass[index] * actualCut) / this.depth[index];
        this.depth[index] -= actualCut;
        this.mass[index] -= removedMass;
        this.loose[index] = Math.max(this.loose[index], looseAmount);
        return removedMass;
    }
    pack(index, targetDepth) {
        var packed = Math.max(0, this.depth[index] - Math.max(targetDepth, this.packedDepth(index)));
        this.depth[index] -= packed;
        return packed;
    }
    add(index, depthDelta, density) {
        this.depth[index] += depthDelta;
        this.mass[index] += depthDelta * density;
    }
    heap(amount, center, radius, density) {
        var peak = (amount * 15) / (16 * radius * density);
        this.around(center, radius, (column) => this.add(column, peak * (1 - ((column - center) / radius) ** 2) ** 2, density));
    }
    spray(unthrownAmount, ball, spawnRadius, launchSpeed) {
        for (this.unthrownMass += unthrownAmount * 0.14; this.unthrownMass >= this.clusterSize * clumpDrag;) {
            var angle = Math.random() * 2 * Math.PI, radialFraction = Math.sqrt(Math.random()), offsetX = Math.cos(angle) * radialFraction, offsetZ = Math.sin(angle) * radialFraction, velocityX = ball.vx * (0.5 + Math.random() * 0.6) + offsetX * launchSpeed, velocityZ = ball.vz * (0.4 + Math.random() * 0.8) + offsetZ * launchSpeed, info = grainInfo(Math.min(this.clusterSize, 2500 - this.crumbs.length));
            if (info)
                this.crumbs.push({
                    ...info,
                    x: ball.x + offsetX * spawnRadius,
                    z: ball.z + offsetZ * spawnRadius,
                    vx: velocityX * 0.32,
                    vz: velocityZ * 0.32,
                });
            this.unthrownMass -= this.clusterSize * clumpDrag;
            this.clusterSize = Math.floor(2 + Math.random() ** 2 * 13);
        }
    }
    stepCrumbs(deltaTime, ball) {
        this.seconds += deltaTime;
        this.crumbs = this.crumbs.filter((crumb) => {
            var priorZ = crumb.z, influence = 1 - ((crumb.x - ball.x) ** 2 + (priorZ - ball.z) ** 2) / 3600, clampedInfluence = Math.max(0, influence) / 2, sway = clumpGravity * Math.sin(this.seconds * 2.4);
            crumb.vx += (ball.vx * clampedInfluence + sway - crumb.vx) * clumpGravity * deltaTime;
            crumb.vz += ((ball.vz * clampedInfluence - crumb.vz) * clumpGravity - 780) * deltaTime;
            crumb.x += crumb.vx * deltaTime;
            crumb.z += crumb.vz * deltaTime;
            var column = Math.round(crumb.x);
            if (this.has(column) && priorZ < this.floor[column] - 8) {
                crumb.x = column < this.width / 2 ? -4 : this.width + 3;
                crumb.vx *= -0.2;
            }
            else if (this.has(column) &&
                crumb.vz < 0 &&
                crumb.z < this.floor[column] + this.depth[column]) {
                this.heap(clumpDrag * 0.6, clamp(column, 11, this.width - 12), 9, 1);
                return !1;
            }
            return crumb.z > -110;
        });
    }
    round(amount) {
        var { loose: looseDepth, depth: snowDepth, mass: snowMass } = this, firstLoose = looseDepth.findIndex((value) => value > 0);
        if (firstLoose < 0)
            return !1;
        var lastLoose = looseDepth.findLastIndex((value) => value > 0);
        for (var column = firstLoose; column <= lastLoose; column++)
            looseDepth[column] = Math.max(0, looseDepth[column] - amount * 4);
        var passesRemaining = Math.round(amount * 240);
        for (; passesRemaining > 0; passesRemaining--)
            for (column = Math.max(1, firstLoose - 1); column <= Math.min(lastLoose, this.width - 3); column++) {
                var maxLoose = Math.max(looseDepth[column], looseDepth[column + 1]), highColumn = snowDepth[column] > snowDepth[column + 1] ? column : column + 1, targetColumn = 2 * column + 1 - highColumn, slopeAmount = (snowDepth[highColumn] - snowDepth[targetColumn]) * 0.2 * maxLoose;
                if (slopeAmount > 0.05)
                    looseDepth[targetColumn] = Math.max(looseDepth[targetColumn], maxLoose * 0.9);
                snowMass[targetColumn] += this.cut(highColumn, snowDepth[highColumn] - slopeAmount);
                snowDepth[targetColumn] += slopeAmount;
            }
        return !0;
    }
    buildUp(elapsedTime) {
        var growth = 1 - Math.exp(-elapsedTime / 38);
        for (var column = 0; column < this.width; column++)
            this.add(column, Math.max(0, this.fullDepth[column] - this.depth[column]) * growth, 1);
    }
}, defaultButtonSelector = '[class$="-below-cue"] button';
// Collect non-zero, visible element bounds relative to `origin`.
function visibleRects(root: ParentNode, selector: string, origin: { x: number; y: number }) {
    return Array.from(root.querySelectorAll(selector)).flatMap((element) => {
        var { x: left, y: top, width: rectWidth, height: rectHeight } = element.getBoundingClientRect();
        return rectWidth > 1 && rectHeight > 1 && getComputedStyle(element).visibility === "visible"
            ? new DOMRect(left - origin.x, top - origin.y, rectWidth, rectHeight)
            : [];
    });
}
// Exclude an outgoing dock element from a notice's measured height.
function visibleHeight(element: Element) {
    return (element.clientHeight -
        (element.querySelector("[data-cds-dock-leaving]")?.clientHeight ?? 0));
}
/**
 * Measure the composer card together with any visible notice/banner above it.
 * @public
 */
function composerRect(page: ParentNode, composerElement: Element) {
    var composerBounds = composerElement.getBoundingClientRect();
    var noticeTops = Array.from(page.querySelectorAll("[data-chat-input-container] > [data-notices], [data-chat-input-container] > [data-notices] [data-composer-banner-layer]"))
        .filter((notice) => notice.textContent && visibleHeight(notice) > 1)
        .map((notice) => notice.getBoundingClientRect().top);
    var top = Math.min(composerBounds.top, ...noticeTops);
    return new DOMRect(composerBounds.x, top, composerBounds.width, composerBounds.bottom - top);
}
/**
 * Compute content cutouts and the vertical gaps around the composer box.
 *
 * @returns `{ content, aboveBox, belowContent, recents }`, used both to punch
 *   holes in the snowfall and to scale the snow fields to fit the layout.
 * @public
 */
function contentAboveBox(page, frameRect, boxRect, buttonSelector = defaultButtonSelector) {
    var contentRects = visibleRects(page, `:is(form, a, button, [role=button], li, p, [data-cds=Banner], [data-cds=Card]):not([data-cds-part=composer-card] *, [data-chat-input-container] > [data-notices] *):not(${buttonSelector}, ${buttonSelector} *)`, frameRect);
    var aboveRects = contentRects.filter((rect) => rect.y + rect.height / 2 < boxRect.y && rect.right > boxRect.x && rect.left < boxRect.x + boxRect.width), maxBottom = (rects) => Math.max(0, ...rects.map((rect) => rect.bottom));
    var isScrollable = page.scrollHeight > page.clientHeight + 1;
    return {
        content: contentRects,
        aboveBox: boxRect.y - maxBottom(aboveRects),
        belowContent: isScrollable ? 0 : frameRect.height - maxBottom(contentRects),
        recents: void 0,
    };
}
/**
 * {@link contentAboveBox} plus the normalized bounds of the recents button,
 * used to keep snow out of the recents strip once the page has warmed up.
 * @public
 */
function contentFull(page, frameRect, boxRect, buttonSelector = defaultButtonSelector) {
    var recentRect = visibleRects(page.ownerDocument, buttonSelector, frameRect).at(0);
    return {
        ...contentAboveBox(page, frameRect, boxRect, buttonSelector),
        recents: recentRect && {
            left: recentRect.left / frameRect.width,
            right: recentRect.right / frameRect.width,
            below: frameRect.height - recentRect.bottom,
        },
    };
}
var groundHills = [
    {
        at: 0.04,
        a: 0.155,
        b: 0.22,
        c: 0.135,
        d: -0.2,
        e: 0.026,
        f: 0.034,
        g: 0.22,
        h: 0.95,
        i: 0.2,
        j: 0.006,
    },
    {
        at: 0.335,
        a: 0.062,
        b: 0.13,
        c: 0.075,
        d: 0.9,
        e: 0.016,
        f: 0.012,
        g: 0.11,
        h: 0.95,
        i: 0.1,
        j: 0.007,
    },
    {
        at: 0.425,
        a: 0.037,
        b: 0.06,
        c: 0.05,
        d: 0.3,
        e: 0.008,
        f: 0.008,
        g: 0.17,
        h: 0.8,
        i: 0.045,
        j: 0.005,
    },
    {
        at: 0.56,
        a: 0.006,
        b: 0.1,
        c: 0.1,
        d: 3,
        e: 0,
        f: 1,
        g: 0.24,
        h: 0.45,
        i: 0.08,
        j: 0.07,
    },
    {
        at: 0.795,
        a: 0.128,
        b: 0.115,
        c: 0.2,
        d: 0.72,
        e: 0.03,
        f: 0.027,
        g: 0.19,
        h: 1.05,
        i: 0.26,
        j: 0.005,
    },
    {
        at: 0.972,
        a: 0.19,
        b: 0.14,
        c: 0.16,
        d: 0.12,
        e: -0.017,
        f: 0.03,
        g: 0.13,
        h: 0.85,
        i: 0.16,
        j: 0.009,
    },
], boxPeaks = [
    { at: 0.13, a: 0.27, b: 50 },
    { at: 0.43, a: 0.28, b: 68 },
    { at: 0.79, a: 0.33, b: 82 },
];
// Smooth maximum of Gaussian-like peaks, avoiding sharp creases between hills.
function softMax(values, temperature) {
    return temperature * Math.log(values.reduce((total, value) => total + Math.exp(value / temperature), 0));
}
/** Full-depth profile of the snow bank on the composer for one column. @public */
function boxProfile(position, boxWidth, fillFraction) {
    var peaks = softMax(boxPeaks.map(({ at: center, a: spread, b: height }) => height * (1 - ((position / boxWidth - center) / spread) ** 2)), 15), profile = (peaks +
        (44 + 4 * Math.sin(position / 41 + 0.4) + 4 * Math.sin(position / 97 + 2.6) - peaks) *
            0.55 *
            (1 - fillFraction)) *
        fillFraction ** 0.8;
    return profile * taper(Math.min(position, boxWidth - 1 - position), 12 + profile * 1.1);
}
// Relative height profile of the full-page ground from the `groundHills` table.
function groundProfile(position, width) {
    return ((1.39 *
        (0.032 +
            softMax(groundHills.map(({ at: center, a: amplitude, b: leftSpread, c: rightSpread }) => {
                var offset = position / width - center, spread = offset < 0 ? leftSpread : rightSpread;
                return 0.85 * amplitude * Math.exp(-((offset / spread) ** 2));
            }), 0.011))) /
        0.23);
}
/** Accumulate hill silhouettes into `target` for a given shading depth. @public */
function addHills(target, baseDepth, profile, hillScale) {
    var length = profile.length;
    for (var hill of groundHills) {
        var rise = Math.max(0, profile[Math.floor(hill.at * length)] - baseDepth) / hillScale, hillCenter = length * (hill.at + hill.e * Math.sin(rise / hill.f) - hill.d * rise), hillHeight = hill.h / (1 + (rise / hill.i) ** 3), hillWidth = length * hill.g, edgeWidth = length * hill.j * (1 + rise * 9), endIndex = Math.min(length, hillCenter + hillWidth);
        for (var column = Math.max(0, Math.ceil(hillCenter)); column < endIndex; column++) {
            var falloff = 1 - (column - hillCenter) / hillWidth;
            target[column] += hillHeight * falloff * (0.6 + 0.4 * falloff) * Math.min(1, (column - hillCenter) / edgeWidth);
        }
    }
}
/** Maximum of an array-like sequence, scanning backwards. @public */
function maxOf(values) {
    var largest = -1 / 0;
    for (var index = values.length - 1; index >= 0; index--)
        largest = Math.max(largest, values[index]);
    return largest;
}
// Smooth a stage profile by replacing concave sections with their lower hull.
function convexSmooth(values, curvature) {
    var offset = new Float64Array(values.length);
    for (var index = 2; index < offset.length; index++)
        offset[index] = 2 * offset[index - 1] - offset[index - 2] + curvature[index - 1];
    var adjusted = values.map((value, position) => value + offset[position]), slope = (left, right) => (adjusted[right] - adjusted[left]) / (right - left), lowerHull = new Int32Array(values.length);
    for (var position = 1; position < values.length; position++) {
        var prev = position - 1;
        for (; prev > 0 && slope(lowerHull[prev], prev) > slope(prev, position);)
            prev = lowerHull[prev];
        lowerHull[position] = prev;
    }
    for (position = values.length - 1; position > 0; position = lowerHull[position]) {
        prev = lowerHull[position];
        for (var column = prev + 1; column < position; column++)
            values[column] = adjusted[prev] + slope(prev, position) * (column - prev) - offset[column];
    }
}
/**
 * Column-based snow depth field that supports progressive growth, digging,
 * cave-in, and rescaling while preserving previous state.
 *
 * @remarks
 * Each column maps a `stage` in `[0, 32]` to a depth via `depthAtStage`, and
 * `scale` shrinks/expands columns to fit available layout space. `cutTo` holds
 * pending dig targets that {@link DepthField.caveIn} gradually relaxes.
 *
 * @public
 */
var DepthField = class {
    width;
    depth;
    fallSpeed;
    cutTo;
    stage;
    scale;
    depthByStage;
    fullDepth;
    constructor(width, depthAtStage, previousField = undefined) {
        this.width = width;
        this.depth = new Float64Array(width);
        this.fallSpeed = new Float64Array(width);
        this.cutTo = this.depth.map(() => 1 / 0);
        var mapColumnToPrevious = (column) => (column * (previousField?.width ?? 0)) / width;
        this.stage = this.depth.map((value, column) => {
            var previousColumn = mapColumnToPrevious(column), previousStage = previousField?.stage.at(previousColumn) ?? 0;
            return lerp(previousStage, previousField?.stage.at(previousColumn + 1) ?? previousStage, previousColumn % 1);
        });
        this.scale = this.depth.map((value, column) => previousField?.scale.at(mapColumnToPrevious(column)) ?? 1);
        this.depthByStage = Array.from({ length: width }, (value, column) => {
            var stages = new Float64Array(33);
            for (var step = 1; step <= 32; step++)
                stages[step] = Math.max(stages[step - 1] + 1e-4, depthAtStage(column, step / 32));
            return stages;
        });
        this.fullDepth = this.depth.map((value, column) => this.depthByStage[column][32]);
        this.roundDugSnow();
        this.grow(0);
    }
    peak(startColumn = 0, endColumn = this.width) {
        return Math.max(1, maxOf(this.fullDepth.subarray(Math.max(0, startColumn), Math.max(0, endColumn))));
    }
    scaleToward(targetScale, elapsedTime, smoothTime) {
        var shrinkRate = 1 - Math.exp(-elapsedTime / 0.04), growRate = 1 - Math.exp(-elapsedTime / smoothTime), shouldSmooth = !1;
        for (var column = 0; column < this.width; column++) {
            var delta = clamp(targetScale(column), 1e-4, 1) - this.scale[column];
            shouldSmooth ||= delta > this.scale[column] * 0.02;
            this.scale[column] += delta * (delta < 0 ? shrinkRate : growRate);
        }
        shouldSmooth && this.roundDugSnow();
    }
    grow(amount) {
        for (var column = 0; column < this.width; column++) {
            var stages = this.depthByStage[column];
            this.stage[column] += (32 - this.stage[column]) * amount;
            var step = Math.min(31, Math.floor(this.stage[column]));
            this.depth[column] =
                this.scale[column] * (stages[step] + (stages[step + 1] - stages[step]) * (this.stage[column] - step));
        }
    }
    dig(startColumn, endColumn, digDepth) {
        var nearby = this.depth.subarray(Math.max(0, startColumn - 14), Math.max(0, endColumn + 14));
        if (!(digDepth < -14 || !nearby.some((value) => value > Math.max(0.5, digDepth - 12))))
            for (var column = 0; column < this.width; column++) {
                var horizontalDistance = Math.max(startColumn - 10 - column, column - endColumn - 10, 0), allowedDepth = Math.max(0, digDepth - 26) + 1.5 * (Math.hypot(horizontalDistance, 9) - 9);
                allowedDepth < this.depth[column] && (this.cutTo[column] = Math.min(this.cutTo[column], allowedDepth));
            }
    }
    spare(center, radius, floorDepth) {
        for (var column = 0; column < this.width; column++) {
            var outsideDistance = Math.max(0, Math.abs(column - center) - radius);
            this.cutTo[column] = Math.max(this.cutTo[column], floorDepth - 0.9 * outsideDistance);
        }
    }
    caveIn(deltaTime, onCaveIn) {
        var { depth: snowDepth, cutTo: cutDepth, fallSpeed: speed } = this, firstCut = cutDepth.findIndex(Number.isFinite);
        if (firstCut < 0)
            return;
        var lastCut = cutDepth.findLastIndex(Number.isFinite);
        for (var column = firstCut; column <= lastCut; column++) {
            var fallingDistance = snowDepth[column] - cutDepth[column];
            speed[column] += 4200 * deltaTime;
            var fallAmount = Math.min(fallingDistance, (170 + speed[column]) * deltaTime);
            if (fallAmount > 0) {
                onCaveIn(column, fallAmount, snowDepth[column], fallingDistance * 0.7);
                snowDepth[column] -= fallAmount;
            }
            if (fallAmount >= fallingDistance) {
                cutDepth[column] = 1 / 0;
                speed[column] = 0;
            }
        }
        var smoothingEnd = Math.min(this.width - 1, lastCut + 50);
        for (var pass = 0; pass < SNOW_PERF.caveInPasses; pass++)
            for (column = Math.max(1, firstCut - 50); column < smoothingEnd; column++)
                snowDepth[column] = Math.min(snowDepth[column], (snowDepth[column - 1] + snowDepth[column + 1]) / 2 + 0.012);
        for (column = 0; column < this.width; column++)
            this.lower(column, snowDepth[column]);
    }
    take(column, amount) {
        var actualAmount = Math.min(amount, this.depth[column]);
        if (actualAmount <= 0)
            return 0;
        this.lower(column, this.depth[column] - actualAmount);
        return actualAmount;
    }
    add(column, amount) {
        var headroom = this.fullDepth[column] * this.scale[column] - this.depth[column];
        this.stage[column] = 32;
        this.lower(column, this.depth[column] + Math.min(headroom, amount * Math.min(1, headroom / 20)));
    }
    roundDugSnow() {
        convexSmooth(this.stage, this.fullDepth.map((depth, column) => 32 / (depth * this.scale[column] * 24)));
    }
    lower(column, depth) {
        var stages = this.depthByStage[column], targetStage = depth / this.scale[column], step = Math.min(31, Math.floor(this.stage[column]));
        for (; step > 0 && stages[step] > targetStage;)
            step--;
        this.stage[column] = step + Math.max(0, targetStage - stages[step]) / (stages[step + 1] - stages[step]);
        this.depth[column] = depth;
    }
},
/**
 * Owns both snow depth fields (`onBox`, `ground`) and airborne falling grains.
 *
 * @remarks
 * `fitBox`/`fitGround` rebuild fields on resize (carrying over prior state),
 * `keepWithin` scales them to the space around page content, `dig` records
 * pointer cuts, and `step` caves in dug walls and throws falling grains.
 *
 * @public
 */
PileManager = class {
    onBox;
    ground;
    grains;
    groundDepth;
    hand;
    unthrownArea;
    constructor() {
        this.onBox = new DepthField(0, () => 0);
        this.ground = new DepthField(0, () => 0);
        this.grains = [];
        this.groundDepth = 0;
        this.hand = { x: 0, y: 0, vx: 0, vy: 0, at: 0 };
        this.unthrownArea = 0;
    }
    fitBox(width) {
        this.onBox = new DepthField(width, (position, stage) => boxProfile(position, width, stage), this.onBox);
    }
    fitGround(width, groundHeight) {
        var groundDepth = Math.round(groundHeight * 0.23);
        if (width !== this.ground.width || groundDepth !== this.groundDepth) {
            this.groundDepth = groundDepth;
            let profile = Array.from({ length: width }, (unused, column) => groundProfile(column, width));
            this.ground = new DepthField(width, (column, stage) => groundDepth * profile[column] * stage, this.ground);
        }
    }
    keepWithin({ aboveBox: aboveBoxGap, belowContent: belowContentGap, recents: recentRect }, deltaTime, immediate) {
        var { onBox: boxField, ground: groundField } = this, boxScale = (aboveBoxGap - 20) / boxField.peak();
        boxField.scaleToward(() => boxScale, deltaTime, 10);
        var groundScale = belowContentGap < 24 ? 0 : Math.min(1, (belowContentGap - 12) / groundField.peak()), recentLeft = (recentRect?.left ?? 0) * groundField.width, recentRight = (recentRect?.right ?? 0) * groundField.width;
        aboveBoxGap = recentRect?.below ?? 1 / 0;
        var centerScale = clamp((aboveBoxGap - 12) / groundField.peak(recentLeft, recentRight), 0, groundScale);
        groundField.scaleToward((column) => centerScale + (groundScale - centerScale) * smoothstep(0, 220, Math.max(recentLeft - column, column - recentRight)), deltaTime, immediate ? 1 / 0 : 20);
    }
    grow(deltaSeconds, elapsed) {
        var groundTime = clamp(elapsed - 600, 0, deltaSeconds);
        this.onBox.grow(1 - Math.exp(-deltaSeconds / 360));
        this.ground.grow(1 - Math.exp(-groundTime / 1080));
    }
    dig(pointerX, pointer, eventTimeStamp, boxOrigin, frameHeight, pushedX) {
        var { hand: previousHand } = this, elapsedSinceHand = Math.max(4, eventTimeStamp - previousHand.at), smoothVelocity = (velocity, positionDelta) => elapsedSinceHand > 200
            ? 0
            : velocity +
                (clamp((positionDelta / elapsedSinceHand) * 1e3, -1500, 1500) - velocity) * (1 - Math.exp(-elapsedSinceHand / 30));
        this.hand = {
            ...pointer,
            at: eventTimeStamp,
            vx: smoothVelocity(previousHand.vx, pointer.x - previousHand.x),
            vy: smoothVelocity(previousHand.vy, pointer.y - previousHand.y),
        };
        var digLeft = Math.min(pointerX, pointer.x), digRight = Math.max(pointerX, pointer.x);
        this.onBox.dig(Math.min(digLeft - boxOrigin.x, pushedX ?? 1 / 0), Math.max(digRight - boxOrigin.x, pushedX ?? -1 / 0), boxOrigin.y - pointer.y + (pushedX === void 0 ? 0 : 14));
        this.ground.dig(digLeft, digRight, frameHeight - pointer.y);
    }
    step(deltaTime, elapsed, boxOrigin, frameHeight, isInComposerZone) {
        var clampedDt = Math.min(deltaTime, 1 / 30);
        this.onBox.caveIn(clampedDt, (column, fallAmount, currentDepth, looseAmount) => this.throw(fallAmount, { x: boxOrigin.x + column, y: boxOrigin.y - 7 - currentDepth }, looseAmount));
        this.ground.caveIn(clampedDt, (column, fallAmount, currentDepth, looseAmount) => this.throw(fallAmount, { x: column, y: frameHeight - currentDepth }, looseAmount));
        this.grains = this.grains.filter((grain) => {
            grain.vx +=
                (34 * Math.sin(grain.y / 37 + elapsed * 1.7) - grain.vx) * grain.drag * clampedDt;
            grain.vy +=
                ((26 * Math.sin(grain.x / 43 - elapsed) - grain.vy) * grain.drag + 430) * clampedDt;
            grain.x += grain.vx * clampedDt;
            grain.y += grain.vy * clampedDt;
            grain.secondsLeft -= clampedDt;
            return grain.secondsLeft > 0 && !isInComposerZone(grain.x, grain.y);
        });
    }
    throw(amount, origin, spread) {
        var { hand: currentHand, grains: grainList } = this, handSpeed = Math.hypot(currentHand.vx, currentHand.vy);
        for (this.unthrownArea += amount * 0.14; this.unthrownArea > 0 && grainList.length < 7e3;) {
            var grainCount = Math.floor(1 + Math.random() ** 3 * 12), speedScale = 0.2 + Math.random() * 0.6, spawnY = origin.y + Math.random() * spread, spawnVx = currentHand.vx * speedScale + (origin.x - currentHand.x) * 1.1 + (Math.random() - 0.5) * 70, spawnVy = Math.min(0, currentHand.vy) * speedScale -
                (50 + handSpeed * 0.36) * (0.25 + Math.random() * 0.75), info = grainInfo(grainCount);
            if (info)
                grainList.push({
                    ...info,
                    x: origin.x,
                    y: spawnY,
                    vx: spawnVx * 0.32,
                    vy: spawnVy * 0.32,
                    drag: grainCount < 3 ? 4 + Math.random() * 4 : 2.2 + Math.random() * 0.5,
                    secondsLeft: 0.32 + Math.random() * 0.4 + Math.random() * 0.11,
                });
            this.unthrownArea -= grainCount * 5;
        }
        this.unthrownArea = Math.min(this.unthrownArea, 0);
    }
};
export { boxProfile, contentFull, drawGrain, drawFlake, noise1D, smoothstep, addHills, Drift, hash, DepthField, composerRect, noise2D, maxOf, contentAboveBox, PileManager, taper };

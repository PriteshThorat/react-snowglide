// @ts-nocheck
/**
 * @module snow/engine
 * @packageDocumentation
 *
 * Main runtime for the interactive snow effect.
 *
 * Responsibilities:
 * - Measure the host page's greeting and composer anchors each frame.
 * - Advance falling flakes, pointer-driven vortices, drifting/slumping snow
 *   banks, and the {@link Simulation} of snowballs and snowmen.
 * - Render onto a main canvas plus a clipped foreground canvas for snow that
 *   sits in front of the composer card.
 * - Pace the animation loop so idle pages stay cheap, and wire pointer, touch,
 *   scroll, resize, and wake listeners with full cleanup on unmount.
 *
 * Coordinate systems:
 * - Page/screen coordinates come from `clientX`/`clientY` and DOMRects.
 * - `frameRect`-relative coordinates are used for flakes, vortices, and the
 *   full-page ground.
 * - Composer-relative coordinates are used by {@link Simulation}: `x` is pixels
 *   from the composer's left edge, `z` is height above the composer's top edge
 *   (positive is up; the 2D canvas is flipped with `scale(1, -1)` when drawing).
 *
 * Required DOM hooks (measurement returns `false` until all are present):
 * - `[data-new-page-greeting-text]`
 * - `[data-cds-part=composer-card]`
 * - `[data-new-page-greeting-spark]`
 */

import { SNOW_PERF } from './perf';
import { retry } from './stubs';
import { clamp } from './stubs';
import { portalRoot } from './stubs';
import { makeGrabCursor } from './stubs';
import { track } from './stubs';
import { themeLook } from './looks';
import { drawBalls } from './looks';
import { makeLook } from './looks';
import { isNear } from './looks';
import { drawHeads } from './looks';
import { PaintedDepth } from './looks';
import { drawCrumbs } from './looks';
import { Simulation } from './looks';
import { Wisps } from './looks';
import { mergeGroundDepths } from './looks';
import { contentFull } from './ground';
import { drawGrain } from './ground';
import { smoothstep } from './ground';
import { Drift } from './ground';
import { composerRect } from './ground';
import { contentAboveBox } from './ground';
import { PileManager } from './ground';
// Deferred wake flag used by scheduleWake to avoid restarting the loop from
// inside a rAF callback.
function requestWake() {
    needsWake = true;
}
function scheduleWake() {
    requestAnimationFrame(requestWake);
}
// WebGL2 flake instancing is only enabled on browsers that expose UA-CH data,
// where the accelerated path is known to perform reliably.
function canUseWebGl() {
    return "userAgentData" in navigator;
}
// Express `source` (viewport coordinates) relative to `origin` in place.
function copyRect(target, source, origin) {
    target.x = source.x - origin.x;
    target.y = source.y - origin.y;
    target.width = source.width;
    target.height = source.height;
}
// Sum Gaussian-weighted swirl contributions from recent pointer samples into a
// velocity field that pushes flakes around the cursor; strength decays over time.
function calculatePointerVortex(points, xPosition, yPosition) {
    const vortexVelocity = { x: 0, y: 0 };
    if (points.length === 0)
        return vortexVelocity;
    for (const point of points) {
        const deltaX = xPosition - point.x;
        const deltaY = yPosition - point.y;
        if (Math.abs(deltaX) > 315 || Math.abs(deltaY) > 315)
            continue;
        const distanceSquared = deltaX * deltaX + deltaY * deltaY;
        const strength = point.strength * Math.exp(-distanceSquared / (2 * 105 ** 2));
        const swirl = (point.vx * deltaY - point.vy * deltaX) / 105 ** 2;
        vortexVelocity.x += strength * (point.vx - swirl * deltaY);
        vortexVelocity.y += strength * (point.vy + swirl * deltaX);
    }
    const speedScale = Math.hypot(1, Math.hypot(vortexVelocity.x, vortexVelocity.y) / 340) / 0.4;
    return { x: vortexVelocity.x / speedScale, y: vortexVelocity.y / speedScale };
}
/**
 * Internal engine instance bound to one pair of canvases and one page root.
 *
 * @param canvas - Main canvas (flakes, page ground, snowbank, balls).
 * @param frontCanvas - Clipped foreground canvas drawn above the composer.
 * @param page - Element containing the greeting/composer DOM hooks.
 * @param getTheme - Getter returning `'light'` or `'dark'`, read each frame.
 * @returns A cleanup function that stops loops and releases all resources.
 *
 * @internal
 */
function startSnowEngine(canvas, frontCanvas, page, getTheme) {
    const ownerDocument = canvas.ownerDocument;
    const ownerWindow = ownerDocument.defaultView;
    const mainContext = canvas.getContext("2d");
    const frontContext = frontCanvas.getContext("2d");
    if (!ownerWindow || !mainContext || !frontContext)
        return () => { };
    let themeMode = getTheme();
    let look = themeLook(themeMode);
    const greetingRect = { x: 0, y: 0, width: 0, height: 0 };
    const boxRect = { ...greetingRect, shape: "" };
    const flakes = [];
    let lookGenerator = makeLook(look);
    let frontGroundPainter = new PaintedDepth();
    let pageGroundPainter = new PaintedDepth();
    const wisps = new Wisps();
    const clumps = new SnowClumps();
    let bounce = new ComposerBounce();
    let boxShape = { top: 0, card: 0, bottom: 0 };
    let lastShed = { at: -1 / 0, side: -1 };
    let renderLook;
    let boxDepth = new Float64Array();
    let intensity = 0;
    let webglCopier;
    let lastGroundFit = 0;
    let vortexPoints = [];
    let frameRect = new DOMRect();
    let pointerX;
    let lastPointer;
    let mountTime = ownerWindow.performance.now();
    let lastFrameTime = mountTime;
    let lastInputTime = -1 / 0;
    let frameTimes = [0];
    let elapsed = 0;
    let snowFade = 0;
    let staticFrameKey;
    let paintedKey;
    let pageReady;
    let wakeTimer = 0;
    let animationFrameId = 0;
    let grabCursor;
    const layerCopier = new LayerCopier(canvas, frontCanvas);
    const pileManager = new PileManager();
    let simulation = new Simulation(new Drift(0, 0, 0), pileManager.onBox);
    // The composer's snow coordinate system is offset 3px right of its box.
    const getBoxOrigin = () => ({ x: boxRect.x + 3, y: boxRect.y });
    // Launch small snow clumps off the left/right lip of the composer and wobble
    // any snowmen heads in sympathy.
    const shedClumps = (sides) => {
        for (const side of sides)
            clumps.shed(side, boxDepth);
        simulation.balls.wobbleHeads(sides[0]);
    };
    // Track card height changes: vertical growth triggers a bounce + clump shed,
    // while width changes rebuild the Drift/Simulation while preserving balls.
    const updateBoxShape = (cardHeight) => {
        const previousShape = boxShape;
        boxShape = {
            top: boxRect.y,
            card: cardHeight,
            bottom: boxRect.height - cardHeight,
        };
        if (!pageReady || !snowFade || boxRect.shape !== `${Math.round(boxRect.width)}`) {
            bounce = new ComposerBounce();
        }
        else {
            if (bounce.height || Math.abs(boxShape.bottom - previousShape.bottom) > 4) {
                bounce.moveGround(Math.round(previousShape.top - boxShape.top));
            }
            if (boxShape.card - previousShape.card > 4 && lastFrameTime - lastShed.at > 400) {
                const shedSide = -lastShed.side;
                lastShed = { at: lastFrameTime, side: shedSide };
                shedClumps([shedSide]);
            }
        }
    };
    // Measure greeting/composer anchors relative to the canvas. Returns false
    // until the page has a non-zero layout and the required DOM hooks exist.
    const measurePage = () => {
        const greetingElement = page.querySelector("[data-new-page-greeting-text]");
        const composerElement = page.querySelector("[data-cds-part=composer-card]");
        if (!greetingElement || !composerElement)
            return false;
        frameRect = canvas.getBoundingClientRect();
        copyRect(greetingRect, greetingElement.getBoundingClientRect(), frameRect);
        copyRect(boxRect, composerRect(page, composerElement), frameRect);
        if (!frameRect.width || !greetingRect.width || !boxRect.width)
            return false;
        updateBoxShape(composerElement.getBoundingClientRect().height);
        const widthKey = `${Math.round(boxRect.width)}`;
        if (widthKey !== boxRect.shape) {
            boxRect.shape = widthKey;
            const cornerRadius = parseFloat(getComputedStyle(composerElement).borderTopLeftRadius) || 0;
            const newDrift = new Drift(boxRect.width, cornerRadius, simulation.drift.fill());
            pileManager.fitBox(newDrift.width);
            const previousBalls = simulation.balls;
            simulation = new Simulation(newDrift, pileManager.onBox);
            simulation.balls.takeFrom(previousBalls);
        }
        return true;
    };
    // Size the main backing store to `min(devicePixelRatio, maxDpr)` and apply
    // that transform so all drawing below uses CSS pixel coordinates.
    const resizeMainCanvas = () => {
        staticFrameKey = undefined;
        const pixelRatio = Math.min(SNOW_PERF.maxDpr, ownerWindow.devicePixelRatio);
        const targetWidth = pageReady ? Math.round(frameRect.width * pixelRatio) : 0;
        const targetHeight = Math.round(frameRect.height * pixelRatio);
        if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
            canvas.width = targetWidth;
            canvas.height = targetHeight;
        }
        mainContext.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
        mainContext.clearRect(0, 0, frameRect.width, frameRect.height);
    };
    // The front canvas covers only the strip of composer snow that extends above
    // the card; its Y axis is flipped so positive `z` points upward.
    const resizeFrontCanvas = () => {
        paintedKey = undefined;
        const pixelRatio = Math.min(SNOW_PERF.maxDpr, ownerWindow.devicePixelRatio);
        frontCanvas.hidden = !pageReady;
        const clipTop = Math.max(1, Math.ceil(boxRect.y - greetingRect.y + 10));
        const targetWidth = Math.round(boxRect.width * pixelRatio);
        const targetHeight = Math.round((clipTop + 11) * pixelRatio);
        if (frontCanvas.width !== targetWidth || frontCanvas.height !== targetHeight) {
            frontCanvas.width = targetWidth;
            frontCanvas.height = targetHeight;
            frontCanvas.style.width = `${boxRect.width}px`;
        }
        frontCanvas.style.translate = `${boxRect.x}px ${boxRect.y - clipTop}px`;
        frontContext.setTransform(pixelRatio, 0, 0, -pixelRatio, 3 * pixelRatio, clipTop * pixelRatio);
        frontContext.clearRect(-3, -11, boxRect.width, clipTop + 11);
    };
    // Clip foreground snow to the gap between the greeting and the composer top
    // so snow does not cover interactive composer content.
    const clipFrontCanvas = ({ aboveBox }) => {
        let clipBottom = Math.max(greetingRect.y - 10, boxRect.y - aboveBox);
        clipBottom = Math.max(1, boxRect.y - clipBottom);
        frontContext.beginPath();
        frontContext.rect(-3, -11, boxRect.width, clipBottom + 11);
        frontContext.clip();
    };
    // Screen-space rectangle covering the composer plus its 34px notice margin.
    const isInComposerZone = (x, y) => x > boxRect.x && x < boxRect.x + boxRect.width && y > boxRect.y && y < boxRect.y + boxRect.height + 34;
    // Advance and stamp falling flakes. Density scales with viewport area and
    // `intensity`; flakes are hidden over the composer and fade in after 600ms
    // of elapsed simulation time so the page is not obscured immediately.
    const drawFlakes = (deltaSeconds) => {
        const { width: frameWidth, height: frameHeight } = frameRect;
        const { size: sizeScale = 1, speed: speedScale = 1, amount: amountScale = 1, } = look.flakeScale ?? {};
        const density = (frameWidth * frameHeight) / 11e3;
        const flakeCount = Math.min(density * amountScale, MAX_FLAKES);
        const spawnWindow = Math.min(60 / amountScale, MAX_FLAKES / flakeCount);
        const targetCount = Math.round(flakeCount * spawnWindow ** intensity);
        const wind = intensity ** 2 * (62 + 24 * Math.sin(elapsed / 2.3));
        const fadeRamp = clamp((elapsed - 600) / 5, 0, 1);
        while (flakes.length < targetCount) {
            flakes.push({
                baseX: Math.random() * frameWidth,
                y: Math.random() * frameHeight,
                velocityX: 0,
                velocityY: 0,
                depth: Math.random() ** 1.6,
                phase: Math.random() * 7,
            });
        }
        flakes.length = targetCount;
        const target = webglCopier?.works() ? webglCopier : mainContext;
        for (const flake of flakes) {
            let { depth, phase } = flake;
            const previousY = flake.y;
            const x = flake.baseX +
                Math.sin(elapsed * (0.3 + phase * 0.04) + phase) * (7 + depth * 12);
            const vortex = calculatePointerVortex(vortexPoints, x, previousY);
            const follow = Math.min(1, (3.5 + depth * 2.5) * deltaSeconds);
            flake.velocityX += (vortex.x + wind * (0.6 + depth) - flake.velocityX) * follow;
            flake.velocityY += (vortex.y + 30 * intensity - flake.velocityY) * follow;
            flake.baseX = (flake.baseX + flake.velocityX * deltaSeconds + frameWidth) % frameWidth;
            const fallSpeed = (15 + depth * 20) * speedScale;
            flake.y = Math.max(-20, previousY + (fallSpeed + flake.velocityY) * deltaSeconds);
            const size = (0.92 + depth * 0.63) * sizeScale;
            if (flake.y > frameHeight || (previousY <= boxRect.y && isInComposerZone(x, flake.y))) {
                flake.baseX = Math.random() * frameWidth;
                flake.y = -4;
            }
            else if (!isInComposerZone(x, flake.y)) {
                let alpha = look.farAlpha + depth * (look.nearAlpha - look.farAlpha);
                const bottomFade = fadeRamp + (frameHeight - flake.y) / (frameHeight * 0.4);
                alpha = alpha * Math.min(snowFade, bottomFade, (flake.y - 44) / 60);
                if (alpha > 0) {
                    target.globalAlpha = alpha;
                    renderLook?.stampFlake(target, x, flake.y, size, phase / 7, elapsed * (phase - 3.5) * 0.2);
                }
            }
        }
    };
    // Punch holes in the main canvas where readable page content sits so the
    // snowfall never reduces text contrast.
    const clearContentRects = (rects) => {
        for (const rect of rects) {
            const left = clamp(rect.left, boxRect.x, boxRect.x + boxRect.width);
            const right = clamp(rect.right, boxRect.x, boxRect.x + boxRect.width);
            mainContext.clearRect(left, rect.y, right - left, rect.height);
        }
    };
    // Advance the makeLook generator (which yields while building its flake
    // sprite sheet and stipple table). On theme change, discard the old look and
    // skip ahead to a fresh one whenever snow is not yet visible.
    const refreshLook = () => {
        if (themeMode !== getTheme()) {
            themeMode = getTheme();
            look = themeLook(themeMode);
            lookGenerator = makeLook(look);
        }
        let nextLook = lookGenerator.next();
        const skipUntilFresh = renderLook && snowFade === 0;
        while (skipUntilFresh && !nextLook.done)
            nextLook = lookGenerator.next();
        if (nextLook.value) {
            renderLook = nextLook.value;
            frontGroundPainter = new PaintedDepth();
            pageGroundPainter = new PaintedDepth();
        }
    };
    // Characteristic length used to scale the full-page ground profile/noise.
    const groundSize = () => Math.min(frameRect.width, frameRect.height);
    // Render airborne grains thrown up when snow caves in or balls burst.
    const drawFallingGrains = (targetContext) => {
        targetContext.fillStyle = look.spray;
        for (const grain of pileManager.grains) {
            const alpha = Math.min(1.25, grain.secondsLeft * 3);
            drawGrain(targetContext, grain.x, grain.y, alpha, grain);
        }
    };
    // Draw one complete frame: flakes, content cutouts, wisps/clumps, balls,
    // cached ground shading, and (when dirty) the clipped foreground canvas.
    const renderFrame = (deltaSeconds, layout, key) => {
        drawFlakes(deltaSeconds);
        mainContext.globalAlpha = 1;
        webglCopier?.copyTo(mainContext);
        clearContentRects(layout.content);
        wisps.step(boxDepth, deltaSeconds, elapsed);
        clumps.step(deltaSeconds, simulation.drift.floor, boxDepth);
        refreshLook();
        if (renderLook) {
            const groundState = { boxFloor: simulation.drift.floor };
            const needsFrontRepaint = !key || key !== paintedKey || frontGroundPainter.hasChanged(boxDepth, groundState);
            mainContext.save();
            mainContext.transform(1, 0, 0, -1, boxRect.x + 3, boxRect.y);
            drawCrumbs(mainContext, look.spray, simulation);
            clumps.draw(mainContext, look);
            mainContext.scale(1, bounce.heightScale());
            drawBalls(mainContext, renderLook, simulation);
            frontGroundPainter.draw(mainContext, renderLook, boxDepth, groundState);
            drawHeads(mainContext, simulation.balls.plops);
            wisps.draw(mainContext, look.wisp, snowFade);
            mainContext.restore();
            if (needsFrontRepaint) {
                resizeFrontCanvas();
                paintedKey = key;
                frontContext.save();
                clipFrontCanvas(layout);
                frontContext.save();
                frontContext.scale(1, bounce.heightScale());
                drawBalls(frontContext, renderLook, simulation);
                frontGroundPainter.draw(frontContext, renderLook, boxDepth, groundState);
                drawHeads(frontContext, simulation.balls.plops);
                frontContext.restore();
                frontContext.transform(1, 0, 0, -1, -boxRect.x - 3, boxRect.y);
                drawFallingGrains(frontContext);
                frontContext.restore();
            }
            mainContext.save();
            mainContext.transform(1, 0, 0, -1, -1, frameRect.height);
            pageGroundPainter.draw(mainContext, renderLook, pileManager.ground.depth, { pageHeight: groundSize() });
            mainContext.restore();
        }
        drawFallingGrains(mainContext);
    };
    // Build a cache key for frames where nothing is moving; returns undefined
    // whenever simulation activity requires a fresh render every frame.
    const makeStaticKey = ({ aboveBox }) => {
        const { balls, drift } = simulation;
        const active = bounce.isMoving() ||
            [balls.all, balls.plops, drift.crumbs, pileManager.grains, clumps.all].some((items) => items.length);
        const bounds = [frameRect.width, frameRect.height, ownerWindow.devicePixelRatio];
        const intensityKey = intensity.toFixed(2);
        return active
            ? undefined
            : JSON.stringify([bounds, boxRect, greetingRect, aboveBox, getTheme(), intensityKey]);
    };
    // Skip redraws when the scene is static and neither ground shading cache has
    // changed beyond its repaint tolerance.
    const renderIfNeeded = (deltaSeconds, layout) => {
        const key = makeStaticKey(layout);
        if (snowFade ||
            !key ||
            key !== staticFrameKey ||
            frontGroundPainter.hasChanged(boxDepth, { boxFloor: simulation.drift.floor }) ||
            pageGroundPainter.hasChanged(pileManager.ground.depth, { pageHeight: groundSize() })) {
            resizeMainCanvas();
            renderFrame(deltaSeconds, layout, key);
            staticFrameKey = snowFade ? undefined : key;
        }
    };
    // Let pointer events reach the canvas (for grabbing) only when a ball or
    // diggable bank is actually under the cursor; otherwise the page stays
    // fully interactive.
    const updatePointerEvents = () => {
        const canGrab = pageReady && pointerX !== undefined && simulation.canGrab();
        canvas.style.pointerEvents = canGrab ? "auto" : "";
    };
    // Grow and settle both snow fields, then sink stacked balls as the pile
    // underneath them compacts.
    const stepSimulation = (deltaSeconds, layout) => {
        elapsed += deltaSeconds;
        if (elapsed > 600 && elapsed - lastGroundFit > 0.5) {
            lastGroundFit = elapsed;
            pileManager.fitGround(Math.ceil(frameRect.width) + 3, groundSize());
        }
        simulation.drift.buildUp(deltaSeconds);
        const previousBoxDepth = pileManager.onBox.depth.slice();
        pileManager.keepWithin(layout, deltaSeconds, lastFrameTime - lastInputTime < 600);
        pileManager.grow(deltaSeconds, elapsed);
        simulation.balls.sinkWithPile(previousBoxDepth);
    };
    // Ramp snowfall intensity slowly over ~33 minutes after a 5-minute delay.
    const warmupFactor = (now) => clamp((now - mountTime - 3e5) / 33e5, 0, 1);
    // Main frame step: measure layout, advance simulation, render, and decide
    // how aggressively to schedule the next frame.
    const tick = (now) => {
        const frameStart = ownerWindow.performance.now();
        const deltaSeconds = Math.max(0, (now - lastFrameTime) / 1e3);
        const stepDeltaSeconds = Math.min(0.25, deltaSeconds);
        lastFrameTime = now;
        if (bounce.step(stepDeltaSeconds))
            shedClumps([-1, 1]);
        const wasReady = pageReady;
        pageReady = measurePage();
        if (pageReady !== wasReady)
            mountTime = now;
        const simulationDeltaSeconds = wasReady ? deltaSeconds : stepDeltaSeconds;
        const layoutFunction = elapsed + simulationDeltaSeconds > 600 ? contentFull : contentAboveBox;
        const layout = pageReady ? layoutFunction(page, frameRect, boxRect) : undefined;
        if (pageReady) {
            boxRect.y -= bounce.height;
            boxRect.height += bounce.height;
        }
        const unmounted = !pageReady && !canvas.clientWidth;
        const justUnmounted = wasReady && unmounted;
        if (!pageReady && canvas.width && !justUnmounted) {
            resizeMainCanvas();
            resizeFrontCanvas();
            layerCopier.remove();
        }
        // Idle after 2h focused / 3min blurred; snow gradually fades out.
        const idle = now - mountTime > (ownerDocument.hasFocus() ? 72e5 : 18e4);
        intensity = pageReady ? Math.max(warmupFactor(now), intensity - stepDeltaSeconds / 4) : 0;
        snowFade = renderLook
            ? clamp(snowFade + (idle ? -stepDeltaSeconds : stepDeltaSeconds) / 1.5, 0, 1)
            : 0;
        if (!snowFade || intensity < 0.4) {
            webglCopier?.free();
            webglCopier = undefined;
        }
        else if (!idle && warmupFactor(now) && canUseWebGl()) {
            webglCopier ??= new WebGlFlakeCopier();
        }
        // Exponential decay of pointer vortex samples (keep at most 160).
        for (const point of vortexPoints)
            point.strength *= Math.exp(-stepDeltaSeconds / 1.05);
        vortexPoints = vortexPoints.filter((point) => point.strength > 0.03).slice(-160);
        const moved = pageReady && simulation.step(stepDeltaSeconds, boxRect.height);
        if (simulation.balls.countNewSnowman()) {
            track({ event_key: "snow_effect.snowman.built", version: 1 });
        }
        if (layout) {
            stepSimulation(renderLook ? simulationDeltaSeconds : simulationDeltaSeconds - stepDeltaSeconds, layout);
            pileManager.step(stepDeltaSeconds, elapsed, getBoxOrigin(), frameRect.height, isInComposerZone);
            boxDepth = mergeGroundDepths(simulation, pileManager.onBox);
            if (renderLook) {
                renderIfNeeded(stepDeltaSeconds, layout);
                layerCopier.follow(frameRect, !wasReady);
            }
            else if (now - lastInputTime > 1500) {
                refreshLook();
            }
        }
        updatePointerEvents();
        syncTouchListener();
        const settled = !vortexPoints.length && (!renderLook || snowFade === 1);
        if (unmounted && !justUnmounted && settled)
            return;
        // Throttle to a 500ms wake while idle/offscreen, pace frames against
        // measured frame cost otherwise, and run full rAF while active.
        const offscreen = frameRect.bottom <= 1;
        if (!pageReady || offscreen || (idle && snowFade === 0)) {
            wakeTimer = ownerWindow.setTimeout(resumeLoop, 500);
        }
        else if (now - lastInputTime < 600 && minFrameTime() * 6 > 26) {
            scheduleIdleFrame(frameStart, 6);
        }
        else if (vortexPoints.length ||
            pileManager.grains.length ||
            clumps.all.length ||
            bounce.isMoving() ||
            (moved && now - mountTime < 5e3)) {
            startLoop();
        }
        else {
            scheduleIdleFrame(frameStart, 2);
        }
    };
    // Track the cheapest recent frame to derive a CPU budget for idle pacing.
    const minFrameTime = () => Math.min(...frameTimes);
    // Redraw only when enough time has elapsed relative to the measured frame
    // cost, keeping background CPU usage low without visible stutter.
    const scheduleIdleFrame = (frameStart, budgetFactor) => {
        wakeTimer = ownerWindow.setTimeout(() => {
            const frameCost = ownerWindow.performance.now() - frameStart;
            frameTimes = [...frameTimes.slice(-4), frameCost];
            const delay = clamp(minFrameTime() * budgetFactor, 26 - frameCost, 200);
            const budget = Math.max(26, minFrameTime() + delay);
            wakeTimer = ownerWindow.setTimeout(() => pacedLoop(budget), delay);
        });
    };
    // rAF gate that only calls tick when the elapsed time is near the budget.
    const pacedLoop = (budget) => {
        animationFrameId = ownerWindow.requestAnimationFrame((now) => {
            if (isNear(now - lastFrameTime, budget))
                pacedLoop(budget);
            else
                tick(now);
        });
    };
    // Cancel both timer- and animation-frame-based scheduling.
    const stopLoops = () => {
        ownerWindow.clearTimeout(wakeTimer);
        ownerWindow.cancelAnimationFrame(animationFrameId);
    };
    // Restart the immediate rAF loop, cancelling any idle pacing first.
    const startLoop = () => {
        stopLoops();
        animationFrameId = ownerWindow.requestAnimationFrame(tick);
    };
    const resumeLoop = () => {
        if (pageReady && !ownerDocument.hidden)
            tick(ownerWindow.performance.now());
        else
            startLoop();
    };
    // Observe canvas size changes to detect mount/unmount or layout reflows.
    const resizeObserver = new ownerWindow.ResizeObserver(() => {
        if (canvas.clientWidth) {
            if (pageReady === false) {
                stopLoops();
                tick(ownerWindow.performance.now());
            }
        }
        else {
            layerCopier.fadeOut();
        }
    });
    // Convert a sufficiently fast pointer movement into a swirl impulse.
    const recordVortex = (point, now) => {
        if (lastPointer && now - lastPointer.at <= 250) {
            const deltaX = point.x - lastPointer.x;
            const deltaY = point.y - lastPointer.y;
            const distance = Math.hypot(deltaX, deltaY);
            if (distance < 14)
                return;
            const speed = distance / (now - lastPointer.at + 1);
            const scale = Math.min(1.25, 0.45 + 0.6 * speed) * Math.min(1, 90 / distance);
            vortexPoints.push({ ...point, vx: deltaX * scale, vy: deltaY * scale, strength: 1 });
        }
        lastPointer = { ...point, at: now };
    };
    const onTouchMove = ({ touches, timeStamp }) => {
        if (touches.length === 1) {
            const { clientX, clientY } = touches[0];
            onPointerMove({ clientX, clientY, timeStamp });
        }
    };
    // Any user input wakes snowfall intensity and restarts the loop.
    const onWakeEvent = (event) => {
        if (pageReady && warmupFactor(event.timeStamp)) {
            intensity = warmupFactor(event.timeStamp);
            snowFade = 1;
            startLoop();
        }
        mountTime = event.timeStamp;
        if (event.type === "input")
            lastInputTime = mountTime;
    };
    // Forward pointer motion to the simulation, snow dig field, and vortex.
    const onPointerMove = (event) => {
        if (pageReady && renderLook) {
            const point = { x: event.clientX - frameRect.x, y: event.clientY - frameRect.y };
            simulation.point({ x: point.x - boxRect.x - 3, z: boxRect.y - point.y }, pointerX === undefined);
            pileManager.dig(pointerX ?? point.x, point, event.timeStamp, getBoxOrigin(), frameRect.height, simulation.balls.pushed?.x);
            recordVortex(point, event.timeStamp);
            pointerX = point.x;
            updatePointerEvents();
            startLoop();
        }
    };
    // Never hijack clicks on controls, composer UI, or the spark icon unless the
    // cursor is directly over a draggable snowball.
    const isInteractiveTarget = ({ target }) => {
        if (!(target instanceof ownerWindow.Element))
            return false;
        const node = target;
        return !!(node.closest('[data-cds-part=composer-card], [data-chat-input-container] > [data-notices], a, button, input, textarea, label, [role=button], [tabindex="0"]') ??
            (!simulation.isOverBall() && node.closest(sparkSelector)));
    };
    // Begin a mouse grab: create the grab cursor overlay and hold the ball.
    const onMouseDown = (event) => {
        if (pageReady &&
            event.button === 0 &&
            pointerX !== undefined &&
            !isInteractiveTarget(event) &&
            simulation.canGrab()) {
            event.preventDefault();
            releaseGrab();
            simulation.grab();
            grabCursor = makeGrabCursor({ c: event });
            grabCursor.setMode("grabbing");
            startLoop();
        }
    };
    // Touch input digs with one finger and holds a snowball when one is nearby.
    const onTouchStart = (event) => {
        releaseGrab();
        onTouchMove(event);
        const ball = simulation.ballUnderFinger();
        if (pageReady &&
            ball &&
            !isInteractiveTarget(event) &&
            event.cancelable &&
            event.touches.length === 1) {
            event.preventDefault();
            simulation.balls.hold(ball);
        }
    };
    const onTouchEnd = () => {
        releaseGrab();
        clearPointerX();
        updatePointerEvents();
    };
    // Only listen for touchstart while balls exist to avoid blocking taps.
    let syncTouchListener = () => {
        if (pageReady && simulation.balls.all.length) {
            page.addEventListener("touchstart", onTouchStart, { passive: false });
        }
        else {
            page.removeEventListener("touchstart", onTouchStart);
        }
    };
    // Drop the held ball and tear down the drag-cursor overlay.
    const releaseGrab = () => {
        grabCursor?.release();
        grabCursor = undefined;
        simulation.balls.drop();
    };
    const onWindowPointerMove = (event) => {
        if (grabCursor) {
            if (event.buttons)
                onPointerMove(event);
            else
                releaseGrab();
        }
    };
    const clearPointerX = () => {
        if (!grabCursor)
            pointerX = undefined;
    };
    const onScroll = () => {
        clearPointerX();
        if (pageReady)
            startLoop();
    };
    const onPointerEnter = (event) => {
        clearPointerX();
        onPointerMove(event);
    };
    // Wiggle the greeting spark icon around its center when clicked.
    const onSparkClick = (event) => {
        const spark = page.querySelector(sparkSelector);
        if (!pageReady || !spark || !event.composedPath().includes(spark))
            return;
        const sparkRect = spark.getBoundingClientRect();
        const iconRect = (spark.firstElementChild ?? spark).getBoundingClientRect();
        const origin = `${iconRect.x + iconRect.width / 2 - sparkRect.x}px 50%`;
        spark.animate({
            rotate: ["0deg", "-18deg", "15deg", "-11deg", "6deg", "0deg"],
            transformOrigin: [origin, origin],
        }, { duration: 600, easing: "ease-in-out" });
    };
    // All page/window listeners share one AbortSignal for one-call teardown.
    const abortController = new AbortController();
    const listenerOptions = { passive: true, signal: abortController.signal };
    page.addEventListener("pointermove", onPointerMove, listenerOptions);
    page.addEventListener("pointerenter", onPointerEnter, listenerOptions);
    page.addEventListener("pointerleave", clearPointerX, listenerOptions);
    page.addEventListener("touchmove", onTouchMove, listenerOptions);
    page.addEventListener("touchend", onTouchEnd, listenerOptions);
    page.addEventListener("touchcancel", onTouchEnd, listenerOptions);
    page.addEventListener("input", onWakeEvent, listenerOptions);
    page.addEventListener("click", onSparkClick, listenerOptions);
    page.addEventListener("mousedown", onMouseDown, { signal: abortController.signal });
    page.addEventListener("scroll", onScroll, listenerOptions);
    ownerWindow.addEventListener("pointermove", onWindowPointerMove, listenerOptions);
    ownerWindow.addEventListener("blur", releaseGrab, listenerOptions);
    ownerWindow.addEventListener("mouseup", releaseGrab, listenerOptions);
    ownerWindow.addEventListener("pointerup", releaseGrab, listenerOptions);
    for (const eventType of ["focus", "keyup", "pointerdown", "pointermove", "wheel"]) {
        ownerWindow.addEventListener(eventType, onWakeEvent, listenerOptions);
    }
    resizeObserver.observe(canvas);
    // Retry the initial wake in case the first frame is dropped while mounting.
    const initialWake = retry(2, startLoop, 1e3);
    // Full teardown: cancel wake/loops, observers, listeners, WebGL, and grab.
    return () => {
        initialWake();
        abortController.abort();
        resizeObserver.disconnect();
        webglCopier?.free();
        layerCopier.remove();
        page.removeEventListener("touchstart", onTouchStart);
        releaseGrab();
        canvas.style.pointerEvents = "";
        stopLoops();
    };
}
// Four tiers of small snow clumps shed from the composer edges.
const clumpScales = [1, 0.7, 0.5, 0.4];
const clumpDrag = 2.4;
/** Short-lived clumps of snow flung off the composer lip during bounces. @internal */
class SnowClumps {
    all;
    constructor() {
        this.all = [];
    }
    shed(side, depth) {
        const index = side < 0 ? 14 : depth.length - 1 - 14;
        const localDepth = depth.at(index) ?? 0;
        if (localDepth < 0.5)
            return;
        for (const [tier, scale] of clumpScales.entries()) {
            this.all.push({
                x: index + side * (8 - tier * 5 - Math.random() * 2),
                z: -1 / 0,
                vx: side * (54 - tier * 4 + Math.random() * 10),
                vz: 0,
                radius: scale * (1.8 + 1.4 * smoothstep(0, 10, localDepth)),
                angle: Math.random() * 6,
                secondsLeft: 1.2 + tier * 0.1,
            });
        }
    }
    step(deltaSeconds, floor, depth) {
        this.all = this.all.filter((clump) => {
            const index = Math.round(clump.x);
            clump.vz -= (300 + clump.vz * clumpDrag) * deltaSeconds;
            clump.x += clump.vx * deltaSeconds;
            clump.z += clump.vz * deltaSeconds;
            clump.angle += (clump.vx * deltaSeconds) / 6;
            if (index >= 0 && index < depth.length) {
                clump.z = Math.max(clump.z, floor[index] + depth[index] + clump.radius / 2);
            }
            else {
                clump.vx -= clump.vx * clumpDrag * deltaSeconds;
            }
            clump.secondsLeft -= deltaSeconds;
            return clump.secondsLeft > 0;
        });
    }
    draw(context, look) {
        context.fillStyle = look.clump;
        for (const clump of this.all) {
            const radius = clump.radius * smoothstep(0, 0.5, clump.secondsLeft);
            context.beginPath();
            for (let angle = 0; angle < 2 * Math.PI; angle += 0.4) {
                const rotatedAngle = angle + clump.angle;
                const wobble = radius * (1 + 0.14 * Math.sin(2 * rotatedAngle) + 0.1 * Math.sin(3 * rotatedAngle + 1));
                context.lineTo(clump.x + Math.cos(angle) * wobble, clump.z + Math.sin(angle) * wobble);
            }
            context.fill();
        }
    }
}
/**
 * Instanced WebGL2 blitter for falling flakes.
 *
 * @remarks
 * A single flake sprite sheet is uploaded as a texture and up to thousands of
 * quads are drawn in one `drawArraysInstanced` call, then transferred to the
 * 2D canvas via `ImageBitmap`. Uses 9 floats (36 bytes) per instance;
 * attribute offsets advance by 16 bytes per slot.
 *
 * @internal
 */
class WebGlFlakeCopier {
    globalAlpha;
    canvas;
    gl;
    sizes;
    flakes;
    used;
    sheet;
    constructor() {
        this.globalAlpha = 1;
        this.canvas = new OffscreenCanvas(1, 1);
        this.gl = this.canvas.getContext("webgl2", {
            antialias: false,
            depth: false,
            failIfMajorPerformanceCaveat: true,
            powerPreference: "low-power",
        });
        this.sizes = null;
        this.flakes = new Float32Array(9);
        this.used = 0;
        const gl = this.gl;
        const program = gl?.createProgram();
        if (gl && program) {
            for (const shaderType of [gl.VERTEX_SHADER, gl.FRAGMENT_SHADER]) {
                const shader = gl.createShader(shaderType);
                if (shader) {
                    gl.shaderSource(shader, shaderType === gl.VERTEX_SHADER
                        ? `#version 300 es
layout(location=0)in vec4 from;layout(location=1)in vec4 to;layout(location=2)in float alpha;uniform vec4 sizes;out vec3 spot;void main(){vec2 corner=vec2(gl_VertexID & 1,gl_VertexID >> 1);vec2 at=(to.xy + corner * to.zw)/ sizes.zw * 2. - 1.;gl_Position=vec4(at.x,-at.y,0,1);spot=vec3((from.xy + corner * from.zw)/ sizes.xy,alpha);}`
                        : `#version 300 es
precision highp float;uniform sampler2D sheet;in vec3 spot;out vec4 color;void main(){color=texture(sheet,spot.xy)* spot.z;}`);
                    gl.compileShader(shader);
                    gl.attachShader(program, shader);
                }
            }
            gl.linkProgram(program);
            gl.useProgram(program);
            this.sizes = gl.getUniformLocation(program, "sizes");
            gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
            for (const [slot, components] of [4, 4, 1].entries()) {
                gl.enableVertexAttribArray(slot);
                gl.vertexAttribPointer(slot, components, gl.FLOAT, false, 36, slot * 16);
                gl.vertexAttribDivisor(slot, 1);
            }
            gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }
    }
    works() {
        return !!this.sizes && !this.gl?.isContextLost();
    }
    drawImage(sheet, ...args) {
        const gl = this.gl;
        const flakes = this.flakes;
        if (gl && sheet !== this.sheet) {
            this.sheet = sheet;
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
        }
        if (this.used === flakes.length) {
            this.flakes = new Float32Array(2 * flakes.length);
            this.flakes.set(flakes);
        }
        for (const value of args)
            this.flakes[this.used++] = value;
        this.flakes[this.used++] = this.globalAlpha;
    }
    copyTo(context) {
        const gl = this.gl;
        const copyCanvas = this.canvas;
        const sheet = this.sheet;
        const used = this.used;
        if (!gl || !sheet || !used)
            return;
        this.used = 0;
        const { width, height } = context.canvas;
        if (copyCanvas.width !== width || copyCanvas.height !== height) {
            Object.assign(copyCanvas, { width, height });
            gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
        }
        const scale = context.getTransform().a;
        const logicalSize = [width / scale, height / scale];
        gl.uniform4f(this.sizes, sheet.width, sheet.height, logicalSize[0], logicalSize[1]);
        gl.bufferData(gl.ARRAY_BUFFER, this.flakes, gl.DYNAMIC_DRAW, 0, used);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, used / 9);
        try {
            const bitmap = copyCanvas.transferToImageBitmap();
            context.drawImage(bitmap, 0, 0, logicalSize[0], logicalSize[1]);
            bitmap.close();
        }
        catch {
            this.free();
        }
    }
    free() {
        this.gl?.getExtension("WEBGL_lose_context")?.loseContext();
    }
}
const groundBounceSpeed = Math.sqrt(10800);
/** Spring-like vertical bounce of the composer and its resting snow. @internal */
class ComposerBounce {
    height;
    speed;
    squashLeft;
    constructor() {
        this.height = 0;
        this.speed = 0;
        this.squashLeft = 0;
    }
    moveGround(delta) {
        this.height -= delta;
        this.speed = Math.min(this.speed, groundBounceSpeed);
    }
    isMoving() {
        return this.height !== 0 || this.squashLeft > 0;
    }
    heightScale() {
        return 1 - 0.06 * Math.sin(this.squashLeft ** 2 * Math.PI);
    }
    step(deltaSeconds) {
        this.squashLeft = Math.max(0, this.squashLeft - deltaSeconds / 0.26);
        const substeps = Math.ceil(deltaSeconds * 240);
        const subDeltaSeconds = deltaSeconds / substeps;
        for (let stepIndex = 0; stepIndex < substeps && this.height !== 0; stepIndex++) {
            this.speed =
                this.height < 0
                    ? groundBounceSpeed - this.height / 0.04
                    : this.speed - 900 * subDeltaSeconds;
            this.height += this.speed * subDeltaSeconds;
            if (this.speed < 0 && this.height <= 0) {
                this.height = 0;
                this.speed = 0;
                this.squashLeft = 1;
                return true;
            }
        }
        return false;
    }
}
/**
 * Copies the snow canvases into a fixed overlay placed after `[data-switch-layer]`
 * in `#portal-root`, fading the original canvases out to avoid double-drawing
 * during page transitions.
 *
 * @internal
 */
class LayerCopier {
    frame;
    canvas;
    front;
    copy;
    constructor(mainCanvas, frontCanvas) {
        this.frame = new DOMRect();
        this.canvas = mainCanvas;
        this.front = frontCanvas;
    }
    follow(frame, hide) {
        this.frame = frame;
        this.show(+!hide, 1);
    }
    fadeOut() {
        this.show(1, 0);
    }
    remove() {
        if (!this.copy)
            return;
        this.copy.remove();
        this.copy.width = 0;
        this.copy = undefined;
        this.canvas.style.opacity = "";
        this.front.style.opacity = "";
    }
    show(startOpacity, targetOpacity) {
        const { canvas, front, frame } = this;
        const ownerDocument = canvas.ownerDocument;
        const switchLayer = portalRoot(ownerDocument)?.querySelector(":scope > [data-switch-layer]");
        if (!switchLayer || !canvas.width || !canvas.height) {
            this.remove();
            return;
        }
        let copy;
        if (!this.copy) {
            copy = this.copy = ownerDocument.createElement("canvas");
            copy.ariaHidden = "true";
            copy.style.cssText = `position:fixed;pointer-events:none;opacity:${startOpacity};transition:opacity 200ms ease-in-out`;
            canvas.style.opacity = "0";
            front.style.opacity = "0";
        }
        else {
            copy = this.copy;
        }
        if (switchLayer.nextSibling !== copy) {
            switchLayer.after(copy);
            getComputedStyle(copy).opacity;
        }
        if (copy.width !== canvas.width || copy.height !== canvas.height) {
            copy.width = canvas.width;
            copy.height = canvas.height;
        }
        const copyContext = copy.getContext("2d");
        copyContext?.clearRect(0, 0, copy.width, copy.height);
        copyContext?.drawImage(canvas, 0, 0);
        Object.assign(copy.style, {
            left: `${frame.x}px`,
            top: `${frame.y}px`,
            width: `${frame.width}px`,
            height: `${frame.height}px`,
            opacity: targetOpacity,
        });
    }
}
const sparkSelector = "[data-new-page-greeting-spark]";
const MAX_FLAKES = 4e3;
console.assert(true);
let needsWake = false;
console.assert(true);
/**
 * Mount the snow effect on a page.
 *
 * @param canvas - Main `<canvas>` element; receives flakes, ground, and balls.
 *   The engine toggles `pointerEvents` to `'auto'` only while a ball is grabbable.
 * @param frontCanvas - Second `<canvas>` element drawn in front of the composer
 *   card, clipped to the snow bank rising above it.
 * @param page - Container element holding the DOM hooks the engine measures:
 *   `[data-new-page-greeting-text]`, `[data-cds-part=composer-card]`, and
 *   `[data-new-page-greeting-spark]`. Defaults in the React wrapper to the
 *   nearest `main` ancestor.
 * @param theme - Getter returning `'light'` or `'dark'`. Read on every frame so
 *   theme changes apply live without remounting.
 * @returns A cleanup function that cancels retry wakes, aborts listeners,
 *   disconnects the resize observer, frees WebGL resources, removes the
 *   transition layer copy, releases any active grab, and stops all loops.
 *
 * @example
 * ```ts
 * const stop = startSnow(mainCanvas, frontCanvas, document.querySelector('main')!, () => 'light')
 * // later:
 * stop()
 * ```
 *
 * @public
 */
export function startSnow(canvas, frontCanvas, page, theme) {
    return startSnowEngine(canvas, frontCanvas, page, theme);
}

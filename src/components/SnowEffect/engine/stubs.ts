// @ts-nocheck
/**
 * @module snow/stubs
 * @packageDocumentation
 *
 * Small browser/DOM helpers used by the snow engine: numeric utilities,
 * deferred scheduling with retry, portal lookup, an analytics no-op, and the
 * drag-cursor overlay used while grabbing a snowball.
 *
 * These helpers keep the snow modules self-contained so the package can be
 * published without pulling in any host application runtime.
 */

/** Clamp `value` to the inclusive range `[min, max]`. @public */
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
/** Linearly interpolate from `startValue` to `endValue` by `amount`. @public */
export const lerp = (startValue: number, endValue: number, amount: number) => startValue + (endValue - startValue) * amount;

// Callbacks deferred to the next macrotask are batched into one flush so that
// multiple `once()` schedules expire together instead of waking the loop N times.
const pendingFrames: Array<() => void> = [];
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function flushPendingFrames() {
    flushTimer = undefined;
    const callbacks = pendingFrames.splice(0);
    for (const callback of callbacks) {
        try {
            callback();
        } catch (error) {
            // Re-throw asynchronously so an error in one callback does not stop
            // the remaining queued callbacks from running.
            setTimeout(() => {
                throw error;
            }, 0);
        }
    }
}

/**
 * Run `callback` once, preferring an animation frame with a timer fallback.
 *
 * @remarks
 * Returns a cancel function that clears every scheduled handle. When the
 * document is hidden, the callback is scheduled immediately with `setTimeout`
 * because animation frames are throttled or paused in background tabs.
 *
 * @internal
 */
function once(callback: () => void, delay = 100) {
    let cancelled = false;
    let frameId: number | undefined;
    let visibilityTimeout: ReturnType<typeof setTimeout> | undefined;
    let fallbackTimeout: ReturnType<typeof setTimeout> | undefined;

    const clear = () => {
        if (frameId !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameId);
        if (visibilityTimeout !== undefined) clearTimeout(visibilityTimeout);
        if (fallbackTimeout !== undefined) clearTimeout(fallbackTimeout);
        frameId = undefined;
        visibilityTimeout = undefined;
        fallbackTimeout = undefined;
    };

    const run = () => {
        if (cancelled) return;
        cancelled = true;
        clear();
        callback();
    };

    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        visibilityTimeout = setTimeout(run, 0);
    } else {
        fallbackTimeout = setTimeout(run, delay);
        if (typeof requestAnimationFrame === "function") {
            frameId = requestAnimationFrame(() => {
                frameId = undefined;
                if (fallbackTimeout !== undefined) {
                    clearTimeout(fallbackTimeout);
                    fallbackTimeout = undefined;
                }
                pendingFrames.push(run);
                flushTimer ??= setTimeout(flushPendingFrames, 0);
            });
        }
    }

    return () => {
        cancelled = true;
        clear();
    };
}

/**
 * Run `callback` after `delay` ms, retrying up to `attempts` times if the
 * browser does not deliver the initial frame/timer.
 *
 * @returns A cancel function that stops any pending attempt.
 * @remarks
 * The engine calls `retry(2, startLoop, 1e3)` to wake the snow loop shortly
 * after mount even if the initial animation frame was dropped.
 *
 * @public
 */
export function retry(attempts: number, callback: () => void, delay = 100) {
    let cancelAttempt = once(attempts <= 1 ? callback : () => {
        cancelAttempt = retry(attempts - 1, callback, delay);
    }, delay);
    return () => cancelAttempt();
}

/** Analytics hook; resolves without recording anything in this standalone package. @internal */
export const track = (_event: unknown) => Promise.resolve();

/**
 * Find the `#portal-root` element among the direct children of `body`.
 *
 * @returns The root element, or `undefined` when the host page does not use one.
 * @remarks
 * The engine looks here for `[data-switch-layer]` to place its transition
 * copy of the snow canvas above page content.
 *
 * @public
 */
export const portalRoot = (ownerDocument: Document = document) => {
    if (!ownerDocument?.body) return undefined;
    for (const element of Array.from(ownerDocument.body.children)) {
        if (element.id === "portal-root" && element instanceof HTMLElement) return element;
    }
    return undefined;
};

/** Feature flag gating the snow effect in host integrations. @public */
export const snowFeatureFlag = true;

// Walk up from the element under the pointer to the nearest scrollable
// ancestor that still has room to scroll in the requested direction.
function findScrollable(target: Element | null, axis: "x" | "y", delta: number, view: Window): Element | null {
    for (let node = target; node; node = node.parentElement) {
        const style = view.getComputedStyle(node);
        const overflow = axis === "y" ? style.overflowY : style.overflowX;
        if (overflow !== "auto" && overflow !== "scroll" && overflow !== "overlay") continue;
        const rtl = axis === "x" && node.ownerDocument.documentElement.dir === "rtl" && style.direction === "rtl";
        const position = axis === "y" ? node.scrollTop : rtl ? -node.scrollLeft : node.scrollLeft;
        const size = axis === "y" ? node.clientHeight : node.clientWidth;
        const scrollSize = axis === "y" ? node.scrollHeight : node.scrollWidth;
        if ((rtl ? -delta : delta) > 0 ? position + size < scrollSize - 1 : position > 0) return node;
    }
    return null;
}

// While the full-screen drag overlay is active it sits on top of the page and
// would swallow wheel events; forward them to the scrollable element beneath
// the cursor so the page remains scrollable during a drag.
function forwardWheel(event: WheelEvent, doc: Document, view: Window) {
    if (event.ctrlKey || event.defaultPrevented) return;
    const target = Array.from(doc.elementsFromPoint(event.clientX, event.clientY)).find((node) => !node.hasAttribute("data-drag-chrome"));
    if (!target) return;
    const unit = (value: number, pageSize: number) =>
        event.deltaMode === 1 ? value * 16 : event.deltaMode === 2 ? value * pageSize : value;
    const dx = unit(event.deltaX, view.innerWidth), dy = unit(event.deltaY, view.innerHeight);
    const vertical = dy === 0 ? null : findScrollable(target, "y", dy, view), horizontal = dx === 0 ? null : findScrollable(target, "x", dx, view);
    if (vertical !== null || horizontal !== null) {
        event.preventDefault();
        if (vertical !== null && vertical === horizontal) (vertical as HTMLElement).scrollBy({ left: dx, top: dy, behavior: "instant" as ScrollBehavior });
        else {
            (vertical as HTMLElement | null)?.scrollBy({ top: dy, behavior: "instant" as ScrollBehavior });
            (horizontal as HTMLElement | null)?.scrollBy({ left: dx, behavior: "instant" as ScrollBehavior });
        }
    }
}

/**
 * Create the pointer-capture/drag-chrome controller used while dragging a snowball.
 *
 * @param opts - Ported options bag: `c` is the initiating pointer event, `b` the
 *   owner document, `a === true` immediately enables the text-selection guard.
 * @returns A handle with `setMode(cursor)`, `show()`, `hide()`, and `release()`.
 * @remarks
 * `setMode` inserts a fixed `[data-drag-chrome]` overlay with `z-index:
 * 2147483647`, locks text selection (including inside shadow roots), tracks the
 * initiating pointer id, and auto-cleans on pointer up/cancel/pagehide. Calling
 * `release()` permanently disables the handle and removes the overlay.
 *
 * @public
 */
export const makeGrabCursor = (opts: { c?: any; b?: Document; a?: any } & Record<string, any> = {}) => {
    const event = opts.c;
    const doc: Document = opts.b ?? event?.target?.ownerDocument ?? document;
    let pointerId: number | undefined = event && "pointerId" in event ? event.pointerId : undefined;
    let overlayCancel: (() => void) | undefined;
    let selectionCancel: (() => void) | undefined;
    let released = false;

    const preventSelect = (e: Event) => e.preventDefault();
    const enableSelectionGuard = () => {
        if (released || selectionCancel) return;
        const controller = new AbortController();
        doc.addEventListener("selectstart", preventSelect, { capture: true, signal: controller.signal });
        const ShadowRootCtor = doc.defaultView?.ShadowRoot ?? (globalThis as any).ShadowRoot;
        for (const node of event?.composedPath?.() ?? []) {
            if (ShadowRootCtor && node instanceof ShadowRootCtor) node.addEventListener("selectstart", preventSelect, { capture: true, signal: controller.signal });
        }
        selectionCancel = () => controller.abort();
    };

    const overlay = (cursor: string, extra: Record<string, any> = {}) => {
        if (released || overlayCancel) return;
        const view = doc.defaultView ?? window;
        const el = doc.createElement("div");
        el.setAttribute("aria-hidden", "true");
        el.setAttribute("data-drag-chrome", "");
        el.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:auto;user-select:none;-webkit-user-select:none;touch-action:none;app-region:no-drag;-webkit-app-region:no-drag;background:transparent";
        el.style.cursor = cursor;
        doc.body.appendChild(el);

        const anchor = extra.a as HTMLElement | undefined;
        const previousCursor = anchor?.style.cursor ?? "";
        if (anchor) anchor.style.cursor = cursor;

        const controller = new AbortController();
        let done = false;
        const cancel = () => {
            if (done) return;
            done = true;
            controller.abort();
            el.remove();
            if (anchor) anchor.style.cursor = previousCursor;
            overlayCancel = undefined;
            extra.d?.();
        };
        const matchesPointer = (e: PointerEvent) => {
            if (!("pointerId" in e)) return true;
            if (pointerId === undefined) {
                const kind = e.pointerType || "mouse", ignoreMove = kind === "pen" && e.type === "pointermove" && e.buttons === 0;
                if (kind === "touch" || ignoreMove) return false;
                pointerId = e.pointerId;
            }
            return e.pointerId === pointerId;
        };
        const onPointerEnd = (e: PointerEvent) => {
            if (matchesPointer(e)) view.setTimeout(cancel, 0);
        };
        const listenerOpts = { capture: true, signal: controller.signal };
        view.addEventListener("pointerup", onPointerEnd, listenerOpts);
        view.addEventListener("pointercancel", onPointerEnd, listenerOpts);
        view.addEventListener("pagehide", () => view.setTimeout(cancel, 0), listenerOpts);
        view.addEventListener("pointermove", (e: PointerEvent) => {
            if (matchesPointer(e) && (e.pointerType || "mouse") !== "touch" && e.buttons === 0) cancel();
        }, listenerOpts);
        el.addEventListener("wheel", (e: WheelEvent) => forwardWheel(e, doc, view), { passive: false, signal: controller.signal });
        overlayCancel = cancel;
    };

    const handle = {
        setMode(cursor: string, extra?: Record<string, any>) {
            if (released || overlayCancel) return;
            overlay(cursor, { ...extra, b: doc, c: pointerId, d: () => { overlayCancel = undefined; } });
        },
        show() { enableSelectionGuard(); },
        hide() { overlayCancel?.(); },
        release() {
            if (released) return;
            released = true;
            overlayCancel?.();
            selectionCancel?.();
            overlayCancel = undefined;
            selectionCancel = undefined;
        },
    };
    if (opts.a === true) handle.show();
    return handle;
};

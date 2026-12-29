// @ts-nocheck
/**
 * @module snow/perf
 * @packageDocumentation
 *
 * Performance and quality tuning constants for the snow effect.
 *
 * The defaults are tuned for a balanced, high-density snowfall with responsive
 * cave-in behavior. They are grouped here rather than scattered through the
 * engine so consumers can trade visual fidelity for CPU/GPU budget on
 * constrained devices.
 */

/**
 * Rendering and simulation quality knobs.
 *
 * @remarks
 * - `maxDpr`: Upper bound on `devicePixelRatio` used when sizing the main and
 *   foreground canvases. Capping DPR avoids huge backing stores on 3x/4x screens.
 * - `caveInPasses`: Number of relaxation passes applied to the depth field after
 *   a pointer digs into snow, controlling how quickly dug walls slump.
 * - `groundRepaintTolerance`: Maximum per-column depth change (in pixels) on the
 *   full-page ground before its cached shade/outline sheet is repainted.
 * - `boxRepaintTolerance`: Same tolerance for the snow resting on the composer box;
 *   stricter because that snow is closer to the viewer.
 * - `useWebGlFlakeCopier`: Enable the instanced WebGL2 flake blitter when the
 *   browser supports it; the engine falls back to 2D canvas drawing otherwise.
 *
 * @public
 */
export const SNOW_PERF = {
    maxDpr: 2,
    caveInPasses: 144,
    groundRepaintTolerance: 0.75,
    boxRepaintTolerance: 0.15,
    useWebGlFlakeCopier: true,
};

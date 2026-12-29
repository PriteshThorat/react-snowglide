# react-snowglide

An interactive snowfall effect for React applications, featuring canvas-rendered snow, realistic accumulation, snowball interactions, and light and dark themes.

[![npm version](https://img.shields.io/npm/v/react-snowglide)](https://www.npmjs.com/package/react-snowglide)
[![npm downloads](https://img.shields.io/npm/dm/react-snowglide)](https://www.npmjs.com/package/react-snowglide)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-supported-blue.svg)](https://www.typescriptlang.org/)

**Repository:** [PriteshThorat/react-snowglide](https://github.com/PriteshThorat/react-snowglide) ·
**npm:** [react-snowglide](https://www.npmjs.com/package/react-snowglide) ·
**Issues:** [GitHub Issues](https://github.com/PriteshThorat/react-snowglide/issues)

## Demo

### [Open the live demo](https://react-snowglide-demo.vercel.app/)

Explore `react-snowglide` in the browser. The demo app source is available in [`demo/`](./demo/).

## Features

- Animated snowfall rendered on canvas.
- Snow accumulation along the page ground and around a composer area.
- Light and dark visual themes.
- Pointer-driven snow interaction, including digging into snow and interacting with snowballs.
- Touch interaction for digging and handling nearby snowballs.
- Snowball and snowman simulation.
- Adapts to page layout changes and cleans up event listeners and animation resources on unmount.
- An optional WebGL2 flake-rendering path is used when runtime checks allow it.

The effect uses page elements as layout anchors. It is not a generic overlay for arbitrary markup: see [Quick Start](#quick-start) for the required attributes.

## Installation

React and React DOM are peer dependencies and must be version 18 or newer.

```bash
npm install react-snowglide
```

```bash
pnpm add react-snowglide
```

```bash
yarn add react-snowglide
```

## Quick Start

Import the named `SnowEffect` export and render it inside a `<main>` element containing the greeting and composer anchors.

```tsx
import { SnowEffect } from 'react-snowglide';
import './snow-scene.css';

export function App() {
  return (
    <main className="snow-scene">
      <header className="snow-scene__header">
        <h1 data-new-page-greeting-text>Let it snow</h1>
        <span data-new-page-greeting-spark aria-hidden="true">
          ✦
        </span>
      </header>

      <section
        className="snow-scene__composer"
        data-cds-part="composer-card"
        aria-label="Snow gathering area"
      >
        Snow gathers around this area.
      </section>

      <SnowEffect theme="light" />
    </main>
  );
}
```

The greeting and composer attributes give the effect the layout anchors it measures. The spark attribute enables the greeting spark’s click animation. The component looks for the nearest `<main>` ancestor; if there is none, it uses `document.body`.

The component renders canvas elements but does not provide layout styles for them. Add styles like these to your application:

```css
html,
body,
#root {
  min-height: 100%;
  margin: 0;
}

.snow-scene {
  position: relative;
  min-height: 100vh;
  overflow: hidden;
  background: #f5f7fa;
  color: #172033;
}

.snow-scene__header {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.75rem;
  padding-top: 15vh;
}

.snow-scene__composer {
  position: absolute;
  right: 10%;
  bottom: 18%;
  left: 10%;
  min-height: 8rem;
  padding: 1.5rem;
  border: 1px solid #d7deea;
  border-radius: 1rem;
  background: rgb(255 255 255 / 85%);
}

.snow-layer {
  position: fixed;
  z-index: 10;
  inset: 0;
  pointer-events: none;
}

.snow-canvas {
  position: absolute;
  display: block;
  width: 100%;
  height: 100%;
  inset: 0;
  pointer-events: none;
}

.snow-front-canvas {
  position: absolute;
  top: 0;
  left: 0;
  pointer-events: none;
}
```

## API Reference

The package’s public entry point exports one component and its props type.

### `SnowEffect`

```tsx
import { SnowEffect } from 'react-snowglide';

<SnowEffect />
```

The component renders canvas layers and starts the snow effect when mounted. It measures the nearest `<main>` element, or `document.body` if no `<main>` is present.

### `SnowEffectProps`

| Prop | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `theme` | `'light' \| 'dark'` | No | `'light'` | Selects the snow effect’s light or dark visual theme. |

No other component props are exported. The component does not expose props for adjusting snow intensity, flake count, or animation speed.

### Change the theme at runtime

```tsx
import { useState } from 'react';
import { SnowEffect } from 'react-snowglide';

export function ThemedScene() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  return (
    <main className="snow-scene">
      <button
        type="button"
        onClick={() =>
          setTheme((current) => (current === 'light' ? 'dark' : 'light'))
        }
      >
        Switch theme
      </button>

      <h1 data-new-page-greeting-text>Let it snow</h1>
      <span data-new-page-greeting-spark aria-hidden="true">
        ✦
      </span>
      <section data-cds-part="composer-card">
        Snow gathers around this area.
      </section>

      <SnowEffect theme={theme} />
    </main>
  );
}
```

As in the Quick Start, provide styles for the scene and canvas layers.

## Examples

### Use the default light theme

`theme` is optional and defaults to `'light'`:

```tsx
import { SnowEffect } from 'react-snowglide';

export function LightScene() {
  return (
    <main>
      <h1 data-new-page-greeting-text>Winter welcome</h1>
      <section data-cds-part="composer-card">Your content</section>
      <SnowEffect />
    </main>
  );
}
```

### Use the dark theme

```tsx
import { SnowEffect } from 'react-snowglide';

export function DarkScene() {
  return (
    <main className="dark-scene">
      <h1 data-new-page-greeting-text>Night snowfall</h1>
      <section data-cds-part="composer-card">Your content</section>
      <SnowEffect theme="dark" />
    </main>
  );
}
```

Both examples require appropriate page and canvas styles. The greeting and composer elements need the specified attributes for the effect to measure their positions.

## TypeScript Support

The package is implemented in TypeScript and publishes declaration files. The package’s `types` entry points to `dist/index.d.ts`, which is generated during the build.

Import the props type when you need to refer to it:

```tsx
import { SnowEffect } from 'react-snowglide';
import type { SnowEffectProps } from 'react-snowglide';

const effectProps: SnowEffectProps = { theme: 'dark' };

export function Scene() {
  return (
    <main>
      <h1 data-new-page-greeting-text>Let it snow</h1>
      <section data-cds-part="composer-card">Your content</section>
      <SnowEffect {...effectProps} />
    </main>
  );
}
```

## Browser Compatibility

The package metadata declares support for React and React DOM `>=18`. The repository does not include a browser compatibility matrix, so specific browser versions are not listed here.

The effect uses browser DOM and canvas APIs, including `ResizeObserver`, canvas 2D rendering, and `requestAnimationFrame`. Its source also contains an optional WebGL2 flake-rendering path. Test the package in the browsers and devices your application supports.

## Development

Clone the repository and install its root dependencies:

```bash
git clone https://github.com/PriteshThorat/react-snowglide.git
cd react-snowglide
npm install
```

Available root scripts:

```bash
npm run build
npm test
npm run test:run
npm run typecheck
```

- `npm run build` builds the package.
- `npm test` starts Vitest.
- `npm run test:run` runs Vitest once.
- `npm run typecheck` runs TypeScript against the source and tests.

To install and run the demo app:

```bash
npm --prefix demo install
npm --prefix demo run dev
```

The demo package also provides `build`, `lint`, and `preview` scripts:

```bash
npm --prefix demo run build
npm --prefix demo run lint
npm --prefix demo run preview
```

## Project Structure

```text
.
├── src/
│   ├── index.ts
│   └── components/
│       └── SnowEffect/
│           ├── SnowEffect.tsx
│           └── engine/
├── tests/
│   ├── SnowEffect.test.tsx
│   └── setup.ts
├── demo/
│   └── src/
├── vite.config.mts
├── tsconfig.json
├── tsconfig.test.json
├── package.json
└── LICENSE
```

## Publishing

The package build uses Vite in library mode and generates JavaScript bundles and TypeScript declarations in `dist/`. The package manifest publishes `dist/` and maps its ESM, CommonJS, and type entry points to the generated files.

The `prepublishOnly` script runs `npm run build`, so building is part of the configured npm publishing workflow:

```bash
npm publish
```

## Contributing

Bug reports and feature suggestions are welcome through the [GitHub issue tracker](https://github.com/PriteshThorat/react-snowglide/issues). To contribute code, fork the [repository](https://github.com/PriteshThorat/react-snowglide), make your changes, run the relevant tests and type check, and open a pull request with a clear description of the change.

## License

This project is licensed under the MIT License. See [LICENSE](./LICENSE) for the full text.

## Author and Links

- **Author:** [Pritesh Thorat](https://github.com/PriteshThorat)
- **npm package:** [react-snowglide](https://www.npmjs.com/package/react-snowglide)
- **GitHub repository:** [PriteshThorat/react-snowglide](https://github.com/PriteshThorat/react-snowglide)
- **Issue tracker:** [GitHub Issues](https://github.com/PriteshThorat/react-snowglide/issues)
- **Live demo:** [react-snowglide-demo.vercel.app](https://react-snowglide-demo.vercel.app/)
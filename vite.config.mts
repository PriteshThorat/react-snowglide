
import { defineConfig } from 'vitest/config'
import dts from 'vite-plugin-dts'

export default defineConfig({
  plugins: [dts({ insertTypesEntry: true })],

  build: {
    lib: {
      entry: 'src/index.ts',
      formats: ['es', 'cjs'],
      fileName: (format) =>
        format === 'es' ? 'index.mjs' : 'index.js',
    },
    rollupOptions: {
      external: (id) => /^react($|\/)/.test(id),
    },
    sourcemap: true,
    emptyOutDir: true,
  },

  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    globals: true,
  },
})
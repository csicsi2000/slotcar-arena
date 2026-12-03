import { defineConfig } from 'vite';
import { swPrecache } from './scripts/sw-precache.ts';

export default defineConfig({
  // Relative base so the built game works from a GitHub Pages project URL.
  base: './',
  // Fills public/sw.js's precache list and version in dist/ (see scripts/sw-precache.ts).
  plugins: [swPrecache()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
  },
});

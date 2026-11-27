import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the built game works from a GitHub Pages project URL.
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
  },
});

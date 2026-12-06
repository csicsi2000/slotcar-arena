import { defineConfig, type Plugin } from 'vite';
import { swPrecache } from './scripts/sw-precache.ts';

/** Preload the bundled woff2 fonts, so text never flashes in a fallback
 * face while the stylesheet is still being parsed. */
function preloadFonts(): Plugin {
  return {
    name: 'preload-fonts',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const fonts = Object.keys(ctx.bundle ?? {}).filter((file) => file.endsWith('.woff2')).sort();
        return fonts.map((file) => ({
          tag: 'link',
          attrs: { rel: 'preload', href: `./${file}`, as: 'font', type: 'font/woff2', crossorigin: '' },
          injectTo: 'head' as const,
        }));
      },
    },
  };
}

export default defineConfig({
  // Relative base so the built game works from a GitHub Pages project URL.
  base: './',
  // Fills public/sw.js's precache list and version in dist/ (see scripts/sw-precache.ts).
  plugins: [preloadFonts(), swPrecache()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
  },
});

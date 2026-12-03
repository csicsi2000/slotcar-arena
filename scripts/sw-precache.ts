/**
 * Vite plugin that turns public/sw.js into an offline-capable service worker:
 * after the build is written it lists every file in the output directory,
 * hashes their contents (plus the worker's own source) into a build version, and injects both into the
 * copied dist/sw.js (replacing the `/*__PRECACHE_MANIFEST__*\/ []` and
 * `/*__PRECACHE_VERSION__*\/ 'dev'` markers).
 *
 * The pure helpers are exported for tests/pwa.test.ts.
 */
import type { Plugin, ResolvedConfig } from 'vite';

export const SW_FILE = 'sw.js';
const MANIFEST_MARKER = /\/\*__PRECACHE_MANIFEST__\*\/\s*\[\s*\]/;
const VERSION_MARKER = /\/\*__PRECACHE_VERSION__\*\/\s*'[^']*'/;

/**
 * Output files (paths relative to the out dir, any slash style) to the URLs
 * the service worker precaches, relative to its scope. The scope root `./`
 * comes first so the app shell is available for offline navigations.
 */
export function buildPrecacheList(files: readonly string[]): string[] {
  const urls = files
    .map((f) => f.replace(/\\/g, '/').replace(/^\.?\//, ''))
    .filter((f) => {
      const base = f.split('/').pop() ?? '';
      if (f === SW_FILE) return false; // the SW is fetched by the browser itself
      if (base.startsWith('.')) return false;
      if (f.endsWith('.map')) return false;
      return true;
    })
    .sort();
  return ['./', ...urls];
}

/** Short, stable FNV-1a hash over (name, content) pairs, order independent of input order. */
export function hashBuild(entries: ReadonlyArray<{ name: string; content: Uint8Array }>): string {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  let h = 0x811c9dc5;
  const mix = (byte: number) => {
    h ^= byte;
    h = Math.imul(h, 0x01000193) >>> 0;
  };
  const enc = new TextEncoder();
  for (const { name, content } of sorted) {
    for (const b of enc.encode(name)) mix(b);
    mix(0);
    for (const b of content) mix(b);
    mix(0);
  }
  return h.toString(16).padStart(8, '0');
}

/** Replaces the precache markers in the service worker source. Throws if a marker is missing. */
export function injectPrecache(swSource: string, urls: readonly string[], version: string): string {
  if (!MANIFEST_MARKER.test(swSource) || !VERSION_MARKER.test(swSource)) {
    throw new Error(`${SW_FILE}: precache markers not found (was it already processed?)`);
  }
  return swSource
    .replace(MANIFEST_MARKER, () => JSON.stringify(urls, null, 2))
    .replace(VERSION_MARKER, () => JSON.stringify(version).replace(/"/g, "'"));
}

interface FsLike {
  readdir(dir: string, opts: { recursive: true }): Promise<string[]>;
  readFile(file: string): Promise<Uint8Array>;
  readFile(file: string, enc: 'utf8'): Promise<string>;
  writeFile(file: string, data: string): Promise<void>;
  stat(file: string): Promise<{ isFile(): boolean }>;
}

// Node built-ins are imported by name so this file type-checks without
// @types/node (the project's tsconfig only has DOM libs).
const NODE_FS: string = 'node:fs/promises';

export function swPrecache(): Plugin {
  let config: ResolvedConfig;
  return {
    name: 'slotcar-sw-precache',
    apply: 'build',
    configResolved(resolved) {
      config = resolved;
    },
    async closeBundle() {
      const fs = (await import(/* @vite-ignore */ NODE_FS)) as FsLike;
      const outDir = config.build.outDir.replace(/\\/g, '/');
      const root = config.root.replace(/\\/g, '/');
      const abs = /^([a-zA-Z]:)?\//.test(outDir) ? outDir : `${root}/${outDir}`;
      const swPath = `${abs}/${SW_FILE}`;

      const all = await fs.readdir(abs, { recursive: true });
      const files: string[] = [];
      for (const f of all) {
        if ((await fs.stat(`${abs}/${f}`)).isFile()) files.push(f);
      }
      const urls = buildPrecacheList(files);
      const entries = await Promise.all(
        urls
          .filter((u) => u !== './')
          .map(async (name) => ({ name, content: await fs.readFile(`${abs}/${name}`) })),
      );
      const sw = await fs.readFile(swPath, 'utf8');
      // The worker's own source is part of the version, so changing its logic rolls the cache too.
      const version = hashBuild([...entries, { name: SW_FILE, content: new TextEncoder().encode(sw) }]);
      await fs.writeFile(swPath, injectPrecache(sw, urls, version));
      config.logger.info(`[sw-precache] ${SW_FILE}: ${urls.length} URLs, version ${version}`);
    },
  };
}

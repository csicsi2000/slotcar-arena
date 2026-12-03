import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildPrecacheList, hashBuild, injectPrecache } from '../scripts/sw-precache';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('sw precache list', () => {
  it('lists the scope root first, then sorted output files with forward slashes', () => {
    const list = buildPrecacheList(['index.html', 'assets\\index-abc.js', 'assets/peerjs-1.js', 'icon-192.png']);
    expect(list).toEqual(['./', 'assets/index-abc.js', 'assets/peerjs-1.js', 'icon-192.png', 'index.html']);
  });

  it('leaves out the service worker itself, source maps and dotfiles', () => {
    const list = buildPrecacheList(['sw.js', 'assets/a.js.map', '.nojekyll', 'assets/.DS_Store', 'favicon.svg']);
    expect(list).toEqual(['./', 'favicon.svg']);
  });
});

describe('build hash', () => {
  it('is stable regardless of input order and changes with content', () => {
    const a = { name: 'a.js', content: bytes('one') };
    const b = { name: 'b.js', content: bytes('two') };
    expect(hashBuild([a, b])).toBe(hashBuild([b, a]));
    expect(hashBuild([a, b])).not.toBe(hashBuild([a, { name: 'b.js', content: bytes('tw0') }]));
    expect(hashBuild([a])).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('injectPrecache', () => {
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

  it('fills the markers in public/sw.js', () => {
    const out = injectPrecache(sw, ['./', 'assets/index-abc.js'], 'deadbeef');
    expect(out).toContain('"assets/index-abc.js"');
    expect(out).toContain("const BUILD_VERSION = 'deadbeef';");
    expect(out).not.toContain('__PRECACHE_MANIFEST__');
    // The injected list must still be valid JS.
    const m = /const PRECACHE_URLS = (\[[\s\S]*?\]);/.exec(out);
    expect(JSON.parse(m![1])).toEqual(['./', 'assets/index-abc.js']);
  });

  it('refuses to process a file twice', () => {
    const once = injectPrecache(sw, ['./'], '1');
    expect(() => injectPrecache(once, ['./'], '2')).toThrow(/markers/);
  });
});

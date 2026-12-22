import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { BUILTIN_MAPS } from '../src/track/builtinMaps';
import { TrackModel } from '../src/track/TrackModel';
import { batchStatic, keepUnbatched } from '../src/render/batchStatic';

/** Minimal canvas stub so the renderers' canvas textures build in node. */
function stubDocument(): void {
  if ((globalThis as { document?: unknown }).document) return;
  const ctx = new Proxy({}, {
    get: (_t, key) => (key === 'createLinearGradient' || key === 'createRadialGradient')
      ? () => ({ addColorStop() {} })
      : () => {},
    set: () => true,
  });
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx }),
  };
}

interface Counts { draws: number; shadowCasters: number }

/** Draw-call-relevant objects: every visible renderable is at least one draw. */
function count(root: THREE.Object3D): Counts {
  let draws = 0;
  let shadowCasters = 0;
  root.traverseVisible((o) => {
    const r = o as THREE.Mesh;
    if (!(r.isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite)) return;
    const groups = Array.isArray(r.material) ? r.geometry.groups.length : 1;
    draws += groups;
    if (r.castShadow) shadowCasters += groups;
  });
  return { draws, shadowCasters };
}

let TrackRenderer: typeof import('../src/render/TrackRenderer').TrackRenderer;
let Environment: typeof import('../src/render/Environment').Environment;

beforeAll(async () => {
  stubDocument();
  ({ TrackRenderer } = await import('../src/render/TrackRenderer'));
  ({ Environment } = await import('../src/render/Environment'));
});

function build(id: string) {
  const map = BUILTIN_MAPS.find((m) => m.id === id)!;
  const track = new TrackModel(map);
  const scene = new THREE.Scene();
  const tr = new TrackRenderer(track, map.theme);
  scene.add(tr.group);
  const env = new Environment(scene, track, map.theme);
  env.rebuild(track, map.theme, tr.props);
  scene.add(env.group);
  return { tr, env, scene, map };
}

describe('batchStatic', () => {
  it('bakes transforms, keeps shadow flags and merges equal-looking materials', () => {
    const root = new THREE.Group();
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const matA = new THREE.MeshStandardMaterial({ color: 0xff0000 });
    const matA2 = new THREE.MeshStandardMaterial({ color: 0xff0000 });
    const matB = new THREE.MeshStandardMaterial({ color: 0x00ff00 });
    const parent = new THREE.Group();
    parent.position.set(10, 0, 0);
    parent.rotation.y = Math.PI / 2;
    root.add(parent);
    const a = new THREE.Mesh(geo, matA); a.position.set(0, 2, 5); a.castShadow = true;
    const b = new THREE.Mesh(geo, matA2); b.position.set(-3, 0, 0); b.scale.set(1, 4, 1); b.castShadow = true;
    const c = new THREE.Mesh(geo, matB);
    const d = new THREE.Mesh(geo, matB);
    const keep = new THREE.Mesh(geo, matB); keepUnbatched(keep);
    parent.add(a, c, keep);
    root.add(b, d);

    root.updateMatrixWorld(true);
    const before = new THREE.Box3().setFromObject(root);
    const merged = batchStatic(root);
    const after = new THREE.Box3().setFromObject(root);

    expect(merged).toHaveLength(2);
    expect(after.min.distanceTo(before.min)).toBeLessThan(1e-6);
    expect(after.max.distanceTo(before.max)).toBeLessThan(1e-6);
    const meshes: THREE.Mesh[] = [];
    root.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    expect(meshes).toHaveLength(3);
    expect(meshes).toContain(keep);
    const red = meshes.find((m) => m.material === matA)!;
    expect(red.castShadow).toBe(true);
    expect(red.geometry.index!.count).toBe(2 * geo.index!.count);
  });
});

describe('static scenery batching', () => {
  for (const map of BUILTIN_MAPS) {
    it(`${map.name} (${map.theme}) keeps trackside draw calls low`, () => {
      const { tr, env, scene } = build(map.id);
      const c = count(scene);
      // Unbatched this was 680-960 objects (+300-560 shadow casters).
      expect(c.draws).toBeLessThan(130);
      expect(c.shadowCasters).toBeLessThan(25);

      // The start lights stay separate objects that light up one by one.
      const lenses: THREE.Mesh[] = [];
      tr.group.traverse((o) => { if (o.userData.noBatch) lenses.push(o as THREE.Mesh); });
      expect(lenses).toHaveLength(5);
      tr.setStartLights(2);
      const lit = lenses.map((l) => (l.material as THREE.MeshBasicMaterial).color.getHex());
      expect(lit.filter((h) => h === lit[0])).toHaveLength(2);
      expect(lit[2]).not.toBe(lit[0]);

      // Every merged geometry is released when the track is rebuilt.
      const batched: THREE.BufferGeometry[] = [];
      scene.traverse((o) => { if (o.name === 'batched') batched.push((o as THREE.Mesh).geometry); });
      expect(batched.length).toBeGreaterThan(10);
      let disposed = 0;
      for (const g of batched) g.addEventListener('dispose', () => { disposed++; });
      tr.dispose();
      env.dispose();
      expect(disposed).toBe(batched.length);
    });
  }
});

describe('trackside obstacles', () => {
  for (const map of BUILTIN_MAPS) {
    it(`registers solid props clear of the road on ${map.name}`, () => {
      const { tr } = build(map.id);
      const solids = tr.props.solids;
      expect(solids.length).toBeGreaterThan(20);
      const track = new TrackModel(map);
      for (const o of solids) {
        const p = track.project(o);
        // Nothing solid stands on a table-level road a car is driving on.
        if (track.surfaceY(p.s, 0) < 0.15) expect(Math.abs(p.lateral) - o.r).toBeGreaterThan(map.width / 2);
      }
    });
  }
});

describe('living-room setting', () => {
  it('leaves everything a car can hit exactly where it is outdoors', () => {
    for (const map of BUILTIN_MAPS.slice(0, 4)) {
      const solids = (setting: 'landscape' | 'room') => {
        const track = new TrackModel(map);
        const scene = new THREE.Scene();
        const tr = new TrackRenderer(track, map.theme, setting === 'room');
        const env = new Environment(scene, track, map.theme);
        env.setting = setting;
        env.rebuild(track, map.theme, tr.props);
        const list = JSON.stringify(tr.props.solids);
        tr.dispose();
        env.dispose();
        return list;
      };
      expect(solids('room'), map.name).toBe(solids('landscape'));
    }
  });
});

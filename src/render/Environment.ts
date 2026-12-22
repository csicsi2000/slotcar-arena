import * as THREE from 'three';
import type { Theme, Vec2 } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import type { PropSpace } from './PropSpace';
import { batchStatic, keepUnbatched } from './batchStatic';
import { PropKit, hash01, valueNoise } from './PropKit';
import { grassTexture, grassTint, grassUv } from './paint';
import { GROUND_Y, addTree, type TreeKind } from './Scenery';
import { buildRoom } from './Room';

/** Where the set is laid out: open country, or the floor of a living room. */
export type Setting = 'landscape' | 'room';

function glowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,240,200,0.9)');
  grad.addColorStop(0.3, 'rgba(255,215,140,0.35)');
  grad.addColorStop(1, 'rgba(255,200,120,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

/** Sky gradient per theme: zenith, horizon (= fog colour) and a glow toward the sun. */
const SKY: Record<Theme, { zenith: number; horizon: number; glow: number }> = {
  day: { zenith: 0x3f86d6, horizon: 0xbfdcec, glow: 0xfff6dc },
  dusk: { zenith: 0x2a2350, horizon: 0xe59a6a, glow: 0xffc27a },
  night: { zenith: 0x02040c, horizon: 0x0d1630, glow: 0x1b2850 },
};

/** Far-field woodland colours. */
const FOREST: Record<Theme, { pine: number[]; leaf: number[] }> = {
  day: { pine: [0x2b6a3f, 0x2f7244, 0x275f39], leaf: [0x4a8738, 0x579541, 0x427c34, 0x5f9a43] },
  dusk: { pine: [0x2d5839, 0x33603d], leaf: [0x5e7a35, 0x6c7d37, 0xa86a2c, 0x56702f] },
  night: { pine: [0x11261c, 0x152e21], leaf: [0x183022, 0x1c3526, 0x152b1e] },
};

/** Radius of the sky dome; it follows the camera, so it only needs to sit inside the far plane. */
const DOME_RADIUS = 1000;

/** Ground, sky, lighting, the far landscape and street lamps for a map theme. */
export class Environment {
  readonly group = new THREE.Group();
  private scene: THREE.Scene;
  private disposables: { dispose(): void }[] = [];
  private streetlights: { x: number; y: number; z: number }[] = [];
  private pointLights: THREE.PointLight[] = [];
  private sun: THREE.DirectionalLight | null = null;
  /** Graphics quality: sun shadow-map resolution and how many lamp point
   * lights may light the scene (each one is paid for in every lit shader). */
  private shadowSize = 2048;
  private lightBudget = 8;
  private theme: Theme = 'day';
  /** Where the set is laid out (takes effect on the next rebuild). */
  setting: Setting = 'landscape';
  private sunDir = new THREE.Vector3(0, 1, 0);
  /** Whole table: what the overview camera needs the sun to cover. */
  private full = { x: 0, z: 0, extent: 100 };

  constructor(scene: THREE.Scene, track: TrackModel, theme: Theme) {
    this.scene = scene;
    this.rebuild(track, theme);
  }

  rebuild(track: TrackModel, theme: Theme, props?: PropSpace): void {
    this.disposeContents();
    this.theme = theme;
    const bounds = track.tableBounds();
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    const sizeX = bounds.maxX - bounds.minX;
    const sizeZ = bounds.maxZ - bounds.minZ;
    // Big circuits are seen from further away: the haze moves out with them.
    const radius = Math.max(sizeX, sizeZ) / 2;
    const fogNear = theme === 'night' ? Math.max(170, radius * 1.2) : Math.max(260, radius * 1.3);
    const fogFar = theme === 'night' ? Math.max(420, radius * 3.1) : Math.max(620, radius * 3.4);

    const sky = SKY[theme];
    this.scene.background = new THREE.Color(sky.horizon);
    const room = this.setting === 'room';
    // Indoors the air is clear: only a trace of haze for depth.
    this.scene.fog = room ? null : new THREE.Fog(sky.horizon, fogNear, fogFar);

    const kit = new PropKit(theme);
    this.sunDir = this.buildLights(cx, cz, sizeX, sizeZ, theme);
    if (room) {
      // The grass becomes a play mat on the floor of a living room. The toy
      // trees on it stay exactly where they are: they are solid to the cars.
      this.buildGround(cx, cz, sizeX / 2, theme, sizeZ / 2);
      this.buildTableWoods(kit, track, cx, cz, radius + fogFar * 0.45, theme, props, 'table');
      buildRoom(this.group, kit, track, theme, this.disposables);
    } else {
      this.buildGround(cx, cz, radius + fogFar + 150, theme);
      this.buildSky(theme, this.sunDir);
      this.buildLandscape(kit, track, cx, cz, radius, fogFar, theme, props);
    }

    this.streetlights = [];
    if (theme !== 'day') {
      this.buildStreetlights(track, theme, props);
    }
    // Lamp posts, forests and hills share a few looks: one draw call each.
    this.disposables.push(...batchStatic(this.group), kit);
  }

  /** Grass to the horizon, with a slow colour wash so the texture repeat never reads. */
  private buildGround(cx: number, cz: number, half: number, theme: Theme, halfZ = half): void {
    const segments = 96;
    const geo = new THREE.PlaneGeometry(half * 2, halfZ * 2, segments, segments);
    geo.rotateX(-Math.PI / 2);
    const tex = grassTexture(theme);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i) + cx;
      const z = pos.getZ(i) + cz;
      // World-anchored, so banked-turn embankments match the grass exactly.
      const [u, v] = grassUv(x, z);
      uv.setXY(i, u, v);
      grassTint(x, z, theme, c).toArray(colors, i * 3);
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.MeshStandardMaterial({
      map: tex, vertexColors: true, roughness: 0.96, metalness: 0,
      // Push the grass back in depth so it never shows through the road
      // apron and the paths that lie just above it, however far away.
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 4,
    });
    const ground = new THREE.Mesh(geo, mat);
    ground.position.set(cx, GROUND_Y, cz);
    ground.receiveShadow = true;
    keepUnbatched(ground);
    this.group.add(ground);
    this.disposables.push(geo, mat, tex);
  }

  private buildLights(cx: number, cz: number, sizeX: number, sizeZ: number, theme: Theme): THREE.Vector3 {
    const hemiColors: Record<Theme, [number, number, number]> = {
      // The sky itself lights the scene too (GameRenderer.bakeSkyLight), so
      // this only fills in what is left.
      day: [0xdceeff, 0x3d5a2c, 0.95],
      dusk: [0xffb987, 0x2a2a24, 0.7],
      night: [0x3a4f8c, 0x141d22, 1.15],
    };
    const [skyColor, ground, intensity] = hemiColors[theme];
    this.group.add(new THREE.HemisphereLight(skyColor, this.setting === 'room' ? 0x8d8478 /* floorboards, not grass */ : ground, intensity));

    const sunConfig: Record<Theme, { color: number; intensity: number; pos: [number, number, number] }> = {
      day: { color: 0xfff1d6, intensity: 2.6, pos: [80, 120, 60] },
      dusk: { color: 0xffa066, intensity: 2.1, pos: [-100, 65, 40] },
      night: { color: 0x8baaff, intensity: 0.8, pos: [60, 130, -50] },
    };
    const sunCfg = sunConfig[theme];
    const sun = new THREE.DirectionalLight(sunCfg.color, sunCfg.intensity);
    sun.position.set(cx + sunCfg.pos[0], sunCfg.pos[1], cz + sunCfg.pos[2]);
    sun.castShadow = true;
    sun.shadow.mapSize.set(this.shadowSize, this.shadowSize);
    const extent = Math.max(sizeX, sizeZ) * 0.62;
    sun.shadow.camera.left = -extent;
    sun.shadow.camera.right = extent;
    sun.shadow.camera.top = extent;
    sun.shadow.camera.bottom = -extent;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 400 + extent;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.05;
    this.full = { x: cx, z: cz, extent };
    sun.target.position.set(cx, 0, cz);
    this.group.add(sun, sun.target);
    this.sun = sun;
    return new THREE.Vector3(...sunCfg.pos).normalize();
  }

  /**
   * A gradient dome that rides with whichever camera renders it, a sun or
   * moon, and stars at night. Nothing here is fogged: it IS the horizon.
   */
  private buildSky(theme: Theme, sunDir: THREE.Vector3): void {
    const sky = SKY[theme];
    const geo = new THREE.SphereGeometry(DOME_RADIUS, 48, 24);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const zenith = new THREE.Color(sky.zenith);
    const horizon = new THREE.Color(sky.horizon);
    const glow = new THREE.Color(sky.glow);
    const flat = new THREE.Vector3(sunDir.x, 0, sunDir.z).normalize();
    const v = new THREE.Vector3();
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).normalize();
      const up = Math.max(0, v.y);
      c.copy(horizon).lerp(zenith, Math.pow(up, 0.55));
      // Warm glow on the horizon toward the sun.
      const toward = Math.max(0, new THREE.Vector3(v.x, 0, v.z).normalize().dot(flat));
      c.lerp(glow, Math.pow(toward, 6) * (1 - up) * (theme === 'day' ? 0.35 : 0.6));
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false,
    });
    const dome = new THREE.Mesh(geo, mat);
    this.followCamera(dome, -2);
    this.group.add(dome);
    this.disposables.push(geo, mat);

    // Sun (dusk) or moon (night) as a soft disc on the dome.
    if (theme !== 'day') {
      const tex = glowTexture();
      const spriteMat = new THREE.SpriteMaterial({
        map: tex, color: theme === 'dusk' ? 0xffb066 : 0xdfe8ff, fog: false,
        depthWrite: false, transparent: true, blending: THREE.AdditiveBlending,
      });
      const disc = new THREE.Sprite(spriteMat);
      const height = theme === 'dusk' ? 0.08 : 0.45;
      const dir = new THREE.Vector3(flat.x, height, flat.z).normalize().multiplyScalar(DOME_RADIUS * 0.9);
      disc.scale.setScalar(theme === 'dusk' ? 260 : 120);
      this.followCamera(disc, -1, dir);
      this.group.add(disc);
      this.disposables.push(tex, spriteMat);
    }

    if (theme === 'night') {
      const count = 900;
      const starPos = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const a = hash01(i, 1) * Math.PI * 2;
        const y = 0.08 + hash01(i, 2) * 0.92;
        const r = Math.sqrt(1 - y * y);
        starPos.set([Math.cos(a) * r * DOME_RADIUS * 0.95, y * DOME_RADIUS * 0.95, Math.sin(a) * r * DOME_RADIUS * 0.95], i * 3);
      }
      const starGeo = new THREE.BufferGeometry();
      starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
      const starMat = new THREE.PointsMaterial({
        color: 0xdfe8ff, size: 1.6, sizeAttenuation: false, fog: false, depthWrite: false, transparent: true, opacity: 0.85,
      });
      const stars = new THREE.Points(starGeo, starMat);
      this.followCamera(stars, -1);
      this.group.add(stars);
      this.disposables.push(starGeo, starMat);
    }
  }

  /** Keep a sky object centred on the camera that is about to draw it. */
  private followCamera(object: THREE.Object3D, renderOrder: number, offset = new THREE.Vector3()): void {
    object.renderOrder = renderOrder;
    object.frustumCulled = false;
    keepUnbatched(object);
    object.onBeforeRender = (_r, _s, camera) => {
      object.position.copy(camera.position).add(offset);
      object.updateMatrixWorld();
    };
  }

  /**
   * Everything past the trackside: woods and copses over the open ground,
   * a ring of hills (mountains behind them on dusk circuits) and clouds.
   */
  private buildLandscape(
    kit: PropKit, track: TrackModel, cx: number, cz: number, radius: number, fogFar: number,
    theme: Theme, props?: PropSpace,
  ): void {
    this.buildTableWoods(kit, track, cx, cz, radius + fogFar * 0.45, theme, props, 'all');

    // Rolling hills around the horizon, half-hidden in the haze.
    this.buildHorizon(kit, cx, cz, radius, fogFar, theme);
  }

  private buildTableWoods(
    kit: PropKit, track: TrackModel, cx: number, cz: number, reach: number,
    theme: Theme, props: PropSpace | undefined, area: 'table' | 'all',
  ): void {
    const table = track.tableBounds();
    // Woods: a jittered grid over the open ground, thinned by a noise field
    // into copses and meadows. Inside the table they are single trees, well
    // clear of the track and every trackside prop; past it, where the haze
    // takes over, whole canopies stand in for many trees each.
    const foliage = FOREST[theme];
    let idx = 0;
    for (const pass of ['table', 'far'] as const) {
      const cell = pass === 'table' ? 10 : 17;
      for (let gx = cx - reach; gx <= cx + reach; gx += cell) {
        for (let gz = cz - reach; gz <= cz + reach; gz += cell) {
          idx++;
          const x = gx + (hash01(idx, 1) - 0.5) * cell * 0.9;
          const z = gz + (hash01(idx, 2) - 0.5) * cell * 0.9;
          if (Math.hypot(x - cx, z - cz) > reach) continue;
          const inside = x > table.minX - 12 && x < table.maxX + 12 && z > table.minZ - 12 && z < table.maxZ + 12;
          if ((pass === 'table') !== inside) continue;
          // Indoors only the mat has trees: exactly the solid ones, so what a
          // car can hit is the same in either setting, on every screen.
          const onMat = x > table.minX && x < table.maxX && z > table.minZ && z < table.maxZ;
          const wood = valueNoise(x / 70, z / 70, 31);
          if (wood < (inside ? 0.52 : 0.42)) continue;
          const kindN = valueNoise(x / 120, z / 120, 37);
          const u = hash01(idx, 4);
          if (inside) {
            if (!props || props.blocked({ x, z }, 3, 24)) continue;
            const kind: TreeKind = kindN < 0.45 ? 'pine' : kindN < 0.75 ? 'broadleaf'
              : theme === 'dusk' ? 'autumn' : 'poplar';
            const scale = 1.0 + hash01(idx, 3) * 0.6;
            props.reserve({ x, z }, 2);
            if (onMat) props.solid({ x, z }, 0.4 * scale, 7 * scale);
            if (area === 'table' && !onMat) continue;
            addTree(kit, this.group, x, z, kind, scale, u, theme, false, true);
          } else if (area === 'table') {
            continue;
          } else if (kindN < 0.42) {
            // A stand of tall conifers.
            const h = 11 + u * 9;
            const cone = kit.cone(1, 1, foliage.pine[Math.floor(u * 3) % foliage.pine.length], 'foliage', 6);
            cone.position.set(x, GROUND_Y + h / 2 - 0.5, z);
            cone.scale.set(4 + u * 2, h, 4 + u * 2);
            this.group.add(cone);
          } else {
            // A broadleaf canopy, a few trees wide.
            const w = 8 + u * 6;
            const blob = kit.blob(1, foliage.leaf[Math.floor(u * 4) % foliage.leaf.length], 'foliage', 0);
            blob.position.set(x, GROUND_Y + w * 0.35, z);
            blob.scale.set(w, w * (0.65 + hash01(idx, 6) * 0.25), w * (0.8 + hash01(idx, 7) * 0.3));
            blob.rotation.y = u * 6;
            this.group.add(blob);
          }
        }
      }
    }

  }

  private buildHorizon(kit: PropKit, cx: number, cz: number, radius: number, fogFar: number, theme: Theme): void {
    const hillR = radius + fogFar * 0.62;
    const hillColor = theme === 'night' ? [0x0d1a14, 0x101d18] : theme === 'dusk' ? [0x4e5534, 0x5c5b37, 0x454b30] : [0x4c7f3a, 0x5b8a40, 0x45753a];
    const hills = 46;
    for (let i = 0; i < hills; i++) {
      const a = (i / hills) * Math.PI * 2 + hash01(i, 5) * 0.08;
      const r = hillR + hash01(i, 6) * fogFar * 0.15;
      const w = 70 + hash01(i, 7) * 90;
      const h = 22 + hash01(i, 8) * 40;
      const hill = kit.blob(1, hillColor[i % hillColor.length], 'foliage', 1);
      hill.position.set(cx + Math.cos(a) * r, GROUND_Y - h * 0.25, cz + Math.sin(a) * r);
      hill.scale.set(w, h, w * 0.8);
      hill.rotation.y = a;
      this.group.add(hill);
    }
    if (theme !== 'night') {
      const peaks = 22;
      const rockColor = theme === 'dusk' ? 0x6d5a5e : 0x7d8796;
      for (let i = 0; i < peaks; i++) {
        const a = (i / peaks) * Math.PI * 2 + hash01(i, 9) * 0.2;
        const r = hillR + fogFar * 0.24 + hash01(i, 10) * 40;
        const h = 90 + hash01(i, 11) * 110;
        const w = 70 + hash01(i, 12) * 60;
        const peak = kit.cone(1, 1, rockColor, 'foliage', 5);
        peak.position.set(cx + Math.cos(a) * r, h / 2 - 2, cz + Math.sin(a) * r);
        peak.scale.set(w, h, w);
        peak.rotation.y = hash01(i, 13) * 6;
        const cap = kit.cone(1, 1, theme === 'dusk' ? 0xf6d6c4 : 0xf4f7fb, 'foliage', 5);
        cap.position.set(peak.position.x, h * 0.85 - 2, peak.position.z);
        cap.scale.set(w * 0.3, h * 0.3 + 0.5, w * 0.3);
        cap.rotation.y = peak.rotation.y;
        this.group.add(peak, cap);
      }

      // Puffy clouds, unfogged, drifting at altitude.
      const clouds = 14;
      const cloudColor = theme === 'dusk' ? [0xf2b59a, 0xd99a8a] : [0xffffff, 0xeef3f8];
      for (let i = 0; i < clouds; i++) {
        const a = hash01(i, 20) * Math.PI * 2;
        const r = radius * 0.6 + hash01(i, 21) * fogFar * 0.7;
        const y = 140 + hash01(i, 22) * 90;
        const puffs = 4 + Math.floor(hash01(i, 23) * 4);
        for (let k = 0; k < puffs; k++) {
          const size = 14 + hash01(i, 30 + k) * 14;
          const puff = kit.blob(size, cloudColor[k % 2], 'sky', 1);
          puff.position.set(
            cx + Math.cos(a) * r + (k - puffs / 2) * 16,
            y + hash01(i, 40 + k) * 8,
            cz + Math.sin(a) * r + (hash01(i, 50 + k) - 0.5) * 20,
          );
          puff.scale.set(1.3, 0.6, 1);
          this.group.add(puff);
        }
      }
    }
  }

  private buildStreetlights(track: TrackModel, theme: Theme, props?: PropSpace): void {
    const spacing = 26;
    const count = Math.min(24, Math.floor(track.length / spacing));
    const poleGeo = new THREE.CylinderGeometry(0.11, 0.17, 6.2, 10);
    const baseGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.5, 10);
    const armGeo = new THREE.BoxGeometry(0.12, 0.12, 1.9);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2c3444, roughness: 0.5, metalness: 0.55 });
    const lampGeo = new THREE.BoxGeometry(0.55, 0.18, 1.2);
    const lampMat = new THREE.MeshBasicMaterial({ color: theme === 'night' ? 0xffe8ad : 0xffb36b });
    // Brighter than white: these bloom.
    lampMat.color.multiplyScalar(2.4);
    const haloMat = new THREE.SpriteMaterial({
      map: glowTexture(), color: 0xffd89a, transparent: true, opacity: 0.5, // bloom adds the rest
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.disposables.push(poleGeo, baseGeo, armGeo, poleMat, lampGeo, lampMat, haloMat, haloMat.map!);

    // Raised road low enough for a 6 m lamp to poke through it.
    const decks = track.samples.filter((sample) => sample.y > 0.6 && sample.y < 7.2);
    const reach = track.map.width / 2 + 1.4;
    const underDeck = (p: Vec2, ownS: number) => decks.some((d) =>
      Math.abs(track.signedDistance(d.s, ownS)) > 30 && Math.hypot(d.pos.x - p.x, d.pos.z - p.z) < reach);
    for (let i = 0; i < count; i++) {
      const s = track.wrapS((i / count) * track.length);
      const y = track.sampleAt(s).y;
      // Lamps stand on the table, beside the road, clear of every lane and prop.
      if (y > 0.3) continue;
      const lateral = track.map.width / 2 + 2.8;
      const pos = track.pointAt(s, lateral);
      // ...and never under a deck that runs above the road (stacked roads).
      if (underDeck(pos, s) || underDeck(track.pointAt(s, lateral - 1.6), s)) continue;
      if (props) {
        if (props.blocked(pos, 0.4, 0.3)) continue;
        props.reserve(pos, 0.5);
        props.solid(pos, 0.3, 6.2);
      } else if (track.inPitZone(s)) continue;
      const lampPos = track.pointAt(s, lateral - 1.6);
      this.streetlights.push({ x: lampPos.x, y: y + 5.9, z: lampPos.z });

      const lampGroup = new THREE.Group();
      lampGroup.position.set(pos.x, y, pos.z);
      lampGroup.rotation.y = -track.headingAt(s);

      const base = new THREE.Mesh(baseGeo, poleMat);
      base.position.set(0, 0.25, 0);
      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(0, 3.1, 0);
      pole.castShadow = true;
      const arm = new THREE.Mesh(armGeo, poleMat);
      arm.position.set(0, 6.1, 0.85);
      const lamp = new THREE.Mesh(lampGeo, lampMat);
      lamp.position.set(0, 6.02, 1.6);
      lampGroup.add(base, pole, arm, lamp);
      this.group.add(lampGroup);

      if (theme === 'night') {
        const halo = new THREE.Sprite(haloMat);
        halo.position.set(lampPos.x, y + 5.95, lampPos.z);
        halo.scale.set(6.5, 6.5, 1);
        this.group.add(halo);
      }
    }

    const poolSize = 8;
    for (let i = 0; i < poolSize; i++) {
      const light = new THREE.PointLight(0xffd7a0, theme === 'night' ? 145 : 60, 42, 2);
      light.position.set(0, 5.8, 0);
      light.visible = i < this.lightBudget;
      this.group.add(light);
      this.pointLights.push(light);
    }
  }

  /** Scale the expensive lighting knobs with the graphics quality. */
  setQuality(shadowSize: number, pointLights: number): void {
    this.lightBudget = pointLights;
    this.pointLights.forEach((light, i) => { light.visible = i < pointLights; });
    if (shadowSize === this.shadowSize) return;
    this.shadowSize = shadowSize;
    const sun = this.sun;
    if (!sun) return;
    sun.shadow.mapSize.set(shadowSize, shadowSize);
    // The old render target is sized for the old resolution: drop it and
    // three makes a new one on the next shadow pass.
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  }

  /**
   * Point the sun's shadow map at one stretch of road (null = the whole
   * table, for the overview). A map stretched over a big circuit had 25 cm
   * texels, too coarse for a car; over ~170 m a car gets a crisp shadow.
   */
  aimShadow(at: Vec2 | null, heading = 0): void {
    const sun = this.sun;
    if (!sun) return;
    const extent = at ? Math.min(85, this.full.extent) : this.full.extent;
    let x = at ? at.x + Math.cos(heading) * 48 : this.full.x;
    let z = at ? at.z + Math.sin(heading) * 48 : this.full.z;
    const cam = sun.shadow.camera;
    if (cam.right !== extent) {
      cam.left = cam.bottom = -extent;
      cam.right = cam.top = extent;
      cam.updateProjectionMatrix();
    }
    // Move in whole texels as the light sees them, or edges crawl.
    const texel = (extent * 2) / this.shadowSize;
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), this.sunDir).normalize();
    const up = new THREE.Vector3().crossVectors(this.sunDir, right);
    const a = x * right.x + z * right.z;
    const b = x * up.x + z * up.z;
    const da = Math.round(a / texel) * texel - a;
    const db = Math.round(b / texel) * texel - b;
    const target = new THREE.Vector3(x, 0, z).addScaledVector(right, da).addScaledVector(up, db);
    x = target.x;
    z = target.z;
    sun.target.position.copy(target);
    sun.position.copy(target).addScaledVector(this.sunDir, 160 + this.full.extent * 0.3);
    sun.updateMatrixWorld();
    sun.target.updateMatrixWorld();
  }

  /** Move the limited point-light pool to the lamps nearest the action. */
  update(focus: Vec2): void {
    if (!this.pointLights.length || !this.streetlights.length) return;
    const sorted = [...this.streetlights].sort((a, b) => {
      const da = (a.x - focus.x) ** 2 + (a.z - focus.z) ** 2;
      const db = (b.x - focus.x) ** 2 + (b.z - focus.z) ** 2;
      return da - db;
    });
    this.pointLights.forEach((light, i) => {
      const pos = sorted[i];
      if (pos) light.position.set(pos.x, pos.y, pos.z);
      else light.intensity = 0;
    });
  }

  private disposeContents(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    // A DirectionalLight owns a shadow render target; detach-and-clear alone
    // leaks a 2048x2048 depth texture on every track rebuild.
    this.sun?.dispose();
    this.sun = null;
    this.pointLights = [];
    this.streetlights = [];
    this.group.clear();
  }

  dispose(): void {
    this.disposeContents();
    this.group.removeFromParent();
  }
}

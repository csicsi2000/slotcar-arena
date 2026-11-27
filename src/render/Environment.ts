import * as THREE from 'three';
import type { Theme, Vec2 } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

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

/** Table, sky, lighting and street furniture for a map theme. */
export class Environment {
  readonly group = new THREE.Group();
  private scene: THREE.Scene;
  private disposables: { dispose(): void }[] = [];
  private streetlights: Vec2[] = [];
  private pointLights: THREE.PointLight[] = [];
  private theme: Theme = 'day';

  constructor(scene: THREE.Scene, track: TrackModel, theme: Theme) {
    this.scene = scene;
    this.rebuild(track, theme);
  }

  rebuild(track: TrackModel, theme: Theme): void {
    this.disposeContents();
    this.theme = theme;
    const bounds = track.bounds();
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;
    const sizeX = bounds.maxX - bounds.minX + 40;
    const sizeZ = bounds.maxZ - bounds.minZ + 40;

    const bg = theme === 'night' ? 0x050813 : theme === 'dusk' ? 0x2b2138 : 0xa9cbe0;
    this.scene.background = new THREE.Color(bg);
    this.scene.fog = new THREE.Fog(bg, theme === 'night' ? 170 : 260, theme === 'night' ? 420 : 620);

    // Layered tabletop underneath the circuit.
    // Table top sits slightly below the track ribbons to avoid depth fighting.
    const tableGeo = new THREE.BoxGeometry(sizeX, 1.8, sizeZ);
    const tableMat = new THREE.MeshStandardMaterial({ color: theme === 'night' ? 0x0d1119 : 0x202631, roughness: 0.9 });
    const table = new THREE.Mesh(tableGeo, tableMat);
    table.position.set(cx, -1.0, cz);
    table.receiveShadow = true;
    this.group.add(table);
    this.disposables.push(tableGeo, tableMat);

    const rimGeo = new THREE.BoxGeometry(sizeX + 3, 1.3, sizeZ + 3);
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x080a10, roughness: 0.7, metalness: 0.2 });
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.position.set(cx, -2.1, cz);
    this.group.add(rim);
    this.disposables.push(rimGeo, rimMat);

    const hemiColors: Record<Theme, [number, number, number]> = {
      day: [0xdceeff, 0x30323a, 1.5],
      dusk: [0xffb987, 0x1d1e2a, 0.95],
      night: [0x1b2545, 0x04060b, 0.5],
    };
    const [sky, ground, intensity] = hemiColors[theme];
    const hemi = new THREE.HemisphereLight(sky, ground, intensity);
    this.group.add(hemi);

    const sunConfig: Record<Theme, { color: number; intensity: number; pos: [number, number, number] }> = {
      day: { color: 0xffffff, intensity: 2.3, pos: [80, 120, 60] },
      dusk: { color: 0xffa066, intensity: 1.85, pos: [-100, 65, 40] },
      night: { color: 0x8baaff, intensity: 0.45, pos: [60, 130, -50] },
    };
    const sunCfg = sunConfig[theme];
    const sun = new THREE.DirectionalLight(sunCfg.color, sunCfg.intensity);
    sun.position.set(cx + sunCfg.pos[0], sunCfg.pos[1], cz + sunCfg.pos[2]);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const extent = Math.max(sizeX, sizeZ) * 0.62;
    sun.shadow.camera.left = -extent;
    sun.shadow.camera.right = extent;
    sun.shadow.camera.top = extent;
    sun.shadow.camera.bottom = -extent;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 400;
    sun.shadow.bias = -0.0004;
    sun.target.position.set(cx, 0, cz);
    this.group.add(sun, sun.target);

    this.streetlights = [];
    if (theme !== 'day') {
      this.buildStreetlights(track, theme);
    }
  }

  private buildStreetlights(track: TrackModel, theme: Theme): void {
    const spacing = 26;
    const count = Math.min(20, Math.floor(track.length / spacing));
    const poleGeo = new THREE.CylinderGeometry(0.11, 0.16, 6.2, 8);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2c3240, roughness: 0.6, metalness: 0.4 });
    const lampGeo = new THREE.BoxGeometry(1.25, 0.22, 0.5);
    const lampMat = new THREE.MeshBasicMaterial({ color: theme === 'night' ? 0xffe6a8 : 0xffb066 });
    const haloMat = new THREE.SpriteMaterial({
      map: glowTexture(), color: 0xffd89a, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.disposables.push(poleGeo, poleMat, lampGeo, lampMat, haloMat, haloMat.map!);

    for (let i = 0; i < count; i++) {
      const s = track.wrapS((i / count) * track.length);
      const lateral = track.map.width / 2 + 3.4;
      const pos = track.pointAt(s, lateral);
      this.streetlights.push(pos);

      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.set(pos.x, 3.1, pos.z);
      pole.castShadow = true;
      this.group.add(pole);

      const lamp = new THREE.Mesh(lampGeo, lampMat);
      lamp.position.set(pos.x, 6.15, pos.z);
      this.group.add(lamp);

      if (theme === 'night') {
        const halo = new THREE.Sprite(haloMat);
        halo.position.set(pos.x, 6.05, pos.z);
        halo.scale.set(6, 6, 1);
        this.group.add(halo);
      }
    }

    const poolSize = 8;
    for (let i = 0; i < poolSize; i++) {
      const light = new THREE.PointLight(0xffd7a0, theme === 'night' ? 95 : 45, 30, 2);
      light.position.set(0, 5.8, 0);
      this.group.add(light);
      this.pointLights.push(light);
    }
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
      if (pos) light.position.set(pos.x, 5.9, pos.z);
      else light.intensity = 0;
    });
  }

  private disposeContents(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.pointLights = [];
    this.group.clear();
  }

  dispose(): void {
    this.disposeContents();
    this.group.removeFromParent();
  }
}

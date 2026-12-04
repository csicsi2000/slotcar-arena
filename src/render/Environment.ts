import * as THREE from 'three';
import type { Theme, Vec2 } from '../core/types';
import type { TrackModel } from '../track/TrackModel';
import type { PropSpace } from './PropSpace';
import { batchStatic } from './batchStatic';

/** Subtle tabletop grid: gives a sense of speed and reads well from above. */
function tableTexture(theme: Theme): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = theme === 'night' ? '#0c111b' : theme === 'dusk' ? '#242332' : '#1e3028';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle felt / turf grain texture
  for (let i = 0; i < 1600; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,255,255,0.018)' : 'rgba(0,0,0,0.025)';
    ctx.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
  }

  ctx.strokeStyle = theme === 'day' ? 'rgba(200, 235, 215, 0.065)' : 'rgba(190, 215, 245, 0.07)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 256; i += 32) {
    ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 256); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(256, i); ctx.stroke();
  }
  ctx.strokeStyle = theme === 'day' ? 'rgba(200, 235, 215, 0.11)' : 'rgba(190, 215, 245, 0.12)';
  ctx.lineWidth = 3;
  ctx.strokeRect(1, 1, 254, 254);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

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
  private streetlights: { x: number; y: number; z: number }[] = [];
  private pointLights: THREE.PointLight[] = [];
  private sun: THREE.DirectionalLight | null = null;
  private theme: Theme = 'day';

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

    const bg = theme === 'night' ? 0x050813 : theme === 'dusk' ? 0x2b2138 : 0xa9cbe0;
    this.scene.background = new THREE.Color(bg);
    this.scene.fog = new THREE.Fog(bg, theme === 'night' ? 170 : 260, theme === 'night' ? 420 : 620);

    // Layered tabletop underneath the circuit.
    // Table top sits slightly below the track ribbons to avoid depth fighting.
    const tableGeo = new THREE.BoxGeometry(sizeX, 1.8, sizeZ);
    const tableTex = tableTexture(theme);
    tableTex.repeat.set(Math.max(1, Math.round(sizeX / 20)), Math.max(1, Math.round(sizeZ / 20)));
    const tableMat = new THREE.MeshStandardMaterial({
      map: tableTex, color: 0xffffff, roughness: 0.9,
    });
    const table = new THREE.Mesh(tableGeo, tableMat);
    table.position.set(cx, -1.0, cz);
    table.receiveShadow = true;
    this.group.add(table);
    this.disposables.push(tableGeo, tableMat, tableTex);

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
    this.sun = sun;

    this.streetlights = [];
    if (theme !== 'day') {
      this.buildStreetlights(track, theme, props);
    }
    // Lamp posts share four looks: one draw call each instead of one per part.
    this.disposables.push(...batchStatic(this.group));
  }

  private buildStreetlights(track: TrackModel, theme: Theme, props?: PropSpace): void {
    const spacing = 26;
    const count = Math.min(20, Math.floor(track.length / spacing));
    const poleGeo = new THREE.CylinderGeometry(0.11, 0.17, 6.2, 10);
    const baseGeo = new THREE.CylinderGeometry(0.28, 0.34, 0.5, 10);
    const armGeo = new THREE.BoxGeometry(0.12, 0.12, 1.9);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2c3444, roughness: 0.5, metalness: 0.55 });
    const lampGeo = new THREE.BoxGeometry(0.55, 0.18, 1.2);
    const lampMat = new THREE.MeshBasicMaterial({ color: theme === 'night' ? 0xffe8ad : 0xffb36b });
    const haloMat = new THREE.SpriteMaterial({
      map: glowTexture(), color: 0xffd89a, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.disposables.push(poleGeo, baseGeo, armGeo, poleMat, lampGeo, lampMat, haloMat, haloMat.map!);

    for (let i = 0; i < count; i++) {
      const s = track.wrapS((i / count) * track.length);
      const y = track.sampleAt(s).y;
      // Lamps stand on the table, beside the road, clear of every lane and prop.
      if (y > 0.3) continue;
      const lateral = track.map.width / 2 + 2.8;
      const pos = track.pointAt(s, lateral);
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
      const light = new THREE.PointLight(0xffd7a0, theme === 'night' ? 105 : 50, 34, 2);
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

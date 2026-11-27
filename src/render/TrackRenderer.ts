import * as THREE from 'three';
import type { Theme } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

function makeRibbonGeometry(
  track: TrackModel,
  startS: number,
  length: number,
  latA: number,
  latB: number,
  y: number,
  closed: boolean,
  colorFn?: (s: number) => number,
  uvRepeat = 1,
): THREE.BufferGeometry {
  const step = 1.3;
  const count = Math.max(2, Math.ceil(length / step));
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const total = closed ? count : count + 1;

  for (let i = 0; i < total; i++) {
    const s = track.wrapS(startS + (i / count) * length);
    const sample = track.sampleAt(s);
    const ax = sample.pos.x + sample.normal.x * latA;
    const az = sample.pos.z + sample.normal.z * latA;
    const bx = sample.pos.x + sample.normal.x * latB;
    const bz = sample.pos.z + sample.normal.z * latB;
    positions.push(ax, y, az, bx, y, bz);

    const hex = colorFn ? colorFn(s) : 0xffffff;
    const c = new THREE.Color(hex);
    colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
    uvs.push((i / count) * uvRepeat, 0, (i / count) * uvRepeat, 1);
  }

  for (let i = 0; i < count; i++) {
    const a = i * 2;
    const b = ((i + 1) % total) * 2;
    indices.push(a, a + 1, b + 1, a, b + 1, b);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function standardMaterial(vertexColors: boolean, roughness = 0.92): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    vertexColors,
    roughness,
    metalness: 0.02,
    side: THREE.DoubleSide,
  });
}

function checkerTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#f5f5f5';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#12141a';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if ((x + y) % 2 === 0) ctx.fillRect(x * 8, y * 8, 8, 8);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 10);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function gridDecal(track: TrackModel, s: number, lateral: number): THREE.Mesh {
  const sample = track.sampleAt(s);
  const w = track.laneWidth * 0.78;
  const l = 4.4;
  const corners: [number, number][] = [
    [-w / 2, -l / 2], [w / 2, -l / 2], [w / 2, l / 2], [-w / 2, l / 2],
  ];
  const positions: number[] = [];
  for (const [lat, along] of corners) {
    positions.push(
      sample.pos.x + sample.normal.x * lat + sample.tangent.x * along,
      0.028,
      sample.pos.z + sample.normal.z * lat + sample.tangent.z * along,
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false,
  }));
}

/** Builds the complete static track mesh for a map. */
export class TrackRenderer {
  readonly group = new THREE.Group();
  private disposables: { dispose(): void }[] = [];

  constructor(track: TrackModel, theme: Theme) {
    this.build(track, theme);
  }

  private add(mesh: THREE.Mesh): void {
    this.group.add(mesh);
    this.disposables.push(mesh.geometry, mesh.material as THREE.Material);
  }

  private build(track: TrackModel, theme: Theme): void {
    const w = track.map.width;
    const half = w / 2;
    const L = track.length;

    // Road surface (vertex colours are white, so the material colour sets the asphalt).
    const roadGeo = makeRibbonGeometry(track, 0, L, -half, half, 0.01, true);
    const roadMat = standardMaterial(true, 0.96);
    roadMat.color.setHex(0x272c38);
    this.add(new THREE.Mesh(roadGeo, roadMat));

    // Kerbs on both edges, alternating red/white every 3 metres.
    const kerbColor = (s: number) => (Math.floor(s / 3) % 2 === 0 ? 0xe63953 : 0xf3f4f7);
    this.add(new THREE.Mesh(
      makeRibbonGeometry(track, 0, L, -half - 0.75, -half, 0.045, true, kerbColor),
      standardMaterial(true, 0.8),
    ));
    this.add(new THREE.Mesh(
      makeRibbonGeometry(track, 0, L, half, half + 0.75, 0.045, true, kerbColor),
      standardMaterial(true, 0.8),
    ));

    // White edge lines.
    const edgeColor = () => 0xd9dde6;
    this.add(new THREE.Mesh(
      makeRibbonGeometry(track, 0, L, -half + 0.18, -half + 0.32, 0.032, true, edgeColor),
      standardMaterial(true),
    ));
    this.add(new THREE.Mesh(
      makeRibbonGeometry(track, 0, L, half - 0.32, half - 0.18, 0.032, true, edgeColor),
      standardMaterial(true),
    ));

    // Slot grooves and lane dividers.
    for (let lane = 0; lane < track.map.laneCount; lane++) {
      const lat = track.laneOffset(lane);
      this.add(new THREE.Mesh(
        makeRibbonGeometry(track, 0, L, lat - 0.07, lat + 0.07, 0.033, true, () => 0x0b0d12),
        standardMaterial(true),
      ));
      if (lane < track.map.laneCount - 1) {
        const divider = lat + track.laneWidth / 2;
        this.add(new THREE.Mesh(
          makeRibbonGeometry(track, 0, L, divider - 0.06, divider + 0.06, 0.032, true, () => 0x9aa3b4),
          standardMaterial(true),
        ));
      }
    }

    // Pit lane: parallel ribbon on the outside of the pit straight.
    const pitLength = track.forwardDistance(track.pitEntryS, track.pitExitS);
    const pitColor = () => 0x353b49;
    this.add(new THREE.Mesh(
      makeRibbonGeometry(track, track.pitEntryS, pitLength, track.pitOffset - 1.55, track.pitOffset + 1.55, 0.018, false, pitColor),
      standardMaterial(true),
    ));
    const pitLine = () => 0xffc247;
    this.add(new THREE.Mesh(
      makeRibbonGeometry(track, track.pitEntryS, pitLength, half + 0.95, half + 1.05, 0.04, false, pitLine),
      standardMaterial(true),
    ));

    // Night tracks get a subtle glowing edge strip.
    if (theme === 'night') {
      const glow = () => 0x2fd8ff;
      const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
      const geo = makeRibbonGeometry(track, 0, L, -half - 0.78, -half - 0.68, 0.05, true, glow);
      const mesh = new THREE.Mesh(geo, mat);
      this.group.add(mesh);
      this.disposables.push(geo, mat);
    }

    // Start / finish chequered line.
    const finishGeo = makeRibbonGeometry(track, 0, 1.8, -half, half, 0.05, false, undefined, 1);
    const finishMat = new THREE.MeshStandardMaterial({
      map: checkerTexture(), roughness: 0.8, side: THREE.DoubleSide,
    });
    this.disposables.push(finishGeo, finishMat, finishMat.map!);
    this.group.add(new THREE.Mesh(finishGeo, finishMat));

    // Grid slots.
    for (let i = 0; i < 8; i++) {
      const s = track.wrapS(L - 7 - i * 7.5);
      const lat = track.laneOffset(i % track.map.laneCount);
      const decal = gridDecal(track, s, lat);
      this.group.add(decal);
      this.disposables.push(decal.geometry, decal.material as THREE.Material);
    }
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.group.clear();
  }
}

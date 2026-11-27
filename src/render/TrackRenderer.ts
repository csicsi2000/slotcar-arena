import * as THREE from 'three';
import type { Theme } from '../core/types';
import type { TrackModel } from '../track/TrackModel';

interface RibbonOptions {
  colorFn?: (s: number) => number;
  uvRepeat?: number;
  /** Only include a segment when this returns true for its midpoint s. */
  include?: (s: number, y: number) => boolean;
}

function makeRibbonGeometry(
  track: TrackModel,
  startS: number,
  length: number,
  latA: number,
  latB: number,
  yOffset: number,
  closed: boolean,
  options: RibbonOptions = {},
): THREE.BufferGeometry {
  const step = 1.3;
  const count = Math.max(2, Math.ceil(length / step));
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const total = closed ? count : count + 1;
  const uvRepeat = options.uvRepeat ?? 1;

  for (let i = 0; i < total; i++) {
    const s = track.wrapS(startS + (i / count) * length);
    const sample = track.sampleAt(s);
    const y = sample.y + yOffset;
    positions.push(
      sample.pos.x + sample.normal.x * latA, y, sample.pos.z + sample.normal.z * latA,
      sample.pos.x + sample.normal.x * latB, y, sample.pos.z + sample.normal.z * latB,
    );
    const hex = options.colorFn ? options.colorFn(s) : 0xffffff;
    const c = new THREE.Color(hex);
    colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
    uvs.push((i / count) * uvRepeat, 0, (i / count) * uvRepeat, 1);
  }

  for (let i = 0; i < count; i++) {
    const midS = track.wrapS(startS + ((i + 0.5) / count) * length);
    if (options.include && !options.include(midS, track.sampleAt(midS).y)) continue;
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
    vertexColors, roughness, metalness: 0.02, side: THREE.DoubleSide,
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
    const elevated = (s: number) => track.sampleAt(s).y > 0.6;
    const flat = (s: number) => track.sampleAt(s).y <= 0.6;

    // Asphalt.
    const roadGeo = makeRibbonGeometry(track, 0, L, -half, half, 0.01, true);
    const roadMat = standardMaterial(true, 0.96);
    roadMat.color.setHex(theme === 'night' ? 0x161a24 : 0x272c38);
    this.add(new THREE.Mesh(roadGeo, roadMat));

    // Kerbs, alternating red/white every 3 metres.
    const kerbColor = (s: number) => (Math.floor(s / 3) % 2 === 0 ? 0xe63953 : 0xf3f4f7);
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, -half - 0.75, -half, 0.045, true, { colorFn: kerbColor }), standardMaterial(true, 0.8)));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, half, half + 0.75, 0.045, true, { colorFn: kerbColor }), standardMaterial(true, 0.8)));

    // Edge lines.
    const edgeColor = () => 0xd9dde6;
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, -half + 0.18, -half + 0.32, 0.032, true, { colorFn: edgeColor }), standardMaterial(true)));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, half - 0.32, half - 0.18, 0.032, true, { colorFn: edgeColor }), standardMaterial(true)));

    // Two slot grooves and the central lane divider.
    for (let lane = 0; lane < track.map.laneCount; lane++) {
      const lat = track.laneOffset(lane);
      this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, lat - 0.07, lat + 0.07, 0.033, true, { colorFn: () => 0x0b0d12 }), standardMaterial(true)));
      if (lane < track.map.laneCount - 1) {
        const divider = lat + track.laneWidth / 2;
        this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, divider - 0.06, divider + 0.06, 0.032, true, { colorFn: () => 0x9aa3b4 }), standardMaterial(true)));
      }
    }

    // Lane-change chevrons: cyan for both-way, amber for one-way points.
    if (track.laneChangeZones.length) {
      for (const zone of track.laneChangeZones) {
        const color = zone.dir === 0 ? 0x2ee6ff : 0xffb02e;
        for (let k = 0; k < 3; k++) {
          const s = track.wrapS(zone.s - 1.4 + k * 0.9);
          this.add(new THREE.Mesh(
            makeRibbonGeometry(track, s, 0.42, -half + 0.5, half - 0.5, 0.055, false, { colorFn: () => color }),
            new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
          ));
        }
      }
    }

    // Pit lane, wall and garages.
    const pitLength = track.forwardDistance(track.pitEntryS, track.pitExitS);
    this.add(new THREE.Mesh(makeRibbonGeometry(track, track.pitEntryS, pitLength, track.pitOffset - 1.55, track.pitOffset + 1.55, 0.018, false, { colorFn: () => 0x353b49 }), standardMaterial(true)));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, track.pitEntryS, pitLength, half + 0.95, half + 1.05, 0.04, false, { colorFn: () => 0xffc247 }), standardMaterial(true)));
    this.buildPitWall(track, track.pitEntryS, pitLength, half + 0.55, 0.65);
    this.buildPitBoxes(track, pitLength, theme);

    // Safety-car bay marker.
    const bay = track.safetySpotS;
    this.add(new THREE.Mesh(makeRibbonGeometry(track, bay, 5.5, half + 0.9, track.pitOffset + 1.6, 0.055, false, { colorFn: (s) => Math.floor(s / 0.8) % 2 ? 0xffd23b : 0x1a1c24 }), standardMaterial(true)));

    // Night tracks get a glowing edge strip.
    if (theme === 'night') {
      const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
      const geo = makeRibbonGeometry(track, 0, L, -half - 0.78, -half - 0.68, 0.05, true, { colorFn: () => 0x2fd8ff });
      const mesh = new THREE.Mesh(geo, mat);
      this.group.add(mesh);
      this.disposables.push(geo, mat);
    }

    // Start / finish chequered line.
    const finishGeo = makeRibbonGeometry(track, 0, 1.8, -half, half, 0.05, false);
    const finishMat = new THREE.MeshStandardMaterial({ map: checkerTexture(), roughness: 0.8, side: THREE.DoubleSide });
    this.disposables.push(finishGeo, finishMat, finishMat.map!);
    this.group.add(new THREE.Mesh(finishGeo, finishMat));

    for (let i = 0; i < 8; i++) {
      const s = track.wrapS(L - 7 - i * 7.5);
      const decal = this.gridDecal(track, s, track.laneOffset(i % track.map.laneCount));
      this.group.add(decal);
      this.disposables.push(decal.geometry, decal.material as THREE.Material);
    }

    // Bridges: dark underside, support pillars and guardrails on raised sections.
    if (track.map.elevations && track.map.elevations.some((e) => e.height > 0.6)) {
      this.buildBridge(track, half, flat, elevated);
    }

    this.buildScenery(track, theme);
  }

  private buildPitWall(track: TrackModel, startS: number, length: number, lateral: number, height: number): void {
    const positions: number[] = [];
    const indices: number[] = [];
    const count = Math.max(2, Math.ceil(length / 2));
    for (let i = 0; i <= count; i++) {
      const s = track.wrapS(startS + (i / count) * length);
      const p = track.pointAt(s, lateral);
      const y = track.sampleAt(s).y;
      positions.push(p.x, y + 0.02, p.z, p.x, y + height, p.z);
      if (i < count) {
        const a = i * 2;
        indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({ color: 0xb8c0cf, roughness: 0.8, side: THREE.DoubleSide });
    this.add(new THREE.Mesh(geo, mat));
  }

  private buildPitBoxes(track: TrackModel, pitLength: number, theme: Theme): void {
    const count = Math.max(2, Math.floor(pitLength / 9));
    const boxGeo = new THREE.BoxGeometry(5.5, 2.4, 3.2);
    const boxMat = new THREE.MeshStandardMaterial({ color: theme === 'night' ? 0x1d2331 : 0x394157, roughness: 0.85 });
    const doorGeo = new THREE.BoxGeometry(4.2, 1.7, 0.12);
    const doorMats = [0xff3b5c, 0x3ba7ff, 0xffd23b, 0x4ee36a].map((c) =>
      new THREE.MeshStandardMaterial({ color: c, roughness: 0.5 }));
    this.disposables.push(boxGeo, boxMat, doorGeo, ...doorMats);

    for (let i = 0; i < count; i++) {
      const s = track.wrapS(track.pitEntryS + 5 + i * (pitLength - 8) / count);
      const p = track.pointAt(s, track.pitOffset + 3.6);
      const y = track.sampleAt(s).y;
      const angle = track.headingAt(s);
      const group = new THREE.Group();
      const garage = new THREE.Mesh(boxGeo, boxMat);
      garage.position.set(p.x, y + 1.2, p.z);
      garage.rotation.y = -angle;
      garage.castShadow = true;
      group.add(garage);
      const door = new THREE.Mesh(doorGeo, doorMats[i % doorMats.length]);
      door.position.set(p.x, y + 0.95, p.z);
      door.rotation.y = -angle;
      group.add(door);
      this.group.add(group);
    }
  }

  private buildBridge(track: TrackModel, half: number, flat: (s: number) => boolean, elevated: (s: number) => boolean): void {
    const L = track.length;
    const deckGeo = makeRibbonGeometry(track, 0, L, -half - 0.8, half + 0.8, -0.42, true, { include: elevated });
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x1c202b, roughness: 0.9, side: THREE.DoubleSide });
    this.add(new THREE.Mesh(deckGeo, deckMat));

    const railMat = new THREE.MeshStandardMaterial({ color: 0x8d97a9, roughness: 0.7, side: THREE.DoubleSide });
    for (const side of [-half - 0.85, half + 0.85]) {
      const positions: number[] = [];
      const indices: number[] = [];
      const count = Math.ceil(L / 1.5);
      for (let i = 0; i <= count; i++) {
        const s = track.wrapS((i / count) * L);
        const sample = track.sampleAt(s);
        const x = sample.pos.x + sample.normal.x * side;
        const z = sample.pos.z + sample.normal.z * side;
        positions.push(x, sample.y + 0.1, z, x, sample.y + 0.95, z);
        const nextS = track.wrapS(((i + 1) / count) * L);
        if (i < count && (elevated(s) || elevated(nextS))) {
          const a = i * 2;
          indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      this.add(new THREE.Mesh(geo, railMat));
    }

    // Pillars every 12 metres under raised sections.
    const pillarGeo = new THREE.BoxGeometry(0.9, 1, 0.9);
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x5a6274, roughness: 0.9 });
    this.disposables.push(pillarGeo, pillarMat);
    for (let s = 0; s < L; s += 12) {
      if (!elevated(s) || flat(s)) continue;
      const sample = track.sampleAt(s);
      for (const lat of [-half * 0.65, half * 0.65]) {
        const p = track.pointAt(s, lat);
        const pillar = new THREE.Mesh(pillarGeo, pillarMat);
        pillar.scale.y = Math.max(0.2, sample.y - 0.4);
        pillar.position.set(p.x, (sample.y - 0.4) / 2, p.z);
        pillar.castShadow = true;
        this.group.add(pillar);
      }
    }
  }

  private buildScenery(track: TrackModel, theme: Theme): void {
    const treeGeo = new THREE.ConeGeometry(1.8, 5, 7);
    const trunkGeo = new THREE.CylinderGeometry(0.28, 0.36, 1.6, 6);
    const treeMat = new THREE.MeshStandardMaterial({ color: theme === 'night' ? 0x14251d : 0x2f6b45, roughness: 1 });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3b2b1f, roughness: 1 });
    this.disposables.push(treeGeo, trunkGeo, treeMat, trunkMat);

    const L = track.length;
    for (let s = 0; s < L; s += 16) {
      const sample = track.sampleAt(s);
      if (sample.y > 0.6 || track.inPitZone(s)) continue;
      const side = Math.floor(s / 16) % 2 === 0 ? -1 : 1;
      const lateral = side * (track.map.width / 2 + 8 + (s % 3) * 1.5);
      const p = track.pointAt(s, lateral);
      const tree = new THREE.Mesh(treeGeo, treeMat);
      tree.position.set(p.x, 3.6, p.z);
      tree.castShadow = true;
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.set(p.x, 0.8, p.z);
      this.group.add(tree, trunk);
    }

    // Grandstands on the main straight.
    const standGeo = new THREE.BoxGeometry(26, 4, 6);
    const standMat = new THREE.MeshStandardMaterial({ color: 0x4a5366, roughness: 0.85 });
    this.disposables.push(standGeo, standMat);
    for (const frac of [0.06, 0.55]) {
      const s = track.wrapS(frac * L);
      const p = track.pointAt(s, -(track.map.width / 2 + 12));
      const stand = new THREE.Mesh(standGeo, standMat);
      stand.position.set(p.x, 2, p.z);
      stand.rotation.y = -track.headingAt(s);
      stand.castShadow = true;
      this.group.add(stand);
    }
  }

  private gridDecal(track: TrackModel, s: number, lateral: number): THREE.Mesh {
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
        sample.y + 0.028,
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

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.group.clear();
  }
}

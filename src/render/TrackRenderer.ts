import * as THREE from 'three';
import { CAR_COLORS, lerp } from '../core/types';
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

function asphaltTexture(theme: Theme): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = theme === 'night' ? '#171c26' : '#262c38';
  ctx.fillRect(0, 0, 256, 256);

  // Subtle asphalt grain + rubber racing line wear
  for (let i = 0; i < 2400; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const v = Math.random() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.05)';
    ctx.fillStyle = v;
    ctx.fillRect(x, y, 2, 2);
  }
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(0,0,0,0.12)');
  grad.addColorStop(0.25, 'rgba(0,0,0,0.22)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.03)');
  grad.addColorStop(0.75, 'rgba(0,0,0,0.22)');
  grad.addColorStop(1, 'rgba(0,0,0,0.12)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Unlit material keeps slot guides and markers readable on every theme. */
function glowMaterial(opacity = 0.9): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    vertexColors: true, side: THREE.DoubleSide, transparent: opacity < 1,
    opacity, depthWrite: false,
  });
}

function textTexture(text: string, color: string, background: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = color;
  ctx.lineWidth = 8;
  ctx.strokeRect(5, 5, canvas.width - 10, canvas.height - 10);
  ctx.fillStyle = color;
  ctx.font = 'bold 72px Rajdhani, Inter, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 4, canvas.width - 36);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Flat track-side decal: local X follows the tangent, local Y the normal. */
function flatDecal(
  track: TrackModel, s: number, lateral: number, along: number, across: number,
  texture: THREE.Texture, opacity = 1,
): THREE.Mesh {
  const sample = track.sampleAt(s);
  const p = track.pointAt(s, lateral);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(along, across),
    new THREE.MeshBasicMaterial({
      map: texture, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false,
    }),
  );
  mesh.position.set(p.x, sample.y + 0.07, p.z);
  const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -track.headingAt(s));
  const flat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  mesh.quaternion.copy(yaw).multiply(flat);
  return mesh;
}

/**
 * A thin strip that runs diagonally from lateral offset latA to latB over the
 * given arc length — the Carrera-Digital-style lane-change branch line. The
 * main slot grooves stay straight; only this branch crosses between lanes.
 */
function makeDiagonalStrip(
  track: TrackModel,
  startS: number,
  length: number,
  latA: number,
  latB: number,
  offA: number,
  offB: number,
  yOffset: number,
  color: number,
): THREE.BufferGeometry {
  const step = 1.3;
  const count = Math.max(2, Math.ceil(length / step));
  const c = new THREE.Color(color);
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const s = track.wrapS(startS + t * length);
    const sample = track.sampleAt(s);
    const lat = lerp(latA, latB, t);
    const y = sample.y + yOffset;
    positions.push(
      sample.pos.x + sample.normal.x * (lat + offA), y, sample.pos.z + sample.normal.z * (lat + offA),
      sample.pos.x + sample.normal.x * (lat + offB), y, sample.pos.z + sample.normal.z * (lat + offB),
    );
    colors.push(c.r, c.g, c.b, c.r, c.g, c.b);
  }
  for (let i = 0; i < count; i++) {
    const a = i * 2;
    indices.push(a, a + 1, a + 3, a, a + 3, a + 2);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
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
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.disposables.push(mesh.geometry, mesh.material as THREE.Material);
  }

  private build(track: TrackModel, theme: Theme): void {
    const w = track.map.width;
    const half = w / 2;
    const L = track.length;
    const elevated = (s: number) => track.sampleAt(s).y > 0.6;
    const flat = (s: number) => track.sampleAt(s).y <= 0.6;

    // Plastic slot-track shoulder Apron base underneath the road.
    const apronGeo = makeRibbonGeometry(track, 0, L, -half - 1.25, half + 1.25, 0.005, true);
    const apronMat = standardMaterial(false, 0.85);
    apronMat.color.setHex(theme === 'night' ? 0x0d1018 : 0x1a1f2b);
    this.add(new THREE.Mesh(apronGeo, apronMat));

    // Textured Asphalt road surface.
    const roadTex = asphaltTexture(theme);
    const roadGeo = makeRibbonGeometry(track, 0, L, -half, half, 0.015, true, { uvRepeat: Math.round(L / 10) });
    const roadMat = new THREE.MeshStandardMaterial({
      map: roadTex, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide,
    });
    const roadMesh = new THREE.Mesh(roadGeo, roadMat);
    roadMesh.receiveShadow = true;
    this.group.add(roadMesh);
    this.disposables.push(roadGeo, roadMat, roadTex);

    // Kerbs, alternating red/white every 3 metres.
    const kerbColor = (s: number) => (Math.floor(s / 3) % 2 === 0 ? 0xe63953 : 0xf3f4f7);
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, -half - 0.78, -half, 0.045, true, { colorFn: kerbColor }), standardMaterial(true, 0.75)));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, half, half + 0.78, 0.045, true, { colorFn: kerbColor }), standardMaterial(true, 0.75)));

    // Crisp white edge lines.
    const edgeColor = () => 0xe2e7f2;
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, -half + 0.16, -half + 0.32, 0.032, true, { colorFn: edgeColor }), standardMaterial(true)));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, 0, L, half - 0.32, half - 0.16, 0.032, true, { colorFn: edgeColor }), standardMaterial(true)));

    // Prominent slot grooves: a deep dark channel with metallic conductor rails
    // on both sides, plus a dashed lane divider so switching places reads clearly.
    for (let lane = 0; lane < track.map.laneCount; lane++) {
      const lat = track.laneOffset(lane);
      this.add(new THREE.Mesh(
        makeRibbonGeometry(track, 0, L, lat - 0.19, lat + 0.19, 0.032, true, { colorFn: () => 0x04060a }),
        standardMaterial(true),
      ));
      for (const side of [-1, 1]) {
        // Metallic silver conductor rails stay visible on day, dusk and night maps.
        this.add(new THREE.Mesh(
          makeRibbonGeometry(
            track, 0, L, lat + side * 0.2, lat + side * 0.31, 0.037, true,
            { colorFn: () => (side === -1 ? 0xcad4e2 : 0xf4f8fd) },
          ),
          glowMaterial(0.96),
        ));
        this.add(new THREE.Mesh(
          makeRibbonGeometry(
            track, 0, L, lat + side * 0.32, lat + side * 0.37, 0.038, true,
            { colorFn: () => 0xb58852 },
          ),
          glowMaterial(0.75),
        ));
      }
      if (lane < track.map.laneCount - 1) {
        const divider = lat + track.laneWidth / 2;
        this.add(new THREE.Mesh(
          makeRibbonGeometry(track, 0, L, divider - 0.11, divider + 0.11, 0.034, true, {
            colorFn: () => 0xe8eef6,
            include: (s) => Math.floor(s / 2.6) % 2 === 0,
          }),
          glowMaterial(0.9),
        ));
      }
    }

    // Lane-change points, Carrera-Digital style: no painted ground patches,
    // no arrows, no trackside markers — just the physical slot branch lines
    // that cross between the lanes, exactly like the plastic lane changers.
    const pitLat = track.pitOffset;
    const edgeLat = track.laneOffset(track.roadEdgeLane);
    for (const zone of track.laneChangeZones) {
      const dirs: number[] = zone.dir === 0 ? [1, -1] : [zone.dir];
      for (let di = 0; di < dirs.length; di++) {
        const d = dirs[di];
        // Slightly different heights keep the two branches of a two-way
        // marker from z-fighting where their lines cross.
        const y = 0.05 + di * 0.01;
        for (let lane = 0; lane < track.map.laneCount - 1; lane++) {
          const from = d > 0 ? track.laneOffset(lane) : track.laneOffset(lane + 1);
          const to = d > 0 ? track.laneOffset(lane + 1) : track.laneOffset(lane);
          this.addLaneChangeBranch(track, zone.s - 2.6, 5.2, from, to, y);
        }
        // A marker beside the box lane also carries a branch into the pits.
        if (d === 1 && track.inPitZone(zone.s)) {
          this.addLaneChangeBranch(track, zone.s - 4.2, 8.4, edgeLat, pitLat, y);
        }
      }
    }

    // Box / pit lane: bright entry line, dashed border, slot groove, merge guide
    // at the exit and a large BOX LANE marking.
    const pitLength = track.forwardDistance(track.pitEntryS, track.pitExitS);
    this.add(new THREE.Mesh(makeRibbonGeometry(track, track.pitEntryS, pitLength, pitLat - 1.55, pitLat + 1.55, 0.018, false, { colorFn: () => 0x323947 }), standardMaterial(true)));
    // Pit lane slot groove & conductor rail
    this.add(new THREE.Mesh(makeRibbonGeometry(track, track.pitEntryS, pitLength, pitLat - 0.14, pitLat + 0.14, 0.032, false, { colorFn: () => 0x05070b }), standardMaterial(true)));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, track.pitEntryS, pitLength, pitLat - 0.22, pitLat - 0.15, 0.036, false, { colorFn: () => 0xd9e1ec }), glowMaterial(0.85)));
    this.add(new THREE.Mesh(makeRibbonGeometry(track, track.pitEntryS, pitLength, pitLat + 0.15, pitLat + 0.22, 0.036, false, { colorFn: () => 0xd9e1ec }), glowMaterial(0.85)));

    this.add(new THREE.Mesh(makeRibbonGeometry(track, track.pitEntryS, pitLength, half + 0.95, half + 1.05, 0.04, false, { colorFn: () => 0xffc247 }), standardMaterial(true)));
    const pitBorder = glowMaterial(0.85);
    const border = new THREE.Mesh(makeRibbonGeometry(track, track.pitEntryS, pitLength, pitLat + 1.42, pitLat + 1.5, 0.047, false, {
      colorFn: (s) => (Math.floor(s / 2.5) % 2 === 0 ? 0xffd23b : 0x141821),
    }), pitBorder);
    this.group.add(border);
    this.disposables.push(border.geometry, pitBorder);
    for (const [s, color] of [[track.pitEntryS, 0x4ee36a], [track.pitExitS, 0x2ee6ff]] as [number, number][]) {
      const mat = glowMaterial(0.95);
      const line = new THREE.Mesh(makeRibbonGeometry(track, s, 0.8, pitLat - 1.5, pitLat + 1.5, 0.055, false, { colorFn: () => color }), mat);
      this.group.add(line);
      this.disposables.push(line.geometry, mat);
    }
    // Merge branch out of the box lane: a slot line from the pit lane to the
    // outer road lane, starting right where the automatic merge fires.
    this.addLaneChangeBranch(track, track.pitExitS, 9, pitLat, edgeLat, 0.052);
    const boxTex = textTexture('BOX LANE', '#ffd23b', 'rgba(12,16,24,0.82)');
    const boxDecal = flatDecal(track, track.wrapS(track.pitEntryS + pitLength * 0.5), pitLat, 7, 2.7, boxTex, 0.92);
    this.group.add(boxDecal);
    this.disposables.push(boxDecal.geometry, boxDecal.material as THREE.Material, boxTex);
    this.buildPitWall(track, track.pitEntryS, pitLength, half + 0.55, 0.65);
    this.buildPitBoxes(track, pitLength, theme);

    // Safety-car bay marker.
    const bay = track.safetySpotS;
    this.add(new THREE.Mesh(makeRibbonGeometry(track, bay, 5.5, half + 0.9, track.pitOffset + 1.6, 0.055, false, { colorFn: (s) => Math.floor(s / 0.8) % 2 ? 0xffd23b : 0x1a1c24 }), standardMaterial(true)));

    // Night tracks get glowing edge strips on both sides.
    if (theme === 'night') {
      for (const side of [-1, 1]) {
        const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
        const geo = makeRibbonGeometry(
          track, 0, L,
          side * (half + 0.78), side * (half + 0.9),
          0.05, true,
          { colorFn: () => (side < 0 ? 0x2fd8ff : 0xb46bff) },
        );
        const mesh = new THREE.Mesh(geo, mat);
        this.group.add(mesh);
        this.disposables.push(geo, mat);
      }
    }

    // Start / finish chequered line & overhead Start Gantry.
    const finishGeo = makeRibbonGeometry(track, 0, 1.8, -half, half, 0.05, false);
    const finishMat = new THREE.MeshStandardMaterial({ map: checkerTexture(), roughness: 0.8, side: THREE.DoubleSide });
    this.disposables.push(finishGeo, finishMat, finishMat.map!);
    this.group.add(new THREE.Mesh(finishGeo, finishMat));
    this.buildStartGantry(track, half, theme);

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

    this.buildCornerBarriers(track, half);
    this.buildScenery(track, theme);
  }

  /** One Carrera-style slot branch: a dark groove flanked by bright rails. */
  private addLaneChangeBranch(
    track: TrackModel, startS: number, length: number, fromLat: number, toLat: number, y: number,
  ): void {
    this.add(new THREE.Mesh(
      makeDiagonalStrip(track, startS, length, fromLat, toLat, -0.19, 0.19, y, 0x04060a),
      standardMaterial(true),
    ));
    for (const side of [-1, 1]) {
      this.add(new THREE.Mesh(
        makeDiagonalStrip(track, startS, length, fromLat, toLat, side * 0.2, side * 0.31, y + 0.004, 0xd9e1ec),
        glowMaterial(0.9),
      ));
    }
  }

  /** Overhead Start/Finish Gantry with banner and race starting lights. */
  private buildStartGantry(track: TrackModel, half: number, theme: Theme): void {
    const s = 0.8;
    const sample = track.sampleAt(s);
    const angle = track.headingAt(s);
    const span = (half + 1.7) * 2;
    const height = 5.4;

    const gantry = new THREE.Group();
    const center = track.pointAt(s, 0);
    gantry.position.set(center.x, sample.y, center.z);
    gantry.rotation.y = -angle;

    const frameMat = new THREE.MeshStandardMaterial({ color: 0x242b3a, roughness: 0.45, metalness: 0.65 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0xe63953, roughness: 0.4, metalness: 0.3 });
    const lightBoxMat = new THREE.MeshStandardMaterial({ color: 0x10131a, roughness: 0.6 });
    const redLightMat = new THREE.MeshBasicMaterial({ color: 0xff2e4c });
    const greenLightMat = new THREE.MeshBasicMaterial({ color: 0x4ee36a });

    const pillarGeo = new THREE.BoxGeometry(0.48, height, 0.48);
    const baseGeo = new THREE.BoxGeometry(0.9, 0.45, 0.9);
    for (const side of [-1, 1]) {
      const z = side * (half + 1.65);
      const pillar = new THREE.Mesh(pillarGeo, frameMat);
      pillar.position.set(0, height / 2, z);
      pillar.castShadow = true;
      const base = new THREE.Mesh(baseGeo, trimMat);
      base.position.set(0, 0.22, z);
      gantry.add(pillar, base);
    }

    // Overhead truss bridge
    const beamGeo = new THREE.BoxGeometry(0.75, 0.85, span + 0.6);
    const beam = new THREE.Mesh(beamGeo, frameMat);
    beam.position.set(0, height + 0.2, 0);
    beam.castShadow = true;
    gantry.add(beam);

    // Banner sign boards on both faces
    const bannerTex = textTexture('SLOTCAR ARENA', '#2ee6ff', theme === 'night' ? '#090d16' : '#131926');
    const bannerGeo = new THREE.PlaneGeometry(Math.min(7.5, span - 1.2), 0.95);
    const bannerMat = new THREE.MeshBasicMaterial({ map: bannerTex });
    for (const dir of [-1, 1]) {
      const sign = new THREE.Mesh(bannerGeo, bannerMat);
      sign.position.set(dir * 0.4, height + 0.25, 0);
      sign.rotation.y = dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      gantry.add(sign);
    }

    // 5-pod F1-style starting light cluster under the gantry
    const podGeo = new THREE.BoxGeometry(0.28, 0.62, 0.34);
    const lensGeo = new THREE.SphereGeometry(0.09, 10, 8);
    for (let i = -2; i <= 2; i++) {
      const z = i * 0.55;
      const pod = new THREE.Mesh(podGeo, lightBoxMat);
      pod.position.set(-0.25, height - 0.5, z);
      gantry.add(pod);
      const redLens = new THREE.Mesh(lensGeo, redLightMat);
      redLens.position.set(-0.4, height - 0.38, z);
      const greenLens = new THREE.Mesh(lensGeo, greenLightMat);
      greenLens.position.set(-0.4, height - 0.62, z);
      gantry.add(redLens, greenLens);
    }

    this.group.add(gantry);
    this.disposables.push(
      frameMat, trimMat, lightBoxMat, redLightMat, greenLightMat,
      pillarGeo, baseGeo, beamGeo, bannerTex, bannerGeo, bannerMat, podGeo, lensGeo,
    );
  }

  /** Red-and-white safety tyre barriers along the outside of sharp bends. */
  private buildCornerBarriers(track: TrackModel, half: number): void {
    const L = track.length;
    const tyreGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.68, 12);
    const redMat = new THREE.MeshStandardMaterial({ color: 0xe63953, roughness: 0.75 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf0f4fa, roughness: 0.75 });
    this.disposables.push(tyreGeo, redMat, whiteMat);

    let idx = 0;
    for (let s = 4; s < L - 4; s += 2.2) {
      const sample = track.sampleAt(s);
      if (sample.y > 0.6 || track.inPitZone(s)) continue;
      if (Math.abs(sample.curvature) < 0.025) continue;
      // Place barrier on the outside of the turn
      const outside = sample.curvature > 0 ? -1 : 1;
      const lat = outside * (half + 1.45);
      const p = track.pointAt(s, lat);
      const stack = new THREE.Mesh(tyreGeo, idx % 2 === 0 ? redMat : whiteMat);
      stack.position.set(p.x, sample.y + 0.34, p.z);
      stack.castShadow = true;
      this.group.add(stack);
      idx++;
    }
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
    const boxGeo = new THREE.BoxGeometry(5.6, 2.5, 3.4);
    const roofGeo = new THREE.BoxGeometry(6.2, 0.25, 4.2);
    const glassBandGeo = new THREE.BoxGeometry(5.2, 0.45, 0.08);
    const doorGeo = new THREE.BoxGeometry(4.0, 1.65, 0.14);
    const gantryPoleGeo = new THREE.CylinderGeometry(0.08, 0.08, 2.4, 8);
    const gantryArmGeo = new THREE.BoxGeometry(0.14, 0.14, 2.1);

    const boxMat = new THREE.MeshStandardMaterial({ color: theme === 'night' ? 0x1d2331 : 0x394157, roughness: 0.8 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0x222836, roughness: 0.6, metalness: 0.3 });
    const glassMat = new THREE.MeshBasicMaterial({ color: theme === 'night' ? 0x7ce2ff : 0x9ab3d4 });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x9aa5b8, roughness: 0.4, metalness: 0.7 });
    const doorMats = [0xff3b5c, 0x3ba7ff, 0xffd23b, 0x4ee36a].map((c) =>
      new THREE.MeshStandardMaterial({ color: c, roughness: 0.45, metalness: 0.2 }));
    this.disposables.push(
      boxGeo, roofGeo, glassBandGeo, doorGeo, gantryPoleGeo, gantryArmGeo,
      boxMat, roofMat, glassMat, metalMat, ...doorMats,
    );

    for (let i = 0; i < count; i++) {
      const s = track.wrapS(track.pitEntryS + 5 + i * (pitLength - 8) / count);
      const p = track.pointAt(s, track.pitOffset + 3.6);
      const y = track.sampleAt(s).y;
      const angle = track.headingAt(s);
      const group = new THREE.Group();
      group.position.set(p.x, y, p.z);
      group.rotation.y = -angle;

      const garage = new THREE.Mesh(boxGeo, boxMat);
      garage.position.set(0, 1.25, 0);
      garage.castShadow = true;
      group.add(garage);

      const roof = new THREE.Mesh(roofGeo, roofMat);
      roof.position.set(0, 2.6, 0.35);
      roof.castShadow = true;
      group.add(roof);

      const door = new THREE.Mesh(doorGeo, doorMats[i % doorMats.length]);
      door.position.set(0, 0.88, 1.68);
      group.add(door);

      const windowBand = new THREE.Mesh(glassBandGeo, glassMat);
      windowBand.position.set(0, 2.08, 1.68);
      group.add(windowBand);

      // Overhead pit service boom arm reaching out toward the pit lane
      const pole = new THREE.Mesh(gantryPoleGeo, metalMat);
      pole.position.set(2.2, 1.2, 1.75);
      const arm = new THREE.Mesh(gantryArmGeo, doorMats[i % doorMats.length]);
      arm.position.set(2.2, 2.35, 2.65);
      group.add(pole, arm);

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
    const pillarGeo = new THREE.BoxGeometry(0.95, 1, 0.95);
    const beamGeo = new THREE.BoxGeometry(0.9, 0.45, half * 1.65);
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0x5a6274, roughness: 0.85 });
    this.disposables.push(pillarGeo, beamGeo, pillarMat);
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
      const center = track.pointAt(s, 0);
      const crossBeam = new THREE.Mesh(beamGeo, pillarMat);
      crossBeam.position.set(center.x, sample.y - 0.55, center.z);
      crossBeam.rotation.y = -track.headingAt(s);
      this.group.add(crossBeam);
    }
  }

  private buildScenery(track: TrackModel, theme: Theme): void {
    // Multi-tiered pine and broadleaf trees
    const coneLowGeo = new THREE.ConeGeometry(2.0, 3.2, 8);
    const coneMidGeo = new THREE.ConeGeometry(1.5, 2.7, 8);
    const coneTopGeo = new THREE.ConeGeometry(1.0, 2.1, 8);
    const crownGeo = new THREE.DodecahedronGeometry(1.9, 1);
    const trunkGeo = new THREE.CylinderGeometry(0.26, 0.38, 1.7, 7);
    const treeMatA = new THREE.MeshStandardMaterial({ color: theme === 'night' ? 0x13261d : 0x2d6e46, roughness: 0.95 });
    const treeMatB = new THREE.MeshStandardMaterial({ color: theme === 'night' ? 0x1a3023 : 0x3b8050, roughness: 0.95 });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3d2c1e, roughness: 1 });
    this.disposables.push(coneLowGeo, coneMidGeo, coneTopGeo, crownGeo, trunkGeo, treeMatA, treeMatB, trunkMat);

    const L = track.length;
    for (let s = 0; s < L; s += 14) {
      const sample = track.sampleAt(s);
      if (sample.y > 0.6 || track.inPitZone(s)) continue;
      const idx = Math.floor(s / 14);
      const side = idx % 2 === 0 ? -1 : 1;
      const lateral = side * (track.map.width / 2 + 8.5 + (idx % 3) * 1.8);
      const p = track.pointAt(s, lateral);
      const scale = 0.85 + (idx % 4) * 0.12;

      const treeGroup = new THREE.Group();
      treeGroup.position.set(p.x, 0, p.z);
      treeGroup.scale.setScalar(scale);

      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.y = 0.85;
      trunk.castShadow = true;
      treeGroup.add(trunk);

      if (idx % 3 === 0) {
        // Broadleaf tree
        const crown = new THREE.Mesh(crownGeo, treeMatB);
        crown.position.y = 2.85;
        crown.castShadow = true;
        treeGroup.add(crown);
      } else {
        // Layered pine tree
        const low = new THREE.Mesh(coneLowGeo, treeMatA);
        low.position.y = 2.4;
        low.castShadow = true;
        const mid = new THREE.Mesh(coneMidGeo, treeMatB);
        mid.position.y = 3.7;
        mid.castShadow = true;
        const top = new THREE.Mesh(coneTopGeo, treeMatA);
        top.position.y = 4.9;
        top.castShadow = true;
        treeGroup.add(low, mid, top);
      }
      this.group.add(treeGroup);
    }

    // Tiered Grandstands with canopy roofs and colorful crowd rows.
    const baseGeo = new THREE.BoxGeometry(26, 1.2, 6.4);
    const backWallGeo = new THREE.BoxGeometry(26, 5.2, 0.45);
    const roofGeo = new THREE.BoxGeometry(26.8, 0.3, 7.2);
    const pillarGeo = new THREE.CylinderGeometry(0.16, 0.16, 5.2, 8);
    const tierGeo = new THREE.BoxGeometry(25.2, 0.6, 1.3);
    const crowdDotGeo = new THREE.BoxGeometry(0.55, 0.65, 0.45);

    const standMat = new THREE.MeshStandardMaterial({ color: 0x3b4459, roughness: 0.85 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0xdbe3f0, roughness: 0.4, metalness: 0.3 });
    const tierMats = [0x2a3242, 0x323b4e, 0x262e3d, 0x364054].map((c) =>
      new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 }));
    const crowdMats = CAR_COLORS.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.5 }));

    this.disposables.push(
      baseGeo, backWallGeo, roofGeo, pillarGeo, tierGeo, crowdDotGeo,
      standMat, roofMat, ...tierMats, ...crowdMats,
    );

    for (const frac of [0.07, 0.54]) {
      const s = track.wrapS(frac * L);
      const p = track.pointAt(s, -(track.map.width / 2 + 12.5));
      const stand = new THREE.Group();
      stand.position.set(p.x, 0, p.z);
      stand.rotation.y = -track.headingAt(s);

      const base = new THREE.Mesh(baseGeo, standMat);
      base.position.set(0, 0.6, 0);
      base.castShadow = true;
      stand.add(base);

      const back = new THREE.Mesh(backWallGeo, standMat);
      back.position.set(0, 2.8, 2.95);
      back.castShadow = true;
      stand.add(back);

      const roof = new THREE.Mesh(roofGeo, roofMat);
      roof.position.set(0, 5.4, 0.2);
      roof.rotation.x = -0.08;
      roof.castShadow = true;
      stand.add(roof);

      for (const x of [-12.2, 0, 12.2]) {
        const post = new THREE.Mesh(pillarGeo, roofMat);
        post.position.set(x, 2.7, 2.6);
        stand.add(post);
      }

      for (let t = 0; t < 4; t++) {
        const tier = new THREE.Mesh(tierGeo, tierMats[t]);
        const ty = 1.35 + t * 0.68;
        const tz = -1.9 + t * 1.25;
        tier.position.set(0, ty, tz);
        stand.add(tier);

        // Populate spectators along the tier
        for (let sx = -11; sx <= 11; sx += 1.4) {
          if (((sx * 7 + t * 3) & 3) === 0) continue;
          const fan = new THREE.Mesh(crowdDotGeo, crowdMats[Math.abs(Math.round(sx + t * 3)) % crowdMats.length]);
          fan.position.set(sx, ty + 0.55, tz);
          stand.add(fan);
        }
      }

      this.group.add(stand);
    }

    // Trackside sponsor billboards on key curves
    const boardGeo = new THREE.BoxGeometry(7.5, 1.8, 0.24);
    const legGeo = new THREE.CylinderGeometry(0.12, 0.12, 1.8, 6);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x262d3d, roughness: 0.7 });
    const slogans: [string, string, string][] = [
      ['TURBO SLOT', '#2ee6ff', '#0c1626'],
      ['CARRERA GP', '#ffd23b', '#1c1408'],
      ['APEX GRIP', '#ff3b5c', '#1f0b12'],
    ];
    this.disposables.push(boardGeo, legGeo, legMat);

    slogans.forEach(([label, fg, bg], i) => {
      const s = track.wrapS(((i + 0.28) / slogans.length) * L);
      if (track.sampleAt(s).y > 0.5 || track.inPitZone(s)) return;
      const p = track.pointAt(s, track.map.width / 2 + 7.2);
      const tex = textTexture(label, fg, bg);
      const mat = new THREE.MeshBasicMaterial({ map: tex });
      this.disposables.push(tex, mat);

      const boardGroup = new THREE.Group();
      boardGroup.position.set(p.x, 0, p.z);
      boardGroup.rotation.y = -track.headingAt(s);

      const board = new THREE.Mesh(boardGeo, mat);
      board.position.set(0, 1.65, 0);
      board.castShadow = true;
      const legL = new THREE.Mesh(legGeo, legMat);
      legL.position.set(-2.6, 0.9, 0);
      const legR = new THREE.Mesh(legGeo, legMat);
      legR.position.set(2.6, 0.9, 0);
      boardGroup.add(board, legL, legR);
      this.group.add(boardGroup);
    });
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
      color: 0xffffff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false,
    }));
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.group.clear();
  }
}

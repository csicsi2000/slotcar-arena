import * as THREE from 'three';

interface Puff {
  x: number;
  y: number;
  z: number;
  age: number;
  life: number;
  /** Radius in world metres: grows from size0 to size1 over its life. */
  size0: number;
  size1: number;
  alpha: number;
  vx: number;
  vy: number;
  vz: number;
}

const POOL_SIZE = 160;

/** Soft, irregular puff: several overlapping radial blobs on one canvas. */
function puffTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  for (let i = 0; i < 7; i++) {
    const cx = 36 + Math.random() * 56;
    const cy = 36 + Math.random() * 56;
    const r = 16 + Math.random() * 24;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, 'rgba(255,255,255,0.5)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const VERTEX = /* glsl */ `
  attribute vec3 offset;
  attribute float size;
  attribute float alpha;
  varying vec2 vUv;
  varying float vAlpha;
  #include <fog_pars_vertex>
  void main() {
    vUv = uv;
    vAlpha = alpha;
    // Billboard: the quad is laid out in view space, always facing the camera.
    vec4 mvPosition = modelViewMatrix * vec4(offset, 1.0);
    mvPosition.xy += position.xy * size;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAGMENT = /* glsl */ `
  uniform sampler2D map;
  uniform vec3 color;
  varying vec2 vUv;
  varying float vAlpha;
  #include <fog_pars_fragment>
  void main() {
    vec4 tex = texture2D(map, vUv);
    gl_FragColor = vec4(color * tex.rgb, tex.a * vAlpha);
    if (gl_FragColor.a < 0.002) discard;
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

/**
 * Pooled, world-space tyre-smoke puffs. Puffs live in the scene, not on the
 * car, so each stays where the tyre scrubbed it while the car drives on;
 * they drift a little, rise, expand and fade.
 *
 * The whole pool is one instanced, camera-facing quad with per-instance
 * position, size and opacity: a multi-car slide is a single draw call, not
 * one transparent draw per puff.
 */
export class SmokeSystem {
  readonly group = new THREE.Group();

  private puffs: Puff[] = [];
  private cursor = 0;
  private texture = puffTexture();
  private geometry: THREE.InstancedBufferGeometry;
  private material: THREE.ShaderMaterial;
  private mesh: THREE.Mesh;
  private offsets: THREE.InstancedBufferAttribute;
  private sizes: THREE.InstancedBufferAttribute;
  private alphas: THREE.InstancedBufferAttribute;

  constructor() {
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geometry = new THREE.InstancedBufferGeometry();
    this.geometry.index = quad.index;
    this.geometry.setAttribute('position', quad.getAttribute('position'));
    this.geometry.setAttribute('uv', quad.getAttribute('uv'));
    this.offsets = new THREE.InstancedBufferAttribute(new Float32Array(POOL_SIZE * 3), 3);
    this.sizes = new THREE.InstancedBufferAttribute(new Float32Array(POOL_SIZE), 1);
    this.alphas = new THREE.InstancedBufferAttribute(new Float32Array(POOL_SIZE), 1);
    for (const attr of [this.offsets, this.sizes, this.alphas]) attr.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('offset', this.offsets);
    this.geometry.setAttribute('size', this.sizes);
    this.geometry.setAttribute('alpha', this.alphas);
    this.geometry.instanceCount = 0;
    this.material = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { map: { value: null }, color: { value: new THREE.Color(0xdfe4ec) } },
      ]),
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      fog: true,
    });
    this.material.uniforms.map.value = this.texture;
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    // Instances are spread over the whole track: the mesh's own bounds
    // (one unit quad at the origin) say nothing about where they are.
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.group.add(this.mesh);
    for (let i = 0; i < POOL_SIZE; i++) {
      this.puffs.push({
        x: 0, y: 0, z: 0, age: 0, life: 0, size0: 0, size1: 0, alpha: 0,
        vx: 0, vy: 0, vz: 0,
      });
    }
  }

  /** Puffs currently drawn (for tests and the performance overlay). */
  get liveCount(): number {
    return this.geometry.instanceCount;
  }

  /**
   * Drop one puff. `intensity` (skidIntensity, 0..1) drives how opaque and how
   * long-lived the smoke is — a car flirting with its limit leaves a haze,
   * a car on the edge leaves a proper plume.
   */
  spawn(x: number, y: number, z: number, vx: number, vz: number, intensity: number): void {
    const p = this.puffs[this.cursor];
    this.cursor = (this.cursor + 1) % this.puffs.length;
    p.age = 0;
    p.life = 0.5 + Math.random() * 0.45 + intensity * 0.35;
    p.size0 = 0.5 + Math.random() * 0.3;
    p.size1 = p.size0 + 1.5 + intensity * 1.6;
    p.alpha = 0.15 + 0.38 * intensity;
    p.vx = vx + (Math.random() - 0.5) * 0.9;
    p.vy = 0.7 + Math.random() * 0.8;
    p.vz = vz + (Math.random() - 0.5) * 0.9;
    p.x = x;
    p.y = y;
    p.z = z;
  }

  update(dt: number): void {
    const offsets = this.offsets.array as Float32Array;
    const sizes = this.sizes.array as Float32Array;
    const alphas = this.alphas.array as Float32Array;
    let n = 0;
    // Air drag slows the sideways throw; the puff keeps rising and swelling.
    const drag = Math.exp(-1.7 * dt);
    for (const p of this.puffs) {
      if (p.age >= p.life) continue;
      p.age += dt;
      const t = Math.min(1, p.age / p.life);
      p.vx *= drag;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += (p.vy + 0.5 * t) * dt;
      p.z += p.vz * dt;
      if (p.age >= p.life) continue;
      // Live puffs are packed at the front, so instanceCount draws only them.
      offsets[n * 3] = p.x;
      offsets[n * 3 + 1] = p.y;
      offsets[n * 3 + 2] = p.z;
      sizes[n] = p.size0 + (p.size1 - p.size0) * t;
      // Quick fade-in so puffs appear rather than pop, then a linear fade.
      alphas[n] = p.alpha * Math.min(1, t / 0.14) * (1 - t);
      n++;
    }
    this.geometry.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n > 0) {
      this.offsets.clearUpdateRanges();
      this.offsets.addUpdateRange(0, n * 3);
      this.offsets.needsUpdate = true;
      this.sizes.clearUpdateRanges();
      this.sizes.addUpdateRange(0, n);
      this.sizes.needsUpdate = true;
      this.alphas.clearUpdateRanges();
      this.alphas.addUpdateRange(0, n);
      this.alphas.needsUpdate = true;
    }
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
    this.group.clear();
    this.puffs = [];
  }
}

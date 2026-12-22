import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Marks a mesh that must stay a separate object (animated, or its material is
 * changed at run time), so batchStatic leaves it alone.
 */
export function keepUnbatched(object: THREE.Object3D): void {
  object.userData.noBatch = true;
}

/**
 * A key that is equal for materials that render identically, so meshes built
 * with separate-but-equal material instances can share one draw call.
 * Returns null for materials that should never be merged.
 */
function materialKey(m: THREE.Material): string | null {
  if (m.onBeforeCompile.toString() !== THREE.Material.prototype.onBeforeCompile.toString()) return null;
  if (m.clippingPlanes?.length) return null;
  const any = m as THREE.Material & {
    color?: THREE.Color; emissive?: THREE.Color; emissiveIntensity?: number; roughness?: number; metalness?: number;
    map?: THREE.Texture | null; vertexColors?: boolean; flatShading?: boolean; fog?: boolean; wireframe?: boolean;
  };
  return [
    m.type, any.color?.toArray().join(',') /* not hex: neon colours go above 1 */, any.emissive?.getHexString(), any.emissiveIntensity,
    any.roughness, any.metalness, any.map?.uuid ?? '', any.vertexColors, any.flatShading, any.fog, any.wireframe,
    m.transparent, m.opacity, m.side, m.depthWrite, m.depthTest, m.blending, m.alphaTest, m.toneMapped,
    m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits, m.colorWrite, m.visible,
  ].join('|');
}

/** Attribute layout key: mergeGeometries needs identical attribute sets. */
function attributeKey(g: THREE.BufferGeometry): string | null {
  if (Object.keys(g.morphAttributes).length) return null;
  return Object.keys(g.attributes).sort().map((name) => {
    const a = g.attributes[name] as THREE.BufferAttribute;
    if ((a as unknown as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) return 'x';
    return `${name}:${a.itemSize}:${a.normalized}`;
  }).join(',');
}

/**
 * Bakes every static mesh under `root` into one mesh per (look, shadow flags,
 * attribute layout). Trackside scenery is built from hundreds of small meshes
 * that share a handful of materials; each of those is a draw call (two with
 * shadows), which weaker phones feel. Positions, rotations, scales, colours
 * and shadow flags are preserved exactly; only the object count changes.
 *
 * Returns the merged geometries, which the caller must dispose. The source
 * geometries are no longer referenced by the scene afterwards.
 */
export function batchStatic(root: THREE.Object3D): THREE.BufferGeometry[] {
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();

  interface Bucket { material: THREE.Material; cast: boolean; receive: boolean; meshes: THREE.Mesh[] }
  const buckets = new Map<string, Bucket>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as unknown as THREE.InstancedMesh).isInstancedMesh || (mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh) return;
    if (mesh.userData.noBatch || !mesh.visible || Array.isArray(mesh.material) || mesh.renderOrder !== 0) return;
    for (let p = mesh.parent; p && p !== root; p = p.parent) if (!p.visible || p.userData.noBatch) return;
    const mKey = materialKey(mesh.material);
    const aKey = attributeKey(mesh.geometry);
    if (mKey === null || aKey === null) return;
    const key = `${mKey}#${aKey}#${mesh.castShadow}#${mesh.receiveShadow}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { material: mesh.material, cast: mesh.castShadow, receive: mesh.receiveShadow, meshes: [] };
      buckets.set(key, bucket);
    }
    bucket.meshes.push(mesh);
  });

  const merged: THREE.BufferGeometry[] = [];
  const matrix = new THREE.Matrix4();
  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) continue;
    const parts = bucket.meshes.map((mesh) => {
      const g = mesh.geometry.clone();
      g.clearGroups();
      if (!g.index) {
        const n = g.getAttribute('position').count;
        g.setIndex(Array.from({ length: n }, (_, i) => i));
      }
      g.applyMatrix4(matrix.multiplyMatrices(toRoot, mesh.matrixWorld));
      return g;
    });
    const geometry = mergeGeometries(parts, false);
    for (const g of parts) g.dispose();
    if (!geometry) continue;
    const batch = new THREE.Mesh(geometry, bucket.material);
    batch.castShadow = bucket.cast;
    batch.receiveShadow = bucket.receive;
    batch.name = 'batched';
    for (const mesh of bucket.meshes) mesh.removeFromParent();
    root.add(batch);
    merged.push(geometry);
  }
  pruneEmptyGroups(root);
  return merged;
}

/** Removes plain groups that batching left without any children. */
function pruneEmptyGroups(root: THREE.Object3D): void {
  for (const child of [...root.children]) {
    pruneEmptyGroups(child);
    if ((child as THREE.Group).isGroup && child.children.length === 0 && !child.userData.noBatch) child.removeFromParent();
  }
}

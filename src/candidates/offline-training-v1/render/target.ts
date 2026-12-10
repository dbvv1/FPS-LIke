import * as THREE from 'three';
import data from '../../../../assets/characters/relay-guard/guard.json';
import type { Actor } from '../sim/types.js';
export const targetSource = data;
const head=new Set(data.head),torso=new Set(data.torso);
export type TargetRegion='helmet'|'carrier'|'detail';
function region(indices:number[],part:string):TargetRegion {
  if(part!=='body')return 'detail';
  if(indices.every(i=>head.has(i)))return 'helmet';
  // Keep belt, sleeves and equipment dark; only the source torso's carrier panels change.
  if(indices.every(i=>torso.has(i))&&indices.reduce((sum,i)=>sum+data.vertices[i]![1]!,0)/indices.length>1.05)return 'carrier';
  return 'detail';
}
export const targetTriangles = data.faces.flatMap(face => face.indices.slice(1,-1).map((_,i)=>({
  indices:[face.indices[0]!,face.indices[i+1]!,face.indices[i+2]!] as const,
  color:face.color, part:face.part, region:region(face.indices,face.part),
})));

// Precomputed reversed winding indices & flat source vertex buffers for zero-allocation per-frame updates.
export const targetReversedIndices = new Uint16Array(targetTriangles.length * 3);
for (let i = 0; i < targetTriangles.length; i++) {
  const idx = targetTriangles[i]!.indices;
  targetReversedIndices[i * 3] = idx[2];
  targetReversedIndices[i * 3 + 1] = idx[1];
  targetReversedIndices[i * 3 + 2] = idx[0];
}
const flatSourceVertices = new Float32Array(data.vertices.length * 3);
for (let i = 0; i < data.vertices.length; i++) {
  const v = data.vertices[i]!;
  flatSourceVertices[i * 3] = v[0]!;
  flatSourceVertices[i * 3 + 1] = v[1]!;
  flatSourceVertices[i * 3 + 2] = v[2]!;
}
const scratchThreeVertices = new Float32Array(data.vertices.length * 3);
const scratchSmoothNormals = new Float32Array(data.vertices.length * 3);
const scratchFaceNormals = new Float32Array(targetTriangles.length * 3);

export type TargetPoint = readonly [number,number,number];
// Shared posed source geometry. Presentation follows the existing fall/flinch;
// it does not move hit volumes or decide whether a shot hit.
export function targetVertices(actor: Actor, angle:number): TargetPoint[] {
  const c=Math.cos(actor.yaw),s=Math.sin(actor.yaw),a=Math.cos(angle),b=Math.sin(angle),height=actor.input.crouch?.65:1;
  return data.vertices.map(([x,y,z])=>{
    const vertical=y!*height,yy=vertical*a+z!*b,zz=z!*a-vertical*b;
    return [actor.position.x+x!*c+zz*s,actor.position.y+yy,actor.position.z-x!*s+zz*c];
  });
}

/** Writes posed Three-space triangle positions and crease-smoothed vertex normals in-place with zero heap allocations. */
export function writeTargetGeometry(positions: Float32Array, normals: Float32Array, actor: Actor, angle: number): void {
  const c = Math.cos(actor.yaw), s = Math.sin(actor.yaw);
  const a = Math.cos(angle), b = Math.sin(angle);
  const height = actor.input.crouch ? 0.65 : 1;
  const px = actor.position.x, py = actor.position.y, pz = actor.position.z;
  const vCount = data.vertices.length;

  for (let i = 0; i < vCount; i++) {
    const base = i * 3;
    const x = flatSourceVertices[base]!;
    const vertical = flatSourceVertices[base + 1]! * height;
    const z = flatSourceVertices[base + 2]!;
    const yy = vertical * a + z * b;
    const zz = z * a - vertical * b;
    scratchThreeVertices[base] = px + x * c + zz * s;
    scratchThreeVertices[base + 1] = py + yy;
    scratchThreeVertices[base + 2] = -(pz - x * s + zz * c);
    scratchSmoothNormals[base] = 0;
    scratchSmoothNormals[base + 1] = 0;
    scratchSmoothNormals[base + 2] = 0;
  }

  const triCount = targetTriangles.length;
  for (let t = 0; t < triCount; t++) {
    const ti = t * 3;
    const i0 = targetReversedIndices[ti]! * 3;
    const i1 = targetReversedIndices[ti + 1]! * 3;
    const i2 = targetReversedIndices[ti + 2]! * 3;

    const ax = scratchThreeVertices[i0]!, ay = scratchThreeVertices[i0 + 1]!, az = scratchThreeVertices[i0 + 2]!;
    const bx = scratchThreeVertices[i1]!, by = scratchThreeVertices[i1 + 1]!, bz = scratchThreeVertices[i1 + 2]!;
    const cx = scratchThreeVertices[i2]!, cy = scratchThreeVertices[i2 + 1]!, cz = scratchThreeVertices[i2 + 2]!;

    const out = t * 9;
    positions[out] = ax; positions[out + 1] = ay; positions[out + 2] = az;
    positions[out + 3] = bx; positions[out + 4] = by; positions[out + 5] = bz;
    positions[out + 6] = cx; positions[out + 7] = cy; positions[out + 8] = cz;

    const cbx = cx - bx, cby = cy - by, cbz = cz - bz;
    const abx = ax - bx, aby = ay - by, abz = az - bz;
    let nx = cby * abz - cbz * aby;
    let ny = cbz * abx - cbx * abz;
    let nz = cbx * aby - cby * abx;
    // Area-weighted accumulation into shared vertices eliminates harsh triangular faceting on helmets & shoulders
    scratchSmoothNormals[i0]! += nx; scratchSmoothNormals[i0 + 1]! += ny; scratchSmoothNormals[i0 + 2]! += nz;
    scratchSmoothNormals[i1]! += nx; scratchSmoothNormals[i1 + 1]! += ny; scratchSmoothNormals[i1 + 2]! += nz;
    scratchSmoothNormals[i2]! += nx; scratchSmoothNormals[i2 + 1]! += ny; scratchSmoothNormals[i2 + 2]! += nz;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      const inv = 1 / len;
      nx *= inv; ny *= inv; nz *= inv;
    }
    scratchFaceNormals[ti] = nx;
    scratchFaceNormals[ti + 1] = ny;
    scratchFaceNormals[ti + 2] = nz;
  }

  for (let i = 0; i < vCount; i++) {
    const base = i * 3;
    const sx = scratchSmoothNormals[base]!, sy = scratchSmoothNormals[base + 1]!, sz = scratchSmoothNormals[base + 2]!;
    const len = Math.hypot(sx, sy, sz);
    if (len > 1e-12) {
      const inv = 1 / len;
      scratchSmoothNormals[base] = sx * inv;
      scratchSmoothNormals[base + 1] = sy * inv;
      scratchSmoothNormals[base + 2] = sz * inv;
    }
  }

  // Crease-angle selection: smooth curved helmets, shoulders, and limbs (dot >= 0.20) while preserving crisp plate edges
  for (let t = 0; t < triCount; t++) {
    const ti = t * 3;
    const fx = scratchFaceNormals[ti]!, fy = scratchFaceNormals[ti + 1]!, fz = scratchFaceNormals[ti + 2]!;
    const out = t * 9;
    for (let k = 0; k < 3; k++) {
      const vi = targetReversedIndices[ti + k]! * 3;
      const sx = scratchSmoothNormals[vi]!, sy = scratchSmoothNormals[vi + 1]!, sz = scratchSmoothNormals[vi + 2]!;
      const dot = fx * sx + fy * sy + fz * sz;
      const useSmooth = dot >= 0.20;
      normals[out + k * 3] = useSmooth ? sx : fx;
      normals[out + k * 3 + 1] = useSmooth ? sy : fy;
      normals[out + k * 3 + 2] = useSmooth ? sz : fz;
    }
  }
}

const armor=[0x1c1c1c,0x222222,0x2b2b2b,0x333333,0x4c4c4c,0x5c5c5c,0x707070];
const helmet=[0x9e8b70,0xab9678,0xb6a07f,0xc0ab89,0xc8b393,0xd0bc9e,0xd9c8ae];
const friendlyCarrier=[0x487d79,0x548b86,0x629992,0x72a59e,0x83b1a8,0x91bdb4,0xa0c9c1];
const enemyCarrier=[0x936540,0xa57348,0xb68152,0xc18d5e,0xc99b6e,0xd3aa7f,0xddbc96];
export function targetColor(color:number,friend:boolean,region:TargetRegion='detail') {
  // A small shared material family, not an emissive highlight or an extra silhouette.
  // Keep the blue visor, dark cloth, weapon and belt at their source values.
  const shade=armor.indexOf(color);
  if(shade>=0&&region!=='detail'){
    const carrier=friend?friendlyCarrier:enemyCarrier;
    return (region==='helmet'?helmet:carrier)[shade]!;
  }
  // Source cloth palette recolored as a family, rather than an emissive outline.
  if(color===0xcfaf7c)return friend?0x75b9b0:0xc46d4e;
  if(color===0x6b624b)return friend?0x426f6b:0x775142;
  return color;
}

type PartMat = { color: number; rough: number; metal: number; ao: number };

/**
 * Builds a high-detail (~2,600-triangle) smooth-shaded 3A Special-Forces Tactical Operator
 * BufferGeometry in Three.js local coordinates (feet at y = 0, helmet crown at y = 1.74 m,
 * facing -Z) with per-vertex color, `aOperatorPbr` (roughness, metalness, ao), and `aOperatorBodyPos`.
 * Completely replaces the legacy 120-triangle voxel box silhouette in WebGL2 rendering.
 */
export function buildTacticalOperatorGeometry(friendly: boolean): THREE.BufferGeometry {
  const posOut: number[] = [];
  const normOut: number[] = [];
  const colOut: number[] = [];
  const pbrOut: number[] = [];
  const bodyOut: number[] = [];

  const cTmp = new THREE.Color();
  const vTmp = new THREE.Vector3();
  const nTmp = new THREE.Vector3();
  const mat4 = new THREE.Matrix4();
  const normMat = new THREE.Matrix3();
  const qTmp = new THREE.Quaternion();
  const eTmp = new THREE.Euler();
  const sOne = new THREE.Vector3(1, 1, 1);
  const pTmp = new THREE.Vector3();
  const upVec = new THREE.Vector3(0, 1, 0);
  const dirTmp = new THREE.Vector3();

  const emit = (geo: THREE.BufferGeometry, m: PartMat, tx: number, ty: number, tz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
    const nonIdx = geo.index ? geo.toNonIndexed() : geo;
    eTmp.set(rx, ry, rz, 'YXZ');
    qTmp.setFromEuler(eTmp);
    pTmp.set(tx, ty, tz);
    mat4.compose(pTmp, qTmp, new THREE.Vector3(sx, sy, sz));
    normMat.getNormalMatrix(mat4);
    cTmp.setHex(m.color);

    const pAttr = nonIdx.getAttribute('position');
    const nAttr = nonIdx.getAttribute('normal');
    for (let i = 0; i < pAttr.count; i++) {
      vTmp.fromBufferAttribute(pAttr, i).applyMatrix4(mat4);
      nTmp.fromBufferAttribute(nAttr, i).applyMatrix3(normMat).normalize();
      posOut.push(vTmp.x, vTmp.y, vTmp.z);
      normOut.push(nTmp.x, nTmp.y, nTmp.z);
      colOut.push(cTmp.r, cTmp.g, cTmp.b);
      pbrOut.push(m.rough, m.metal, m.ao);
      bodyOut.push(vTmp.x, vTmp.y, vTmp.z);
    }
    if (nonIdx !== geo) nonIdx.dispose();
    geo.dispose();
  };

  const emitLimb = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, rTop: number, rBot: number, m: PartMat, segs = 14) => {
    dirTmp.set(bx - ax, by - ay, bz - az);
    const len = dirTmp.length();
    if (len < 1e-4) return;
    const cyl = new THREE.CylinderGeometry(rTop, rBot, len, segs, 1);
    qTmp.setFromUnitVectors(upVec, dirTmp.normalize());
    pTmp.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    mat4.compose(pTmp, qTmp, sOne);
    normMat.getNormalMatrix(mat4);
    cTmp.setHex(m.color);
    const nonIdx = cyl.toNonIndexed();
    const pAttr = nonIdx.getAttribute('position');
    const nAttr = nonIdx.getAttribute('normal');
    for (let i = 0; i < pAttr.count; i++) {
      vTmp.fromBufferAttribute(pAttr, i).applyMatrix4(mat4);
      nTmp.fromBufferAttribute(nAttr, i).applyMatrix3(normMat).normalize();
      posOut.push(vTmp.x, vTmp.y, vTmp.z);
      normOut.push(nTmp.x, nTmp.y, nTmp.z);
      colOut.push(cTmp.r, cTmp.g, cTmp.b);
      pbrOut.push(m.rough, m.metal, m.ao);
      bodyOut.push(vTmp.x, vTmp.y, vTmp.z);
    }
    nonIdx.dispose();
    cyl.dispose();
  };

  // Authentic military PBR palette: grounded dark Ranger-Olive/Coyote vs Charcoal-Slate/Umber + subtle IFF brassards
  const bdu: PartMat = friendly
    ? { color: 0x363f39, rough: 0.88, metal: 0.02, ao: 0.88 }
    : { color: 0x242830, rough: 0.88, metal: 0.02, ao: 0.88 };
  const carrier: PartMat = friendly
    ? { color: 0x675844, rough: 0.68, metal: 0.05, ao: 0.94 }
    : { color: 0x52362b, rough: 0.68, metal: 0.05, ao: 0.94 };
  const pouch: PartMat = friendly
    ? { color: 0x4e4234, rough: 0.74, metal: 0.04, ao: 0.90 }
    : { color: 0x3c271f, rough: 0.74, metal: 0.04, ao: 0.90 };
  const helmetMat: PartMat = friendly
    ? { color: 0x454e42, rough: 0.44, metal: 0.10, ao: 0.98 }
    : { color: 0x2f343b, rough: 0.44, metal: 0.12, ao: 0.98 };
  const iffPatch: PartMat = friendly
    ? { color: 0x2b8c86, rough: 0.52, metal: 0.06, ao: 0.96 }
    : { color: 0xb85234, rough: 0.52, metal: 0.06, ao: 0.96 };
  const balaclava: PartMat = { color: 0x1d2126, rough: 0.90, metal: 0.02, ao: 0.86 };
  const visorMat: PartMat = { color: 0x1fa6f2, rough: 0.04, metal: 0.92, ao: 1.0 };
  const polymerDark: PartMat = { color: 0x181c22, rough: 0.40, metal: 0.22, ao: 0.92 };
  const earCupCap: PartMat = { color: 0x655947, rough: 0.48, metal: 0.10, ao: 0.95 };
  const gloveMat: PartMat = { color: 0x7a654a, rough: 0.78, metal: 0.03, ao: 0.92 };
  const bootMat: PartMat = { color: 0x181b1f, rough: 0.54, metal: 0.12, ao: 0.84 };
  const gunmetal: PartMat = { color: 0x4b5661, rough: 0.24, metal: 0.88, ao: 0.96 };
  const gunSteel: PartMat = { color: 0x7b8996, rough: 0.20, metal: 0.92, ao: 0.98 };

  // 1. Boots, calves, molded knee pads, thighs & pelvis (y = 0.00 .. 0.96 m)
  for (const side of [-1, 1] as const) {
    const hipX = side * 0.102;
    const kneeX = side * 0.116, kneeZ = side < 0 ? -0.038 : 0.022;
    const footX = side * 0.122, footZ = side < 0 ? -0.03 : 0.03;
    // Combat boot lug sole + sculpted toe cap + ankle gaiter collar
    emit(new THREE.CylinderGeometry(0.056, 0.062, 0.048, 12, 1), bootMat, footX, 0.024, footZ - 0.032, 0, 0, 0, 0.92, 1.0, 1.85);
    emit(new THREE.SphereGeometry(0.054, 12, 8), bootMat, footX, 0.048, footZ - 0.108, 0, 0, 0, 0.96, 0.66, 1.25);
    emitLimb(footX, 0.05, footZ, kneeX, 0.48, kneeZ, 0.072, 0.055, bdu, 14);
    emitLimb(footX, 0.04, footZ, footX, 0.18, footZ - 0.004, 0.064, 0.060, bootMat, 12);
    // Prominent contoured hard-shell polymer knee pad + retention strap
    emit(new THREE.SphereGeometry(0.074, 14, 10), polymerDark, kneeX, 0.49, kneeZ - 0.042, 0, 0, 0, 0.96, 1.15, 0.65);
    emit(new THREE.CylinderGeometry(0.077, 0.075, 0.028, 14, 1), polymerDark, kneeX, 0.49, kneeZ, 0, 0, 0, 1.0, 1.0, 0.95);
    emitLimb(kneeX, 0.48, kneeZ, hipX, 0.91, 0.0, 0.095, 0.074, bdu, 14);
  }
  // Sculpted drop-leg tactical holster on right thigh
  emit(new THREE.CylinderGeometry(0.036, 0.028, 0.15, 10, 1), polymerDark, 0.205, 0.72, -0.01, 0, 0, 0, 0.8, 1.0, 1.35);
  // Anatomical pelvis & padded tactical battle belt with rear dump pouch
  emit(new THREE.CylinderGeometry(0.170, 0.154, 0.16, 18, 1), bdu, 0, 0.91, 0.0, 0, 0, 0, 1.04, 1.0, 0.75);
  emit(new THREE.CylinderGeometry(0.184, 0.180, 0.074, 18, 1), polymerDark, 0, 0.96, 0.0, 0, 0, 0, 1.06, 1.0, 0.78);
  emit(new THREE.CylinderGeometry(0.052, 0.056, 0.125, 12, 1), pouch, -0.075, 0.92, 0.142, 0, 0, 0, 1.15, 1.0, 0.72);
  emit(new THREE.CylinderGeometry(0.040, 0.042, 0.105, 12, 1), pouch, -0.182, 0.95, 0.02, 0, 0, 0, 0.9, 1.0, 0.88);

  // 2. Anatomical V-tapered ribcage/trapezius + contoured Crye JPC Plate Carrier + 3D Rounded Mag Pouches (y = 0.98 .. 1.44 m)
  emit(new THREE.CylinderGeometry(0.202, 0.156, 0.44, 20, 1), bdu, 0, 1.20, 0.0, 0, 0, 0, 1.08, 1.0, 0.72);
  // Sculpted trapezius / collarbone slope so shoulders taper organically into the neck (zero flat box shelf)
  emit(new THREE.SphereGeometry(0.185, 18, 12), bdu, 0, 1.385, 0.0, 0, 0, 0, 1.26, 0.48, 0.76);
  // Contoured beveled JPC ballistic plate carrier (tapered anatomical torso shell + curved SAPI chest/back plates)
  emit(new THREE.CylinderGeometry(0.206, 0.178, 0.33, 20, 1), carrier, 0, 1.205, 0.0, 0, 0, 0, 1.04, 1.0, 0.78);
  emit(new THREE.SphereGeometry(0.155, 16, 12), carrier, 0, 1.225, -0.095, -0.08, 0, 0, 0.92, 1.05, 0.46);
  emit(new THREE.SphereGeometry(0.150, 16, 12), carrier, 0, 1.225, 0.095, 0.06, 0, 0, 0.90, 1.04, 0.44);
  // Dark MOLLE cummerbund divider belt & contoured padded shoulder straps
  emit(new THREE.CylinderGeometry(0.208, 0.192, 0.042, 18, 1), polymerDark, 0, 1.06, 0.0, 0, 0, 0, 1.05, 1.0, 0.80);
  for (const side of [-1, 1] as const) {
    emit(new THREE.CylinderGeometry(0.036, 0.038, 0.22, 10, 1), carrier, side * 0.112, 1.405, 0.0, Math.PI * 0.5, 0, side * 0.14, 1.0, 1.0, 0.52);
  }
  // 3x Sculpted 3D STANAG Magazine Pouches with dark retention gaps & bungee pull tabs
  for (const px of [-0.086, 0.0, 0.086]) {
    emit(new THREE.CylinderGeometry(0.036, 0.034, 0.132, 12, 1), pouch, px, 1.135, -0.170, -0.06, 0, 0, 1.06, 1.0, 0.62);
    emit(new THREE.CylinderGeometry(0.028, 0.028, 0.024, 10, 1), polymerDark, px, 1.206, -0.172, -0.06, 0, 0, 1.15, 1.0, 0.72);
  }
  // Upper chest admin panel + subtle Team IFF identification patch
  emit(new THREE.CylinderGeometry(0.072, 0.076, 0.056, 12, 1), polymerDark, 0, 1.312, -0.152, -0.08, 0, 0, 1.0, 1.0, 0.28);
  emit(new THREE.BoxGeometry(0.076, 0.030, 0.016), iffPatch, 0, 1.314, -0.172, -0.08, 0, 0);
  emit(new THREE.BoxGeometry(0.092, 0.036, 0.016), iffPatch, 0, 1.305, 0.165, 0.06, 0, 0);
  // Left-shoulder PRC-152 tactical radio + whip antenna
  emit(new THREE.CylinderGeometry(0.026, 0.026, 0.11, 10, 1), polymerDark, -0.125, 1.34, -0.152, 0, 0, 0, 1.0, 1.0, 0.72);
  emitLimb(-0.138, 1.39, -0.150, -0.154, 1.64, -0.115, 0.004, 0.006, polymerDark, 6);

  // 3. Rounded Deltoid Shoulders, Articulated Arms, Sleek IFF Brassards & Gloves gripping Ready Carbine
  // Right arm (trigger arm)
  emit(new THREE.SphereGeometry(0.088, 16, 12), bdu, 0.222, 1.362, 0.01, 0, 0, 0, 0.96, 1.08, 0.94);
  emitLimb(0.226, 1.35, 0.01, 0.244, 1.12, -0.09, 0.060, 0.075, bdu, 14);
  emitLimb(0.232, 1.275, -0.02, 0.237, 1.225, -0.045, 0.072, 0.075, iffPatch, 14);
  emit(new THREE.SphereGeometry(0.056, 12, 8), polymerDark, 0.252, 1.11, -0.082);
  emitLimb(0.244, 1.12, -0.09, 0.085, 1.15, -0.27, 0.046, 0.058, bdu, 14);
  emit(new THREE.SphereGeometry(0.048, 12, 8), gloveMat, 0.072, 1.15, -0.285, 0, 0, 0, 0.9, 0.85, 1.15);

  // Left arm (support hand gripping forward M-LOK handguard)
  emit(new THREE.SphereGeometry(0.088, 16, 12), bdu, -0.222, 1.362, 0.0, 0, 0, 0, 0.96, 1.08, 0.94);
  emitLimb(-0.226, 1.35, 0.0, -0.21, 1.13, -0.16, 0.060, 0.075, bdu, 14);
  emitLimb(-0.221, 1.275, -0.05, -0.217, 1.225, -0.09, 0.072, 0.075, iffPatch, 14);
  emit(new THREE.SphereGeometry(0.056, 12, 8), polymerDark, -0.215, 1.12, -0.155);
  emitLimb(-0.21, 1.13, -0.16, -0.025, 1.18, -0.44, 0.046, 0.058, bdu, 14);
  emit(new THREE.SphereGeometry(0.048, 12, 8), gloveMat, -0.015, 1.185, -0.455, 0, 0, 0, 0.95, 0.85, 1.18);

  // 4. Held 3D Tactical RX-24 / M4 Carbine (angled naturally across chest toward -Z)
  const gunYaw = 0.16;
  emit(new THREE.BoxGeometry(0.046, 0.076, 0.28), gunmetal, 0.045, 1.195, -0.32, 0, gunYaw, 0);
  emit(new THREE.BoxGeometry(0.042, 0.056, 0.24), gunSteel, 0.01, 1.202, -0.52, 0, gunYaw, 0);
  emitLimb(-0.008, 1.204, -0.62, -0.036, 1.204, -0.79, 0.013, 0.014, gunSteel, 10);
  emitLimb(-0.032, 1.204, -0.76, -0.048, 1.204, -0.86, 0.020, 0.020, polymerDark, 10);
  emit(new THREE.BoxGeometry(0.040, 0.095, 0.16), polymerDark, 0.075, 1.185, -0.15, 0, gunYaw, 0);
  emit(new THREE.BoxGeometry(0.032, 0.135, 0.062), polymerDark, 0.034, 1.09, -0.36, 0.22, gunYaw, 0);
  emit(new THREE.BoxGeometry(0.038, 0.044, 0.056), carrier, 0.038, 1.255, -0.34, 0, gunYaw, 0);

  // 5. Neck, Balaclava Head, Panoramic Reflective Ballistic Goggles & Ops-Core FAST High-Cut Helmet (y = 1.43 .. 1.75 m)
  emit(new THREE.CylinderGeometry(0.064, 0.078, 0.10, 14, 1), balaclava, 0, 1.46, -0.01);
  emit(new THREE.SphereGeometry(0.110, 18, 14), balaclava, 0, 1.565, -0.015, 0, 0, 0, 0.94, 1.06, 1.02);
  // Prominent curved wrap-around cobalt-cyan polycarbonate ballistic goggles + dark rubber frame
  emit(
    new THREE.CylinderGeometry(0.118, 0.116, 0.070, 20, 1, false, Math.PI * 0.64, Math.PI * 0.72),
    polymerDark,
    0, 1.572, -0.018,
  );
  emit(
    new THREE.CylinderGeometry(0.123, 0.122, 0.054, 20, 1, false, Math.PI * 0.67, Math.PI * 0.66),
    visorMat,
    0, 1.572, -0.020,
  );
  // Ops-Core FAST High-Cut Ballistic Helmet shell + brow lip + NVG shroud + ARC rails + counterweight + Peltor ComTac ear-pro
  emit(
    new THREE.SphereGeometry(0.136, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.56),
    helmetMat,
    0, 1.592, -0.010,
    -0.09, 0, 0,
    0.98, 1.03, 1.08,
  );
  // Sculpted front brow brim & dark NVG shroud mount
  emit(new THREE.CylinderGeometry(0.139, 0.134, 0.022, 20, 1, false, Math.PI * 0.68, Math.PI * 0.64), helmetMat, 0, 1.612, -0.024, -0.12, 0, 0);
  emit(new THREE.CylinderGeometry(0.028, 0.032, 0.048, 8, 1), polymerDark, 0, 1.648, -0.148, -0.22, 0, 0, 1.0, 1.0, 0.55);
  emit(new THREE.CylinderGeometry(0.044, 0.046, 0.050, 10, 1), pouch, 0, 1.615, 0.130, 0.14, 0, 0, 1.1, 1.0, 0.65);
  for (const side of [-1, 1] as const) {
    // ARC side accessory rail + flashlight pod
    emit(new THREE.CylinderGeometry(0.014, 0.014, 0.115, 8, 1), polymerDark, side * 0.128, 1.618, -0.02, Math.PI * 0.5 - 0.08, 0, 0, 0.75, 1.0, 1.0);
    // Prominent Peltor ComTac active hearing-protection ear-cups (dark cushion + coyote outer shell)
    emit(new THREE.SphereGeometry(0.048, 14, 10), polymerDark, side * 0.118, 1.560, -0.005, 0, 0, 0, 0.52, 1.18, 0.96);
    emit(new THREE.SphereGeometry(0.038, 12, 10), earCupCap, side * 0.132, 1.560, -0.005, 0, 0, 0, 0.42, 1.04, 0.82);
  }
  // Tactical boom microphone from left ComTac cup
  emitLimb(-0.126, 1.536, -0.018, -0.042, 1.512, -0.118, 0.006, 0.007, polymerDark, 6);

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(posOut, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normOut, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(colOut, 3));
  out.setAttribute('aOperatorPbr', new THREE.Float32BufferAttribute(pbrOut, 3));
  out.setAttribute('aOperatorBodyPos', new THREE.Float32BufferAttribute(bodyOut, 3));
  out.computeBoundingSphere();
  return out;
}

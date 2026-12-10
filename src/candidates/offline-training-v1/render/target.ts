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

  // Authentic military PBR palette: grounded Ranger-Sage/Coyote vs Charcoal-Slate/Umber + subtle IFF brassards
  const bdu: PartMat = friendly
    ? { color: 0x48534a, rough: 0.87, metal: 0.02, ao: 0.90 }
    : { color: 0x2e333b, rough: 0.87, metal: 0.02, ao: 0.90 };
  const carrier: PartMat = friendly
    ? { color: 0x867459, rough: 0.64, metal: 0.05, ao: 0.95 }
    : { color: 0x6d4738, rough: 0.64, metal: 0.05, ao: 0.95 };
  const pouch: PartMat = friendly
    ? { color: 0x716048, rough: 0.70, metal: 0.04, ao: 0.92 }
    : { color: 0x56382c, rough: 0.70, metal: 0.04, ao: 0.92 };
  const helmetMat: PartMat = friendly
    ? { color: 0x56604e, rough: 0.45, metal: 0.08, ao: 0.98 }
    : { color: 0x393e45, rough: 0.45, metal: 0.10, ao: 0.98 };
  const iffPatch: PartMat = friendly
    ? { color: 0x3eb0a5, rough: 0.54, metal: 0.06, ao: 0.98 }
    : { color: 0xd4623b, rough: 0.54, metal: 0.06, ao: 0.98 };
  const balaclava: PartMat = { color: 0x23272c, rough: 0.90, metal: 0.02, ao: 0.88 };
  const visorMat: PartMat = { color: 0x1b6298, rough: 0.07, metal: 0.74, ao: 1.0 };
  const polymerDark: PartMat = { color: 0x20252b, rough: 0.42, metal: 0.18, ao: 0.92 };
  const gloveMat: PartMat = { color: 0x856f54, rough: 0.78, metal: 0.03, ao: 0.92 };
  const bootMat: PartMat = { color: 0x1c2024, rough: 0.56, metal: 0.10, ao: 0.84 };
  const gunmetal: PartMat = { color: 0x4b5661, rough: 0.27, metal: 0.84, ao: 0.95 };
  const gunSteel: PartMat = { color: 0x73808c, rough: 0.24, metal: 0.88, ao: 0.96 };

  // 1. Boots, calves, molded knee pads, thighs & pelvis (y = 0.00 .. 0.96 m)
  for (const side of [-1, 1] as const) {
    const hipX = side * 0.105;
    const kneeX = side * 0.118, kneeZ = side < 0 ? -0.035 : 0.02;
    const footX = side * 0.122, footZ = side < 0 ? -0.03 : 0.03;
    // Combat boot sole + toe cap + ankle collar
    emit(new THREE.BoxGeometry(0.105, 0.055, 0.24), bootMat, footX, 0.028, footZ - 0.035);
    emit(new THREE.SphereGeometry(0.054, 12, 8), bootMat, footX, 0.048, footZ - 0.11, 0, 0, 0, 0.98, 0.65, 1.25);
    emitLimb(footX, 0.05, footZ, kneeX, 0.48, kneeZ, 0.074, 0.058, bdu, 14);
    emitLimb(footX, 0.04, footZ, footX, 0.17, footZ - 0.005, 0.064, 0.062, bootMat, 12);
    // Molded hard-shell polymer knee pad + strap
    emit(new THREE.SphereGeometry(0.068, 12, 10), polymerDark, kneeX, 0.49, kneeZ - 0.038, 0, 0, 0, 0.92, 1.08, 0.62);
    emitLimb(kneeX, 0.48, kneeZ, hipX, 0.91, 0.0, 0.094, 0.076, bdu, 14);
  }
  // Drop-leg tactical holster on right thigh
  emit(new THREE.BoxGeometry(0.048, 0.15, 0.095), polymerDark, 0.205, 0.72, -0.01);
  // Pelvis & padded tactical battle belt with rear dump pouch
  emit(new THREE.CylinderGeometry(0.175, 0.158, 0.16, 16, 1), bdu, 0, 0.91, 0.0, 0, 0, 0, 1.05, 1.0, 0.76);
  emit(new THREE.CylinderGeometry(0.186, 0.184, 0.075, 16, 1), polymerDark, 0, 0.96, 0.0, 0, 0, 0, 1.06, 1.0, 0.78);
  emit(new THREE.BoxGeometry(0.11, 0.13, 0.075), pouch, -0.08, 0.92, 0.145);
  emit(new THREE.BoxGeometry(0.075, 0.11, 0.065), pouch, -0.185, 0.95, 0.02);

  // 2. Anatomical ribcage/torso + Crye JPC Cordura 1000D Plate Carrier + MOLLE Pouches (y = 0.98 .. 1.44 m)
  emit(new THREE.CylinderGeometry(0.195, 0.168, 0.44, 18, 1), bdu, 0, 1.20, 0.0, 0, 0, 0, 1.08, 1.0, 0.74);
  // Front & rear beveled ballistic SAPI plate bags + cummerbund
  emit(new THREE.CylinderGeometry(0.204, 0.186, 0.34, 16, 1), carrier, 0, 1.20, 0.0, 0, 0, 0, 1.04, 1.0, 0.78);
  emit(new THREE.BoxGeometry(0.26, 0.31, 0.048), carrier, 0, 1.22, -0.142, -0.06, 0, 0);
  emit(new THREE.BoxGeometry(0.25, 0.31, 0.048), carrier, 0, 1.22, 0.142, 0.05, 0, 0);
  // Padded plate-carrier shoulder straps
  for (const side of [-1, 1] as const) {
    emit(new THREE.BoxGeometry(0.068, 0.045, 0.24), carrier, side * 0.115, 1.415, 0.0);
  }
  // 3x Front STANAG Magazine Pouches + Coyote pull tabs
  for (const px of [-0.086, 0.0, 0.086]) {
    emit(new THREE.BoxGeometry(0.072, 0.135, 0.044), pouch, px, 1.135, -0.174, -0.05, 0, 0);
    emit(new THREE.BoxGeometry(0.052, 0.022, 0.048), carrier, px, 1.208, -0.176, -0.05, 0, 0);
  }
  // Upper chest admin Velcro panel + crisp Team IFF identification patch (front & back)
  emit(new THREE.BoxGeometry(0.14, 0.062, 0.024), pouch, 0, 1.31, -0.166, -0.06, 0, 0);
  emit(new THREE.BoxGeometry(0.088, 0.036, 0.028), iffPatch, 0, 1.312, -0.171, -0.06, 0, 0);
  emit(new THREE.BoxGeometry(0.11, 0.046, 0.026), iffPatch, 0, 1.30, 0.168, 0.05, 0, 0);
  // Left-shoulder PRC-152 tactical radio + whip antenna
  emit(new THREE.BoxGeometry(0.052, 0.11, 0.038), polymerDark, -0.125, 1.34, -0.155);
  emitLimb(-0.138, 1.39, -0.152, -0.152, 1.63, -0.12, 0.004, 0.006, polymerDark, 6);

  // 3. Rounded Deltoid Shoulders, Articulated Arms, Team Brassards & Gloves gripping Ready Carbine
  // Right arm (trigger arm)
  emit(new THREE.SphereGeometry(0.086, 14, 10), bdu, 0.225, 1.365, 0.01, 0, 0, 0, 0.95, 1.08, 0.95);
  emitLimb(0.228, 1.35, 0.01, 0.245, 1.12, -0.09, 0.062, 0.074, bdu, 14);
  // Right upper-arm Team IFF tactical brassard band
  emitLimb(0.233, 1.28, -0.02, 0.239, 1.21, -0.05, 0.071, 0.075, iffPatch, 14);
  emit(new THREE.SphereGeometry(0.056, 10, 8), polymerDark, 0.252, 1.11, -0.082);
  emitLimb(0.245, 1.12, -0.09, 0.085, 1.15, -0.27, 0.048, 0.058, bdu, 14);
  emit(new THREE.SphereGeometry(0.048, 10, 8), gloveMat, 0.072, 1.15, -0.285, 0, 0, 0, 0.9, 0.85, 1.15);

  // Left arm (support hand gripping forward M-LOK handguard)
  emit(new THREE.SphereGeometry(0.086, 14, 10), bdu, -0.225, 1.365, 0.0, 0, 0, 0, 0.95, 1.08, 0.95);
  emitLimb(-0.228, 1.35, 0.0, -0.21, 1.13, -0.16, 0.062, 0.074, bdu, 14);
  emitLimb(-0.222, 1.28, -0.05, -0.216, 1.21, -0.10, 0.071, 0.075, iffPatch, 14);
  emit(new THREE.SphereGeometry(0.056, 10, 8), polymerDark, -0.215, 1.12, -0.155);
  emitLimb(-0.21, 1.13, -0.16, -0.025, 1.18, -0.44, 0.048, 0.058, bdu, 14);
  emit(new THREE.SphereGeometry(0.048, 10, 8), gloveMat, -0.015, 1.185, -0.455, 0, 0, 0, 0.95, 0.85, 1.18);

  // 4. Held 3D Tactical RX-24 / M4 Carbine (angled naturally across chest toward -Z)
  const gunYaw = 0.16;
  emit(new THREE.BoxGeometry(0.046, 0.076, 0.28), gunmetal, 0.045, 1.195, -0.32, 0, gunYaw, 0);
  emit(new THREE.BoxGeometry(0.042, 0.056, 0.24), gunSteel, 0.01, 1.202, -0.52, 0, gunYaw, 0);
  emitLimb(-0.008, 1.204, -0.62, -0.036, 1.204, -0.79, 0.013, 0.014, gunSteel, 10);
  emitLimb(-0.032, 1.204, -0.76, -0.048, 1.204, -0.86, 0.020, 0.020, polymerDark, 10);
  emit(new THREE.BoxGeometry(0.040, 0.095, 0.16), polymerDark, 0.075, 1.185, -0.15, 0, gunYaw, 0);
  emit(new THREE.BoxGeometry(0.032, 0.135, 0.062), polymerDark, 0.034, 1.09, -0.36, 0.22, gunYaw, 0);
  emit(new THREE.BoxGeometry(0.038, 0.044, 0.056), carrier, 0.038, 1.255, -0.34, 0, gunYaw, 0);

  // 5. Neck, Balaclava Head, Panoramic Ballistic Goggles & Ops-Core FAST High-Cut Helmet (y = 1.43 .. 1.74 m)
  emit(new THREE.CylinderGeometry(0.066, 0.078, 0.10, 14, 1), balaclava, 0, 1.46, -0.01);
  emit(new THREE.SphereGeometry(0.112, 18, 14), balaclava, 0, 1.565, -0.015, 0, 0, 0, 0.94, 1.06, 1.02);
  // Curved wrap-around polycarbonate ballistic goggles + rubber frame
  emit(
    new THREE.CylinderGeometry(0.114, 0.114, 0.062, 18, 1, false, Math.PI * 0.68, Math.PI * 0.64),
    polymerDark,
    0, 1.572, -0.016,
  );
  emit(
    new THREE.CylinderGeometry(0.118, 0.118, 0.048, 18, 1, false, Math.PI * 0.71, Math.PI * 0.58),
    visorMat,
    0, 1.572, -0.018,
  );
  // Ops-Core FAST High-Cut Ballistic Helmet shell + front rim + NVG mount + ARC rails + counterweight + ComTac ear-pro
  emit(
    new THREE.SphereGeometry(0.132, 22, 14, 0, Math.PI * 2, 0, Math.PI * 0.58),
    helmetMat,
    0, 1.588, -0.012,
    -0.08, 0, 0,
    0.96, 1.04, 1.06,
  );
  emit(new THREE.BoxGeometry(0.048, 0.046, 0.022), polymerDark, 0, 1.642, -0.142, -0.18, 0, 0);
  emit(new THREE.BoxGeometry(0.078, 0.048, 0.032), pouch, 0, 1.615, 0.126, 0.14, 0, 0);
  for (const side of [-1, 1] as const) {
    // ARC side accessory rail + flashlight/strobe pod
    emit(new THREE.BoxGeometry(0.018, 0.024, 0.115), polymerDark, side * 0.124, 1.615, -0.02, -0.08, 0, 0);
    // Peltor ComTac active hearing protection ear-cups
    emit(new THREE.SphereGeometry(0.044, 12, 10), polymerDark, side * 0.116, 1.562, -0.005, 0, 0, 0, 0.55, 1.15, 0.92);
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(posOut, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(normOut, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(colOut, 3));
  out.setAttribute('aOperatorPbr', new THREE.Float32BufferAttribute(pbrOut, 3));
  out.setAttribute('aOperatorBodyPos', new THREE.Float32BufferAttribute(bodyOut, 3));
  out.computeBoundingSphere();
  return out;
}

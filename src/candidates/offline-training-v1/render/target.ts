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

/** Writes posed Three-space triangle positions and normalized flat normals in-place with zero heap allocations. */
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
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      const inv = 1 / len;
      nx *= inv; ny *= inv; nz *= inv;
    }
    normals[out] = nx; normals[out + 1] = ny; normals[out + 2] = nz;
    normals[out + 3] = nx; normals[out + 4] = ny; normals[out + 5] = nz;
    normals[out + 6] = nx; normals[out + 7] = ny; normals[out + 8] = nz;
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

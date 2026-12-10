import { freeze } from '../content/freeze.js';
import { getReloadSnapshot, RELOAD_TIMINGS, SPRINT_RAISE_TICKS, SWITCH_RAISE_TICKS, type ReloadStage } from '../sim/reload.js';
import { SECOND, SUBTICKS, type Actor, type GameState, type Shot, type WeaponId } from '../sim/types.js';
import { sleeveVertices, writeSleeveVerticesFlat, type ArmRig } from './arm.js';
import { rifleParts, rifleMuzzle } from './rifle.js';

export const CAMERA_NEAR = 0.05;
export const NEAR_PLANE_SAFE_Z = -0.055;

export type WeaponPart = { id?:string; arm?: ArmRig; position: readonly [number, number, number]; size: readonly [number, number, number]; color: number; bevel?: number; tilt?: number; role?: 'magazine' | 'support' | 'bolt'; gripOffset?: readonly [number,number,number]; mesh?: {vertices: readonly (readonly [number,number,number])[];faces: readonly (readonly number[])[]} };

export type WeaponPoseState = {
  kick: number;
  flash: number;
  progress: number;
  stage: ReloadStage | null;
  stageProgress: number;
  lower: number;
  magazine: number;
  bolt: number;
  grasp: number;
  seatImpulse: number;
  sprint: number;
  switchRaise: number;
  supportTravel: number;
  x: number;
  y: number;
  z: number;
  pitch: number;
  roll: number;
};

// Existing original pistol is unchanged; the rifle is a separately sourced
// editable master with original hands, sharing these pose and mesh contracts.
function makePistolParts(): WeaponPart[] {
  const steel=0x2a3138, glove=0x262b30, cuff=0x2f373c;
  const kit: WeaponPart[] = [
    { id:'pistol-frame', position:[0,0,-.24],size:[.105,.09,.27],color:steel,bevel:.018 },
    { id:'pistol-slide', position:[0,.055,-.27],size:[.085,.035,.25],color:0x606972,bevel:.008 },
    { id:'pistol-barrel', position:[0,.025,-.44],size:[.04,.04,.09],color:0x1b2127,bevel:.012 },
    { id:'pistol-front-dot', position:[0,.092,-.35],size:[.022,.03,.02],color:0xff5a32 },
    { id:'pistol-rear-l', position:[-.025,.078,-.15],size:[.012,.022,.02],color:0x161c22 },
    { id:'pistol-rear-r', position:[.025,.078,-.15],size:[.012,.022,.02],color:0x161c22 },
    { id:'pistol-rail-mod', position:[-.054,.005,-.27],size:[.006,.014,.12],color:0x6f5f4b },
    { id:'pistol-bolt', position:[.055,.015,-.19],size:[.012,.025,.07],color:0x8c969f,role:'bolt' },
    { id:'pistol-grip', position:[0,-.115,-.11],size:[.07,.15,.08],color:0x1c2126,bevel:.012,tilt:.22 },
    { id:'pistol-mag', position:[0,-.13,-.12],size:[.064,.13,.09],color:0x20262c,bevel:.008,role:'magazine' },
    { position:[.037,-.105,-.095],size:[.085,.085,.075],color:glove,bevel:.022,tilt:.20 },
    { position:[.072,-.16,.015],size:[.095,.10,.28],color:cuff,bevel:.028,tilt:-.25 },
    { position:[.072,-.04,-.17],size:[.025,.026,.105],color:glove,bevel:.009 },
  ];
  for(let i=0;i<3;i++)kit.push({position:[-.009,-.076-i*.021,-.15],size:[.088,.018,.032],color:glove,bevel:.007});
    kit.push({position:[-.06,-.10,-.16],size:[.085,.075,.075],color:glove,bevel:.020,role:'support'},
      {position:[-.10,-.17,.015],size:[.095,.10,.27],color:cuff,bevel:.026,tilt:.2,role:'support'});
    for(let i=0;i<3;i++)kit.push({position:[-.014,-.065-i*.019,-.20],size:[.08,.016,.025],color:glove,bevel:.006,role:'support'});
  return kit;
}

export function weaponMesh(part: Readonly<WeaponPart>, pose?: WeaponPoseState) {
  if(part.mesh){
    if(part.arm&&pose){const position=weaponPartPosition(part,pose),shift=position.map((n,i)=>n-part.position[i]!) as [number,number,number];return {vertices:sleeveVertices(part.arm,pose,shift,position),faces:part.mesh.faces};}
    return part.mesh;
  }
  const [sx,sy,sz]=part.size,x=sx/2,y=sy/2,z=sz/2,b=Math.min(part.bevel??0,sx*.45,sy*.45);
  const ring=b>0?[[-x+b,-y],[x-b,-y],[x,-y+b],[x,y-b],[x-b,y],[-x+b,y],[-x,y-b],[-x,-y+b]]:[[-x,-y],[x,-y],[x,y],[-x,y]];
  const vertices=([-z,z] as const).flatMap(depth=>ring.map(([vx,vy])=>[vx!,vy!,depth] as [number,number,number]));
  const n=ring.length,faces:number[][]=[Array.from({length:n},(_,i)=>n-1-i),Array.from({length:n},(_,i)=>n+i)];
  for(let i=0;i<n;i++)faces.push([i,(i+1)%n,(i+1)%n+n,i+n]);
  return {vertices,faces};
}

const parts = freeze({ rifle: rifleParts, pistol: makePistolParts() });
export const weaponParts = (weapon: WeaponId) => parts[weapon];
// Visual muzzle only. The authoritative ray still starts at the shooting eye.
export const weaponMuzzle = (weapon:WeaponId):readonly[number,number,number] => weapon==='rifle'?rifleMuzzle:[0,.025,-.50];

type RigidPartEnvelope = {
  part: Readonly<WeaponPart>;
  cornersYZ: readonly (readonly [number, number])[];
};

function buildRigidEnvelopes(weapon: WeaponId): readonly RigidPartEnvelope[] {
  const result: RigidPartEnvelope[] = [];
  for (const part of parts[weapon]) {
    if (part.arm) continue;
    const mesh = weaponMesh(part);
    const tilt = part.tilt ?? 0;
    const cosT = Math.cos(tilt), sinT = Math.sin(tilt);
    let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [, vy, vz] of mesh.vertices) {
      const ty = vy * cosT - vz * sinT;
      const tz = vy * sinT + vz * cosT;
      if (ty < minY) minY = ty;
      if (ty > maxY) maxY = ty;
      if (tz < minZ) minZ = tz;
      if (tz > maxZ) maxZ = tz;
    }
    result.push({
      part,
      cornersYZ: [[minY, minZ], [minY, maxZ], [maxY, minZ], [maxY, maxZ]],
    });
  }
  return result;
}

const rigidEnvelopes = {
  rifle: buildRigidEnvelopes('rifle'),
  pistol: buildRigidEnvelopes('pistol'),
} satisfies Record<WeaponId, readonly RigidPartEnvelope[]>;

const smooth = (x: number) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
const scratchEnvelopePos: [number, number, number] = [0, 0, 0];

export function writeWeaponPartPosition(
  part: Readonly<WeaponPart>,
  pose: Pick<WeaponPoseState, 'magazine' | 'grasp' | 'bolt' | 'supportTravel'>,
  out: [number, number, number],
): [number, number, number] {
  out[0] = part.position[0];
  out[1] = part.position[1];
  out[2] = part.position[2];
  if (part.role === 'magazine') out[1] -= pose.magazine * .18;
  if (part.role === 'support') {
    const gx = part.gripOffset ? part.gripOffset[0] : .025;
    const gy = part.gripOffset ? part.gripOffset[1] : -.035;
    const gz = part.gripOffset ? part.gripOffset[2] : pose.supportTravel;
    out[0] += pose.grasp * gx;
    out[1] += pose.grasp * gy - pose.magazine * .18;
    out[2] += pose.grasp * gz;
  }
  if (part.role === 'bolt') out[2] += pose.bolt * .065;
  return out;
}

export function weaponPartPosition(
  part: Readonly<WeaponPart>,
  pose: Pick<WeaponPoseState, 'magazine' | 'grasp' | 'bolt' | 'supportTravel'>,
): [number, number, number] {
  return writeWeaponPartPosition(part, pose, [0, 0, 0]);
}

function maxLocalCameraZ(
  weapon: WeaponId,
  pitch: number,
  magazine: number,
  grasp: number,
  bolt: number,
  supportTravel: number,
): number {
  const sinP = Math.sin(pitch), cosP = Math.cos(pitch);
  const envList = rigidEnvelopes[weapon];
  let maxZ = -Infinity;
  for (let i = 0; i < envList.length; i++) {
    const entry = envList[i]!;
    const part = entry.part;
    let py = part.position[1], pz = part.position[2];
    if (part.role === 'magazine') py -= magazine * .18;
    else if (part.role === 'support') {
      const gy = part.gripOffset ? part.gripOffset[1] : -.035;
      const gz = part.gripOffset ? part.gripOffset[2] : supportTravel;
      py += grasp * gy - magazine * .18;
      pz += grasp * gz;
    } else if (part.role === 'bolt') {
      pz += bolt * .065;
    }
    scratchEnvelopePos[1] = py;
    scratchEnvelopePos[2] = pz;
    const corners = entry.cornersYZ;
    for (let c = 0; c < corners.length; c++) {
      const corner = corners[c]!;
      const localZ = (py + corner[0]) * sinP + (pz + corner[1]) * cosP;
      if (localZ > maxZ) maxZ = localZ;
    }
  }
  return maxZ;
}

export function writeWeaponPose(state: GameState, actor: Actor, out: WeaponPoseState): WeaponPoseState {
  let rawKick = 0, flash = 0;
  for (let i = state.shots.length - 1; i >= 0; i--) {
    const shot = state.shots[i]!;
    const age = (state.time - shot.time) / SECOND;
    if (age > .55) break;
    if (shot.actorId !== actor.id || shot.weapon !== actor.weapon || age < 0) continue;
    rawKick += (1 - Math.exp(-age / .006)) * Math.exp(-age / .075) * 1.4;
    flash = Math.max(flash, Math.max(0, 1 - age / .065));
  }
  let kick = rawKick <= 1.5 ? rawKick : 1.5 + 0.35 * Math.tanh((rawKick - 1.5) / 0.35);
  if (state.phase === 'over') { kick = 0; flash = 0; }

  const reload = state.phase === 'live' ? getReloadSnapshot(actor.reload, state.time) : null;
  const progress = reload?.progress ?? 0;
  const stage = reload?.stage ?? null;
  const stageProgress = reload?.stageProgress ?? 0;

  let lower = 0, magazine = 0, grasp = 0, bolt = 0, seatImpulse = 0;
  if (reload) {
    const timing = RELOAD_TIMINGS[reload.weapon];
    const p1 = timing.stages[0].endSubtick / timing.totalSubticks;
    const p2 = timing.stages[1].endSubtick / timing.totalSubticks;
    const p3 = timing.stages[2].endSubtick / timing.totalSubticks;

    lower = smooth(progress / .18) * (1 - smooth((progress - .80) / .18));
    const extract = smooth((progress - .20) / (p1 - .23));
    const insert = 1 - smooth((progress - (p1 + .07)) / (p2 - .015 - (p1 + .07)));
    magazine = progress < p2 ? extract * insert : 0;
    seatImpulse = Math.sin(smooth((progress - (p2 - .055)) / .07) * Math.PI);
    grasp = smooth(progress / .18) * (1 - smooth((progress - .78) / .18));
    bolt = progress > p2 && progress < p3 ? Math.sin(smooth((progress - p2) / (p3 - p2)) * Math.PI) : 0;
  }

  const sprint = state.phase !== 'live'
    ? 0
    : actor.sprint
      ? 1
      : actor.sprintRecoverUntil !== undefined && actor.sprintRecoverUntil > state.time
        ? smooth((actor.sprintRecoverUntil - state.time) / (SPRINT_RAISE_TICKS * SUBTICKS))
        : 0;

  const switchRaise = state.phase === 'live' && actor.switchUntil !== undefined && actor.switchUntil > state.time
    ? smooth((actor.switchUntil - state.time) / (SWITCH_RAISE_TICKS * SUBTICKS))
    : 0;

  const moving = Math.min(1, Math.hypot(actor.input.x, actor.input.z));
  const phase = state.time / SECOND;
  const sway = Math.sin(phase * (sprint > 0 ? 13 : 9)) * (.004 + .010 * sprint) * moving;
  const bobY = Math.abs(Math.cos(phase * 13)) * .008 * moving * sprint;
  const pistol = actor.weapon === 'pistol';
  const supportTravel = pistol ? .04 : .10;
  const lowerLiftY = pistol ? .21 : .16;
  const lowerPushZ = pistol ? .26 : .22;

  const x = .29 + sway - lower * .08 - sprint * .075 + switchRaise * .025;
  const y = -.28 + lower * lowerLiftY + seatImpulse * .012 - bolt * .006 - kick * .018 - sprint * .055 - bobY - switchRaise * .095;
  const pitch = kick * .10 - lower * .10 + seatImpulse * .020 + bolt * .022 - sprint * .14 - switchRaise * .18;
  const roll = lower * -.52 + bolt * -.045 - sprint * .34 + switchRaise * .14 + sway;

  const rawZ = -.32 - lower * lowerPushZ - bolt * .012 - sprint * .055 - switchRaise * .045 + kick * .075;
  const maxLocalZ = maxLocalCameraZ(actor.weapon, pitch, magazine, grasp, bolt, supportTravel);
  const z = Math.min(rawZ, NEAR_PLANE_SAFE_Z - maxLocalZ);

  out.kick = kick; out.flash = flash; out.progress = progress;
  out.stage = stage; out.stageProgress = stageProgress;
  out.lower = lower; out.magazine = magazine; out.bolt = bolt; out.grasp = grasp;
  out.seatImpulse = seatImpulse; out.sprint = sprint; out.switchRaise = switchRaise;
  out.supportTravel = supportTravel;
  out.x = x; out.y = y; out.z = z; out.pitch = pitch; out.roll = roll;
  return out;
}

export function weaponPose(state: GameState, actor: Actor): WeaponPoseState {
  return writeWeaponPose(state, actor, {
    kick: 0, flash: 0, progress: 0, stage: null, stageProgress: 0,
    lower: 0, magazine: 0, bolt: 0, grasp: 0, seatImpulse: 0, sprint: 0, switchRaise: 0,
    supportTravel: 0, x: 0, y: 0, z: 0, pitch: 0, roll: 0,
  });
}

const scratchArmVerts = new Float32Array(72 * 3);
const scratchArmNormals = new Float32Array(72 * 3);

/** Updates an arm sleeve BufferGeometry's positions, smooth vertex normals, and bounding sphere with zero heap allocations. */
export function updateWeaponArmBuffers(
  part: Readonly<WeaponPart>,
  pose: WeaponPoseState,
  partPos: readonly [number, number, number],
  triIndices: Uint16Array,
  positions: Float32Array,
  normals: Float32Array,
  sphereOut?: { center: { set(x: number, y: number, z: number): unknown }; radius: number },
): void {
  if (!part.arm) return;
  const shiftX = partPos[0] - part.position[0];
  const shiftY = partPos[1] - part.position[1];
  const shiftZ = partPos[2] - part.position[2];
  writeSleeveVerticesFlat(part.arm, pose, shiftX, shiftY, shiftZ, partPos[0], partPos[1], partPos[2], scratchArmVerts);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < 72 * 3; i += 3) {
    const vx = scratchArmVerts[i]!, vy = scratchArmVerts[i + 1]!, vz = scratchArmVerts[i + 2]!;
    if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
    if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
    if (vz < minZ) minZ = vz; if (vz > maxZ) maxZ = vz;
    scratchArmNormals[i] = 0; scratchArmNormals[i + 1] = 0; scratchArmNormals[i + 2] = 0;
  }

  const triCount = triIndices.length / 3;
  for (let t = 0; t < triCount; t++) {
    const ti = t * 3;
    const i0 = triIndices[ti]! * 3;
    const i1 = triIndices[ti + 1]! * 3;
    const i2 = triIndices[ti + 2]! * 3;

    const ax = scratchArmVerts[i0]!, ay = scratchArmVerts[i0 + 1]!, az = scratchArmVerts[i0 + 2]!;
    const bx = scratchArmVerts[i1]!, by = scratchArmVerts[i1 + 1]!, bz = scratchArmVerts[i1 + 2]!;
    const cx = scratchArmVerts[i2]!, cy = scratchArmVerts[i2 + 1]!, cz = scratchArmVerts[i2 + 2]!;

    const out = t * 9;
    positions[out] = ax; positions[out + 1] = ay; positions[out + 2] = az;
    positions[out + 3] = bx; positions[out + 4] = by; positions[out + 5] = bz;
    positions[out + 6] = cx; positions[out + 7] = cy; positions[out + 8] = cz;

    const cbx = cx - bx, cby = cy - by, cbz = cz - bz;
    const abx = ax - bx, aby = ay - by, abz = az - bz;
    const nx = cby * abz - cbz * aby;
    const ny = cbz * abx - cbx * abz;
    const nz = cbx * aby - cby * abx;
    scratchArmNormals[i0]! += nx; scratchArmNormals[i0 + 1]! += ny; scratchArmNormals[i0 + 2]! += nz;
    scratchArmNormals[i1]! += nx; scratchArmNormals[i1 + 1]! += ny; scratchArmNormals[i1 + 2]! += nz;
    scratchArmNormals[i2]! += nx; scratchArmNormals[i2 + 1]! += ny; scratchArmNormals[i2 + 2]! += nz;
  }

  for (let i = 0; i < 72 * 3; i += 3) {
    const sx = scratchArmNormals[i]!, sy = scratchArmNormals[i + 1]!, sz = scratchArmNormals[i + 2]!;
    const len = Math.hypot(sx, sy, sz);
    if (len > 1e-12) {
      const inv = 1 / len;
      scratchArmNormals[i] = sx * inv;
      scratchArmNormals[i + 1] = sy * inv;
      scratchArmNormals[i + 2] = sz * inv;
    }
  }

  for (let t = 0; t < triCount; t++) {
    const ti = t * 3;
    const out = t * 9;
    for (let k = 0; k < 3; k++) {
      const vi = triIndices[ti + k]! * 3;
      normals[out + k * 3] = scratchArmNormals[vi]!;
      normals[out + k * 3 + 1] = scratchArmNormals[vi + 1]!;
      normals[out + k * 3 + 2] = scratchArmNormals[vi + 2]!;
    }
  }

  if (sphereOut) {
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
    let maxR2 = 0;
    for (let i = 0; i < 72 * 3; i += 3) {
      const dx = scratchArmVerts[i]! - cx, dy = scratchArmVerts[i + 1]! - cy, dz = scratchArmVerts[i + 2]! - cz;
      const r2 = dx * dx + dy * dy + dz * dz;
      if (r2 > maxR2) maxR2 = r2;
    }
    sphereOut.center.set(cx, cy, cz);
    sphereOut.radius = Math.sqrt(maxR2);
  }
}

export function localShotResult(state: GameState, actor: Actor, shot?: Shot) {
  let resolved = shot;
  if (!resolved) {
    for (let i = state.shots.length - 1; i >= 0; i--) {
      if (state.shots[i]!.actorId === actor.id) { resolved = state.shots[i]!; break; }
    }
  }
  if (!resolved) return null;
  let target: Actor | undefined;
  if (resolved.hit) {
    for (let i = 0; i < state.actors.length; i++) {
      if (state.actors[i]!.id === resolved.hit) { target = state.actors[i]!; break; }
    }
  }
  let lastHit: Shot | null = null;
  if (resolved.hit) {
    for (let i = state.shots.length - 1; i >= 0; i--) {
      if (state.shots[i]!.hit === resolved.hit) { lastHit = state.shots[i]!; break; }
    }
  }
  const killed = resolved.impact ? resolved.impact.killed : target?.hp === 0 && lastHit === resolved;
  const kind = !resolved.hit ? 'miss' : target?.team === actor.team ? 'friendly' : killed ? 'kill' : resolved.part === 'head' ? 'head' : 'body';
  return { shot: resolved, kind, age: (state.time - resolved.time) / SECOND };
}

import { freeze } from '../content/freeze.js';
import { getReloadSnapshot, RELOAD_TIMINGS, SPRINT_RAISE_TICKS, SWITCH_RAISE_TICKS, type ReloadStage } from '../sim/reload.js';
import { SECOND, SUBTICKS, type Actor, type GameState, type Shot, type WeaponId } from '../sim/types.js';
import { sleeveVertices, type ArmRig } from './arm.js';
import { rifleParts, rifleMuzzle } from './rifle.js';

export const CAMERA_NEAR = 0.05;
export const NEAR_PLANE_SAFE_Z = -0.055;

export type WeaponPart = { id?:string; arm?: ArmRig; position: readonly [number, number, number]; size: readonly [number, number, number]; color: number; bevel?: number; tilt?: number; role?: 'magazine' | 'support' | 'bolt'; gripOffset?: readonly [number,number,number]; mesh?: {vertices: readonly (readonly [number,number,number])[];faces: readonly (readonly number[])[]} };
// Existing original pistol is unchanged; the rifle is a separately sourced
// editable master with original hands, sharing these pose and mesh contracts.
function makePistolParts(): WeaponPart[] {
  const steel=0x344a52, glove=0x947851, cuff=0x314c55;
  const kit: WeaponPart[] = [
    { position:[0,0,-.24],size:[.105,.09,.27],color:steel,bevel:.018 },
    { position:[0,.055,-.27],size:[.085,.035,.25],color:0x83969a,bevel:.008 },
    { position:[0,.025,-.44],size:[.04,.04,.09],color:0x14252c,bevel:.012 },
    { position:[0,.092,-.35],size:[.022,.03,.02],color:0x102128 },
    { position:[-.025,.078,-.15],size:[.012,.022,.02],color:0x13252c },
    { position:[.025,.078,-.15],size:[.012,.022,.02],color:0x13252c },
    { position:[-.054,.005,-.27],size:[.006,.014,.12],color:0x6bb5aa },
    { position:[.055,.015,-.19],size:[.012,.025,.07],color:0x101c23,role:'bolt' },
    { position:[0,-.115,-.11],size:[.07,.15,.08],color:0x1b3038,bevel:.012,tilt:.22 },
    { position:[0,-.13,-.12],size:[.064,.13,.09],color:0x1a2d36,bevel:.008,role:'magazine' },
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
export function weaponMesh(part: Readonly<WeaponPart>, pose?: ReturnType<typeof weaponPose>) {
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

type PoseShape = {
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

export function weaponPartPosition(part: Readonly<WeaponPart>, pose: Pick<PoseShape, 'magazine' | 'grasp' | 'bolt' | 'supportTravel'>): [number,number,number] {
  const p=[...part.position] as [number,number,number];
  if(part.role==='magazine')p[1]-=pose.magazine*.18;
  if(part.role==='support'){
    const grip=part.gripOffset??[.025,-.035,pose.supportTravel];
    for(let axis=0;axis<3;axis++)p[axis]=p[axis]!+pose.grasp*grip[axis]!;
    p[1]-=pose.magazine*.18;
  }
  if(part.role==='bolt')p[2]+=pose.bolt*.065;
  return p;
}

function maxLocalCameraZ(weapon: WeaponId, pitch: number, poseOffset: Pick<PoseShape, 'magazine' | 'grasp' | 'bolt' | 'supportTravel'>): number {
  const sinP = Math.sin(pitch), cosP = Math.cos(pitch);
  let maxZ = -Infinity;
  for (const { part, cornersYZ } of rigidEnvelopes[weapon]) {
    const [, py, pz] = weaponPartPosition(part, poseOffset);
    for (const [cy, cz] of cornersYZ) {
      const localZ = (py + cy) * sinP + (pz + cz) * cosP;
      if (localZ > maxZ) maxZ = localZ;
    }
  }
  return maxZ;
}

export function weaponPose(state: GameState, actor: Actor): PoseShape {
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
    const p1 = timing.stages[0].endSubtick / timing.totalSubticks; // MAG_OUT -> MAG_INSERT (~0.421 / 0.417)
    const p2 = timing.stages[1].endSubtick / timing.totalSubticks; // MAG_INSERT -> BOLT_RACK (~0.754 / 0.750)
    const p3 = timing.stages[2].endSubtick / timing.totalSubticks; // BOLT_RACK -> READY (~0.895 / 0.893)

    // 1. Workspace lower & READY shoulder recovery
    lower = smooth(progress / .18) * (1 - smooth((progress - .80) / .18));
    // 2. MAG_OUT downward extraction -> MAG_INSERT upward drive & latch
    const extract = smooth((progress - .20) / (p1 - .23));
    const insert = 1 - smooth((progress - (p1 + .07)) / (p2 - .015 - (p1 + .07)));
    magazine = progress < p2 ? extract * insert : 0;
    // Tactile upward lock impulse when fresh magazine seats home at end of MAG_INSERT
    seatImpulse = Math.sin(smooth((progress - (p2 - .055)) / .07) * Math.PI);
    // 3. Support hand contacts magazine through exit/insert, then returns to foregrip
    grasp = smooth(progress / .18) * (1 - smooth((progress - .78) / .18));
    // 4. BOLT_RACK charging handle / slide pull-and-release strictly in [p2, p3]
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
  const maxLocalZ = maxLocalCameraZ(actor.weapon, pitch, { magazine, grasp, bolt, supportTravel });
  const z = Math.min(rawZ, NEAR_PLANE_SAFE_Z - maxLocalZ);

  return {
    kick, flash, progress, stage, stageProgress, lower, magazine, bolt, grasp, seatImpulse,
    sprint, switchRaise, supportTravel, x, y, z, pitch, roll,
  };
}

export function localShotResult(state: GameState, actor: Actor, shot: Shot | undefined = [...state.shots].reverse().find(s => s.actorId === actor.id)) {
  if (!shot) return null;
  const target = state.actors.find(a => a.id === shot.hit);
  const lastHit = shot.hit ? [...state.shots].reverse().find(s => s.hit === shot.hit) : null;
  const killed = shot.impact ? shot.impact.killed : target?.hp === 0 && lastHit === shot;
  const kind = !shot.hit ? 'miss' : target?.team === actor.team ? 'friendly' : killed ? 'kill' : shot.part === 'head' ? 'head' : 'body';
  return { shot, kind, age: (state.time - shot.time) / SECOND };
}

// Original view-model sleeves, not a retargeted character or a new clock.
// The existing hand pose is the sole wrist target; a stable camera-space
// shoulder and outward hint resolve two fixed-length segments.
export type Point = readonly [number, number, number];
type MutablePoint = [number, number, number];
export type ArmRig = { shoulder: Point; hint: Point; lengths: readonly [number, number]; cuff: Point; wrist: Point; radii: readonly number[] };
export type ViewPose = { x:number;y:number;z:number;pitch:number;roll:number };
const add=(a:Point,b:Point):MutablePoint=>[a[0]+b[0],a[1]+b[1],a[2]+b[2]];
const sub=(a:Point,b:Point):MutablePoint=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const mul=(a:Point,n:number):MutablePoint=>[a[0]*n,a[1]*n,a[2]*n];
const dot=(a:Point,b:Point)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const unit=(a:Point)=>mul(a,1/Math.max(1e-9,Math.hypot(...a)));
const cross=(a:Point,b:Point):MutablePoint=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const lerp=(a:Point,b:Point,t:number)=>add(a,mul(sub(b,a),t));
export function weaponToView(p:Point,pose:ViewPose):MutablePoint {
  const y=p[1]*Math.cos(pose.pitch)-p[2]*Math.sin(pose.pitch),z=p[1]*Math.sin(pose.pitch)+p[2]*Math.cos(pose.pitch);
  return [pose.x+p[0]*Math.cos(pose.roll)-y*Math.sin(pose.roll),pose.y+p[0]*Math.sin(pose.roll)+y*Math.cos(pose.roll),pose.z+z];
}
export function viewToWeapon(p:Point,pose:ViewPose):MutablePoint {
  const x=p[0]-pose.x,y=p[1]-pose.y,z=p[2]-pose.z,rx=x*Math.cos(pose.roll)+y*Math.sin(pose.roll),ry=-x*Math.sin(pose.roll)+y*Math.cos(pose.roll);
  return [rx,ry*Math.cos(pose.pitch)+z*Math.sin(pose.pitch),-ry*Math.sin(pose.pitch)+z*Math.cos(pose.pitch)];
}
export function armJoints(rig:ArmRig,pose:ViewPose,shift:Point) {
  const shoulder=rig.shoulder,cuff=weaponToView(add(rig.cuff,shift),pose),delta=sub(cuff,shoulder),distance=Math.hypot(...delta),axis=unit(delta);
  const [upper,fore]=rig.lengths;
  // The authored reload stays inside this reach. Clamping only protects the
  // square root against rounding; it never moves the authoritative hand.
  const along=(upper*upper-fore*fore+distance*distance)/(2*Math.max(distance,1e-9));
  const hint=sub(rig.hint,shoulder),bend=unit(sub(hint,mul(axis,dot(hint,axis))));
  const elbow=add(add(shoulder,mul(axis,along)),mul(bend,Math.sqrt(Math.max(0,upper*upper-along*along))));
  const wrist=weaponToView(add(rig.wrist,shift),pose);
  return {shoulder,elbow,cuff,wrist,distance,reachable:distance<=upper+fore&&distance>=Math.abs(upper-fore)};
}
export function sleevePath(shoulder:Point,elbow:Point,cuff:Point):MutablePoint[] {
  const entry=lerp(shoulder,elbow,.78),exit=lerp(elbow,cuff,.24);
  const bend=[0,.25,.5,.75,1].map(t=>lerp(lerp(entry,elbow,t),lerp(elbow,exit,t),t));
  return [[...shoulder],lerp(shoulder,elbow,.48),...bend,lerp(elbow,cuff,.66),[...cuff]];
}
export function sleeveVertices(rig:ArmRig,pose:ViewPose,shift:Point,partPosition:Point):MutablePoint[] {
  const {shoulder,elbow,cuff,wrist}=armJoints(rig,pose,shift);
  const path=sleevePath(shoulder,elbow,cuff);
  const vertices:MutablePoint[]=[];
  for(let j=0;j<path.length;j++){
    const p=path[j]!,a=path[Math.max(0,j-1)]!,b=j===path.length-1?wrist:path[j+1]!;
    // A joined ring needs the wrist's full basis, not just its centre. Build
    // the cuff in weapon space exactly as the original wrist tube does;
    // camera-space up would introduce a roll-dependent polygon mismatch.
    const cuff=j===path.length-1;
    const tangent=unit(cuff?sub(rig.wrist,rig.cuff):sub(b,a)),ref:Point=Math.abs(tangent[1])<.9?[0,1,0]:[1,0,0],u=unit(cross(tangent,ref)),v=cross(tangent,u);
    for(let k=0;k<8;k++){
      const angle=k*Math.PI/4,radius=rig.radii[j]!;
      const radial=add(mul(u,radius*Math.cos(angle)),mul(v,radius*Math.sin(angle)));
      const point=cuff?add(add(rig.cuff,shift),radial):viewToWeapon(add(p,radial),pose);
      vertices.push(sub(point,partPosition));
    }
  }
  return vertices;
}

const RING_COS = new Float64Array(8);
const RING_SIN = new Float64Array(8);
for (let k = 0; k < 8; k++) {
  RING_COS[k] = Math.cos(k * Math.PI / 4);
  RING_SIN[k] = Math.sin(k * Math.PI / 4);
}
const BEZIER_T = [0, 0.25, 0.5, 0.75, 1] as const;
const scratchPath = new Float64Array(9 * 3);

/** Zero-allocation scalar sleeve vertex solver writing 72 x 3 floats directly into outVertices. */
export function writeSleeveVerticesFlat(
  rig: ArmRig,
  pose: ViewPose,
  shiftX: number,
  shiftY: number,
  shiftZ: number,
  partX: number,
  partY: number,
  partZ: number,
  outVertices: Float32Array,
): void {
  const cosPitch = Math.cos(pose.pitch), sinPitch = Math.sin(pose.pitch);
  const cosRoll = Math.cos(pose.roll), sinRoll = Math.sin(pose.roll);

  const sx = rig.shoulder[0], sy = rig.shoulder[1], sz = rig.shoulder[2];

  const cwx = rig.cuff[0] + shiftX, cwy = rig.cuff[1] + shiftY, cwz = rig.cuff[2] + shiftZ;
  const cy1 = cwy * cosPitch - cwz * sinPitch, cz1 = cwy * sinPitch + cwz * cosPitch;
  const cx = pose.x + cwx * cosRoll - cy1 * sinRoll;
  const cy = pose.y + cwx * sinRoll + cy1 * cosRoll;
  const cz = pose.z + cz1;

  const wwx = rig.wrist[0] + shiftX, wwy = rig.wrist[1] + shiftY, wwz = rig.wrist[2] + shiftZ;
  const wy1 = wwy * cosPitch - wwz * sinPitch, wz1 = wwy * sinPitch + wwz * cosPitch;
  const wx = pose.x + wwx * cosRoll - wy1 * sinRoll;
  const wy = pose.y + wwx * sinRoll + wy1 * cosRoll;
  const wz = pose.z + wz1;

  const dx = cx - sx, dy = cy - sy, dz = cz - sz;
  const dist = Math.hypot(dx, dy, dz);
  const invDist = 1 / Math.max(1e-9, dist);
  const ax = dx * invDist, ay = dy * invDist, az = dz * invDist;

  const upper = rig.lengths[0], fore = rig.lengths[1];
  const along = (upper * upper - fore * fore + dist * dist) / (2 * Math.max(dist, 1e-9));

  const hx = rig.hint[0] - sx, hy = rig.hint[1] - sy, hz = rig.hint[2] - sz;
  const hDot = hx * ax + hy * ay + hz * az;
  let bx = hx - ax * hDot, by = hy - ay * hDot, bz = hz - az * hDot;
  const bInv = 1 / Math.max(1e-9, Math.hypot(bx, by, bz));
  bx *= bInv; by *= bInv; bz *= bInv;

  const bendLen = Math.sqrt(Math.max(0, upper * upper - along * along));
  const ex = sx + ax * along + bx * bendLen;
  const ey = sy + ay * along + by * bendLen;
  const ez = sz + az * along + bz * bendLen;

  // Build 9 path control points in scratchPath
  scratchPath[0] = sx; scratchPath[1] = sy; scratchPath[2] = sz;
  scratchPath[3] = sx + (ex - sx) * 0.48; scratchPath[4] = sy + (ey - sy) * 0.48; scratchPath[5] = sz + (ez - sz) * 0.48;

  const enx = sx + (ex - sx) * 0.78, eny = sy + (ey - sy) * 0.78, enz = sz + (ez - sz) * 0.78;
  const exx = ex + (cx - ex) * 0.24, exy = ey + (cy - ey) * 0.24, exz = ez + (cz - ez) * 0.24;
  for (let i = 0; i < 5; i++) {
    const t = BEZIER_T[i]!;
    const l1x = enx + (ex - enx) * t, l1y = eny + (ey - eny) * t, l1z = enz + (ez - enz) * t;
    const l2x = ex + (exx - ex) * t, l2y = ey + (exy - ey) * t, l2z = ez + (exz - ez) * t;
    const o = (2 + i) * 3;
    scratchPath[o] = l1x + (l2x - l1x) * t;
    scratchPath[o + 1] = l1y + (l2y - l1y) * t;
    scratchPath[o + 2] = l1z + (l2z - l1z) * t;
  }
  scratchPath[21] = ex + (cx - ex) * 0.66; scratchPath[22] = ey + (cy - ey) * 0.66; scratchPath[23] = ez + (cz - ez) * 0.66;
  scratchPath[24] = cx; scratchPath[25] = cy; scratchPath[26] = cz;

  let outIdx = 0;
  for (let j = 0; j < 9; j++) {
    const pj = j * 3;
    const px = scratchPath[pj]!, py = scratchPath[pj + 1]!, pz = scratchPath[pj + 2]!;
    const isCuff = j === 8;

    let tx: number, ty: number, tz: number;
    if (isCuff) {
      tx = rig.wrist[0] - rig.cuff[0];
      ty = rig.wrist[1] - rig.cuff[1];
      tz = rig.wrist[2] - rig.cuff[2];
    } else {
      const aj = Math.max(0, j - 1) * 3;
      const ax0 = scratchPath[aj]!, ay0 = scratchPath[aj + 1]!, az0 = scratchPath[aj + 2]!;
      const bx0 = j === 8 ? wx : scratchPath[(j + 1) * 3]!;
      const by0 = j === 8 ? wy : scratchPath[(j + 1) * 3 + 1]!;
      const bz0 = j === 8 ? wz : scratchPath[(j + 1) * 3 + 2]!;
      tx = bx0 - ax0; ty = by0 - ay0; tz = bz0 - az0;
    }
    const tInv = 1 / Math.max(1e-9, Math.hypot(tx, ty, tz));
    tx *= tInv; ty *= tInv; tz *= tInv;

    const rx = Math.abs(ty) < 0.9 ? 0 : 1;
    const ry = Math.abs(ty) < 0.9 ? 1 : 0;
    let ux = ty * 0 - tz * ry;
    let uy = tz * rx - tx * 0;
    let uz = tx * ry - ty * rx;
    const uInv = 1 / Math.max(1e-9, Math.hypot(ux, uy, uz));
    ux *= uInv; uy *= uInv; uz *= uInv;

    const vx = ty * uz - tz * uy;
    const vy = tz * ux - tx * uz;
    const vz = tx * uy - ty * ux;

    const radius = rig.radii[j]!;
    for (let k = 0; k < 8; k++) {
      const rc = radius * RING_COS[k]!, rs = radius * RING_SIN[k]!;
      const radX = ux * rc + vx * rs;
      const radY = uy * rc + vy * rs;
      const radZ = uz * rc + vz * rs;

      let ptx: number, pty: number, ptz: number;
      if (isCuff) {
        ptx = cwx + radX;
        pty = cwy + radY;
        ptz = cwz + radZ;
      } else {
        const vpx = px + radX - pose.x;
        const vpy = py + radY - pose.y;
        const vpz = pz + radZ - pose.z;
        const rrx = vpx * cosRoll + vpy * sinRoll;
        const rry = -vpx * sinRoll + vpy * cosRoll;
        ptx = rrx;
        pty = rry * cosPitch + vpz * sinPitch;
        ptz = -rry * sinPitch + vpz * cosPitch;
      }

      outVertices[outIdx++] = ptx - partX;
      outVertices[outIdx++] = pty - partY;
      outVertices[outIdx++] = ptz - partZ;
    }
  }
}

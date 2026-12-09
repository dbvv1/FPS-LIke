import { MAP } from '../content/map.js';
import { UTILITY } from '../content/utility.js';
import { direction, distance } from './math.js';
import type { UtilityInstance, UtilityKind, UtilityStats, Vec3 } from './types.js';

const TANGENT_EPS = 1e-9;

export function createUtilityStats(): UtilityStats {
  return { throws: { smoke: 0, recon: 0 }, losBlocked: 0, queuedShotsBlocked: 0, reconReveals: 0 };
}

/**
 * Exact 3D line-segment vs solid-sphere intersection test.
 * Covers cross-sphere piercing, start inside -> outside, outside -> end inside,
 * both endpoints inside, and grazing tangency while rejecting finite segments
 * that stop short outside the sphere.
 */
export function segmentIntersectsSmoke(a: Vec3, b: Vec3, center: Vec3, radius: number): boolean {
  if (radius <= 0 || ![a.x, a.y, a.z, b.x, b.y, b.z, center.x, center.y, center.z, radius].every(Number.isFinite)) return false;
  const r2 = radius * radius;
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  const cx = center.x - a.x, cy = center.y - a.y, cz = center.z - a.z;
  if (len2 <= 1e-12) return cx * cx + cy * cy + cz * cz <= r2 + TANGENT_EPS;
  const t = Math.max(0, Math.min(1, (cx * dx + cy * dy + cz * dz) / len2));
  const qx = center.x - (a.x + dx * t);
  const qy = center.y - (a.y + dy * t);
  const qz = center.z - (a.z + dz * t);
  return qx * qx + qy * qy + qz * qz <= r2 + TANGENT_EPS;
}

export function isUtilityActive(utility: Pick<UtilityInstance, 'activeAt' | 'expiresAt'>, time: number): boolean {
  return utility.activeAt <= time && time < utility.expiresAt;
}

export function smokeOccludesSegment(a: Vec3, b: Vec3, utilities: readonly UtilityInstance[] | undefined, time: number): boolean {
  if (!utilities?.length) return false;
  for (const u of utilities) {
    if (u.kind === 'smoke' && isUtilityActive(u, time) && segmentIntersectsSmoke(a, b, u.center, u.radius)) return true;
  }
  return false;
}

function clampPlayableFloor(rawX: number, rawZ: number): Vec3 {
  const maxX = MAP.bounds.x - 0.55, maxZ = MAP.bounds.z - 0.55;
  let x = Math.max(-maxX, Math.min(maxX, rawX));
  let z = Math.max(-maxZ, Math.min(maxZ, rawZ));
  for (const wall of MAP.walls) {
    const mx = wall.half.x + 0.24, mz = wall.half.z + 0.24;
    const dx = x - wall.center.x, dz = z - wall.center.z;
    if (Math.abs(dx) < mx && Math.abs(dz) < mz) {
      if (mx - Math.abs(dx) <= mz - Math.abs(dz)) x = wall.center.x + (dx >= 0 ? mx : -mx);
      else z = wall.center.z + (dz >= 0 ? mz : -mz);
    }
  }
  x = Math.max(-maxX, Math.min(maxX, x));
  z = Math.max(-maxZ, Math.min(maxZ, z));
  return { x, y: 0, z };
}

/**
 * Deterministic parabolic ballistic trace against authoritative wall colliders and floor.
 */
export function resolveUtilityLanding(
  origin: Vec3,
  yaw: number,
  pitch: number,
  kind: UtilityKind,
  wallDistance: (origin: Vec3, dir: Vec3, max?: number) => number,
): Vec3 {
  const spec = UTILITY[kind], dir = direction(yaw, pitch);
  const vx = dir.x * spec.launchSpeed, vy = dir.y * spec.launchSpeed, vz = dir.z * spec.launchSpeed;
  const g = spec.gravity;
  const y0 = Math.max(0, origin.y);
  const tFloor = (vy + Math.sqrt(Math.max(0, vy * vy + 2 * g * y0))) / g;
  const tMax = Math.min(1.35, Math.max(0.02, tFloor));
  const steps = 40;
  const posAt = (t: number): Vec3 => ({
    x: origin.x + vx * t,
    y: origin.y + vy * t - 0.5 * g * t * t,
    z: origin.z + vz * t,
  });
  for (let i = 1; i <= steps; i++) {
    const t0 = ((i - 1) / steps) * tMax, t1 = (i / steps) * tMax;
    const p0 = posAt(t0), p1 = posAt(t1);
    const segLen = distance(p0, p1);
    if (segLen > 1e-6) {
      const segDir = { x: (p1.x - p0.x) / segLen, y: (p1.y - p0.y) / segLen, z: (p1.z - p0.z) / segLen };
      const hit = wallDistance(p0, segDir, segLen);
      if (hit < segLen - 0.001) {
        const hitY = p0.y + segDir.y * hit;
        if (hitY <= 0.02) return clampPlayableFloor(p0.x + segDir.x * hit, p0.z + segDir.z * hit);
        const back = Math.max(0, hit - 0.26);
        return clampPlayableFloor(p0.x + segDir.x * back, p0.z + segDir.z * back);
      }
    }
    if (p1.y <= 0) {
      const f = p0.y > p1.y ? p0.y / (p0.y - p1.y) : 1;
      return clampPlayableFloor(p0.x + (p1.x - p0.x) * f, p0.z + (p1.z - p0.z) * f);
    }
  }
  const end = posAt(tMax);
  return clampPlayableFloor(end.x, end.z);
}

/**
 * Exact inverse ballistic solver for aiming a tactical utility throw at a floor target.
 */
export function aimUtilityThrow(origin: Vec3, target: Vec3, kind: UtilityKind = 'smoke'): { yaw: number; pitch: number } | null {
  const spec = UTILITY[kind];
  const dx = target.x - origin.x, dz = target.z - origin.z;
  const d = Math.hypot(dx, dz);
  const yaw = Math.atan2(dx, dz);
  if (d < 0.25) return { yaw, pitch: -1.25 };
  const y0 = origin.y - target.y;
  const v2 = spec.launchSpeed * spec.launchSpeed;
  const k = (spec.gravity * d * d) / (2 * v2);
  const disc = d * d - 4 * k * (k - y0);
  if (disc < 0) return d <= 22 ? { yaw, pitch: 0.72 } : null;
  const tanPitch = (d - Math.sqrt(disc)) / (2 * k);
  const pitch = Math.max(-1.35, Math.min(1.35, Math.atan(tanPitch)));
  return { yaw, pitch };
}

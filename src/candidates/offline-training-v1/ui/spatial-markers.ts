import type { Observation } from '../sim/game.js';
import { eye } from '../sim/physics.js';
import type { Actor, GameState, Vec3 } from '../sim/types.js';

export type SpatialReconBracket = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  distanceMeters: number;
};

export type SpatialBeaconTag = {
  x: number;
  y: number;
  distanceMeters: number;
  urgent: boolean;
  clamped: boolean;
};

export type SpatialHudSnapshot = {
  reconBrackets: SpatialReconBracket[];
  plantedBeacon: SpatialBeaconTag | null;
};

const TAN_HALF_FOV_80 = Math.tan((40 * Math.PI) / 180);

/**
 * Projects a simulation world point `(target.x, target.y, target.z)` onto a `viewportW x viewportH`
 * screen matching `View` (`PerspectiveCamera(80, W/H)`, `toThree = (x, y, -z)`, `Euler(pitch, -yaw, 0, 'YXZ')`).
 */
export function projectWorldToHud(
  viewerEye: Vec3,
  yaw: number,
  pitch: number,
  target: Vec3,
  viewportW: number,
  viewportH: number,
  fovDeg = 80,
): { x: number; y: number; depth: number; behind: boolean; pixelsPerMeter: number } {
  const dx = target.x - viewerEye.x;
  const dy = target.y - viewerEye.y;
  const dz = target.z - viewerEye.z;

  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const rightCam = dx * cosY - dz * sinY;
  const forwardHoriz = dx * sinY + dz * cosY;

  const cosP = Math.cos(pitch);
  const sinP = Math.sin(pitch);
  const upCam = dy * cosP - forwardHoriz * sinP;
  const depth = forwardHoriz * cosP + dy * sinP;

  const tanHalf = fovDeg === 80 ? TAN_HALF_FOV_80 : Math.tan(((fovDeg * 0.5) * Math.PI) / 180);
  const safeDepth = Math.max(0.35, Math.abs(depth));
  const aspect = Math.max(0.5, viewportW / Math.max(1, viewportH));
  const ndcX = rightCam / (safeDepth * tanHalf * aspect);
  const ndcY = upCam / (safeDepth * tanHalf);

  const pixelsPerMeter = viewportH / (2 * safeDepth * tanHalf);
  return {
    x: (0.5 + 0.5 * ndcX) * viewportW,
    y: (0.5 - 0.5 * ndcY) * viewportH,
    depth,
    behind: depth <= 0.25,
    pixelsPerMeter,
  };
}

/**
 * Builds perspective-accurate 3D AR spatial HUD brackets strictly from anti-cheat
 * Fog-of-War observations (`observed.revealedEnemies` or friendly active Recon `revealedIds`)
 * plus the public planted Relay Beacon state. Never reveals unspotted enemies.
 */
export function buildSpatialHudMarkers(
  state: GameState,
  player: Actor,
  yaw: number,
  pitch: number,
  viewportW: number,
  viewportH: number,
  observed?: Observation | null,
): SpatialHudSnapshot {
  if (state.phase !== 'live' || player.hp <= 0 || viewportW <= 0 || viewportH <= 0) {
    return { reconBrackets: [], plantedBeacon: null };
  }

  const viewerEye = eye(player);
  const reconIds = new Set<string>();
  if (observed?.revealedEnemies) {
    for (let i = 0; i < observed.revealedEnemies.length; i++) {
      reconIds.add(observed.revealedEnemies[i]!.id);
    }
  } else {
    const utils = state.utilities ?? [];
    for (let i = 0; i < utils.length; i++) {
      const u = utils[i]!;
      if (u.kind !== 'recon' || u.team !== player.team || u.activeAt > state.time || state.time >= u.expiresAt) continue;
      for (let r = 0; r < u.revealedIds.length; r++) reconIds.add(u.revealedIds[r]!);
    }
  }

  const reconBrackets: SpatialReconBracket[] = [];
  if (reconIds.size > 0) {
    for (let i = 0; i < state.actors.length; i++) {
      const enemy = state.actors[i]!;
      if (enemy.hp <= 0 || enemy.team === player.team || !reconIds.has(enemy.id)) continue;
      const bodyHeight = enemy.input.crouch ? 1.18 : 1.66;
      const centerPos = {
        x: enemy.position.x,
        y: enemy.position.y + bodyHeight * 0.52,
        z: enemy.position.z,
      };
      const proj = projectWorldToHud(viewerEye, yaw, pitch, centerPos, viewportW, viewportH);
      if (proj.behind) continue;
      if (proj.x < -80 || proj.x > viewportW + 80 || proj.y < -80 || proj.y > viewportH + 80) continue;

      const dist = Math.hypot(
        enemy.position.x - viewerEye.x,
        centerPos.y - viewerEye.y,
        enemy.position.z - viewerEye.z,
      );
      const rawH = bodyHeight * proj.pixelsPerMeter;
      const height = Math.max(22, Math.min(180, rawH));
      const width = Math.max(14, Math.min(96, height * 0.48));
      reconBrackets.push({
        id: enemy.id,
        x: Math.round(proj.x),
        y: Math.round(proj.y),
        width: Math.round(width),
        height: Math.round(height),
        distanceMeters: Math.max(1, Math.round(dist)),
      });
    }
  }

  let plantedBeacon: SpatialBeaconTag | null = null;
  if (state.bomb.planted && state.bomb.explodeAt !== null) {
    const anchor = {
      x: state.bomb.position.x,
      y: state.bomb.position.y + 1.32,
      z: state.bomb.position.z,
    };
    const proj = projectWorldToHud(viewerEye, yaw, pitch, anchor, viewportW, viewportH);
    const dist = Math.hypot(
      state.bomb.position.x - viewerEye.x,
      anchor.y - viewerEye.y,
      state.bomb.position.z - viewerEye.z,
    );
    const remSec = (state.bomb.explodeAt - state.time) / 60000;
    const padX = 110;
    const padTop = 152;
    const padBottom = 138;
    let sx = proj.x;
    let sy = proj.y;
    let clamped = false;
    if (proj.behind) {
      sx = proj.x >= viewportW * 0.5 ? viewportW - padX : padX;
      sy = viewportH - padBottom;
      clamped = true;
    } else {
      if (sx < padX) { sx = padX; clamped = true; }
      else if (sx > viewportW - padX) { sx = viewportW - padX; clamped = true; }
      if (sy < padTop) { sy = padTop; clamped = true; }
      else if (sy > viewportH - padBottom) { sy = viewportH - padBottom; clamped = true; }
    }
    plantedBeacon = {
      x: Math.round(sx),
      y: Math.round(sy),
      distanceMeters: Math.max(1, Math.round(dist)),
      urgent: remSec <= 10,
      clamped,
    };
  }

  return { reconBrackets, plantedBeacon };
}

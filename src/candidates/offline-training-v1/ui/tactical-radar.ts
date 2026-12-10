import { MAP } from '../content/map.js';
import type { Observation } from '../sim/game.js';
import { SECOND, type Actor, type GameState, type Vec3 } from '../sim/types.js';

export const RADAR_SIZE = 168;
export const RADAR_RADIUS = 74;
export const RADAR_SCALE = 4.25; // pixels per world meter (~17.4m radius around viewer)

export type RadarPoint = {
  x: number;
  y: number;
  clamped: boolean;
  angle: number;
};

export type RadarContact = {
  id: string;
  x: number;
  y: number;
  clamped: boolean;
  heading: number;
  kind: 'ally' | 'enemy-los' | 'enemy-recon' | 'sound-ping';
  carrier: boolean;
};

export type RadarUtilityCircle = {
  x: number;
  y: number;
  radiusPx: number;
  kind: 'smoke' | 'recon';
  ally: boolean;
  opacity: number;
};

export type RadarWallPoly = {
  lowCover: boolean;
  points: readonly [number, number][];
};

export type RadarSnapshot = {
  zoneLabel: string;
  north: { x: number; y: number };
  site: RadarPoint & { radiusPx: number; planted: boolean; urgent: boolean };
  droppedBomb: RadarPoint | null;
  walls: RadarWallPoly[];
  utilities: RadarUtilityCircle[];
  contacts: RadarContact[];
};

/**
 * Projects a world `(tx, tz)` coordinate into player-forward rotating radar space.
 * Matches simulation & Three.js conventions:
 * - `forward = (sin(yaw), cos(yaw))` -> screen UP (`-Y`)
 * - `right   = (cos(yaw), -sin(yaw))` -> screen RIGHT (`+X`)
 */
export function projectToRadar(
  originX: number,
  originZ: number,
  yaw: number,
  targetX: number,
  targetZ: number,
  center = RADAR_SIZE * 0.5,
  scale = RADAR_SCALE,
  maxRadius = RADAR_RADIUS - 5,
): RadarPoint {
  const dx = targetX - originX;
  const dz = targetZ - originZ;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const localRight = dx * cosY - dz * sinY;
  const localForward = dx * sinY + dz * cosY;
  const angle = Math.atan2(localRight, localForward);
  let rx = localRight * scale;
  let ry = -localForward * scale;
  const dist = Math.hypot(rx, ry);
  let clamped = false;
  if (dist > maxRadius && dist > 1e-6) {
    const k = maxRadius / dist;
    rx *= k;
    ry *= k;
    clamped = true;
  }
  return { x: center + rx, y: center + ry, clamped, angle };
}

export function classifyCourtyardZone(pos: Vec3): string {
  if (Math.hypot(pos.x - MAP.site.x, pos.z - MAP.site.z) <= MAP.siteRadius + 1.2) return '目标信标区';
  if (pos.z <= -11.5) return '南侧部署区';
  if (pos.z >= 12.2) return '北侧回防区';
  if (pos.x <= -4.4) return '西侧掩体廊';
  if (pos.x >= 4.4) return '东侧长廊';
  if (pos.z >= 5.5) return '中路前庭';
  return '中路折角';
}

/**
 * Builds an anti-cheat Fog-of-War tactical radar snapshot.
 * Never exposes hidden enemies or unplanted enemy carrier coordinates:
 * enemy contacts appear ONLY via `observed.enemies` (LOS + smoke-unblocked),
 * `observed.revealedEnemies` (or active friendly recon `revealedIds`),
 * or recent `<0.9s` `observed.sounds` (`shot` / `plant`) at their static emission point.
 */
export function buildRadarSnapshot(
  state: GameState,
  player: Actor,
  viewYaw: number,
  observed?: Observation | null,
): RadarSnapshot {
  const center = RADAR_SIZE * 0.5;
  const ox = player.position.x;
  const oz = player.position.z;
  const cosY = Math.cos(viewYaw);
  const sinY = Math.sin(viewYaw);

  const northR = RADAR_RADIUS - 1;
  const north = {
    x: center - sinY * northR,
    y: center - cosY * northR,
  };

  const siteProj = projectToRadar(ox, oz, viewYaw, MAP.site.x, MAP.site.z, center);
  const remainingBombSec = state.bomb.planted && state.bomb.explodeAt !== null
    ? (state.bomb.explodeAt - state.time) / SECOND
    : Infinity;
  const site = {
    ...siteProj,
    radiusPx: MAP.siteRadius * RADAR_SCALE,
    planted: state.bomb.planted,
    urgent: state.bomb.planted && remainingBombSec <= 10,
  };

  const canSeeUnplantedBomb = player.side === 'attack';
  let droppedBomb: RadarPoint | null = null;
  if (state.bomb.planted) {
    droppedBomb = projectToRadar(ox, oz, viewYaw, state.bomb.position.x, state.bomb.position.z, center);
  } else if (canSeeUnplantedBomb && !state.bomb.carrier) {
    droppedBomb = projectToRadar(ox, oz, viewYaw, state.bomb.position.x, state.bomb.position.z, center);
  }

  const walls: RadarWallPoly[] = [];
  for (let i = 0; i < MAP.walls.length; i++) {
    const w = MAP.walls[i]!;
    const x0 = w.center.x - w.half.x, x1 = w.center.x + w.half.x;
    const z0 = w.center.z - w.half.z, z1 = w.center.z + w.half.z;
    const corners: [number, number][] = [
      [x0, z0], [x1, z0], [x1, z1], [x0, z1],
    ];
    const pts: [number, number][] = [];
    for (let c = 0; c < 4; c++) {
      const dx = corners[c]![0] - ox;
      const dz = corners[c]![1] - oz;
      const lr = dx * cosY - dz * sinY;
      const lf = dx * sinY + dz * cosY;
      pts.push([center + lr * RADAR_SCALE, center - lf * RADAR_SCALE]);
    }
    walls.push({ lowCover: w.half.y <= 1.25, points: pts });
  }

  const utilities: RadarUtilityCircle[] = [];
  const rawUtils = state.utilities ?? [];
  for (let i = 0; i < rawUtils.length; i++) {
    const u = rawUtils[i]!;
    if (state.time >= u.expiresAt) continue;
    const active = u.activeAt <= state.time;
    const ally = u.team === player.team;
    // Anti-cheat: unactivated in-flight enemy utility is not shown before activation.
    if (!ally && !active) continue;
    if (!active) continue;
    const p = projectToRadar(ox, oz, viewYaw, u.position.x, u.position.z, center, RADAR_SCALE, RADAR_RADIUS + 20);
    if (u.kind === 'smoke') {
      const age = state.time - u.activeAt;
      const rem = u.expiresAt - state.time;
      const bloom = 0.35 + 0.65 * (1 - Math.pow(1 - Math.min(1, age / (0.28 * SECOND)), 3));
      const fade = Math.min(1, rem / (0.55 * SECOND));
      utilities.push({
        x: p.x,
        y: p.y,
        radiusPx: u.radius * bloom * RADAR_SCALE,
        kind: 'smoke',
        ally,
        opacity: 0.75 * fade,
      });
    } else {
      const cycle = ((state.time - u.activeAt) % SECOND) / SECOND;
      const pulseR = 0.35 + cycle * (u.radius - 0.35);
      utilities.push({
        x: p.x,
        y: p.y,
        radiusPx: pulseR * RADAR_SCALE,
        kind: 'recon',
        ally,
        opacity: Math.max(0.18, (1 - cycle) * 0.72),
      });
    }
  }

  const contacts: RadarContact[] = [];
  for (let i = 0; i < state.actors.length; i++) {
    const a = state.actors[i]!;
    if (a.id === player.id || a.hp <= 0 || a.team !== player.team) continue;
    const p = projectToRadar(ox, oz, viewYaw, a.position.x, a.position.z, center);
    contacts.push({
      id: a.id,
      x: p.x,
      y: p.y,
      clamped: p.clamped,
      heading: a.yaw - viewYaw,
      kind: 'ally',
      carrier: canSeeUnplantedBomb && !state.bomb.planted && state.bomb.carrier === a.id,
    });
  }

  const spottedIds = new Set<string>();
  const losEnemies = observed?.enemies ?? [];
  for (let i = 0; i < losEnemies.length; i++) {
    const e = losEnemies[i]!;
    spottedIds.add(e.id);
    const full = state.actors.find(a => a.id === e.id);
    const p = projectToRadar(ox, oz, viewYaw, e.position.x, e.position.z, center);
    contacts.push({
      id: e.id,
      x: p.x,
      y: p.y,
      clamped: p.clamped,
      heading: (full?.yaw ?? 0) - viewYaw,
      kind: 'enemy-los',
      carrier: false,
    });
  }

  if (observed?.revealedEnemies) {
    for (let i = 0; i < observed.revealedEnemies.length; i++) {
      const r = observed.revealedEnemies[i]!;
      if (spottedIds.has(r.id)) continue;
      spottedIds.add(r.id);
      const p = projectToRadar(ox, oz, viewYaw, r.position.x, r.position.z, center);
      contacts.push({
        id: r.id,
        x: p.x,
        y: p.y,
        clamped: p.clamped,
        heading: 0,
        kind: 'enemy-recon',
        carrier: false,
      });
    }
  } else if (!observed) {
    // Fallback when called without `observed`: only friendly active recon beacons' revealedIds.
    for (let i = 0; i < rawUtils.length; i++) {
      const u = rawUtils[i]!;
      if (u.kind !== 'recon' || u.team !== player.team || u.activeAt > state.time || state.time >= u.expiresAt) continue;
      for (let r = 0; r < u.revealedIds.length; r++) {
        const id = u.revealedIds[r]!;
        if (spottedIds.has(id)) continue;
        const enemy = state.actors.find(a => a.id === id && a.hp > 0 && a.team !== player.team);
        if (!enemy) continue;
        spottedIds.add(id);
        const p = projectToRadar(ox, oz, viewYaw, enemy.position.x, enemy.position.z, center);
        contacts.push({
          id,
          x: p.x,
          y: p.y,
          clamped: p.clamped,
          heading: 0,
          kind: 'enemy-recon',
          carrier: false,
        });
      }
    }
  }

  const sounds = observed?.sounds ?? [];
  const pingedActors = new Set<string>();
  for (let i = sounds.length - 1; i >= 0; i--) {
    const s = sounds[i]!;
    if (s.kind !== 'shot' && s.kind !== 'plant') continue;
    if (state.time - s.time > 0.9 * SECOND) continue;
    if (spottedIds.has(s.actorId) || pingedActors.has(s.actorId)) continue;
    pingedActors.add(s.actorId);
    const p = projectToRadar(ox, oz, viewYaw, s.position.x, s.position.z, center);
    contacts.push({
      id: `ping:${s.id}`,
      x: p.x,
      y: p.y,
      clamped: p.clamped,
      heading: 0,
      kind: 'sound-ping',
      carrier: false,
    });
  }

  return {
    zoneLabel: classifyCourtyardZone(player.position),
    north,
    site,
    droppedBomb,
    walls,
    utilities,
    contacts,
  };
}

export class TacticalRadar {
  private ctx: CanvasRenderingContext2D | null = null;
  private lastZone = '';

  constructor(
    private canvas: HTMLCanvasElement | null,
    private zoneNode: HTMLElement | null,
  ) {
    if (this.canvas && typeof this.canvas.getContext === 'function') {
      this.canvas.width = RADAR_SIZE;
      this.canvas.height = RADAR_SIZE;
      this.ctx = this.canvas.getContext('2d');
    }
  }

  render(state: GameState, player: Actor, viewYaw: number, observed?: Observation | null): RadarSnapshot {
    const snap = buildRadarSnapshot(state, player, viewYaw, observed);
    if (this.zoneNode && snap.zoneLabel !== this.lastZone) {
      this.lastZone = snap.zoneLabel;
      this.zoneNode.textContent = snap.zoneLabel;
    }
    const ctx = this.ctx;
    if (!ctx) return snap;

    const c = RADAR_SIZE * 0.5;
    ctx.clearRect(0, 0, RADAR_SIZE, RADAR_SIZE);

    // Outer tactical bezel & clipped radar interior
    ctx.save();
    ctx.beginPath();
    ctx.arc(c, c, RADAR_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(7, 22, 30, 0.88)';
    ctx.fill();
    ctx.clip();

    // Range rings (6m & 12m) + crosshairs
    ctx.strokeStyle = 'rgba(138, 184, 182, 0.13)';
    ctx.lineWidth = 1;
    for (const meters of [6, 12]) {
      ctx.beginPath();
      ctx.arc(c, c, meters * RADAR_SCALE, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(c - RADAR_RADIUS, c);
    ctx.lineTo(c + RADAR_RADIUS, c);
    ctx.moveTo(c, c - RADAR_RADIUS);
    ctx.lineTo(c, c + RADAR_RADIUS);
    ctx.stroke();

    // Player 80-deg horizontal FOV cone facing UP (-Y)
    const halfFov = (40 * Math.PI) / 180;
    const coneLen = RADAR_RADIUS;
    const grad = ctx.createRadialGradient(c, c, 4, c, c, coneLen);
    grad.addColorStop(0, 'rgba(111, 211, 198, 0.22)');
    grad.addColorStop(1, 'rgba(111, 211, 198, 0.02)');
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.arc(c, c, coneLen, -Math.PI * 0.5 - halfFov, -Math.PI * 0.5 + halfFov);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Courtyard walls & low cover
    for (let i = 0; i < snap.walls.length; i++) {
      const w = snap.walls[i]!;
      const pts = w.points;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0], pts[0]![1]);
      for (let j = 1; j < pts.length; j++) ctx.lineTo(pts[j]![0], pts[j]![1]);
      ctx.closePath();
      ctx.fillStyle = w.lowCover ? 'rgba(56, 94, 106, 0.72)' : 'rgba(33, 62, 74, 0.92)';
      ctx.fill();
      ctx.strokeStyle = w.lowCover ? 'rgba(134, 189, 191, 0.48)' : 'rgba(125, 173, 177, 0.34)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Relay Beacon Site Zone
    ctx.save();
    ctx.beginPath();
    ctx.arc(snap.site.x, snap.site.y, snap.site.radiusPx, 0, Math.PI * 2);
    ctx.fillStyle = snap.site.planted
      ? snap.site.urgent ? 'rgba(255, 118, 74, 0.28)' : 'rgba(246, 186, 99, 0.22)'
      : 'rgba(246, 186, 99, 0.10)';
    ctx.fill();
    ctx.setLineDash([3, 2]);
    ctx.strokeStyle = snap.site.planted ? '#ffb35c' : 'rgba(246, 188, 102, 0.68)';
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();

    // Active Smokes & Recon Pulses
    for (let i = 0; i < snap.utilities.length; i++) {
      const u = snap.utilities[i]!;
      ctx.save();
      ctx.beginPath();
      ctx.arc(u.x, u.y, Math.max(2, u.radiusPx), 0, Math.PI * 2);
      if (u.kind === 'smoke') {
        ctx.fillStyle = u.ally
          ? `rgba(148, 206, 208, ${(0.34 * u.opacity).toFixed(3)})`
          : `rgba(212, 185, 158, ${(0.34 * u.opacity).toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = u.ally
          ? `rgba(111, 211, 198, ${(0.82 * u.opacity).toFixed(3)})`
          : `rgba(237, 188, 120, ${(0.82 * u.opacity).toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      } else {
        ctx.strokeStyle = u.ally
          ? `rgba(92, 224, 210, ${u.opacity.toFixed(3)})`
          : `rgba(244, 140, 86, ${u.opacity.toFixed(3)})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Planted or Dropped Beacon Diamond
    if (snap.droppedBomb) {
      const b = snap.droppedBomb;
      const pulse = state.bomb.planted
        ? 4.2 + Math.sin((state.time / SECOND) * (snap.site.urgent ? 14 : 7)) * 1.3
        : 3.6;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(Math.PI * 0.25);
      ctx.fillStyle = state.bomb.planted ? '#ff9f43' : '#ffd27d';
      ctx.fillRect(-pulse * 0.5, -pulse * 0.5, pulse, pulse);
      ctx.restore();
    }

    // Teammates & Fog-of-War Enemy Contacts
    for (let i = 0; i < snap.contacts.length; i++) {
      const ct = snap.contacts[i]!;
      ctx.save();
      ctx.translate(ct.x, ct.y);
      if (ct.kind === 'ally') {
        ctx.rotate(ct.heading);
        ctx.beginPath();
        ctx.moveTo(0, -4.5);
        ctx.lineTo(3.4, 3.4);
        ctx.lineTo(0, 1.8);
        ctx.lineTo(-3.4, 3.4);
        ctx.closePath();
        ctx.fillStyle = '#6fd3c6';
        ctx.fill();
        if (ct.carrier) {
          ctx.beginPath();
          ctx.arc(0, 0, 5.8, 0, Math.PI * 2);
          ctx.strokeStyle = '#f6bc66';
          ctx.lineWidth = 1.3;
          ctx.stroke();
        }
      } else if (ct.kind === 'enemy-los') {
        ctx.rotate(Math.PI * 0.25);
        ctx.fillStyle = '#ff6352';
        ctx.fillRect(-3.2, -3.2, 6.4, 6.4);
        ctx.strokeStyle = '#ffe3dc';
        ctx.lineWidth = 0.9;
        ctx.strokeRect(-3.2, -3.2, 6.4, 6.4);
      } else if (ct.kind === 'enemy-recon') {
        ctx.rotate(Math.PI * 0.25);
        ctx.fillStyle = '#ff9e44';
        ctx.fillRect(-3.0, -3.0, 6.0, 6.0);
        ctx.strokeStyle = 'rgba(255, 198, 128, 0.85)';
        ctx.lineWidth = 1;
        ctx.strokeRect(-4.8, -4.8, 9.6, 9.6);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, 4.8, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255, 168, 96, 0.82)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Local Player Center Apex Chevron
    if (player.hp > 0) {
      ctx.save();
      ctx.translate(c, c);
      ctx.beginPath();
      ctx.moveTo(0, -5.2);
      ctx.lineTo(3.8, 3.8);
      ctx.lineTo(0, 1.8);
      ctx.lineTo(-3.8, 3.8);
      ctx.closePath();
      ctx.fillStyle = '#fff8ea';
      ctx.fill();
      ctx.restore();
    }

    ctx.restore(); // release clip

    // Outer metallic tactical bezel ring
    ctx.beginPath();
    ctx.arc(c, c, RADAR_RADIUS, 0, Math.PI * 2);
    ctx.strokeStyle = snap.site.planted ? 'rgba(246, 172, 92, 0.62)' : 'rgba(157, 195, 189, 0.36)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // North ('N') Compass Pip
    ctx.save();
    ctx.fillStyle = '#091a22';
    ctx.beginPath();
    ctx.arc(snap.north.x, snap.north.y, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#edbc78';
    ctx.font = '700 8px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', snap.north.x, snap.north.y + 0.5);
    ctx.restore();

    return snap;
  }
}

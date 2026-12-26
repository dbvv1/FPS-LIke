import { MAP } from '../content/map.js';
import type { Observation } from '../sim/game.js';
import { SECOND, type Actor, type GameState, type Vec3 } from '../sim/types.js';

export const RADAR_SIZE = 168;
export const RADAR_RADIUS = 74;
export const RADAR_SCALE = 4.25; // pixels per world meter (~17.4m radius around viewer)
export const RADAR_SAFE_ICON_RADIUS = RADAR_RADIUS - 17; // 17px moat prevents bezel clipping & N-badge crowding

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
  maxRadius = RADAR_SAFE_ICON_RADIUS,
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

/**
 * Deterministic screen-space icon de-clustering pass for rendering.
 * Separates overlapping contacts/beacon icons by at least `minSep` pixels while keeping
 * every icon strictly inside `maxRadius` so zero bezel truncation occurs.
 */
export function declusterRadarIcons(
  points: ReadonlyArray<{ x: number; y: number }>,
  center = RADAR_SIZE * 0.5,
  maxRadius = RADAR_SAFE_ICON_RADIUS,
  minSep = 14.0,
  fixedAvoid: ReadonlyArray<{ x: number; y: number; radius: number }> = [],
): Array<{ x: number; y: number }> {
  const out = points.map(p => ({ x: p.x, y: p.y }));
  if (out.length === 0) return out;

  for (let iter = 0; iter < 12; iter++) {
    for (let i = 0; i < out.length; i++) {
      const a = out[i]!;
      for (let f = 0; f < fixedAvoid.length; f++) {
        const av = fixedAvoid[f]!;
        let dx = a.x - av.x;
        let dy = a.y - av.y;
        const d = Math.hypot(dx, dy);
        if (d < av.radius) {
          if (d < 1e-4) { dx = 1; dy = 0; }
          else { dx /= d; dy /= d; }
          const push = (av.radius - d) * 0.75;
          a.x += dx * push;
          a.y += dy * push;
        }
      }
      for (let j = i + 1; j < out.length; j++) {
        const b = out[j]!;
        let dx = b.x - a.x;
        let dy = b.y - a.y;
        let d = Math.hypot(dx, dy);
        if (d >= minSep) continue;
        if (d < 1e-4) {
          // Deterministic tangential split perpendicular to radial vector from center
          const rx = a.x - center;
          const ry = a.y - center;
          const rl = Math.hypot(rx, ry) || 1;
          dx = -ry / rl;
          dy = rx / rl;
          d = 1;
        } else {
          dx /= d;
          dy /= d;
        }
        const push = (minSep - (d === 1 && Math.hypot(b.x - a.x, b.y - a.y) < 1e-4 ? 0 : d)) * 0.54;
        a.x -= dx * push;
        a.y -= dy * push;
        b.x += dx * push;
        b.y += dy * push;
      }
    }
    for (let i = 0; i < out.length; i++) {
      const p = out[i]!;
      for (let f = 0; f < fixedAvoid.length; f++) {
        const av = fixedAvoid[f]!;
        let dx = p.x - av.x;
        let dy = p.y - av.y;
        const d = Math.hypot(dx, dy);
        if (d < av.radius) {
          if (d < 1e-4) {
            dx = center - av.x;
            dy = center - av.y;
            const dl = Math.hypot(dx, dy) || 1;
            dx /= dl;
            dy /= dl;
          } else {
            dx /= d;
            dy /= d;
          }
          const push = (av.radius - d) * 1.02;
          p.x += dx * push;
          p.y += dy * push;
        }
      }
      const rx = p.x - center;
      const ry = p.y - center;
      const r = Math.hypot(rx, ry);
      if (r > maxRadius && r > 1e-6) {
        const k = maxRadius / r;
        p.x = center + rx * k;
        p.y = center + ry * k;
      }
    }
  }
  return out;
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

  const northR = RADAR_RADIUS - 10;
  const north = {
    x: center - sinY * northR,
    y: center - cosY * northR,
  };

  // Project site terrain zone un-clamped so the site ring stays glued to actual courtyard geometry
  // instead of piling onto clamped teammate chevrons at the top bezel.
  const siteTerrain = projectToRadar(ox, oz, viewYaw, MAP.site.x, MAP.site.z, center, RADAR_SCALE, 260);
  const siteOffRadar = Math.hypot(siteTerrain.x - center, siteTerrain.y - center) > RADAR_RADIUS - 10;
  // Settlement keeps the plant location and deadline in the historical snapshot.
  const liveBeacon = state.phase === 'live' && state.bomb.planted;
  const remainingBombSec = liveBeacon && state.bomb.explodeAt !== null
    ? (state.bomb.explodeAt - state.time) / SECOND
    : Infinity;
  const site = {
    x: siteTerrain.x,
    y: siteTerrain.y,
    clamped: siteOffRadar,
    angle: siteTerrain.angle,
    radiusPx: MAP.siteRadius * RADAR_SCALE,
    planted: liveBeacon,
    urgent: liveBeacon && remainingBombSec <= 10,
  };

  const canSeeUnplantedBomb = player.side === 'attack';
  let droppedBomb: RadarPoint | null = null;
  if (liveBeacon) {
    droppedBomb = projectToRadar(ox, oz, viewYaw, state.bomb.position.x, state.bomb.position.z, center);
  } else if (state.phase === 'live' && canSeeUnplantedBomb && !state.bomb.carrier) {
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
    if (!ally && !active) continue;
    if (!active) continue;
    const p = projectToRadar(ox, oz, viewYaw, u.position.x, u.position.z, center, RADAR_SCALE, RADAR_RADIUS + 24);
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
        opacity: 0.72 * fade,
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
        opacity: Math.max(0.15, (1 - cycle) * 0.58),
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
    ctx.fillStyle = 'rgba(6, 18, 25, 0.92)';
    ctx.fill();
    ctx.clip();

    // Range rings (6m & 12m) + crosshairs
    ctx.strokeStyle = 'rgba(138, 184, 182, 0.12)';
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
    grad.addColorStop(0, 'rgba(226, 246, 250, 0.30)');
    grad.addColorStop(0.55, 'rgba(206, 238, 244, 0.14)');
    grad.addColorStop(1, 'rgba(206, 238, 244, 0.04)');
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.arc(c, c, coneLen, -Math.PI * 0.5 - halfFov, -Math.PI * 0.5 + halfFov);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Courtyard walls & low cover in neutral architectural slate so utility rings & FOV never blend into cover
    for (let i = 0; i < snap.walls.length; i++) {
      const w = snap.walls[i]!;
      const pts = w.points;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0], pts[0]![1]);
      for (let j = 1; j < pts.length; j++) ctx.lineTo(pts[j]![0], pts[j]![1]);
      ctx.closePath();
      ctx.fillStyle = w.lowCover ? 'rgba(54, 68, 78, 0.78)' : 'rgba(24, 34, 42, 0.92)';
      ctx.fill();
      ctx.strokeStyle = w.lowCover ? 'rgba(136, 154, 166, 0.34)' : 'rgba(98, 116, 128, 0.28)';
      ctx.lineWidth = 0.95;
      ctx.stroke();
    }

    // Crisp pale-ivory FOV boundary rays drawn over slate walls so both viewing edges stay unmistakable
    ctx.strokeStyle = 'rgba(236, 250, 254, 0.64)';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(c, c);
    ctx.lineTo(c + Math.cos(-Math.PI * 0.5 - halfFov) * coneLen, c + Math.sin(-Math.PI * 0.5 - halfFov) * coneLen);
    ctx.moveTo(c, c);
    ctx.lineTo(c + Math.cos(-Math.PI * 0.5 + halfFov) * coneLen, c + Math.sin(-Math.PI * 0.5 + halfFov) * coneLen);
    ctx.stroke();

    // Relay Beacon Site Zone (terrain-anchored)
    ctx.save();
    ctx.beginPath();
    ctx.arc(snap.site.x, snap.site.y, snap.site.radiusPx, 0, Math.PI * 2);
    ctx.fillStyle = snap.site.planted
      ? snap.site.urgent ? 'rgba(255, 118, 74, 0.24)' : 'rgba(246, 186, 99, 0.18)'
      : 'rgba(246, 186, 99, 0.10)';
    ctx.fill();
    ctx.setLineDash([3, 2]);
    ctx.strokeStyle = snap.site.planted ? 'rgba(255, 179, 92, 0.78)' : 'rgba(246, 188, 102, 0.48)';
    ctx.lineWidth = 1.15;
    ctx.stroke();
    ctx.restore();

    // Active Smokes & Compact Recon Sonar Emitter Pips (coalesce overlapping same-kind circles & keep ultra-light mist fills)
    const mergedUtils: RadarUtilityCircle[] = [];
    for (let i = 0; i < snap.utilities.length; i++) {
      const cand = snap.utilities[i]!;
      let absorbed = false;
      for (let j = 0; j < mergedUtils.length; j++) {
        const ex = mergedUtils[j]!;
        if (ex.kind === cand.kind && ex.ally === cand.ally) {
          const dist = Math.hypot(ex.x - cand.x, ex.y - cand.y);
          if (dist < 11.5) {
            ex.x = (ex.x + cand.x) * 0.5;
            ex.y = (ex.y + cand.y) * 0.5;
            ex.radiusPx = Math.max(ex.radiusPx, cand.radiusPx) + dist * 0.22;
            ex.opacity = Math.max(ex.opacity, cand.opacity);
            absorbed = true;
            break;
          }
        }
      }
      if (!absorbed) mergedUtils.push({ ...cand });
    }
    for (let i = 0; i < mergedUtils.length; i++) {
      const u = mergedUtils[i]!;
      ctx.save();
      let ux = u.x;
      let uy = u.y;
      const ndx = ux - snap.north.x;
      const ndy = uy - snap.north.y;
      const nd = Math.hypot(ndx, ndy);
      const minNorthClear = u.kind === 'smoke' ? 24 : 22;
      if (nd < minNorthClear) {
        const px = nd > 1e-4 ? ndx / nd : (c - snap.north.x) / (Math.hypot(c - snap.north.x, c - snap.north.y) || 1);
        const py = nd > 1e-4 ? ndy / nd : (c - snap.north.y) / (Math.hypot(c - snap.north.x, c - snap.north.y) || 1);
        ux = snap.north.x + px * minNorthClear;
        uy = snap.north.y + py * minNorthClear;
      }
      if (u.kind === 'smoke') {
        const sr = Math.min(8.6, Math.max(4, u.radiusPx));
        ctx.beginPath();
        ctx.arc(ux, uy, sr, 0, Math.PI * 2);
        ctx.fillStyle = u.ally
          ? `rgba(198, 236, 240, ${(0.07 * u.opacity).toFixed(3)})`
          : `rgba(244, 210, 174, ${(0.07 * u.opacity).toFixed(3)})`;
        ctx.fill();
        ctx.setLineDash([2.4, 2.4]);
        ctx.strokeStyle = u.ally
          ? `rgba(186, 238, 242, ${(0.54 * u.opacity).toFixed(3)})`
          : `rgba(252, 206, 146, ${(0.54 * u.opacity).toFixed(3)})`;
        ctx.lineWidth = 0.95;
        ctx.stroke();
      } else {
        const ur = Math.hypot(ux - c, uy - c);
        if (ur > RADAR_SAFE_ICON_RADIUS && ur > 1e-6) {
          const k = RADAR_SAFE_ICON_RADIUS / ur;
          ux = c + (ux - c) * k;
          uy = c + (uy - c) * k;
        }
        ctx.beginPath();
        ctx.arc(ux, uy, 5.8, 0, Math.PI * 2);
        ctx.fillStyle = u.ally
          ? `rgba(82, 232, 218, ${(0.06 * u.opacity).toFixed(3)})`
          : `rgba(248, 146, 92, ${(0.06 * u.opacity).toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = u.ally
          ? `rgba(110, 246, 234, ${(0.62 * u.opacity).toFixed(3)})`
          : `rgba(255, 168, 114, ${(0.62 * u.opacity).toFixed(3)})`;
        ctx.lineWidth = 1.0;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(ux, uy, 1.8, 0, Math.PI * 2);
        ctx.fillStyle = u.ally ? '#8ef7ec' : '#ffa770';
        ctx.fill();
      }
      ctx.restore();
    }

    // Build unified icon list (bomb + contacts) with center-arrow & inset North-badge repulsion
    const rawIcons: Array<{ x: number; y: number }> = [];
    if (snap.droppedBomb) rawIcons.push({ x: snap.droppedBomb.x, y: snap.droppedBomb.y });
    for (let i = 0; i < snap.contacts.length; i++) {
      rawIcons.push({ x: snap.contacts[i]!.x, y: snap.contacts[i]!.y });
    }
    const fixedAvoid = [
      { x: c, y: c, radius: 14.5 },
      { x: snap.north.x, y: snap.north.y, radius: 25.0 },
    ];
    const drawPositions = declusterRadarIcons(rawIcons, c, RADAR_SAFE_ICON_RADIUS, 17.5, fixedAvoid);
    let posCursor = 0;
    const bombDrawPos = snap.droppedBomb ? drawPositions[posCursor++]! : null;

    // Teammates & Fog-of-War Enemy Contacts (drawn with crisp dark obsidian halos)
    for (let i = 0; i < snap.contacts.length; i++) {
      const ct = snap.contacts[i]!;
      const dp = drawPositions[posCursor++]!;
      ctx.save();
      ctx.translate(dp.x, dp.y);
      if (ct.kind === 'ally') {
        ctx.rotate(ct.heading);
        ctx.beginPath();
        ctx.moveTo(0, -4.3);
        ctx.lineTo(3.1, 3.1);
        ctx.lineTo(0, 1.5);
        ctx.lineTo(-3.1, 3.1);
        ctx.closePath();
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#040d12';
        ctx.lineWidth = 2.6;
        ctx.stroke();
        ctx.fillStyle = ct.carrier ? '#ffe08a' : '#7ef0e2';
        ctx.fill();
      } else if (ct.kind === 'enemy-los') {
        ctx.rotate(Math.PI * 0.25);
        ctx.fillStyle = '#051117';
        ctx.fillRect(-3.8, -3.8, 7.6, 7.6);
        ctx.fillStyle = '#ff5c4a';
        ctx.fillRect(-2.7, -2.7, 5.4, 5.4);
        ctx.strokeStyle = '#ffe6df';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(-2.7, -2.7, 5.4, 5.4);
      } else if (ct.kind === 'enemy-recon') {
        ctx.rotate(Math.PI * 0.25);
        ctx.fillStyle = '#051117';
        ctx.fillRect(-3.6, -3.6, 7.2, 7.2);
        ctx.fillStyle = '#ff9c3d';
        ctx.fillRect(-2.5, -2.5, 5.0, 5.0);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, 2.6, 0, Math.PI * 2);
        ctx.strokeStyle = '#051117';
        ctx.lineWidth = 2.0;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 174, 102, 0.90)';
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Planted or Dropped Beacon Badge (drawn on top with high-contrast square/crosshair badge)
    if (bombDrawPos) {
      const pulse = snap.site.planted
        ? 6.4 + Math.sin((state.time / SECOND) * (snap.site.urgent ? 14 : 7)) * 0.9
        : 5.4;
      ctx.save();
      ctx.translate(bombDrawPos.x, bombDrawPos.y);
      ctx.fillStyle = '#051117';
      ctx.fillRect(-pulse * 0.5 - 1.2, -pulse * 0.5 - 1.2, pulse + 2.4, pulse + 2.4);
      ctx.fillStyle = snap.site.planted ? (snap.site.urgent ? '#ff6a4d' : '#ffad42') : '#ffd67e';
      ctx.fillRect(-pulse * 0.5, -pulse * 0.5, pulse, pulse);
      ctx.strokeStyle = '#fff5df';
      ctx.lineWidth = 0.9;
      ctx.strokeRect(-pulse * 0.5, -pulse * 0.5, pulse, pulse);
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
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#051117';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.fillStyle = '#fff9ed';
      ctx.fill();
      ctx.restore();
    }

    ctx.restore(); // release clip

    // Outer metallic tactical bezel ring
    ctx.beginPath();
    ctx.arc(c, c, RADAR_RADIUS, 0, Math.PI * 2);
    ctx.strokeStyle = snap.site.planted ? 'rgba(246, 176, 96, 0.72)' : 'rgba(157, 195, 189, 0.42)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // North ('N') Compass Pip
    ctx.save();
    ctx.fillStyle = '#07171f';
    ctx.beginPath();
    ctx.arc(snap.north.x, snap.north.y, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(237, 188, 120, 0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#f2c784';
    ctx.font = '700 8px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', snap.north.x, snap.north.y + 0.5);
    ctx.restore();

    return snap;
  }
}

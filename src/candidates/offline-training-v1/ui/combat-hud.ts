import { SECOND, type Actor, type GameState, type Team, type Vec3, type WeaponId } from '../sim/types.js';

export const DAMAGE_INDICATOR_SEC = 0.9;
export const KILL_FEED_SEC = 5.5;
export const MAX_KILL_FEED = 4;
export const MAX_DAMAGE_INDICATORS = 3;

export type DamageIndicator = {
  key: string;
  angleDeg: number;
  opacity: number;
  severe: boolean;
};

export type KillFeedEntry = {
  key: string;
  killerName: string;
  victimName: string;
  killerTeam: Team;
  victimTeam: Team;
  weapon: WeaponId;
  weaponLabel: string;
  headshot: boolean;
  friendlyFire: boolean;
  involvesPlayer: boolean;
  opacity: number;
};

export type RosterPip = {
  id: string;
  alive: boolean;
  isPlayer: boolean;
  hasBomb: boolean;
};

export function actorDisplayName(actor: Actor, playerId: string): string {
  if (actor.id === playerId) return '你';
  const match = /^([a-z]+)[-_]?(\d+)$/i.exec(actor.id);
  if (match) {
    const prefix = actor.team === 'amber' ? 'A' : 'B';
    return `${prefix}-${match[2]!.padStart(2, '0')}`;
  }
  return actor.id === 'bot' ? 'BOT-01' : actor.id.toUpperCase();
}

/**
 * Clockwise screen-space bearing in degrees [-180, 180] from player's facing direction.
 * 0 = straight ahead, +90 = right, 180/-180 = behind, -90 = left.
 * Matches simulation coordinates: forward = (sin(yaw), 0, cos(yaw)), right = (cos(yaw), 0, -sin(yaw)).
 */
export function relativeBearingDeg(from: Vec3, yaw: number, to: Vec3): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const fwd = dx * Math.sin(yaw) + dz * Math.cos(yaw);
  const right = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  return Math.atan2(right, fwd) * (180 / Math.PI);
}

export function activeDamageIndicators(state: GameState, player: Actor, viewYaw = player.yaw): DamageIndicator[] {
  const indicators: DamageIndicator[] = [];
  for (let i = state.shots.length - 1; i >= 0 && indicators.length < MAX_DAMAGE_INDICATORS; i--) {
    const shot = state.shots[i]!;
    if (shot.hit !== player.id || shot.damage <= 0) continue;
    const age = (state.time - shot.time) / SECOND;
    if (age < 0 || age >= DAMAGE_INDICATOR_SEC) continue;
    const origin = shot.impact?.origin ?? state.actors.find(a => a.id === shot.actorId)?.position;
    if (!origin) continue;
    const angleDeg = relativeBearingDeg(player.position, viewYaw, origin);
    const t = 1 - age / DAMAGE_INDICATOR_SEC;
    indicators.push({
      key: `${shot.actorId}@${shot.time}`,
      angleDeg,
      opacity: Math.max(0, Math.min(1, t * t)),
      severe: shot.part === 'head' || shot.damage >= 45,
    });
  }
  return indicators;
}

export function activeKillFeed(state: GameState, player: Actor): KillFeedEntry[] {
  const byId = new Map(state.actors.map(a => [a.id, a]));
  const entries: KillFeedEntry[] = [];
  const seen = new Set<string>();
  for (let i = state.shots.length - 1; i >= 0 && entries.length < MAX_KILL_FEED; i--) {
    const shot = state.shots[i]!;
    if (!shot.hit) continue;
    const victim = byId.get(shot.hit);
    const killer = byId.get(shot.actorId);
    if (!victim || !killer) continue;
    const killed = shot.impact ? shot.impact.killed : victim.hp === 0 && !seen.has(`victim:${victim.id}`);
    if (!killed) continue;
    const age = (state.time - shot.time) / SECOND;
    if (age < 0 || age >= KILL_FEED_SEC) continue;
    const key = `${shot.actorId}->${shot.hit}@${shot.time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    seen.add(`victim:${victim.id}`);
    const fadeStart = KILL_FEED_SEC - 1.2;
    const opacity = age <= fadeStart ? 1 : Math.max(0, 1 - (age - fadeStart) / 1.2);
    entries.push({
      key,
      killerName: actorDisplayName(killer, player.id),
      victimName: actorDisplayName(victim, player.id),
      killerTeam: killer.team,
      victimTeam: victim.team,
      weapon: shot.weapon,
      weaponLabel: shot.weapon === 'rifle' ? 'RX-24' : 'PX-10',
      headshot: shot.part === 'head',
      friendlyFire: killer.team === victim.team,
      involvesPlayer: killer.id === player.id || victim.id === player.id,
      opacity,
    });
  }
  return entries;
}

export function teamRosterStatus(state: GameState, player: Actor): { amber: RosterPip[]; blue: RosterPip[] } {
  const canSeeCarrier = !state.bomb.planted && player.side === 'attack';
  const build = (team: Team): RosterPip[] =>
    state.actors
      .filter(a => a.team === team)
      .map(a => ({
        id: a.id,
        alive: a.hp > 0,
        isPlayer: a.id === player.id,
        hasBomb: canSeeCarrier && a.team === player.team && state.bomb.carrier === a.id,
      }));
  return { amber: build('amber'), blue: build('blue') };
}

export function crosshairSpreadPx(player: Actor, kick: number): number {
  const moving = Math.hypot(player.input.x, player.input.z) > 0.01;
  const base = player.input.crouch
    ? moving ? 6.5 : 3.5
    : moving
      ? player.input.walk ? 8 : 13
      : 5;
  return Math.min(28, Number((base + Math.max(0, kick) * 9.5).toFixed(2)));
}

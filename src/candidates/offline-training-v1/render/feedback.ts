import { SECOND, type Actor, type GameState, type Shot, type Team, type Vec3 } from '../sim/types.js';
export const RESULT_HOLD_MS = 700;
export type ShotEffect = { shot: Shot; born: number; age: number };
export type SmokeVisual = {
  id: number; team: Team; ally: boolean; center: Vec3; position: Vec3; radius: number;
  active: boolean; scale: number; opacity: number; remainingSeconds: number;
};
export type ReconVisual = {
  id: number; team: Team; ally: boolean; center: Vec3; position: Vec3; radius: number;
  active: boolean; pulseRadius: number; pulseOpacity: number; remainingSeconds: number; revealedCount: number;
};
export type RevealedVisual = { id: string; position: Vec3; markerY: number };
export type TacticalVisuals = {
  smokes: SmokeVisual[];
  recons: ReconVisual[];
  revealedActors: RevealedVisual[];
  insideSmokeAlpha: number;
};
export function utilityVisuals(state: GameState, player: Actor, viewerEye: Vec3): TacticalVisuals {
  if (!state.utilities?.length) return { smokes: [], recons: [], revealedActors: [], insideSmokeAlpha: 0 };
  const smokes: SmokeVisual[] = [];
  const recons: ReconVisual[] = [];
  const revealedIds = new Set<string>();
  let insideSmokeAlpha = 0;
  for (const u of state.utilities) {
    if (state.time >= u.expiresAt) continue;
    const active = u.activeAt <= state.time;
    const ally = u.team === player.team;
    if (u.kind === 'smoke') {
      if (!active) {
        const span = Math.max(1, u.activeAt - u.thrownAt);
        const t = Math.max(0, Math.min(1, (state.time - u.thrownAt) / span));
        const arcPos = {
          x: u.origin.x + (u.position.x - u.origin.x) * t,
          y: u.origin.y + (u.position.y + 0.16 - u.origin.y) * t + 4 * t * (1 - t) * 1.3,
          z: u.origin.z + (u.position.z - u.origin.z) * t,
        };
        smokes.push({ id: u.id, team: u.team, ally, center: arcPos, position: u.position, radius: u.radius, active: false, scale: 0.08, opacity: 0.85, remainingSeconds: (u.expiresAt - u.activeAt) / SECOND });
      } else {
        const age = state.time - u.activeAt, rem = u.expiresAt - state.time;
        const bloomT = Math.min(1, age / (0.28 * SECOND));
        const bloom = 0.35 + 0.65 * (1 - Math.pow(1 - bloomT, 3));
        const fade = Math.min(1, rem / (0.55 * SECOND));
        const scale = bloom * (0.86 + 0.14 * fade);
        const opacity = 0.86 * Math.min(1, age / (0.16 * SECOND)) * fade;
        const effRadius = u.radius * scale;
        const dist = Math.hypot(viewerEye.x - u.center.x, viewerEye.y - u.center.y, viewerEye.z - u.center.z);
        if (dist < effRadius + 0.3) {
          const depth = Math.max(0, Math.min(1, (effRadius + 0.3 - dist) / 1.05));
          insideSmokeAlpha = Math.max(insideSmokeAlpha, depth * Math.min(0.93, opacity * 1.08));
        }
        smokes.push({ id: u.id, team: u.team, ally, center: u.center, position: u.position, radius: u.radius, active: true, scale, opacity, remainingSeconds: rem / SECOND });
      }
    } else {
      if (!active) {
        const span = Math.max(1, u.activeAt - u.thrownAt);
        const t = Math.max(0, Math.min(1, (state.time - u.thrownAt) / span));
        const arcPos = {
          x: u.origin.x + (u.center.x - u.origin.x) * t,
          y: u.origin.y + (u.center.y - u.origin.y) * t + 4 * t * (1 - t) * 1.1,
          z: u.origin.z + (u.center.z - u.origin.z) * t,
        };
        recons.push({ id: u.id, team: u.team, ally, center: arcPos, position: u.position, radius: u.radius, active: false, pulseRadius: 0.3, pulseOpacity: 0, remainingSeconds: (u.expiresAt - u.activeAt) / SECOND, revealedCount: 0 });
      } else {
        const age = state.time - u.activeAt, rem = u.expiresAt - state.time;
        const cycle = (age % SECOND) / SECOND;
        const pulseRadius = 0.35 + cycle * (u.radius - 0.35);
        const pulseOpacity = (1 - cycle) * 0.65 * Math.min(1, rem / (0.25 * SECOND));
        if (ally) for (const enemyId of u.revealedIds) revealedIds.add(enemyId);
        recons.push({ id: u.id, team: u.team, ally, center: u.center, position: u.position, radius: u.radius, active: true, pulseRadius, pulseOpacity, remainingSeconds: rem / SECOND, revealedCount: ally ? u.revealedIds.length : 0 });
      }
    }
  }
  const revealedActors: RevealedVisual[] = [];
  for (const id of revealedIds) {
    const enemy = state.actors.find(a => a.id === id);
    if (enemy && enemy.hp > 0 && enemy.team !== player.team) {
      revealedActors.push({ id: enemy.id, position: enemy.position, markerY: enemy.position.y + (enemy.input.crouch ? 1.38 : 1.98) });
    }
  }
  return { smokes, recons, revealedActors, insideSmokeAlpha };
}
// Presentation only: elapsed time finishes a visible hit/death after simulation
// stops. No collision, damage, result or command is delayed by this clock.
export class Feedback {
  private round = 0;
  private count = 0;
  private endedAt: number | null = null;
  private events: ShotEffect[] = [];
  update(state: GameState, now: number) {
    if (state.round !== this.round) { this.reset(); this.round = state.round; }
    if (state.phase === 'over') this.endedAt ??= now;
    else this.endedAt = null;
    for (const shot of state.shots.slice(this.count)) {
      if (!shot.impact) continue; // Legacy snapshot: never invent a ray endpoint.
      const age=Math.max(0,(state.time-shot.time)/SECOND*1000);
      this.events.push({shot,born:now-age,age});
    }
    this.count=state.shots.length;
    // Live/paused worlds share the simulation clock with the muzzle flash.
    // Only the settled round gets a bounded real-time presentation tail.
    for(const event of this.events)event.age=Math.max(0,(state.time-event.shot.time)/SECOND*1000)+(this.endedAt===null?0:now-this.endedAt);
    this.events=this.events.filter(e=>e.age<RESULT_HOLD_MS);
    return this.events;
  }
  actor(actor: Actor) {
    const event=[...this.events].reverse().find(e=>e.shot.hit===actor.id);
    const death=event?.shot.impact?.killed ? Math.min(1,event.age/600) : 0;
    const flinch=event&&!event.shot.impact?.killed ? Math.sin(Math.min(1,event.age/180)*Math.PI)*.075 : 0;
    return {visible:actor.hp>0||!!event?.shot.impact?.killed,fall:death*Math.PI*.47,flinch};
  }
  reset(){this.round=0;this.count=0;this.endedAt=null;this.events=[];}
}

import { groundMovement, movementPenalty } from './movement.js';
import { beginReload, canActorFire, canStartReload, commitReloadIfDue, interruptReload, SPRINT_RAISE_TICKS, SPRINT_SPEED, SWITCH_RAISE_TICKS } from './reload.js';
import { squadSpawn } from './squads.js';
import { MAP } from '../content/map.js';
import { roundUtilityCharges, UTILITY } from '../content/utility.js';
import { WEAPONS } from '../content/weapons.js';
import { distance, flatDistance, hash, nextRandom } from './math.js';
import { Physics, eye, initPhysics } from './physics.js';
import { createUtilityStats, isUtilityActive, resolveUtilityLanding, smokeOccludesSegment } from './utility.js';
import { SECOND, SUBTICKS, type Actor, type Command, type GameState, type PlayerSpec, type Rules, type Side, type Sound, type Team, type UtilityInstance, type UtilityKind, type Vec3 } from './types.js';
export const DEFAULT_RULES: Readonly<Rules> = Object.freeze({ roundTicks: 60 * 70, plantTicks: 60 * 3, defuseTicks: 60 * 5, bombTicks: 60 * 25, swapEvery: 3 });
export type GameOptions = { formation?: 'squads-v1'; movement?: 'ground-v1'; utility?: 'tactical-v1' | 'none' };
export type VisibleEnemy = Pick<Actor, 'id' | 'team' | 'side' | 'position'> & { crouch: boolean };
export type RevealedEnemy = VisibleEnemy & { beaconId: number; expiresAt: number };
export type ObservedUtility = Pick<UtilityInstance, 'id' | 'kind' | 'team' | 'side' | 'position' | 'center' | 'radius' | 'activeAt' | 'expiresAt'> & { active: boolean };
export type Observation = {
  time: number; round: number; phase: GameState['phase']; self: Actor;
  allies?: Pick<Actor, 'id' | 'position' | 'hp' | 'bot'>[];
  alliedInteraction?: Pick<NonNullable<GameState['interaction']>, 'actorId' | 'kind'> | null;
  enemies: VisibleEnemy[]; bodyVisibleIds: string[]; sounds: Sound[];
  revealedEnemies?: RevealedEnemy[];
  utilities?: ObservedUtility[];
  bomb: { planted: boolean; position: Vec3; carrier: string | null };
};
export class Game {
  private current: GameState;
  private physics: Physics;
  private disposed = false;
  private utilityActive: boolean;
  private readonly ruleSet: Readonly<Rules>;
  get rules(): Readonly<Rules> { return this.ruleSet; }
  readonly options: Readonly<GameOptions>;
  private readonly specs: PlayerSpec[];
  static async create(seed = 1, specs: PlayerSpec[] = [{ id: 'amber-1', team: 'amber' }, { id: 'blue-1', team: 'blue' }], rules: Partial<Rules> = {}, options: GameOptions = {}) {
    await initPhysics();
    return new Game(seed, specs, rules, options);
  }
  private constructor(seed: number, specs: PlayerSpec[], rules: Partial<Rules>, options: GameOptions) {
    if (Object.keys(options).some(k => k !== 'formation' && k !== 'movement' && k !== 'utility') || (options.formation !== undefined && options.formation !== 'squads-v1')) throw new Error('Invalid formation version');
    if (options.movement !== undefined && options.movement !== 'ground-v1') throw new Error('Invalid movement version');
    if (options.utility !== undefined && options.utility !== 'tactical-v1' && options.utility !== 'none') throw new Error('Invalid utility version');
    this.options = Object.freeze({ ...options });
    this.utilityActive = options.utility === 'tactical-v1' || (options.formation === 'squads-v1' && options.utility !== 'none');
    const capacity = options.formation === 'squads-v1' ? 5 : 3;
    if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('seed must be a uint32');
    if (specs.length < 2 || specs.length > capacity * 2 || new Set(specs.map(s => s.id)).size !== specs.length || specs.some(s => typeof s.id !== 'string' || !s.id || !['amber', 'blue'].includes(s.team)) || !specs.some(s => s.team === 'amber') || !specs.some(s => s.team === 'blue') || ['amber', 'blue'].some(t => specs.filter(s => s.team === t).length > capacity)) throw new Error(`Use unique player IDs and 1–${capacity} actors on each team`);
    for (const p of specs) if (p.position && (![p.position.x, p.position.y, p.position.z].every(Number.isFinite) || Math.abs(p.position.x) > 12 || Math.abs(p.position.z) > 17 || p.position.y !== 0)) throw new Error('Invalid spawn');
    for (const p of specs) {
      if (p.bot !== undefined && !['easy', 'normal', 'hard'].includes(p.bot)) throw new Error('Invalid bot difficulty');
      if (p.position && MAP.walls.some(w => Math.abs(p.position!.x - w.center.x) < w.half.x + 0.3 && Math.abs(p.position!.z - w.center.z) < w.half.z + 0.3)) throw new Error('Spawn intersects solid cover');
    }
    this.ruleSet = Object.freeze({ ...DEFAULT_RULES, ...rules });
    if (Object.values(this.rules).some(v => !Number.isSafeInteger(v) || v <= 0)) throw new Error('Rules must be positive integer tick counts');
    this.specs = structuredClone(specs).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    this.current = {
      seed, random: seed || 0x6d2b79f5, tick: 0, time: 0, round: 1, roundEndsAt: this.rules.roundTicks * SUBTICKS, phase: 'live', score: { amber: 0, blue: 0 }, actors: [],
      bomb: { carrier: null, position: { ...MAP.spawns.attack }, planted: false, explodeAt: null },
      interaction: null, result: null, shots: [], sounds: [], soundSequence: 0,
      ...(this.utilityActive ? { utilities: [], utilitySequence: 0, utilityStats: createUtilityStats() } : {}),
    };
    this.resetActors();
    this.physics = new Physics(this.current.actors);
  }
  get state(): GameState { return structuredClone(this.current); }
  get stateHash() {
    // Preserve the v1 gameplay replay hash. Presentation facts are derived from the
    // same trace, not input/state used by future gameplay, and are excluded.
    const state = {
      ...this.current,
      actors: this.current.actors.map(({ switchUntil: _switchUntil, ...actor }) => actor),
      shots: this.current.shots.map(({ impact: _impact, ...shot }) => shot),
    };
    return hash({ state, rules: this.rules, ...((this.options.formation || this.options.movement || this.options.utility) ? { options: this.options } : {}) });
  }
  private enableUtilityRuntime() {
    if (this.utilityActive) return;
    this.utilityActive = true;
    this.current.utilities = [];
    this.current.utilitySequence = 0;
    this.current.utilityStats = createUtilityStats();
    const teamSlots = { amber: 0, blue: 0 };
    for (const actor of this.current.actors) {
      actor.utility = roundUtilityCharges(teamSlots[actor.team]++, this.options.formation === 'squads-v1', actor.bot !== null);
      actor.nextUtility = 0;
    }
  }
  private resetActors() {
    const swapped = Math.floor((this.current.round - 1) / this.rules.swapEvery) % 2 === 1;
    const counts = { attack: 0, defend: 0 };
    const teamSlots = { amber: 0, blue: 0 };
    this.current.actors = this.specs.map(spec => {
      const side: Side = (spec.team === 'amber') !== swapped ? 'attack' : 'defend';
      const position = this.current.round === 1 && spec.position ? { ...spec.position } : this.options.formation === 'squads-v1' ? squadSpawn(side, counts[side]) : { ...MAP.spawns[side], x: MAP.spawns[side].x + counts[side] * 1.1 };
      counts[side]++;
      const teamSlot = teamSlots[spec.team]++;
      const weapons = Object.fromEntries((['rifle', 'pistol'] as const).map(id => [id, { ammo: WEAPONS[id].magazine, reserve: WEAPONS[id].reserve, shots: 0, lastShot: -SECOND }])) as Actor['weapons'];
      return {
        ...(this.options.movement ? { velocity: { x: 0, z: 0 } } : {}),
        id: spec.id, team: spec.team, side, hp: 100, position, yaw: side === 'attack' ? 0 : Math.PI, pitch: 0,
        input: { x: 0, z: 0, walk: false, crouch: false, interact: false }, weapon: 'rifle', weapons, reload: null, nextShot: 0, nextFootstep: 0,
        ...(this.utilityActive ? { utility: roundUtilityCharges(teamSlot, this.options.formation === 'squads-v1', !!spec.bot), nextUtility: 0 } : {}),
        bot: spec.bot ?? null,
      };
    });
    const carrier = this.current.actors.find(a => a.side === 'attack')!;
    this.current.bomb = { carrier: carrier.id, position: { ...carrier.position }, planted: false, explodeAt: null };
  }
  nextRound() {
    this.assertAlive();
    if (this.current.phase !== 'over') throw new Error('Current round is still live');
    this.physics.dispose();
    this.current.round++; this.current.phase = 'live'; this.current.result = null;
    this.current.interaction = null; this.current.sounds = []; this.current.shots = [];
    if (this.utilityActive) {
      this.current.utilities = [];
      this.current.utilityStats = createUtilityStats();
    }
    this.current.time = this.current.tick * SUBTICKS;
    this.current.roundEndsAt = this.current.time + this.rules.roundTicks * SUBTICKS;
    this.resetActors();
    this.physics = new Physics(this.current.actors);
  }
  private assertAlive() { if (this.disposed) throw new Error('Game has been disposed'); }
  step(commands: readonly Command[] = []) {
    this.assertAlive();
    for (const c of commands) this.validate(c);
    if (this.current.phase === 'over') return;
    const start = this.current.tick * SUBTICKS;
    const sorted = commands.map((c, i) => ({ c, i })).sort((a, b) => (a.c.at ?? 0) - (b.c.at ?? 0) || a.i - b.i);
    for (const { c } of sorted) {
      this.advance(start + (c.at ?? 0));
      if (this.current.phase !== 'live') break;
      this.command(c);
      this.settle();
    }
    this.advance(start + SUBTICKS);
    this.current.tick++;
    // Ended rounds stop on the exact decisive sub-tick, not on a later rendered frame.
    if (this.current.phase === 'live') {
      this.current.time = this.current.tick * SUBTICKS;
      this.recordTickUtilityStats();
    }
    this.current.sounds = this.current.sounds.filter(s => this.current.time - s.time <= 2 * SECOND);
  }
  private recordTickUtilityStats() {
    const s = this.current;
    if (!this.utilityActive || !s.utilities?.length || !s.utilityStats) return;
    const hasSmoke = s.utilities.some(u => u.kind === 'smoke' && isUtilityActive(u, s.time));
    if (hasSmoke) {
      for (let i = 0; i < s.actors.length; i++) {
        const a = s.actors[i]!;
        if (a.hp <= 0) continue;
        const ea = eye(a);
        for (let j = i + 1; j < s.actors.length; j++) {
          const b = s.actors[j]!;
          if (b.hp <= 0 || a.team === b.team) continue;
          if (smokeOccludesSegment(ea, eye(b), s.utilities, s.time) && this.physics.visible(a, b)) {
            s.utilityStats.losBlocked++;
          }
        }
      }
    }
    for (const u of s.utilities) {
      if (u.kind === 'recon' && isUtilityActive(u, s.time)) s.utilityStats.reconReveals += u.revealedIds.length;
    }
  }
  private validate(c: Command) {
    if (!c || typeof c !== 'object' || !this.current.actors.some(a => a.id === c.actorId)) throw new Error('Unknown actor');
    if (!Number.isInteger(c.at ?? 0) || (c.at ?? 0) < 0 || (c.at ?? 0) >= SUBTICKS) throw new Error('at must be an integer sub-tick in [0,999]');
    if (c.type === 'move') {
      if (![c.x, c.z].every(Number.isFinite) || (c.walk !== undefined && typeof c.walk !== 'boolean') || (c.crouch !== undefined && typeof c.crouch !== 'boolean') || (c.sprint !== undefined && typeof c.sprint !== 'boolean')) throw new Error('Invalid movement');
    } else if (c.type === 'sprint') {
      if (typeof c.active !== 'boolean') throw new Error('Invalid sprint');
    } else if (c.type === 'aim' || c.type === 'shoot') {
      if (![c.yaw, c.pitch].every(Number.isFinite) || Math.abs(c.pitch) > Math.PI / 2) throw new Error('Invalid view angles');
    } else if (c.type === 'utility') {
      if ((c.kind !== 'smoke' && c.kind !== 'recon') || ![c.yaw, c.pitch].every(Number.isFinite) || Math.abs(c.pitch) > Math.PI / 2) throw new Error('Invalid utility command');
    } else if (c.type === 'switch') {
      if (!Object.hasOwn(WEAPONS, c.weapon)) throw new Error('Unknown weapon');
    } else if (c.type === 'interact') {
      if (typeof c.held !== 'boolean') throw new Error('Invalid interaction');
    } else if (c.type !== 'reload') throw new Error('Unknown command type');
  }
  private setSprint(actor: Actor, active: boolean) {
    if (active) {
      interruptReload(actor);
      actor.input.interact = false;
      actor.sprint = true;
      delete actor.sprintRecoverUntil;
    } else if (actor.sprint) {
      delete actor.sprint;
      const readyAt = Math.max(actor.sprintRecoverUntil ?? 0, this.current.time + SPRINT_RAISE_TICKS * SUBTICKS);
      actor.sprintRecoverUntil = readyAt;
      actor.nextShot = Math.max(actor.nextShot, readyAt);
    }
  }
  private command(c: Command) {
    const actor = this.current.actors.find(a => a.id === c.actorId)!;
    if (actor.hp <= 0) return;
    if (c.type === 'move') {
      const scale = Math.max(1, Math.hypot(c.x, c.z));
      actor.input.x = c.x / scale; actor.input.z = c.z / scale;
      actor.input.walk = c.walk ?? false;
      actor.input.crouch = (c.crouch ?? false) || (actor.input.crouch && !this.physics.canStand(actor));
      if (c.sprint !== undefined) this.setSprint(actor, c.sprint);
      this.physics.sync(actor);
    } else if (c.type === 'sprint') {
      this.setSprint(actor, c.active);
    } else if (c.type === 'aim') { actor.yaw = c.yaw; actor.pitch = c.pitch; }
    else if (c.type === 'switch') {
      if (c.weapon !== actor.weapon) {
        actor.weapon = c.weapon;
        interruptReload(actor);
        actor.input.interact = false;
        const readyAt = this.current.time + SWITCH_RAISE_TICKS * SUBTICKS;
        actor.nextShot = Math.max(actor.nextShot, readyAt);
        actor.switchUntil = readyAt;
      }
    }
    else if (c.type === 'reload') {
      if (canStartReload(actor)) {
        actor.reload = beginReload(actor.weapon, this.current.time);
        actor.input.interact = false; this.sound(actor, 'reload', 9);
      }
    } else if (c.type === 'interact') {
      actor.input.interact = c.held;
      if (c.held) {
        if (actor.sprint) this.setSprint(actor, false);
        interruptReload(actor);
      }
    }
    else if (c.type === 'utility') this.useUtility(actor, c.kind, c.yaw, c.pitch);
    else if (c.type === 'shoot') this.shoot(actor, c.yaw, c.pitch, c.targetId);
  }
  private useUtility(actor: Actor, kind: UtilityKind, yaw: number, pitch: number) {
    if (this.options.utility === 'none') return;
    this.enableUtilityRuntime();
    const now = this.current.time, spec = UTILITY[kind], charges = actor.utility!;
    if (charges[kind] <= 0 || now < (actor.nextUtility ?? 0)) return;
    charges[kind]--;
    actor.yaw = yaw; actor.pitch = pitch;
    actor.input.interact = false;
    if (actor.sprint) this.setSprint(actor, false);
    interruptReload(actor);
    actor.nextUtility = now + spec.cooldownTicks * SUBTICKS;
    actor.nextShot = Math.max(actor.nextShot, now + spec.equipTicks * SUBTICKS);
    const origin = eye(actor);
    const position = resolveUtilityLanding(origin, yaw, pitch, kind, (o, d, max) => this.physics.wallDistance(o, d, max));
    const center = { x: position.x, y: position.y + spec.centerOffsetY, z: position.z };
    const activeAt = now + spec.deployTicks * SUBTICKS;
    const expiresAt = activeAt + spec.durationTicks * SUBTICKS;
    this.current.utilities!.push({
      id: this.current.utilitySequence!++,
      kind,
      actorId: actor.id,
      team: actor.team,
      side: actor.side,
      origin,
      position,
      center,
      radius: spec.radius,
      thrownAt: now,
      activeAt,
      expiresAt,
      revealedIds: [],
    });
    this.current.utilityStats!.throws[kind]++;
  }
  private visiblePoint(from: Vec3, to: Vec3) {
    return !smokeOccludesSegment(from, to, this.current.utilities, this.current.time) && this.physics.visiblePoint(from, to);
  }
  private visibleActor(from: Actor, target: Actor) {
    if (from.hp <= 0 || target.hp <= 0) return false;
    return this.visiblePoint(eye(from), eye(target));
  }
  private reconSees(beacon: UtilityInstance, target: Actor) {
    if (target.hp <= 0 || target.team === beacon.team) return false;
    if (flatDistance(beacon.position, target.position) > beacon.radius) return false;
    if (Math.abs(target.position.y - beacon.position.y) > beacon.radius) return false;
    return this.visiblePoint(beacon.center, eye(target));
  }
  private shoot(actor: Actor, yaw: number, pitch: number, targetId?: string) {
    const now = this.current.time, weapon = WEAPONS[actor.weapon], mag = actor.weapons[actor.weapon];
    actor.yaw = yaw; actor.pitch = pitch;
    if (!canActorFire(actor, now)) return;
    const target = this.current.actors.find(a => a.id === targetId);
    // Revalidate a bot's queued target after earlier same-frame actions (including newly deployed smokes); players can still shoot blind.
    if (actor.bot || targetId !== undefined) {
      if (!target || target.hp <= 0) return;
      if (!this.visibleActor(actor, target)) {
        if (this.current.utilityStats && this.physics.visible(actor, target)) {
          this.current.utilityStats.queuedShotsBlocked++;
          this.current.utilityStats.losBlocked++;
        }
        return;
      }
    }
    actor.input.interact = false;
    if (now - mag.lastShot > 0.3 * SECOND) mag.shots = 0;
    const recoil = weapon.recoil[mag.shots % weapon.recoil.length]!;
    const moving = Math.hypot(actor.input.x, actor.input.z) > 0.1;
    const spread = weapon.spread + weapon.movingSpread * (actor.velocity ? movementPenalty(actor.velocity) : moving ? (actor.input.walk ? 0.5 : 1) : 0);
    const shotYaw = yaw + recoil[0] + (nextRandom(this.current) * 2 - 1) * spread;
    const shotPitch = pitch + recoil[1] + (nextRandom(this.current) * 2 - 1) * spread;
    mag.ammo--; mag.shots++; mag.lastShot = now; actor.nextShot = now + weapon.interval * SUBTICKS;
    // Bullets physically penetrate volumetric smoke spheres while AI targeting remains strictly LOS-gated.
    const trace = this.physics.traceDetailed(actor, this.current.actors, shotYaw, shotPitch), hit = trace.hit;
    const damage = hit ? weapon.damage * (hit.part === 'head' ? weapon.headMultiplier : 1) : 0;
    const targetVisible = target ? this.visibleActor(actor, target) : false;
    const visible = hit ? this.visibleActor(actor, hit.actor) : true;
    if (hit) {
      hit.actor.hp = Math.max(0, hit.actor.hp - damage);
      if (hit.actor.hp === 0) {
        interruptReload(hit.actor); hit.actor.input.interact = false;
        delete hit.actor.sprint; delete hit.actor.sprintRecoverUntil; delete hit.actor.switchUntil;
        if (this.current.bomb.carrier === hit.actor.id) { this.current.bomb.carrier = null; this.current.bomb.position = { ...hit.actor.position }; }
        this.physics.sync(hit.actor);
      }
    }
    this.current.shots.push({ actorId: actor.id, weapon: actor.weapon, time: now, yaw: shotYaw, pitch: shotPitch, hit: hit?.actor.id ?? null, part: hit?.part ?? null, damage, visible, targetId: targetId ?? null, targetVisible, impact: { origin: trace.origin, end: trace.end, kind: trace.kind, killed: !!hit && hit.actor.hp === 0 } });
    this.sound(actor, 'shot', 40);
  }
  private sound(actor: Actor, kind: Sound['kind'], radius: number) {
    this.current.sounds.push({ id: this.current.soundSequence++, actorId: actor.id, position: { ...actor.position }, kind, radius, time: this.current.time });
  }
  private advance(to: number) {
    while (this.current.time < to && this.current.phase === 'live') {
      this.settle();
      if (this.current.phase !== 'live') break;
      let end = to;
      for (const actor of this.current.actors) {
        if (actor.reload) end = Math.min(end, actor.reload.end);
        if (actor.sprintRecoverUntil !== undefined && actor.sprintRecoverUntil > this.current.time) end = Math.min(end, actor.sprintRecoverUntil);
        if (actor.switchUntil !== undefined && actor.switchUntil > this.current.time) end = Math.min(end, actor.switchUntil);
      }
      if (this.current.utilities) {
        for (const u of this.current.utilities) {
          if (u.activeAt > this.current.time) end = Math.min(end, u.activeAt);
          if (u.expiresAt > this.current.time) end = Math.min(end, u.expiresAt);
        }
      }
      const interaction = this.current.interaction;
      if (interaction) end = Math.min(end, interaction.since + this.rules[interaction.kind === 'plant' ? 'plantTicks' : 'defuseTicks'] * SUBTICKS);
      end = Math.min(end, this.current.bomb.explodeAt ?? this.current.roundEndsAt);
      const elapsed = (end - this.current.time) / SECOND;
      if (elapsed <= 0) throw new Error('Timer failed to advance');
      for (const actor of this.current.actors) {
        if (actor.hp <= 0) continue;
        const moving = Math.hypot(actor.input.x, actor.input.z) > 0.001;
        if (moving || actor.velocity) {
          const sprinting = !!actor.sprint && !actor.input.crouch;
          const speed = actor.input.crouch ? 1.7 : sprinting ? SPRINT_SPEED : actor.input.walk ? 2.3 : 4.5;
          const before = { ...actor.position };
          if (actor.velocity) {
            const motion = groundMovement(actor.velocity, actor.input, elapsed, sprinting);
            this.physics.move(actor, motion.translation, true);
            // Blocked components must not accumulate invisible velocity against a wall.
            actor.velocity = { x: (actor.position.x - before.x) / elapsed, z: (actor.position.z - before.z) / elapsed };
          } else this.physics.move(actor, { x: actor.input.x * speed * elapsed, y: -0.12 * elapsed, z: actor.input.z * speed * elapsed });
          if ((sprinting || (!actor.input.walk && !actor.input.crouch)) && flatDistance(before, actor.position) > 0.001 && this.current.time >= actor.nextFootstep) {
            this.sound(actor, 'step', sprinting ? 15 : 13); actor.nextFootstep = this.current.time + (sprinting ? 0.28 : 0.35) * SECOND;
          }
        }
      }
      this.current.time = end;
      this.settle();
    }
  }
  private settle() {
    const s = this.current;
    for (const a of s.actors) {
      commitReloadIfDue(a, s.time);
      if (a.sprintRecoverUntil !== undefined && a.sprintRecoverUntil <= s.time) delete a.sprintRecoverUntil;
      if (a.switchUntil !== undefined && a.switchUntil <= s.time) delete a.switchUntil;
    }
    if (s.utilities) {
      s.utilities = s.utilities.filter(u => s.time < u.expiresAt);
      for (const u of s.utilities) {
        if (u.kind !== 'recon') continue;
        u.revealedIds = isUtilityActive(u, s.time)
          ? s.actors.filter(target => this.reconSees(u, target)).map(target => target.id)
          : [];
      }
    }
    if (!s.bomb.planted && !s.bomb.carrier) {
      const pickup = s.actors.find(a => a.hp > 0 && a.side === 'attack' && flatDistance(a.position, s.bomb.position) <= 1);
      if (pickup) s.bomb.carrier = pickup.id;
    }
    if (s.bomb.carrier) s.bomb.position = { ...s.actors.find(a => a.id === s.bomb.carrier)!.position };
    const eligible = s.actors.filter(a => a.hp > 0 && a.input.interact && !a.reload && !a.sprint && Math.hypot(a.input.x, a.input.z) < 0.01 && (!a.velocity || Math.hypot(a.velocity.x, a.velocity.z) < 0.01) && (
      s.bomb.planted ? a.side === 'defend' && flatDistance(a.position, s.bomb.position) <= 1.6 : a.id === s.bomb.carrier && flatDistance(a.position, MAP.site) <= MAP.siteRadius
    ));
    const candidate = eligible.find(a => a.id === s.interaction?.actorId) ?? eligible[0];
    if (!candidate) s.interaction = null;
    else {
      const kind = s.bomb.planted ? 'defuse' : 'plant';
      if (!s.interaction || s.interaction.actorId !== candidate.id || s.interaction.kind !== kind) s.interaction = { actorId: candidate.id, kind, since: s.time };
      const required = this.rules[kind === 'plant' ? 'plantTicks' : 'defuseTicks'] * SUBTICKS;
      if (s.time - s.interaction.since >= required) {
        if (kind === 'defuse') { this.finish('defend', 'defuse'); return; }
        s.bomb = { planted: true, carrier: null, position: { ...candidate.position }, explodeAt: s.time + this.rules.bombTicks * SUBTICKS };
        s.interaction = null; candidate.input.interact = false; this.sound(candidate, 'plant', 50);
      }
    }
    if (s.bomb.planted && s.time >= s.bomb.explodeAt!) this.finish('attack', 'explosion');
    else if (!s.actors.some(a => a.side === 'defend' && a.hp > 0)) this.finish('attack', 'elimination');
    else if (!s.bomb.planted && !s.actors.some(a => a.side === 'attack' && a.hp > 0)) this.finish('defend', 'elimination');
    else if (!s.bomb.planted && s.time >= this.current.roundEndsAt) this.finish('defend', 'timeout');
  }
  private finish(winner: Side, reason: NonNullable<GameState['result']>['reason']) {
    if (this.current.phase !== 'live') return;
    const team = this.current.actors.find(a => a.side === winner)!.team;
    this.current.phase = 'over'; this.current.result = { winner, team, reason, time: this.current.time };
    this.current.score[team]++; this.current.interaction = null;
    for (const a of this.current.actors) {
      interruptReload(a);
      delete a.sprint;
      delete a.sprintRecoverUntil;
      delete a.switchUntil;
    }
  }
  observe(actorId: string): Observation {
    this.assertAlive();
    const actor = this.current.actors.find(a => a.id === actorId);
    if (!actor) throw new Error('Unknown observer');
    const now = this.current.time;
    const enemies = this.current.actors.filter(a => a.team !== actor.team && this.visibleActor(actor, a) && Math.cos(Math.atan2(a.position.x - actor.position.x, a.position.z - actor.position.z) - actor.yaw) >= Math.cos(Math.PI * 0.55));
    const bodyVisibleIds = enemies.filter(a => this.visiblePoint(eye(actor), { ...a.position, y: a.position.y + (a.input.crouch ? 0.53 : 0.82) })).map(a => a.id);
    const sounds = this.current.sounds.filter(s => {
      if (this.current.actors.find(a => a.id === s.actorId)?.team === actor.team) return false;
      const d = distance(actor.position, s.position);
      if (d > s.radius) return false;
      const origin = eye(actor), target = { ...s.position, y: s.position.y + 1 };
      const length = distance(origin, target);
      const blocked = length > 0 && this.physics.wallDistance(origin, { x: (target.x - origin.x) / length, y: (target.y - origin.y) / length, z: (target.z - origin.z) / length }, length) < length - 0.01;
      return d <= s.radius * (blocked ? 0.45 : 1);
    });
    let revealedEnemies: RevealedEnemy[] | undefined;
    let utilities: ObservedUtility[] | undefined;
    if (this.utilityActive && this.current.utilities) {
      const friendlyBeacons = this.current.utilities.filter(u => u.kind === 'recon' && u.team === actor.team && isUtilityActive(u, now));
      revealedEnemies = [];
      if (friendlyBeacons.length > 0) {
        for (const enemy of this.current.actors) {
          if (enemy.hp <= 0 || enemy.team === actor.team) continue;
          const matching = friendlyBeacons.filter(u => this.reconSees(u, enemy)).sort((a, b) => b.expiresAt - a.expiresAt || a.id - b.id)[0];
          if (matching) {
            revealedEnemies.push({ id: enemy.id, team: enemy.team, side: enemy.side, position: enemy.position, crouch: enemy.input.crouch, beaconId: matching.id, expiresAt: matching.expiresAt });
          }
        }
      }
      utilities = this.current.utilities
        .filter(u => u.team === actor.team || isUtilityActive(u, now))
        .map(u => ({
          id: u.id, kind: u.kind, team: u.team, side: u.side,
          position: u.position, center: u.center, radius: u.radius,
          activeAt: u.activeAt, expiresAt: u.expiresAt,
          active: isUtilityActive(u, now),
        }));
    }
    // Unplanted enemy carrier location is private. Public site knowledge is not enemy tracking.
    const bomb = this.current.bomb;
    const interaction = this.current.interaction;
    // Share only a living teammate's authoritative ongoing action. Do not expose
    // enemy interaction ownership or its timing through team coordination.
    const alliedInteraction = interaction && this.current.actors.some(a => a.id === interaction.actorId && a.team === actor.team && a.hp > 0)
      ? { actorId: interaction.actorId, kind: interaction.kind } : null;
    return structuredClone({
      time: now, round: this.current.round, phase: this.current.phase, self: actor,
      ...(this.options.formation ? { allies: this.current.actors.filter(a => a.team === actor.team).map(a => ({ id: a.id, position: a.position, hp: a.hp, bot: a.bot })), alliedInteraction } : {}),
      enemies: enemies.map(a => ({ id: a.id, team: a.team, side: a.side, position: a.position, crouch: a.input.crouch })),
      bodyVisibleIds, sounds,
      ...(revealedEnemies !== undefined ? { revealedEnemies } : {}),
      ...(utilities !== undefined ? { utilities } : {}),
      bomb: { planted: bomb.planted, position: bomb.planted || actor.side === 'attack' ? bomb.position : MAP.site, carrier: actor.side === 'attack' ? bomb.carrier : null },
    });
  }
  dispose() { if (!this.disposed) { this.physics.dispose(); this.disposed = true; } }
}

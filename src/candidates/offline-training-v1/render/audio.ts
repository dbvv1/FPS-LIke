import { MAP, type Box } from '../content/map.js';
import { getReloadSnapshot, RELOAD_STAGES, RELOAD_STAGE_META } from '../sim/reload.js';
import { SECOND, type Actor, type GameState, type Vec3, type WeaponId } from '../sim/types.js';
import { localShotResult } from './weapon.js';
import { synthesize, type Cue, type FootstepSurface } from './synth.js';
import { RelayFeedbackTracker, relayFeedbackEnabled } from './relay-feedback.js';
import { resultAudioPolicyFromSearch, resultCueUrls, settledResultCue, type ResultAudioPolicy, type ResultCue } from './result-audio.js';

/**
 * 5-tier tactical spatial mixer:
 * - Tier 1: Critical situation (plant/defuse, accelerating beacon-tick, local hurt/hit/head/kill, round-end)
 * - Tier 2: Local weapon state loop (local shot, 4-stage reload: reload-out, reload-in, reload-bolt, reload-ready)
 * - Tier 3: Tactical utility spatial awareness (smoke-bloom, smoke-fade, recon-pulse)
 * - Tier 4: Close-range enemy threat interaction (< 14m enemy shot & enemy footstep)
 * - Tier 5: Far background awareness (>= 14m shot/step, ally step/shot, remote reload; dynamically ducked & evicted first)
 */
export type MixTier = 1 | 2 | 3 | 4 | 5;

export const CLOSE_THREAT_DISTANCE = 14;
export const MAX_POLYPHONY = 12;
export const TIER_BUDGET: Readonly<Record<MixTier, number>> = Object.freeze({
  1: 4,
  2: 3,
  3: 3,
  4: 4,
  5: 3,
});

export type OcclusionProfile = {
  occluded: boolean;
  wallCount: number;
  occludedDepth: number;
  gainScale: number;
  cutoffHz: number;
};

export type SpatialMixRequest = {
  cue: Cue;
  weapon?: WeaponId;
  surface?: FootstepSurface;
  position?: Vec3;
  radius?: number;
  self?: boolean;
  enemy?: boolean;
  tier?: MixTier;
  baseVolume?: number;
  localReload?: boolean;
};

export type ActiveVoiceInfo = {
  id: number;
  tier: MixTier;
  cue: Cue;
  weapon: WeaponId;
  surface: FootstepSurface;
  distance: number;
  baseGain: number;
  gain: number;
  cutoffHz: number;
  pan: number;
  occluded: boolean;
  wallCount: number;
};

type ActiveVoice = ActiveVoiceInfo & {
  order: number;
  localReload: boolean;
  source: AudioBufferSourceNode;
  gainNode: GainNode;
  pannerNode: AudioNode;
  filterNode: BiquadFilterNode | null;
};

type CandidateVoice = {
  tier: MixTier;
  cue: Cue;
  weapon: WeaponId;
  surface: FootstepSurface;
  distance: number;
  baseGain: number;
  cutoffHz: number;
  pan: number;
  occluded: boolean;
  wallCount: number;
  localReload: boolean;
  sourcePoint?: Vec3;
  relayFallback?: CandidateVoice;
};

/** Classifies courtyard footstep acoustic material from world XZ coordinates. */
export function classifyFootstepSurface(pos: Vec3): FootstepSurface {
  const dxSite = pos.x - MAP.site.x;
  const dzSite = pos.z - MAP.site.z;
  if (Math.hypot(dxSite, dzSite) <= MAP.siteRadius + 0.25) {
    return 'metal-plinth';
  }
  if (Math.abs(pos.x) >= 10.6 || Math.abs(pos.z) >= 15.8 || (Math.abs(pos.x + 8.4) <= 2.2 && Math.abs(pos.z - 7.5) <= 3.2)) {
    return 'iron-grate';
  }
  return 'stone-paver';
}

/** Piecewise tactical distance falloff: near clarity plateau, steep mid-field gradient, smooth far taper. */
export function computeDistanceAttenuation(distance: number, radius: number): number {
  if (radius <= 0 || distance >= radius) return 0;
  if (distance <= 0) return 1;
  const r = distance / radius;
  if (r <= 0.15) return 1 - (r / 0.15) * 0.12;
  if (r <= 0.55) return 0.88 - ((r - 0.15) / 0.40) * 0.48;
  return 0.40 * Math.pow(1 - (r - 0.55) / 0.45, 1.6);
}

/** Deterministic 3D segment vs MAP.walls AABB slab test for wall occlusion low-pass & gain ducking. */
export function computeWallOcclusion(
  listener: Vec3,
  source: Vec3,
  walls: readonly Box[] = MAP.walls,
): OcclusionProfile {
  const dx = source.x - listener.x;
  const dy = source.y - listener.y;
  const dz = source.z - listener.z;
  const totalDistance = Math.hypot(dx, dy, dz);
  if (totalDistance < 0.05) {
    return { occluded: false, wallCount: 0, occludedDepth: 0, gainScale: 1, cutoffHz: 20000 };
  }
  let wallCount = 0;
  let occludedDepth = 0;
  for (let i = 0; i < walls.length; i++) {
    const wall = walls[i]!;
    let tMin = 0.02;
    let tMax = 0.98;

    const minX = wall.center.x - wall.half.x, maxX = wall.center.x + wall.half.x;
    if (Math.abs(dx) < 1e-8) {
      if (listener.x < minX || listener.x > maxX) continue;
    } else {
      let t1 = (minX - listener.x) / dx, t2 = (maxX - listener.x) / dx;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin >= tMax) continue;
    }

    const minY = wall.center.y - wall.half.y, maxY = wall.center.y + wall.half.y;
    if (Math.abs(dy) < 1e-8) {
      if (listener.y < minY || listener.y > maxY) continue;
    } else {
      let t1 = (minY - listener.y) / dy, t2 = (maxY - listener.y) / dy;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin >= tMax) continue;
    }

    const minZ = wall.center.z - wall.half.z, maxZ = wall.center.z + wall.half.z;
    if (Math.abs(dz) < 1e-8) {
      if (listener.z < minZ || listener.z > maxZ) continue;
    } else {
      let t1 = (minZ - listener.z) / dz, t2 = (maxZ - listener.z) / dz;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      if (t1 > tMin) tMin = t1;
      if (t2 < tMax) tMax = t2;
      if (tMin >= tMax) continue;
    }

    wallCount++;
    occludedDepth += (tMax - tMin) * totalDistance;
  }

  if (wallCount === 0) {
    const airCutoff = Math.round(20000 - 5500 * Math.min(1, totalDistance / 40));
    return { occluded: false, wallCount: 0, occludedDepth: 0, gainScale: 1, cutoffHz: airCutoff };
  }
  const gainScale = Math.max(0.22, Math.pow(0.54, wallCount) * Math.exp(-0.07 * occludedDepth));
  const cutoffHz = Math.max(
    450,
    Math.round(2350 / (1 + 0.88 * wallCount + 0.20 * occludedDepth + 0.025 * totalDistance)),
  );
  return { occluded: true, wallCount, occludedDepth, gainScale, cutoffHz };
}

export function classifySoundTier(cue: Cue, self: boolean, enemy: boolean, distance: number): MixTier {
  if (
    cue === 'relay-confirm' ||
    cue === 'plant' ||
    cue === 'defuse' ||
    cue === 'beacon-tick' ||
    cue === 'hit' ||
    cue === 'head' ||
    cue === 'kill' ||
    cue === 'hurt' ||
    cue === 'round-end'
  ) {
    return 1;
  }
  if (
    self &&
    (cue === 'relay-start' || cue === 'relay-cancel' || cue === 'shot' ||
      cue === 'reload-out' ||
      cue === 'reload-in' ||
      cue === 'reload-bolt' ||
      cue === 'bolt' ||
      cue === 'reload-ready')
  ) {
    return 2;
  }
  if (cue === 'smoke-bloom' || cue === 'smoke-fade' || cue === 'recon-pulse') {
    return 3;
  }
  if (!self && enemy && (cue === 'shot' || cue === 'step') && distance < CLOSE_THREAT_DISTANCE) {
    return 4;
  }
  return 5;
}

/** Accelerating bomb countdown cadence: 1.0s at 25s remaining down to 0.11s right before detonation. */
export function beaconTickInterval(remainingSeconds: number): number {
  const clamped = Math.max(0, Math.min(1, remainingSeconds / 25));
  return Math.max(0.11, Math.min(1.0, 0.11 + 0.89 * Math.pow(clamped, 1.35)));
}

function defaultCueRadius(cue: Cue): number {
  if (cue === 'plant' || cue === 'defuse') return 50;
  if (cue === 'shot') return 40;
  if (cue === 'beacon-tick') return 38;
  if (cue === 'recon-pulse') return 26;
  if (cue === 'smoke-bloom' || cue === 'smoke-fade') return 24;
  if (cue === 'step') return 13;
  return 9;
}

function defaultBaseVolume(cue: Cue, self: boolean, tier: MixTier): number {
  if (tier === 1) {
    if (cue === 'hit' || cue === 'head' || cue === 'kill') return 0.14;
    if (cue === 'hurt') return 0.24;
    if (cue === 'round-end') return 0.22;
    if (cue === 'beacon-tick') return 0.24;
    return self ? 0.28 : 0.24;
  }
  if (tier === 2) return cue === 'shot' ? 0.35 : 0.19;
  if (tier === 3) return cue === 'recon-pulse' ? 0.22 : 0.20;
  if (tier === 4) return cue === 'shot' ? 0.22 : 0.18;
  return self ? 0.18 : cue === 'shot' ? 0.13 : 0.11;
}

export class Soundscape {
  private context: AudioContext | null = null;
  private relayFeedback?: RelayFeedbackTracker;
  private relayPaused = false;
  private relayMaster: GainNode | null = null;
  private relayCapture: MediaStreamAudioDestinationNode | null = null;
  private lastSound = -1;
  private shotCount = 0;
  private round = 0;
  private reloadEnd: number | null = null;
  private reloadWeapon: WeaponId | null = null;
  private reloadStage = -1;
  private lastHp: number | null = null;
  private lastInteractionKey = '';
  private nextBeaconTickAt: number | null = null;
  private seenUtilityActive = new Set<number>();
  private activeSmokes = new Map<number, Vec3>();
  private nextReconPulseAt = new Map<number, number>();
  private buffers = new Map<string, AudioBuffer>();
  private voices = new Map<number, ActiveVoice>();
  private resultVoices = new Set<{ source: AudioBufferSourceNode; gain: GainNode }>();
  private queuedRequests: SpatialMixRequest[] = [];
  private nextVoiceId = 1;
  private nextOrder = 1;
  private active = true;
  private disposed = false;
  private resultSeen: string | null = null;
  private resultBuffers = new Map<ResultCue, AudioBuffer>();
  private resultLoading: Promise<void> | null = null;
  private resultAbort: AbortController | null = null;
  private resultLoadFailed = false;
  private resultDecision: 'none' | 'inactive' | 'not-ready' | 'combat' | 'played' = 'none';
  private droppedByTier: Record<MixTier, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  private preemptedByTier: Record<MixTier, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  readonly history: { cue: Cue; weapon: WeaponId; time: number }[] = [];

  constructor(private readonly resultPolicy: ResultAudioPolicy = resultAudioPolicyFromSearch(globalThis.location?.search ?? ''),
    relayAV = relayFeedbackEnabled(globalThis.location?.search ?? '')) {
    if (relayAV) this.relayFeedback = new RelayFeedbackTracker();
  }

  /** Optional future game-only recorder source, downstream of the same mute
   * gain as the speaker. Merely exposing a track is not an A/V recording test. */
  get relayMixedAudioStream() { return this.relayCapture?.stream ?? null; }
  private relayOutput(context: AudioContext): AudioNode { return this.relayMaster ?? context.destination; }
  private ensureRelayMaster(context: AudioContext) {
    if (!this.relayFeedback || this.relayMaster) return;
    const master = context.createGain();
    master.gain.value = this.enabled ? 1 : 0;
    master.connect(context.destination);
    this.relayMaster = master;
    if (typeof context.createMediaStreamDestination === 'function') {
      try {
        this.relayCapture = context.createMediaStreamDestination();
        master.connect(this.relayCapture);
      } catch {
        for (const track of this.relayCapture?.stream.getTracks() ?? []) track.stop();
        this.relayCapture = null;
      }
    }
  }
  private stopRelayVoices() {
    let stopped = false;
    for (const voice of [...this.voices.values()]) {
      if (voice.cue !== 'relay-start' && voice.cue !== 'relay-cancel' && voice.cue !== 'relay-confirm') continue;
      this.voices.delete(voice.id);
      voice.source.onended = null;
      try { voice.source.stop(); } catch { /* already stopped */ }
      this.disconnectVoice(voice); stopped = true;
    }
    if (stopped) this.applyDynamicDucking();
  }
  pauseRelayFeedback() {
    if (!this.relayFeedback) return;
    this.relayPaused = true;
    this.relayFeedback.reset();
    this.stopRelayVoices();
  }
  resumeRelayFeedback(state: GameState, player: Actor) {
    if (!this.relayFeedback) return;
    if (state.round !== this.round) { this.reset(); this.round = state.round; }
    this.relayPaused = false;
    this.relayFeedback.seed(state, player);
    this.lastSound = Math.max(this.lastSound, state.soundSequence - 1);
    this.lastInteractionKey = state.interaction ? `${state.interaction.actorId}:${state.interaction.kind}:${state.interaction.since}` : '';
  }

  get resultAudioState() {
    return { policy: this.resultPolicy, ready: this.resultBuffers.size === 2, loadFailed: this.resultLoadFailed, decision: this.resultDecision };
  }

  get enabled() { return this.active; }
  set enabled(value: boolean) {
    this.active = value;
    if (this.relayMaster) this.relayMaster.gain.value = value ? 1 : 0;
    if (!value) this.stopAllVoices();
  }

  get diagnostics() {
    const activeByTier: Record<MixTier, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const activeVoices: ActiveVoiceInfo[] = [];
    for (const v of this.voices.values()) {
      activeByTier[v.tier]++;
      activeVoices.push({
        id: v.id,
        tier: v.tier,
        cue: v.cue,
        weapon: v.weapon,
        surface: v.surface,
        distance: v.distance,
        baseGain: v.baseGain,
        gain: v.gain,
        cutoffHz: v.cutoffHz,
        pan: v.pan,
        occluded: v.occluded,
        wallCount: v.wallCount,
      });
    }
    return {
      activeCount: this.voices.size,
      maxPolyphony: MAX_POLYPHONY,
      tierBudget: TIER_BUDGET,
      activeByTier,
      droppedByTier: { ...this.droppedByTier },
      preemptedByTier: { ...this.preemptedByTier },
      voices: activeVoices,
    };
  }

  async unlock() {
    if (!this.enabled || this.disposed) return;
    this.context ??= new AudioContext();
    const context = this.context;
    if (context.state === 'suspended') await context.resume();
    if (this.disposed || this.context !== context) return;
    this.ensureRelayMaster(context);
    if (this.resultPolicy === 'result-cues-v1') await this.loadResultCues(context);
  }

  /** Queues a tactical utility cue (e.g. smoke-bloom, smoke-fade, recon-pulse) for the next frame mix. */
  queueTacticalCue(cue: Cue, position: Vec3, radius = defaultCueRadius(cue), weapon: WeaponId = 'rifle') {
    this.queuedRequests.push({ cue, position, radius, weapon, self: false, enemy: false });
  }

  /** Immediately mixes a batch of spatial/tactical sound requests against the listener state. */
  mixBatch(requests: readonly SpatialMixRequest[], player: Actor, yaw: number, walls: readonly Box[] = MAP.walls) {
    if (this.disposed || !this.enabled || !this.context || this.context.state !== 'running' || requests.length === 0) return;
    this.syncListenerOrientation(player, yaw);
    const candidates: CandidateVoice[] = [];
    for (let i = 0; i < requests.length; i++) {
      const candidate = this.buildCandidate(requests[i]!, player, yaw, walls);
      if (candidate) candidates.push(candidate);
    }
    this.commitCandidates(candidates, 0);
  }

  private syncListenerOrientation(player: Actor, yaw: number) {
    const listener = (this.context as (AudioContext & { listener?: AudioListener }) | null)?.listener;
    if (!listener) return;
    const lx = player.position.x;
    const ly = player.position.y + (player.input?.crouch ? 1.05 : 1.55);
    const lz = -player.position.z;
    const fx = Math.sin(yaw);
    const fz = -Math.cos(yaw);
    if (listener.positionX && listener.forwardX && listener.upY) {
      listener.positionX.value = lx;
      listener.positionY.value = ly;
      listener.positionZ.value = lz;
      listener.forwardX.value = fx;
      listener.forwardY.value = 0;
      listener.forwardZ.value = fz;
      listener.upX.value = 0;
      listener.upY.value = 1;
      listener.upZ.value = 0;
    } else if (typeof listener.setPosition === 'function' && typeof listener.setOrientation === 'function') {
      listener.setPosition(lx, ly, lz);
      listener.setOrientation(fx, 0, fz, 0, 1, 0);
    }
  }

  update(state: GameState, player: Actor, yaw: number, audibleIds: number[]) {
    if (this.disposed) return;
    if (state.round !== this.round) {
      this.reset();
      this.round = state.round;
    }

    // Consume even muted/unready, just like the existing result and sound
    // cursors. Stopping the prior short local cue prevents stale overlap.
    const relayEvent = this.relayFeedback?.advance(state, player).cue;
    const relayCue = this.relayPaused ? null : relayEvent;
    if (this.relayFeedback && (relayCue || state.phase !== 'live' || player.hp <= 0)) this.stopRelayVoices();

    const result = this.resultPolicy === 'result-cues-v1' ? settledResultCue(state, player) : null;
    const freshResult = result && result.key !== this.resultSeen ? result : null;
    // Consume even when muted or unready. Never replay a stale result after unlock.
    if (freshResult) this.resultSeen = freshResult.key;

    const freshStart = this.lastSound;
    const prevShotCount = this.shotCount;
    this.lastSound = state.soundSequence - 1;
    this.shotCount = state.shots.length;

    const snap = state.phase === 'live' && player.hp > 0 ? getReloadSnapshot(player.reload, state.time) : null;
    const previousEnd = this.reloadEnd, previousWeapon = this.reloadWeapon, previousStage = this.reloadStage;
    const interrupted = previousEnd !== null && state.time < previousEnd && (!snap || snap.end !== previousEnd || snap.weapon !== previousWeapon);
    if (interrupted) this.stopLocalReloadVoices();
    this.reloadEnd = snap?.end ?? null;
    this.reloadWeapon = snap?.weapon ?? null;
    this.reloadStage = snap?.stageIndex ?? -1;

    let ownReloadId: number | undefined;
    if (snap) {
      for (let i = state.sounds.length - 1; i >= 0; i--) {
        const event = state.sounds[i]!;
        if (event.id <= freshStart) break;
        if (event.actorId === player.id && event.kind === 'reload' && event.time >= snap.start && event.time <= state.time) {
          ownReloadId = event.id;
          break;
        }
      }
    }

    const previousHp = this.lastHp;
    this.lastHp = player.hp;
    const tookDamage = previousHp !== null && player.hp < previousHp;

    const interactionKey = state.interaction ? `${state.interaction.actorId}:${state.interaction.kind}:${state.interaction.since}` : '';
    const defuseStarted = interactionKey !== '' && interactionKey !== this.lastInteractionKey && state.interaction?.kind === 'defuse';
    this.lastInteractionKey = interactionKey;

    let emitBeaconTick = false;
    if (state.bomb.planted && state.phase === 'live' && state.bomb.explodeAt !== null) {
      if (this.nextBeaconTickAt === null || state.time >= this.nextBeaconTickAt) {
        emitBeaconTick = true;
        const remainingSec = Math.max(0, (state.bomb.explodeAt - state.time) / SECOND);
        this.nextBeaconTickAt = state.time + Math.round(beaconTickInterval(remainingSec) * SECOND);
      }
    } else {
      this.nextBeaconTickAt = null;
    }

    // Track live tactical utility bloom/pulse/fade transitions across simulation ticks
    const liveUtilityCues: SpatialMixRequest[] = [];
    const currentUtilities = state.utilities;
    if (currentUtilities) {
      const stillActiveSmokes = new Set<number>();
      const stillActiveRecons = new Set<number>();
      for (let i = 0; i < currentUtilities.length; i++) {
        const u = currentUtilities[i]!;
        if (u.activeAt <= state.time && state.time < u.expiresAt) {
          if (u.kind === 'smoke') {
            stillActiveSmokes.add(u.id);
            if (!this.seenUtilityActive.has(u.id)) {
              this.seenUtilityActive.add(u.id);
              this.activeSmokes.set(u.id, u.position);
              liveUtilityCues.push({ cue: 'smoke-bloom', position: u.position, radius: 24, weapon: player.weapon, tier: 3 });
            }
          } else {
            stillActiveRecons.add(u.id);
            const nextPulse = this.nextReconPulseAt.get(u.id);
            if (nextPulse === undefined || state.time >= nextPulse) {
              this.seenUtilityActive.add(u.id);
              this.nextReconPulseAt.set(u.id, state.time + SECOND);
              liveUtilityCues.push({ cue: 'recon-pulse', position: u.position, radius: 26, weapon: player.weapon, tier: 3 });
            }
          }
        }
      }
      for (const [smokeId, pos] of this.activeSmokes) {
        if (!stillActiveSmokes.has(smokeId)) {
          this.activeSmokes.delete(smokeId);
          if (state.phase === 'live') {
            liveUtilityCues.push({ cue: 'smoke-fade', position: pos, radius: 24, weapon: player.weapon, tier: 3 });
          }
        }
      }
      for (const reconId of this.nextReconPulseAt.keys()) {
        if (!stillActiveRecons.has(reconId)) this.nextReconPulseAt.delete(reconId);
      }
    }

    const queued = this.queuedRequests;
    if (!this.enabled || !this.context || this.context.state !== 'running') {
      queued.length = 0;
      if (freshResult) this.resultDecision = 'inactive';
      return;
    }

    const candidates: CandidateVoice[] = [];
    for (let i = 0; i < state.sounds.length; i++) {
      const event = state.sounds[i]!;
      if (event.id <= freshStart) continue;
      const self = event.actorId === player.id;
      if (self && event.kind === 'reload' && event.id !== ownReloadId) continue;

      let sourceActor: Actor | undefined;
      for (let j = 0; j < state.actors.length; j++) {
        if (state.actors[j]!.id === event.actorId) { sourceActor = state.actors[j]!; break; }
      }
      const friendly = !self && sourceActor !== undefined && sourceActor.team === player.team;
      // Strict fog-of-war gate: non-friendly actors must be authorized in audibleIds.
      if (!self && !friendly && !audibleIds.includes(event.id)) continue;

      let weapon: WeaponId = sourceActor?.weapon ?? 'rifle';
      if (event.kind === 'shot') {
        for (let j = state.shots.length - 1; j >= 0; j--) {
          const s = state.shots[j]!;
          if (s.actorId === event.actorId && s.time === event.time) { weapon = s.weapon; break; }
        }
      }
      const relayConfirm = this.relayFeedback && !this.relayPaused && self && player.hp > 0 && event.kind === 'plant' && state.phase === 'live';
      if (relayConfirm) this.stopRelayVoices();
      const cue: Cue = event.kind === 'reload' ? 'reload-out' : event.kind;
      const candidate = this.buildCandidate(
        {
          cue,
          weapon,
          position: event.position,
          radius: event.radius,
          self,
          enemy: !self && !friendly,
          localReload: self && event.kind === 'reload',
        },
        player,
        yaw,
        MAP.walls,
      );
      if (candidate) {
        if (friendly && candidate.occluded && candidate.distance > event.radius * 0.55) continue;
        candidates.push(relayConfirm ? { ...candidate, cue: 'relay-confirm', relayFallback: candidate } : candidate);
      }
    }

    if (snap && previousEnd === snap.end && previousWeapon === snap.weapon && snap.stageIndex > previousStage) {
      for (let stage = Math.max(1, previousStage + 1) as 1 | 2 | 3; stage <= snap.stageIndex; stage = (stage + 1) as 1 | 2 | 3) {
        const cue = RELOAD_STAGE_META[RELOAD_STAGES[stage]!].cue;
        const c = this.buildCandidate(
          { cue, weapon: snap.weapon, self: true, tier: 2, baseVolume: stage === 3 ? 0.16 : 0.19, localReload: true },
          player,
          yaw,
          MAP.walls,
        );
        if (c) candidates.push(c);
      }
    }

    for (let i = prevShotCount; i < state.shots.length; i++) {
      const shot = state.shots[i]!;
      if (shot.actorId !== player.id) continue;
      const resultShot = localShotResult(state, player, shot);
      if (resultShot && (resultShot.kind === 'body' || resultShot.kind === 'head' || resultShot.kind === 'kill')) {
        const hitCue: Cue = resultShot.kind === 'body' ? 'hit' : resultShot.kind;
        const c = this.buildCandidate({ cue: hitCue, weapon: player.weapon, self: true, tier: 1, baseVolume: 0.14 }, player, yaw, MAP.walls);
        if (c) candidates.push(c);
      }
    }

    if (tookDamage) {
      const c = this.buildCandidate({ cue: 'hurt', weapon: player.weapon, self: true, tier: 1, baseVolume: 0.24 }, player, yaw, MAP.walls);
      if (c) candidates.push(c);
    }

    const replacesDefuse = relayCue === 'relay-start' && defuseStarted && state.interaction?.actorId === player.id;
    if (relayCue && !replacesDefuse) {
      const c = this.buildCandidate({ cue: relayCue, weapon: player.weapon, self: true, tier: 2, baseVolume: relayCue === 'relay-start' ? .17 : .15 }, player, yaw, MAP.walls);
      if (c) candidates.push(c);
    }
    if (defuseStarted) {
      const selfDefuse = state.interaction?.actorId === player.id;
      const c = this.buildCandidate(
        { cue: 'defuse', weapon: player.weapon, position: state.bomb.position, radius: 50, self: selfDefuse, tier: 1 },
        player,
        yaw,
        MAP.walls,
      );
      if (c) candidates.push(replacesDefuse ? { ...c, cue: 'relay-start', relayFallback: c } : c);
    }

    if (emitBeaconTick) {
      const c = this.buildCandidate(
        { cue: 'beacon-tick', weapon: player.weapon, position: state.bomb.position, radius: 38, self: false, tier: 1 },
        player,
        yaw,
        MAP.walls,
      );
      if (c) candidates.push(c);
    }

    for (let i = 0; i < liveUtilityCues.length; i++) {
      const c = this.buildCandidate(liveUtilityCues[i]!, player, yaw, MAP.walls);
      if (c) candidates.push(c);
    }

    if (queued.length > 0) {
      for (let i = 0; i < queued.length; i++) {
        const c = this.buildCandidate(queued[i]!, player, yaw, MAP.walls);
        if (c) candidates.push(c);
      }
      queued.length = 0;
    }

    if (candidates.length > 0) {
      this.syncListenerOrientation(player, yaw);
      this.commitCandidates(candidates, state.time);
    }
    if (freshResult) this.playResult(freshResult.cue);
  }

  private async loadResultCues(context: AudioContext) {
    if (this.resultBuffers.size === 2) return;
    if (this.resultLoading) return this.resultLoading;
    const controller = new AbortController();
    this.resultAbort = controller;
    this.resultLoadFailed = false;
    this.resultLoading = Promise.allSettled((Object.entries(resultCueUrls) as [ResultCue, string][]).map(async ([cue, url]) => {
      if (this.resultBuffers.has(cue)) return;
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error('Round audio unavailable');
      const bytes = await response.arrayBuffer();
      if (this.disposed || this.context !== context) return;
      const buffer = await context.decodeAudioData(bytes);
      if (!this.disposed && this.context === context) this.resultBuffers.set(cue, buffer);
    })).then(results => {
      if (!this.disposed) this.resultLoadFailed = results.some(result => result.status === 'rejected');
    }).finally(() => {
      this.resultLoading = null;
      if (this.resultAbort === controller) this.resultAbort = null;
    });
    return this.resultLoading;
  }

  private playResult(cue: ResultCue) {
    const context = this.context!, buffer = this.resultBuffers.get(cue);
    if (!buffer) { this.resultDecision = 'not-ready'; return; }
    // Do not duck, delay or replace gunfire/hit feedback. This optional cue loses.
    if (this.voices.size > 0 || this.resultVoices.size > 0) { this.resultDecision = 'combat'; return; }
    let source: AudioBufferSourceNode | null = null, gain: GainNode | null = null;
    try {
      source = context.createBufferSource(); gain = context.createGain();
      source.buffer = buffer; gain.gain.value = 0.18;
      source.connect(gain).connect(this.relayOutput(context));
      const entry = { source, gain };
      this.resultVoices.add(entry);
      source.onended = () => {
        if (this.resultVoices.delete(entry)) {
          entry.source.disconnect();
          entry.gain.disconnect();
        }
      };
      source.start();
      this.resultDecision = 'played';
    } catch {
      if (source) source.disconnect();
      gain?.disconnect();
      this.resultDecision = 'inactive';
    }
  }

  private buildCandidate(
    req: SpatialMixRequest,
    player: Actor,
    yaw: number,
    walls: readonly Box[],
  ): CandidateVoice | null {
    const self = req.self ?? !req.position;
    const weapon = req.weapon ?? player.weapon;
    const surface: FootstepSurface = req.surface ?? (req.cue === 'step' ? classifyFootstepSurface(req.position ?? player.position) : 'stone-paver');
    const localReload = Boolean(req.localReload);
    if (self || !req.position) {
      const tier = req.tier ?? classifySoundTier(req.cue, true, false, 0);
      const baseGain = req.baseVolume ?? defaultBaseVolume(req.cue, true, tier);
      return {
        tier,
        cue: req.cue,
        weapon,
        surface,
        distance: 0,
        baseGain,
        cutoffHz: 20000,
        pan: 0,
        occluded: false,
        wallCount: 0,
        localReload,
      };
    }

    const radius = req.radius ?? defaultCueRadius(req.cue);
    const dx = req.position.x - player.position.x;
    const dz = req.position.z - player.position.z;
    const distance = Math.hypot(dx, dz);
    if (distance > radius) return null;

    const listenerEar: Vec3 = {
      x: player.position.x,
      y: player.position.y + (player.input?.crouch ? 1.05 : 1.55),
      z: player.position.z,
    };
    const sourceHeight = req.cue === 'step' ? 0.35 : req.cue === 'beacon-tick' ? 0.45 : 1.1;
    const sourcePoint: Vec3 = {
      x: req.position.x,
      y: req.position.y + sourceHeight,
      z: req.position.z,
    };

    const occlusion = computeWallOcclusion(listenerEar, sourcePoint, walls);
    const falloff = computeDistanceAttenuation(distance, radius);
    if (falloff <= 0.001) return null;

    const enemy = req.enemy ?? false;
    const tier = req.tier ?? classifySoundTier(req.cue, false, enemy, distance);
    const baseVolume = req.baseVolume ?? defaultBaseVolume(req.cue, false, tier);
    const baseGain = baseVolume * falloff * occlusion.gainScale;
    if (baseGain <= 0.0005) return null;

    const angle = Math.atan2(dx, dz) - yaw;
    const pan = distance < 0.15 ? 0 : Math.max(-1, Math.min(1, Math.sin(angle)));
    return {
      tier,
      cue: req.cue,
      weapon,
      surface,
      distance,
      baseGain,
      cutoffHz: occlusion.cutoffHz,
      pan,
      occluded: occlusion.occluded,
      wallCount: occlusion.wallCount,
      localReload,
      sourcePoint,
    };
  }

  private commitCandidates(candidates: CandidateVoice[], simTime: number) {
    // Priority sort: Tier 1..5 ascending -> closer distance first -> direct LOS before occluded.
    candidates.sort((a, b) => a.tier - b.tier || a.distance - b.distance || Number(a.occluded) - Number(b.occluded));

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i]!;
      if (candidate.cue.startsWith('relay-')) {
        let started = false;
        // Replacements retain priority and gain; no duplicate old cue.
        if (this.acquireSlot(candidate)) {
          try { this.startVoice(candidate, simTime); started = true; }
          catch { /* failed optional source; fall back when an old cue exists */ }
        }
        if (!started && candidate.relayFallback && this.acquireSlot(candidate.relayFallback)) {
          this.startVoice(candidate.relayFallback, simTime); started = true;
        }
        if (!started) this.droppedByTier[candidate.tier]++;
      } else {
        if (!this.acquireSlot(candidate)) {
          this.droppedByTier[candidate.tier]++;
          continue;
        }
        this.startVoice(candidate, simTime);
      }
    }
    this.applyDynamicDucking();
  }

  private acquireSlot(candidate: CandidateVoice): boolean {
    let sameTierCount = 0;
    let weakestSameTier: ActiveVoice | null = null;
    for (const v of this.voices.values()) {
      if (v.tier === candidate.tier) {
        sameTierCount++;
        if (
          !weakestSameTier ||
          v.distance > weakestSameTier.distance ||
          (v.distance === weakestSameTier.distance && v.order < weakestSameTier.order)
        ) {
          weakestSameTier = v;
        }
      }
    }

    const tierCap = TIER_BUDGET[candidate.tier];
    if (sameTierCount >= tierCap) {
      if (
        weakestSameTier &&
        (candidate.tier <= 2 || candidate.distance + 0.05 < weakestSameTier.distance)
      ) {
        this.evictVoice(weakestSameTier);
      } else {
        return false;
      }
    }

    if (this.voices.size >= MAX_POLYPHONY) {
      let worst: ActiveVoice | null = null;
      for (const v of this.voices.values()) {
        if (
          !worst ||
          v.tier > worst.tier ||
          (v.tier === worst.tier && v.distance > worst.distance) ||
          (v.tier === worst.tier && v.distance === worst.distance && v.order < worst.order)
        ) {
          worst = v;
        }
      }
      if (
        worst &&
        (worst.tier > candidate.tier ||
          (worst.tier === candidate.tier && (candidate.tier <= 2 || worst.distance > candidate.distance + 0.05)))
      ) {
        this.evictVoice(worst);
      } else {
        return false;
      }
    }
    return true;
  }

  private evictVoice(voice: ActiveVoice) {
    this.preemptedByTier[voice.tier]++;
    this.voices.delete(voice.id);
    voice.source.onended = null;
    try { voice.source.stop(); } catch { /* ignore already stopped */ }
    this.disconnectVoice(voice);
  }

  private stopLocalReloadVoices() {
    for (const voice of [...this.voices.values()]) {
      if (!voice.localReload) continue;
      this.voices.delete(voice.id);
      voice.source.onended = null;
      try { voice.source.stop(); } catch { /* ignore */ }
      this.disconnectVoice(voice);
    }
  }

  private disconnectVoice(voice: ActiveVoice) {
    voice.source.disconnect();
    voice.filterNode?.disconnect();
    voice.gainNode.disconnect();
    voice.pannerNode.disconnect();
  }

  private computeDuckFactor(tier: MixTier, hasTier12: boolean, hasTier34: boolean): number {
    if (tier <= 2) return 1;
    if (tier === 3) return hasTier12 ? 0.82 : 1;
    if (tier === 4) return hasTier12 ? 0.80 : 1;
    if (hasTier12) return 0.42;
    if (hasTier34) return 0.58;
    return 0.85;
  }

  private applyDynamicDucking() {
    let hasTier12 = false;
    let hasTier34 = false;
    for (const v of this.voices.values()) {
      if (v.tier <= 2) hasTier12 = true;
      else if (v.tier <= 4) hasTier34 = true;
    }
    for (const v of this.voices.values()) {
      const ducked = v.baseGain * this.computeDuckFactor(v.tier, hasTier12, hasTier34);
      v.gain = ducked;
      v.gainNode.gain.value = ducked;
    }
  }

  private startVoice(candidate: CandidateVoice, simTime: number) {
    const c = this.context!;
    const key = `${candidate.cue}:${candidate.weapon}:${candidate.surface}`;
    let buffer = this.buffers.get(key);
    if (!buffer) {
      const samples = synthesize(candidate.cue, candidate.weapon, c.sampleRate, candidate.surface);
      buffer = c.createBuffer(1, samples.length, c.sampleRate);
      buffer.copyToChannel(samples, 0);
      this.buffers.set(key, buffer);
    }

    const source = c.createBufferSource();
    const gainNode = c.createGain();
    let pannerNode: AudioNode;
    if (candidate.sourcePoint && typeof c.createPanner === 'function') {
      const hrtf = c.createPanner();
      hrtf.panningModel = 'HRTF';
      hrtf.distanceModel = 'linear';
      hrtf.refDistance = 1;
      hrtf.maxDistance = 10000;
      hrtf.rolloffFactor = 0;
      const sx = candidate.sourcePoint.x;
      const sy = candidate.sourcePoint.y;
      const sz = -candidate.sourcePoint.z;
      if (hrtf.positionX) {
        hrtf.positionX.value = sx;
        hrtf.positionY.value = sy;
        hrtf.positionZ.value = sz;
      } else if (typeof hrtf.setPosition === 'function') {
        hrtf.setPosition(sx, sy, sz);
      }
      pannerNode = hrtf;
    } else {
      const sp = c.createStereoPanner();
      sp.pan.value = candidate.pan;
      pannerNode = sp;
    }
    const filterNode = typeof c.createBiquadFilter === 'function' ? c.createBiquadFilter() : null;

    source.buffer = buffer;
    if (source.playbackRate) {
      const slot = ((this.nextOrder * 3 + 1) % 5) - 2; // coprime shuffle in {-2,-1,0,1,2}
      const jitter = candidate.cue === 'step' ? 0.018 : (candidate.cue === 'shot' || candidate.cue.startsWith('reload')) ? 0.009 : 0.004;
      source.playbackRate.value = 1 + slot * jitter;
    }
    gainNode.gain.value = candidate.baseGain;
    if (filterNode) {
      filterNode.type = 'lowpass';
      filterNode.frequency.value = candidate.cutoffHz;
      filterNode.Q.value = 0.707;
      source.connect(filterNode).connect(gainNode).connect(pannerNode).connect(this.relayOutput(c));
    } else {
      source.connect(gainNode).connect(pannerNode).connect(this.relayOutput(c));
    }

    const id = this.nextVoiceId++;
    const voice: ActiveVoice = {
      id,
      order: this.nextOrder++,
      tier: candidate.tier,
      cue: candidate.cue,
      weapon: candidate.weapon,
      surface: candidate.surface,
      distance: candidate.distance,
      baseGain: candidate.baseGain,
      gain: candidate.baseGain,
      cutoffHz: candidate.cutoffHz,
      pan: candidate.pan,
      occluded: candidate.occluded,
      wallCount: candidate.wallCount,
      localReload: candidate.localReload,
      source,
      gainNode,
      pannerNode,
      filterNode,
    };
    this.voices.set(id, voice);
    source.onended = () => {
      if (this.voices.delete(id)) {
        this.disconnectVoice(voice);
        this.applyDynamicDucking();
      }
    };
    try { source.start(); }
    catch(error) {
      this.voices.delete(id);
      source.onended = null;
      this.disconnectVoice(voice);
      throw error;
    }
    this.history.push({ cue: candidate.cue, weapon: candidate.weapon, time: simTime });
  }

  private stopAllVoices() {
    for (const voice of this.voices.values()) {
      voice.source.onended = null;
      try { voice.source.stop(); } catch { /* ignore */ }
      this.disconnectVoice(voice);
    }
    this.voices.clear();
    for (const entry of [...this.resultVoices]) {
      this.resultVoices.delete(entry);
      entry.source.onended = null;
      try { entry.source.stop(); } catch { /* ignore */ }
      entry.source.disconnect();
      entry.gain.disconnect();
    }
  }

  reset() {
    this.stopAllVoices();
    this.relayFeedback?.reset();
    this.queuedRequests.length = 0;
    this.history.length = 0;
    this.lastSound = -1;
    this.shotCount = 0;
    this.reloadEnd = null;
    this.reloadWeapon = null;
    this.reloadStage = -1;
    this.lastHp = null;
    this.lastInteractionKey = '';
    this.nextBeaconTickAt = null;
    this.seenUtilityActive.clear();
    this.activeSmokes.clear();
    this.nextReconPulseAt.clear();
    this.resultSeen = null;
    this.resultDecision = 'none';
    this.droppedByTier = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    this.preemptedByTier = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.resultAbort?.abort();
    this.resultAbort = null;
    this.reset();
    this.buffers.clear();
    this.resultBuffers.clear();
    this.relayMaster?.disconnect();
    this.relayMaster = null;
    for (const track of this.relayCapture?.stream.getTracks() ?? []) track.stop();
    this.relayCapture = null;
    void this.context?.close().catch(() => {});
    this.context = null;
  }
}

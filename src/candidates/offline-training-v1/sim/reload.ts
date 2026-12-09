import { freeze } from '../content/freeze.js';
import { WEAPONS } from '../content/weapons.js';
import { SUBTICKS, type Actor, type WeaponId } from './types.js';

export const RELOAD_STAGES = freeze(['MAG_OUT', 'MAG_INSERT', 'BOLT_RACK', 'READY'] as const);
export type ReloadStage = (typeof RELOAD_STAGES)[number];
export type ReloadStageCue = 'reload-out' | 'reload-in' | 'reload-bolt' | 'reload-ready';
export type ActiveReload = { weapon: WeaponId; end: number };

export const SWITCH_RAISE_TICKS = 12;
export const SPRINT_RAISE_TICKS = 10;
export const SPRINT_SPEED = 6.0;

export type WeaponReloadStageSpan = {
  readonly stage: ReloadStage;
  readonly startTick: number;
  readonly endTick: number;
  readonly startSubtick: number;
  readonly endSubtick: number;
};

export type WeaponReloadTiming = {
  readonly weapon: WeaponId;
  readonly totalTicks: number;
  readonly totalSubticks: number;
  readonly stages: readonly [
    WeaponReloadStageSpan,
    WeaponReloadStageSpan,
    WeaponReloadStageSpan,
    WeaponReloadStageSpan,
  ];
};

function makeTiming(
  weapon: WeaponId,
  boundariesTicks: readonly [number, number, number, number, number],
): WeaponReloadTiming {
  const totalTicks = WEAPONS[weapon].reload;
  if (boundariesTicks[0] !== 0 || boundariesTicks[4] !== totalTicks) {
    throw new Error(`Reload stage boundaries for ${weapon} must span [0, ${totalTicks}]`);
  }
  const stages = RELOAD_STAGES.map((stage, i) => {
    const startTick = boundariesTicks[i]!;
    const endTick = boundariesTicks[i + 1]!;
    if (!Number.isInteger(startTick) || !Number.isInteger(endTick) || endTick <= startTick) {
      throw new Error(`Invalid reload stage boundary for ${weapon}:${stage}`);
    }
    return {
      stage,
      startTick,
      endTick,
      startSubtick: startTick * SUBTICKS,
      endSubtick: endTick * SUBTICKS,
    };
  }) as unknown as WeaponReloadTiming['stages'];
  return {
    weapon,
    totalTicks,
    totalSubticks: totalTicks * SUBTICKS,
    stages,
  };
}

// Exact tick/subtick 4-stage schedules preserving WEAPONS[id].reload total duration:
// - rifle:  114 ticks (114,000 subticks) = 48 + 38 + 16 + 12
// - pistol:  84 ticks  (84,000 subticks) = 35 + 28 + 12 +  9
export const RELOAD_TIMINGS = freeze({
  rifle: makeTiming('rifle', [0, 48, 86, 102, 114]),
  pistol: makeTiming('pistol', [0, 35, 63, 75, 84]),
} satisfies Record<WeaponId, WeaponReloadTiming>);

export const RELOAD_STAGE_META = freeze({
  MAG_OUT: { index: 0, orderLabel: '1/4', shortLabel: '卸匣', hudLabel: '卸匣 1/4', cue: 'reload-out' },
  MAG_INSERT: { index: 1, orderLabel: '2/4', shortLabel: '插匣', hudLabel: '插匣 2/4', cue: 'reload-in' },
  BOLT_RACK: { index: 2, orderLabel: '3/4', shortLabel: '上膛', hudLabel: '上膛 3/4', cue: 'reload-bolt' },
  READY: { index: 3, orderLabel: '4/4', shortLabel: '就绪', hudLabel: '就绪 4/4', cue: 'reload-ready' },
} as const satisfies Record<
  ReloadStage,
  {
    index: 0 | 1 | 2 | 3;
    orderLabel: string;
    shortLabel: string;
    hudLabel: string;
    cue: ReloadStageCue;
  }
>);

export type ReloadSnapshot = {
  weapon: WeaponId;
  start: number;
  end: number;
  totalSubticks: number;
  elapsedSubticks: number;
  remainingSubticks: number;
  progress: number;
  percent: number;
  stage: ReloadStage;
  stageIndex: 0 | 1 | 2 | 3;
  stageStartSubtick: number;
  stageEndSubtick: number;
  stageProgress: number;
  hudLabel: string;
  cue: ReloadStageCue;
  completed: boolean;
};

export function getReloadSnapshot(reload: Readonly<ActiveReload> | null, now: number): ReloadSnapshot | null {
  if (!reload) return null;
  const timing = RELOAD_TIMINGS[reload.weapon];
  const totalSubticks = timing.totalSubticks;
  const start = reload.end - totalSubticks;
  const rawElapsed = now - start;
  const elapsedSubticks = Math.max(0, Math.min(totalSubticks, rawElapsed));
  const remainingSubticks = Math.max(0, reload.end - now);
  const progress = elapsedSubticks / totalSubticks;
  const percent = Math.max(0, Math.min(100, Math.round(progress * 100)));

  let span: WeaponReloadStageSpan = timing.stages[3];
  for (const candidate of timing.stages) {
    if (elapsedSubticks < candidate.endSubtick) {
      span = candidate;
      break;
    }
  }
  const spanDuration = span.endSubtick - span.startSubtick;
  const stageProgress = Math.max(0, Math.min(1, (elapsedSubticks - span.startSubtick) / spanDuration));
  const meta = RELOAD_STAGE_META[span.stage];

  return {
    weapon: reload.weapon,
    start,
    end: reload.end,
    totalSubticks,
    elapsedSubticks,
    remainingSubticks,
    progress,
    percent,
    stage: span.stage,
    stageIndex: meta.index,
    stageStartSubtick: span.startSubtick,
    stageEndSubtick: span.endSubtick,
    stageProgress,
    hudLabel: meta.hudLabel,
    cue: meta.cue,
    completed: now >= reload.end,
  };
}

export function canStartReload(actor: Readonly<Actor>): boolean {
  if (actor.hp <= 0 || actor.reload || actor.sprint) return false;
  const mag = actor.weapons[actor.weapon];
  return mag.ammo < WEAPONS[actor.weapon].magazine && mag.reserve > 0;
}

export function beginReload(weapon: WeaponId, now: number): ActiveReload {
  return { weapon, end: now + RELOAD_TIMINGS[weapon].totalSubticks };
}

export function interruptReload(actor: Actor): boolean {
  if (!actor.reload) return false;
  actor.reload = null;
  return true;
}

export function commitReloadIfDue(actor: Actor, now: number): boolean {
  if (!actor.reload || actor.reload.end > now) return false;
  const weapon = actor.reload.weapon;
  const mag = actor.weapons[weapon];
  const load = Math.min(WEAPONS[weapon].magazine - mag.ammo, mag.reserve);
  mag.ammo += load;
  mag.reserve -= load;
  actor.reload = null;
  return true;
}

export function canActorFire(actor: Readonly<Actor>, now: number): boolean {
  if (actor.hp <= 0 || actor.reload || actor.sprint) return false;
  if (actor.sprintRecoverUntil !== undefined && now < actor.sprintRecoverUntil) return false;
  if (now < actor.nextShot) return false;
  return actor.weapons[actor.weapon].ammo > 0;
}

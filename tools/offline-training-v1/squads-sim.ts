import { MAP } from '../../src/candidates/offline-training-v1/content/map.js';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import { Navigation, initNavigation } from '../../src/candidates/offline-training-v1/sim/navigation.js';
import { squadSpecs, squadBots } from '../../src/candidates/offline-training-v1/session/squads.js';
import { TrainingMatch } from '../../src/candidates/offline-training-v1/session/match.js';
import { squadPlan } from '../../src/candidates/offline-training-v1/sim/squads.js';
import { SECOND, type Command, type GameState } from '../../src/candidates/offline-training-v1/sim/types.js';

// Read-only per-step facts for census tools. The arrays and state are detached
// copies, so an observer cannot mutate the running match or its command tape.
export type SquadMatchObservation = { round: number; tick: number; commands: Command[]; state: GameState; stateHash: string };
export type SquadMatchObserver = (record: SquadMatchObservation) => void;

const meanOf = (values: readonly number[]): number | null =>
  values.length ? Number((values.reduce((s, v) => s + v, 0) / values.length).toFixed(3)) : null;

// CPU evidence for the actual offline roster: the human slot deliberately has
// no commands, rather than quietly replacing the player with a tenth bot.
export async function runSquadMatch(
  seed: number,
  ground = false,
  observeOrUtility?: SquadMatchObserver | boolean,
  utilityFlag = true,
) {
  const observe = typeof observeOrUtility === 'function' ? observeOrUtility : undefined;
  const utility = typeof observeOrUtility === 'boolean' ? observeOrUtility : utilityFlag;
  await initNavigation();
  const nav = new Navigation();
  const game = await Game.create(seed, squadSpecs('normal'), {}, {
    formation: 'squads-v1',
    ...(ground ? { movement: 'ground-v1' as const } : {}),
    ...(!utility ? { utility: 'none' as const } : {}),
  });
  const bots = squadBots('normal', seed, nav), match = new TrainingMatch();
  const activity = Object.fromEntries(bots.map(bot => [bot.id, { commands: 0, movingTicks: 0, shots: 0, utilityThrows: 0, distance: 0 }]));
  const rounds: {
    round: number; side: string; ticks: number; roundTicks: number; reason: string; winner: string; hash: string;
    shots: number; friendlyHits: number; noLosShots: number;
    utility: { smokeThrows: number; reconThrows: number; losBlocked: number; queuedShotsBlocked: number; reconReveals: number };
    tactics: {
      firstContactSeconds: number | null; firstKillSeconds: number | null; meanKillZ: number | null;
      siteEntryActors: number; plantInteractions: number; planted: boolean; defuseInteractions: number; defused: boolean;
    };
    finalActors: unknown[]; bomb: unknown;
  }[] = [];
  let exceptions = 0, stalls = 0, noLosShots = 0;
  try {
    for (let round = 1; round <= 6; round++) {
      const initialTick = game.state.tick;
      const roundStartTime = game.state.time;
      let guard = 0;
      const siteVisitors = new Set<string>();
      let plantInteractions = 0, defuseInteractions = 0;
      let previousInteractionKey = '';
      while (game.state.phase === 'live') {
        if (++guard > 6000) {
          stalls++;
          throw new Error(`Seed ${seed} round ${round} stalled after 6000 ticks`);
        }
        const previous = game.state;
        const commands = bots.flatMap(bot => {
          const out = bot.commands(game.observe(bot.id));
          activity[bot.id]!.commands += out.length;
          return out;
        });
        for (const cmd of commands) {
          if (cmd.type === 'utility' && activity[cmd.actorId]) activity[cmd.actorId]!.utilityThrows++;
        }
        game.step(commands);
        const current = game.state;
        if (observe) observe({ round: current.round, tick: current.tick, commands: structuredClone(commands), state: structuredClone(current), stateHash: game.stateHash });
        for (const actor of current.actors) {
          if (actor.hp > 0 && actor.bot !== null && actor.side === 'attack') {
            if (Math.hypot(actor.position.x - MAP.site.x, actor.position.z - MAP.site.z) <= MAP.siteRadius + 1.5) {
              siteVisitors.add(actor.id);
            }
          }
          const a = activity[actor.id]; if (!a) continue;
          const old = previous.actors.find(v => v.id === actor.id)!;
          const moved = Math.hypot(actor.position.x - old.position.x, actor.position.z - old.position.z);
          if (moved > 0.005) { a.movingTicks++; a.distance += moved; }
        }
        const intKey = current.interaction ? `${current.interaction.kind}:${current.interaction.actorId}:${current.interaction.since}` : '';
        if (intKey && intKey !== previousInteractionKey) {
          if (current.interaction!.kind === 'plant') plantInteractions++;
          else defuseInteractions++;
        }
        previousInteractionKey = intKey;
      }
      const settled = game.state, player = settled.actors.find(a => a.id === 'player')!;
      match.observe(settled, player);
      for (const shot of settled.shots) {
        if (activity[shot.actorId]) activity[shot.actorId]!.shots++;
        if (shot.actorId !== 'player' && !shot.targetVisible) noLosShots++;
      }
      const roundNoLos = settled.shots.filter(s => s.actorId !== 'player' && !s.targetVisible).length;
      const friendlyHits = settled.shots.filter(s => s.hit && settled.actors.find(a => a.id === s.actorId)!.team === settled.actors.find(a => a.id === s.hit)!.team).length;
      const firstShot = settled.shots[0];
      const killShots = settled.shots.filter(s => s.impact?.killed);
      const firstKill = killShots[0];
      const uStats = settled.utilityStats ?? { throws: { smoke: 0, recon: 0 }, losBlocked: 0, queuedShotsBlocked: 0, reconReveals: 0 };
      const finalActors = settled.actors.map(actor => {
        const slot = bots.findIndex(b => b.id === actor.id);
        const plan = slot < 0 ? null : squadPlan(game.observe(actor.id), slot === 0 ? 1 : slot + 1);
        const allies = settled.actors.filter(a => a.team === actor.team && a.id !== actor.id && a.hp > 0);
        const nearestLiveAlly = allies.length ? Math.min(...allies.map(a => Math.hypot(a.position.x - actor.position.x, a.position.z - actor.position.z))) : null;
        return {
          id: actor.id, hp: actor.hp, position: actor.position, planFromFreshStage0: plan, nearestLiveAlly,
          ...(actor.hp > 0 && actor.id !== 'player' ? { objectivePath: nav.path(actor.position, { x: 0, y: 0, z: 10 }) } : {}),
        };
      });
      rounds.push({
        finalActors,
        bomb: settled.bomb,
        round,
        side: player.side,
        ticks: settled.tick,
        roundTicks: settled.tick - initialTick,
        reason: settled.result!.reason,
        winner: settled.result!.team,
        hash: game.stateHash,
        shots: settled.shots.length,
        noLosShots: roundNoLos,
        friendlyHits,
        utility: {
          smokeThrows: uStats.throws.smoke,
          reconThrows: uStats.throws.recon,
          losBlocked: uStats.losBlocked,
          queuedShotsBlocked: uStats.queuedShotsBlocked,
          reconReveals: uStats.reconReveals,
        },
        tactics: {
          firstContactSeconds: firstShot ? Number(((firstShot.time - roundStartTime) / SECOND).toFixed(3)) : null,
          firstKillSeconds: firstKill ? Number(((firstKill.time - roundStartTime) / SECOND).toFixed(3)) : null,
          meanKillZ: meanOf(killShots.map(s => s.impact!.end.z)),
          siteEntryActors: siteVisitors.size,
          plantInteractions,
          planted: settled.bomb.planted,
          defuseInteractions,
          defused: settled.result!.reason === 'defuse',
        },
      });
      if (round < 6) game.nextRound();
    }
    const smokeThrows = rounds.reduce((n, r) => n + r.utility.smokeThrows, 0);
    const reconThrows = rounds.reduce((n, r) => n + r.utility.reconThrows, 0);
    const tacticalSummary = {
      utilityEnabled: utility,
      smokeThrows,
      reconThrows,
      totalUtilityThrows: smokeThrows + reconThrows,
      losBlocked: rounds.reduce((n, r) => n + r.utility.losBlocked, 0),
      queuedShotsBlocked: rounds.reduce((n, r) => n + r.utility.queuedShotsBlocked, 0),
      reconReveals: rounds.reduce((n, r) => n + r.utility.reconReveals, 0),
      friendlyHits: rounds.reduce((n, r) => n + r.friendlyHits, 0),
      siteEntryActorsTotal: rounds.reduce((n, r) => n + r.tactics.siteEntryActors, 0),
      plantInteractions: rounds.reduce((n, r) => n + r.tactics.plantInteractions, 0),
      plants: rounds.filter(r => r.tactics.planted).length,
      defuseInteractions: rounds.reduce((n, r) => n + r.tactics.defuseInteractions, 0),
      defuses: rounds.filter(r => r.tactics.defused).length,
      explosions: rounds.filter(r => r.reason === 'explosion').length,
      eliminations: rounds.filter(r => r.reason === 'elimination').length,
      timeouts: rounds.filter(r => r.reason === 'timeout').length,
      meanFirstContactSeconds: meanOf(rounds.flatMap(r => r.tactics.firstContactSeconds !== null ? [r.tactics.firstContactSeconds] : [])),
      meanFirstKillSeconds: meanOf(rounds.flatMap(r => r.tactics.firstKillSeconds !== null ? [r.tactics.firstKillSeconds] : [])),
      meanKillZ: meanOf(rounds.flatMap(r => r.tactics.meanKillZ !== null ? [r.tactics.meanKillZ] : [])),
    };
    return {
      seed,
      formation: game.options,
      playerInput: 'idle' as const,
      botCount: bots.length,
      complete: match.summary.complete,
      exceptions,
      stalls,
      score: game.state.score,
      tacticalSummary,
      rounds,
      activity,
      seconds: rounds.map(r => r.roundTicks * 1000 / SECOND),
      noLosShots,
      finalHash: game.stateHash,
    };
  } catch (error) {
    exceptions++;
    throw error;
  } finally { game.dispose(); nav.dispose(); }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('/squads-sim.ts')) {
  const args = process.argv.slice(2), seedAt = args.indexOf('--seed'), seedsAt = args.indexOf('--seeds');
  const seed = seedAt < 0 ? 1 : Number(args[seedAt + 1]), count = seedsAt < 0 ? 5 : Number(args[seedsAt + 1]);
  const knownFlags = new Set(['--seed', '--seeds', '--replay', '--ground', '--no-utility', '--compare']);
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === '--seed' || token === '--seeds') { i++; continue; }
    if (!knownFlags.has(token)) throw new Error('Use --seed <uint32> --seeds <1..100> [--replay] [--ground] [--no-utility] [--compare]');
  }
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff || !Number.isInteger(count) || count < 1 || count > 100) {
    throw new Error('Use --seed <uint32> --seeds <1..100> [--replay] [--ground] [--no-utility] [--compare]');
  }
  const ground = args.includes('--ground');
  const utilityEnabled = !args.includes('--no-utility');
  const compare = args.includes('--compare');
  const replay = args.includes('--replay');
  const results = [];
  const comparisons = [];
  let exceptions = 0, stalls = 0, noLosShots = 0;
  for (let i = 0; i < count; i++) {
    const currentSeed = (seed + i) >>> 0;
    try {
      const result = await runSquadMatch(currentSeed, ground, utilityEnabled);
      let replayEqual: boolean | null = null;
      if (replay) replayEqual = JSON.stringify(result) === JSON.stringify(await runSquadMatch(currentSeed, ground, utilityEnabled));
      noLosShots += result.noLosShots;
      stalls += result.stalls;
      results.push({ ...result, replayEqual });
      if (compare) {
        const baseline = await runSquadMatch(currentSeed, ground, false);
        const baselineReplayEqual = replay ? JSON.stringify(baseline) === JSON.stringify(await runSquadMatch(currentSeed, ground, false)) : null;
        noLosShots += baseline.noLosShots;
        stalls += baseline.stalls;
        comparisons.push({
          seed: currentSeed,
          tactical: { hash: result.finalHash, score: result.score, replayEqual, ...result.tacticalSummary },
          noUtility: { hash: baseline.finalHash, score: baseline.score, replayEqual: baselineReplayEqual, ...baseline.tacticalSummary },
        });
      }
      console.error(`seed=${result.seed} utility=${utilityEnabled} complete=${result.complete} throws=${result.tacticalSummary.totalUtilityThrows} losBlocked=${result.tacticalSummary.losBlocked} reveals=${result.tacticalSummary.reconReveals} plants=${result.tacticalSummary.plants} defuses=${result.tacticalSummary.defuses} friendlyHits=${result.tacticalSummary.friendlyHits} noLosShots=${result.noLosShots} hash=${result.finalHash} replayEqual=${replayEqual}`);
    } catch (error) {
      exceptions++;
      console.error(`seed=${currentSeed} failed:`, error);
    }
  }
  console.log(JSON.stringify({
    mode: 'CPU simulation; no browser/GPU/play acceptance',
    exceptions,
    stalls,
    noLosShots,
    ...(compare ? { comparisons } : {}),
    results,
  }, null, 2));
  if (exceptions || stalls || noLosShots || results.some(r => !r.complete || r.replayEqual === false) || comparisons.some(c => c.noUtility.replayEqual === false)) {
    process.exitCode = 1;
  }
}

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

// CPU evidence for the actual offline roster: the human slot deliberately has
// no commands, rather than quietly replacing the player with a tenth bot.
export async function runSquadMatch(seed: number, ground = false, observe?: SquadMatchObserver) {
  await initNavigation();
  const nav = new Navigation();
  const game = await Game.create(seed, squadSpecs('normal'), {}, { formation: 'squads-v1', ...(ground ? {movement:'ground-v1' as const} : {}) });
  const bots = squadBots('normal', seed, nav);
  const match = new TrainingMatch();
  const activity = Object.fromEntries(bots.map(b => [b.id, { commands: 0, movingTicks: 0, shots: 0, distance: 0 }]));
  const rounds = [];
  let noLosShots = 0;
  try {
    for (let round = 1; round <= 6; round++) {
      let guard = 0;
      while (game.state.phase === 'live') {
        if (++guard > 8000) throw new Error(`Squad round ${round} stalled`);
        const previous = game.state;
        const commands = bots.flatMap(bot => {
          const out = bot.commands(game.observe(bot.id));
          activity[bot.id]!.commands += out.length;
          return out;
        });
        game.step(commands);
        const current = game.state;
        if (observe) observe({ round: current.round, tick: current.tick, commands: structuredClone(commands), state: structuredClone(current), stateHash: game.stateHash });
        for (const actor of current.actors) {
          const a = activity[actor.id]; if (!a) continue;
          const old = previous.actors.find(v => v.id === actor.id)!;
          const moved = Math.hypot(actor.position.x - old.position.x, actor.position.z - old.position.z);
          if (moved > 0.005) { a.movingTicks++; a.distance += moved; }
        }
      }
      const settled = game.state, player = settled.actors.find(a => a.id === 'player')!;
      match.observe(settled, player);
      for (const shot of settled.shots) {
        if (activity[shot.actorId]) activity[shot.actorId]!.shots++;
        if (shot.actorId !== 'player' && !shot.targetVisible) noLosShots++;
      }
      const friendlyHits = settled.shots.filter(s => s.hit && settled.actors.find(a => a.id === s.actorId)!.team === settled.actors.find(a => a.id === s.hit)!.team).length;
      const finalActors = settled.actors.map(actor => {
        const slot = bots.findIndex(b => b.id === actor.id);
        const plan = slot < 0 ? null : squadPlan(game.observe(actor.id), slot === 0 ? 1 : slot + 1);
        const allies = settled.actors.filter(a => a.team === actor.team && a.id !== actor.id && a.hp > 0);
        const nearestLiveAlly = allies.length ? Math.min(...allies.map(a => Math.hypot(a.position.x - actor.position.x, a.position.z - actor.position.z))) : null;
        return { id: actor.id, hp: actor.hp, position: actor.position, planFromFreshStage0: plan, nearestLiveAlly,
          ...(actor.hp > 0 && actor.id !== 'player' ? { objectivePath: nav.path(actor.position, { x: 0, y: 0, z: 10 }) } : {}) };
      });
      rounds.push({ finalActors, bomb: settled.bomb, round, side: player.side, ticks: settled.tick, reason: settled.result!.reason, winner: settled.result!.team, hash: game.stateHash, shots: settled.shots.length, noLosShots: settled.shots.filter(s => s.actorId !== 'player' && !s.targetVisible).length, friendlyHits });
      if (round < 6) game.nextRound();
    }
    return { seed, formation: game.options, playerInput: 'idle' as const, botCount: bots.length, complete: match.summary.complete, score: game.state.score, rounds, activity, seconds: rounds.map(r => r.ticks * 1000 / SECOND), noLosShots, finalHash: game.stateHash };
  } finally { game.dispose(); nav.dispose(); }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (name: string, fallback: number) => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? Number(process.argv[i + 1]) : fallback;
  };
  const start = arg('--seed', 1), count = arg('--seeds', 5), replay = process.argv.includes('--replay');
  const ground = process.argv.includes('--ground');
  const results = [];
  for (let seed = start; seed < start + count; seed++) {
    const first = await runSquadMatch(seed, ground);
    const replayEqual = replay ? (await runSquadMatch(seed, ground)).finalHash === first.finalHash : undefined;
    console.error(`seed=${seed} complete=${first.complete} noLosShots=${first.noLosShots}${replay ? ` replayEqual=${replayEqual}` : ''}`);
    results.push({ ...first, ...(replay ? { replayEqual } : {}) });
  }
  console.log(JSON.stringify({ mode: 'CPU simulation; no browser/GPU/play acceptance', results }, null, 2));
}

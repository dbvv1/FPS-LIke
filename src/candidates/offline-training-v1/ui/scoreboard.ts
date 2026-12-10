import type { Actor, GameState, RoundResult, Team } from '../sim/types.js';
import { formatCallsign } from './combat-feed.js';

export type ScoreboardRow = {
  id: string;
  name: string;
  team: Team;
  isPlayer: boolean;
  alive: boolean;
  kills: number;
  deaths: number;
  headshots: number;
  damage: number;
  /** Only populated for teammates to prevent leaking enemy health/loadout/carrier info. */
  hp: number | null;
  weaponLabel: 'RX-24' | 'PX-10' | null;
  hasBomb: boolean;
};

export type ScoreboardSnapshot = {
  round: number;
  score: Record<Team, number>;
  amber: ScoreboardRow[];
  blue: ScoreboardRow[];
};

export type RoundBanner = {
  headline: string;
  detail: string;
  tone: 'win' | 'loss';
};

type ActorStats = { kills: number; deaths: number; headshots: number; damage: number };

const REASON_LABELS: Record<RoundResult['reason'], string> = {
  elimination: '全歼对手',
  timeout: '守时获胜',
  explosion: '信标引爆',
  defuse: '信标拆除',
};

export function roundBannerCopy(state: GameState, player: Actor): RoundBanner | null {
  if (state.phase !== 'over' || !state.result) return null;
  const won = state.result.team === player.team;
  return {
    headline: won ? '回合胜利' : '回合失利',
    detail: `第 ${state.round} 回合 · ${REASON_LABELS[state.result.reason]}`,
    tone: won ? 'win' : 'loss',
  };
}

/**
 * Read-only match-wide K/D/HS/damage aggregator across rounds.
 * Never mutates GameState and never exposes enemy HP, weapon, or bomb carrier.
 */
export class ScoreboardTracker {
  private stats = new Map<string, ActorStats>();
  private seenShots = new Set<string>();
  private lastRound = 0;

  private ensure(id: string): ActorStats {
    let entry = this.stats.get(id);
    if (!entry) {
      entry = { kills: 0, deaths: 0, headshots: 0, damage: 0 };
      this.stats.set(id, entry);
    }
    return entry;
  }

  observe(state: GameState) {
    // A brand-new match resets round back to 1 after higher rounds.
    if (state.round < this.lastRound) this.resetMatch();
    this.lastRound = state.round;
    for (const actor of state.actors) this.ensure(actor.id);
    for (let i = 0; i < state.shots.length; i++) {
      const shot = state.shots[i]!;
      if (!shot.hit || shot.damage <= 0) continue;
      const key = `${state.round}:${i}:${shot.time}:${shot.actorId}:${shot.hit}`;
      if (this.seenShots.has(key)) continue;
      this.seenShots.add(key);

      const attacker = state.actors.find(a => a.id === shot.actorId);
      const victim = state.actors.find(a => a.id === shot.hit);
      const friendlyFire = !!attacker && !!victim && attacker.team === victim.team;
      const aStats = this.ensure(shot.actorId);
      const vStats = this.ensure(shot.hit);

      if (!friendlyFire) aStats.damage += Math.round(shot.damage);
      if (shot.impact?.killed) {
        vStats.deaths += 1;
        if (!friendlyFire) {
          aStats.kills += 1;
          if (shot.part === 'head') aStats.headshots += 1;
        }
      }
    }
  }

  snapshot(state: GameState, player: Actor): ScoreboardSnapshot {
    this.observe(state);
    const canSeeCarrier = !state.bomb.planted && player.side === 'attack';
    const buildTeam = (team: Team): ScoreboardRow[] =>
      state.actors
        .filter(a => a.team === team)
        .map(actor => {
          const st = this.ensure(actor.id);
          const sameTeam = actor.team === player.team;
          return {
            id: actor.id,
            name: formatCallsign(actor.id, actor.team, player.team),
            team: actor.team,
            isPlayer: actor.id === player.id,
            alive: actor.hp > 0,
            kills: st.kills,
            deaths: st.deaths,
            headshots: st.headshots,
            damage: st.damage,
            hp: sameTeam ? actor.hp : null,
            weaponLabel: sameTeam ? ((actor.weapon === 'rifle' ? 'RX-24' : 'PX-10') as 'RX-24' | 'PX-10') : null,
            hasBomb: sameTeam && canSeeCarrier && state.bomb.carrier === actor.id,
          };
        })
        .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || b.damage - a.damage || (a.isPlayer ? -1 : b.isPlayer ? 1 : a.id.localeCompare(b.id)));

    return {
      round: state.round,
      score: { ...state.score },
      amber: buildTeam('amber'),
      blue: buildTeam('blue'),
    };
  }

  resetMatch() {
    this.stats.clear();
    this.seenShots.clear();
    this.lastRound = 0;
  }
}

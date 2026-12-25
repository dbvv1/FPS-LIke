import { SECOND, type Actor, type GameState } from '../sim/types.js';
import { relayPilotEnabled } from './relay-service.js';

export const RELAY_AV_ID = 'relay-feedback-v1';
export function relayFeedbackEnabled(search: string) {
  const p = new URLSearchParams(search);
  return relayPilotEnabled(search) && p.getAll('relayAV').length === 1 && p.get('relayAV') === RELAY_AV_ID;
}
export type RelayLocalCue = 'relay-start' | 'relay-cancel';
type LocalAction = NonNullable<GameState['interaction']>;
/** Presentation-only observer. Never expose enemy interaction ownership or timing.
 * Resume seeds the baseline before the next real input tick.
 */
export class RelayFeedbackTracker {
  private round: number | null = null;
  private last: LocalAction | null = null;
  private cancelUntil = 0;
  seed(state: GameState, player: Actor) {
    this.round = state.round;
    const action = state.phase === 'live' && player.hp > 0 && state.interaction?.actorId === player.id ? state.interaction : null;
    this.last = action ? { ...action } : null;
    this.cancelUntil = 0;
  }
  advance(state: GameState, player: Actor): { label: string; cue: RelayLocalCue | null } {
    const live = state.phase === 'live';
    const action = live && player.hp > 0 && state.interaction?.actorId === player.id ? state.interaction : null;
    let cue: RelayLocalCue | null = null;
    if (state.round !== this.round || !live || player.hp <= 0) {
      this.round = state.round; this.last = action ? { ...action } : null; this.cancelUntil = 0;
    } else {
      const changed = action !== null && (!this.last || action.since !== this.last.since || action.kind !== this.last.kind);
      if (changed) {
        cue = 'relay-start'; this.cancelUntil = 0;
      } else if (!action && this.last) {
        // A successful local plant is confirmed by the existing public sound
        // event, not mistaken for a cancellation when its interaction vanishes.
        if (!(this.last.kind === 'plant' && state.bomb.planted)) {
          cue = 'relay-cancel'; this.cancelUntil = state.time + Math.round(.85 * SECOND);
        }
      }
      this.last = action ? { ...action } : null;
    }
    const mode = !live ? '回合结束／待机' : state.bomb.planted ? '▲ 激活' : '═ 待机';
    const prompt = action ? (action.kind === 'plant' ? ' · 安放进行中' : ' · 拆除进行中')
      : live && player.hp > 0 && state.time < this.cancelUntil ? ' · 已中断，请重新操作' : '';
    return { label: `07 检修站 ${mode}${prompt}`, cue };
  }
  reset() { this.round = null; this.last = null; this.cancelUntil = 0; }
}

import type { Actor, GameState } from '../sim/types.js';

// Candidate deployment menus should give the local player the same assignment
// as the live HUD. Read allied possession only; do not reveal defending intel.
export function relayAttackBrief(pilot: boolean, state: GameState, local: Actor) {
  if (!pilot || state.phase !== 'live' || local.hp <= 0 || local.side !== 'attack' ||
      state.actors.length !== 10 || state.bomb.planted) return null;
  if (!state.bomb.carrier) return '信标已掉落。靠近掉落标记自动拾取，再前往目标点。';
  if (state.bomb.carrier === local.id) return '你携带信标。进入目标圈，停稳后按住 E 安放。';
  return '队友携带信标。跟随雷达上的金色队友箭头，掩护携带者前往目标点；你现在不用按 E。信标掉落时可靠近拾取。';
}

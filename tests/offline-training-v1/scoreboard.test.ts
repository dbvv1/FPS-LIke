import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import type { PlayerSpec } from '../../src/candidates/offline-training-v1/sim/types.js';
import { ScoreboardTracker, roundBannerCopy } from '../../src/candidates/offline-training-v1/ui/scoreboard.js';

test('ScoreboardTracker accumulates K/D/HS without double-counting and hides enemy private state', async () => {
  const specs: PlayerSpec[] = [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: 0 } },
    { id: 'amber-2', team: 'amber', position: { x: 2, y: 0, z: 0 } },
    { id: 'blue-1', team: 'blue', position: { x: 0, y: 0, z: 5 } },
  ];
  const game = await Game.create(1, specs);
  try {
    const tracker = new ScoreboardTracker();
    game.step([{ actorId: 'player', type: 'shoot', yaw: 0, pitch: 0 }]);
    for (let i = 0; i < 30; i++) game.step();
    game.step([{ actorId: 'player', type: 'shoot', yaw: 0, pitch: 0 }]);

    const state = game.state;
    const player = state.actors.find(a => a.id === 'player')!;
    const beforeJson = JSON.stringify(state);

    // Calling snapshot twice on the same state must not double-count kills/deaths/damage.
    const snap1 = tracker.snapshot(state, player);
    const snap2 = tracker.snapshot(state, player);
    assert.deepEqual(snap1, snap2);
    assert.equal(JSON.stringify(state), beforeJson, 'tracker must be strictly read-only');

    const selfRow = snap1.amber.find(r => r.id === 'player')!;
    const allyRow = snap1.amber.find(r => r.id === 'amber-2')!;
    const enemyRow = snap1.blue.find(r => r.id === 'blue-1')!;

    assert.equal(selfRow.kills, 1);
    assert.equal(selfRow.headshots, 1);
    assert.equal(selfRow.deaths, 0);
    assert.ok(selfRow.damage >= 100);
    assert.equal(selfRow.hp, 100);
    assert.equal(allyRow.hp, 100);
    assert.equal(allyRow.weaponLabel, 'RX-24');

    assert.equal(enemyRow.deaths, 1);
    assert.equal(enemyRow.alive, false);
    assert.equal(enemyRow.hp, null, 'enemy HP must never leak on scoreboard');
    assert.equal(enemyRow.weaponLabel, null, 'enemy weapon must never leak on scoreboard');
    assert.equal(enemyRow.hasBomb, false, 'enemy bomb carrier must never leak on scoreboard');

    // Round banner reflects settlement cleanly.
    const banner = roundBannerCopy(state, player);
    assert.ok(banner);
    assert.equal(banner!.tone, 'win');
    assert.equal(banner!.headline, '回合胜利');
    assert.match(banner!.detail, /全歼对手/);

    // Match reset clears accumulated stats.
    tracker.resetMatch();
    const afterReset = tracker.snapshot({ ...state, round: 1, shots: [] }, player);
    assert.equal(afterReset.amber.find(r => r.id === 'player')!.kills, 0);
  } finally {
    game.dispose();
  }
});

test('roundBannerCopy returns null during live play and maps loss reasons accurately', async () => {
  const game = await Game.create(1);
  try {
    const player = game.state.actors.find(a => a.team === 'amber')!;
    assert.equal(roundBannerCopy(game.state, player), null);
    const loss = roundBannerCopy(
      {
        ...game.state,
        phase: 'over',
        result: { winner: 'defend', team: 'blue', reason: 'defuse', time: 1000 },
      },
      player,
    );
    assert.deepEqual(loss, { headline: '回合失利', detail: '第 1 回合 · 信标拆除', tone: 'loss' });
  } finally {
    game.dispose();
  }
});

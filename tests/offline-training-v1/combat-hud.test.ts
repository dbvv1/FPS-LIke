import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import { SECOND, type PlayerSpec } from '../../src/candidates/offline-training-v1/sim/types.js';
import {
  activeDamageIndicators,
  activeKillFeed,
  crosshairSpreadPx,
  relativeBearingDeg,
  teamRosterStatus,
  DAMAGE_INDICATOR_SEC,
  KILL_FEED_SEC,
} from '../../src/candidates/offline-training-v1/ui/combat-hud.js';

test('relativeBearingDeg maps simulation forward/right/behind/left quadrants across player yaw', () => {
  const origin = { x: 0, y: 0, z: 0 };
  assert.ok(Math.abs(relativeBearingDeg(origin, 0, { x: 0, y: 0, z: 5 }) - 0) < 1e-9);
  assert.ok(Math.abs(relativeBearingDeg(origin, 0, { x: 5, y: 0, z: 0 }) - 90) < 1e-9);
  assert.ok(Math.abs(Math.abs(relativeBearingDeg(origin, 0, { x: 0, y: 0, z: -5 })) - 180) < 1e-9);
  assert.ok(Math.abs(relativeBearingDeg(origin, 0, { x: -5, y: 0, z: 0 }) - (-90)) < 1e-9);
  // Facing +X (yaw = +pi/2): target at (+5, 0, 0) is straight ahead, (0, 0, -5) is right.
  assert.ok(Math.abs(relativeBearingDeg(origin, Math.PI / 2, { x: 5, y: 0, z: 0 }) - 0) < 1e-9);
  assert.ok(Math.abs(relativeBearingDeg(origin, Math.PI / 2, { x: 0, y: 0, z: -5 }) - 90) < 1e-9);
});

test('activeDamageIndicators reports bearing from incoming shot origin and expires cleanly', async () => {
  const specs: PlayerSpec[] = [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: 0 } },
    { id: 'enemy-right', team: 'blue', position: { x: 2.5, y: 0, z: 0 } },
  ];
  const game = await Game.create(7, specs);
  try {
    // Enemy at +X shoots player at origin (yaw = -pi/2 faces -X).
    game.step([{ actorId: 'enemy-right', type: 'shoot', yaw: -Math.PI / 2, pitch: -0.1 }]);
    const state = game.state;
    const player = state.actors.find(a => a.id === 'player')!;
    const hitShot = state.shots.find(s => s.hit === 'player');
    assert.ok(hitShot && hitShot.damage > 0, 'fixture shot hits player');

    const fresh = activeDamageIndicators(state, player, 0);
    assert.equal(fresh.length, 1);
    assert.ok(Math.abs(fresh[0]!.angleDeg - 90) < 2, `expected right bearing ~90deg, got ${fresh[0]!.angleDeg}`);
    assert.ok(fresh[0]!.opacity > 0.9);

    // Turning right toward the attacker shifts indicator to 0 degrees (ahead).
    const turned = activeDamageIndicators(state, player, Math.PI / 2);
    assert.ok(Math.abs(turned[0]!.angleDeg) < 2);

    // After DAMAGE_INDICATOR_SEC expires, no indicator remains.
    const expiredState = { ...state, time: hitShot.time + Math.ceil(DAMAGE_INDICATOR_SEC * SECOND) + 1 };
    assert.equal(activeDamageIndicators(expiredState, player, 0).length, 0);
  } finally {
    game.dispose();
  }
});

test('activeKillFeed records lethal shots with weapon, headshot flag, and expiry without mutating state', async () => {
  const specs: PlayerSpec[] = [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: 0 } },
    { id: 'blue-1', team: 'blue', position: { x: 0, y: 0, z: 5 } },
  ];
  const game = await Game.create(1, specs);
  try {
    game.step([{ actorId: 'player', type: 'shoot', yaw: 0, pitch: 0 }]);
    for (let i = 0; i < 30; i++) game.step();
    game.step([{ actorId: 'player', type: 'shoot', yaw: 0, pitch: 0 }]);
    const snapshot = JSON.stringify(game.state);
    const player = game.state.actors.find(a => a.id === 'player')!;
    const feed = activeKillFeed(game.state, player);
    assert.equal(feed.length, 1);
    assert.equal(feed[0]!.killerName, '你');
    assert.equal(feed[0]!.victimName, 'B-01');
    assert.equal(feed[0]!.weaponLabel, 'RX-24');
    assert.equal(feed[0]!.headshot, true);
    assert.equal(feed[0]!.involvesPlayer, true);
    assert.equal(JSON.stringify(game.state), snapshot, 'kill feed derivation must be read-only');

    const expired = { ...game.state, time: game.state.time + Math.ceil(KILL_FEED_SEC * SECOND) + 1 };
    assert.equal(activeKillFeed(expired, player).length, 0);
  } finally {
    game.dispose();
  }
});

test('teamRosterStatus reflects alive state and hides bomb carrier from defenders', async () => {
  const game = await Game.create(1, [
    { id: 'player', team: 'amber' },
    { id: 'amber-2', team: 'amber' },
    { id: 'blue-1', team: 'blue' },
    { id: 'blue-2', team: 'blue' },
  ]);
  try {
    const attacker = game.state.actors.find(a => a.side === 'attack')!;
    const defender = game.state.actors.find(a => a.side === 'defend')!;
    const attackerView = teamRosterStatus(game.state, attacker);
    assert.equal(attackerView.amber.some(p => p.hasBomb), true);
    assert.equal(attackerView.blue.some(p => p.hasBomb), false);

    const defenderView = teamRosterStatus(game.state, defender);
    assert.equal(defenderView.amber.some(p => p.hasBomb), false, 'defender must not see attacker bomb carrier');
    assert.equal(defenderView.blue.some(p => p.hasBomb), false);
  } finally {
    game.dispose();
  }
});

test('crosshairSpreadPx tightens on crouch, widens on run and recoil kick', async () => {
  const game = await Game.create(1);
  try {
    const actor = game.state.actors[0]!;
    const idle = crosshairSpreadPx({ ...actor, input: { x: 0, z: 0, walk: false, crouch: false, interact: false } }, 0);
    const crouch = crosshairSpreadPx({ ...actor, input: { x: 0, z: 0, walk: false, crouch: true, interact: false } }, 0);
    const walk = crosshairSpreadPx({ ...actor, input: { x: 0, z: 1, walk: true, crouch: false, interact: false } }, 0);
    const run = crosshairSpreadPx({ ...actor, input: { x: 0, z: 1, walk: false, crouch: false, interact: false } }, 0);
    const recoil = crosshairSpreadPx({ ...actor, input: { x: 0, z: 0, walk: false, crouch: false, interact: false } }, 0.8);
    assert.ok(crouch < idle && idle < walk && walk < run, `expected crouch(${crouch}) < idle(${idle}) < walk(${walk}) < run(${run})`);
    assert.ok(recoil > idle, 'recoil kick widens crosshair');
  } finally {
    game.dispose();
  }
});

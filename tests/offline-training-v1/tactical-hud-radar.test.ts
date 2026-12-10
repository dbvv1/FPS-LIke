import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import { eye } from '../../src/candidates/offline-training-v1/sim/physics.js';
import { aimUtilityThrow } from '../../src/candidates/offline-training-v1/sim/utility.js';
import {
  RADAR_SAFE_ICON_RADIUS,
  RADAR_SIZE,
  buildRadarSnapshot,
  declusterRadarIcons,
  projectToRadar,
} from '../../src/candidates/offline-training-v1/ui/tactical-radar.js';
import {
  buildSpatialHudMarkers,
} from '../../src/candidates/offline-training-v1/ui/spatial-markers.js';
import {
  computeKillfeed,
  computeRadioCallouts,
  computeThreatArcs,
} from '../../src/candidates/offline-training-v1/ui/combat-feed.js';

test('tactical radar projection aligns forward with screen-up and KeyD with screen-right across all yaw quadrants', () => {
  const c = RADAR_SIZE * 0.5;
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.73]) {
    const ox = -3.2, oz = 4.5;
    const fwd = projectToRadar(ox, oz, yaw, ox + Math.sin(yaw) * 6, oz + Math.cos(yaw) * 6);
    assert.ok(Math.abs(fwd.x - c) < 1e-9, 'forward point centers horizontally');
    assert.ok(fwd.y < c - 20, 'forward point projects upward on radar');
    assert.ok(Math.abs(fwd.angle) < 1e-9);

    const right = projectToRadar(ox, oz, yaw, ox + Math.cos(yaw) * 6, oz - Math.sin(yaw) * 6);
    assert.ok(right.x > c + 20, 'KeyD right point projects rightward on radar');
    assert.ok(Math.abs(right.y - c) < 1e-9);
    assert.ok(Math.abs(right.angle - Math.PI / 2) < 1e-9);
  }
});

test('tactical radar enforces strict Fog-of-War: hides occluded/smoke-blocked enemies, shows recon & gunshot pings, and hides enemy carrier on defense', async () => {
  // 1. Occluded start: `center-dogleg` (x=0, z=-6) blocks (0,-12) -> (0,4), and `left-divider` (x=-4) blocks (-8,-4) -> (0,-12).
  const occludedGame = await Game.create(7, [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: -12 } },
    { id: 'amber-1', team: 'amber', position: { x: -2, y: 0, z: -12 } },
    { id: 'blue-1', team: 'blue', position: { x: 0, y: 0, z: 4 } },
    { id: 'blue-2', team: 'blue', position: { x: -8, y: 0, z: -4 } },
  ], {}, { formation: 'squads-v1', utility: 'tactical-v1' });
  try {
    const obs0 = occludedGame.observe('player');
    assert.equal(obs0.enemies.length, 0, 'solid cover blocks initial LOS');
    const snap0 = buildRadarSnapshot(occludedGame.state, occludedGame.state.actors.find(a => a.id === 'player')!, 0, obs0);
    assert.equal(snap0.contacts.filter(c => c.kind !== 'ally').length, 0, 'zero hidden enemies leaked to radar');
    assert.equal(snap0.contacts.filter(c => c.kind === 'ally').length, 1, 'living teammate appears on radar');

    // Unseen enemy blue-2 fires an audible shot behind left-divider -> static `sound-ping` at (-8, -4) that does NOT track movement!
    occludedGame.step([{ actorId: 'blue-2', type: 'shoot', yaw: 0, pitch: 0.2 }]);
    for (let i = 0; i < 12; i++) occludedGame.step([{ actorId: 'blue-2', type: 'move', x: 0, z: 1 }]);
    const movedBlue2 = occludedGame.state.actors.find(a => a.id === 'blue-2')!;
    assert.ok(movedBlue2.position.z > -3.5, 'unseen shooter moved away silently after shot');
    const obsSound = occludedGame.observe('player');
    const p0 = occludedGame.state.actors.find(a => a.id === 'player')!;
    const snapSound = buildRadarSnapshot(occludedGame.state, p0, 0, obsSound);
    const ping = snapSound.contacts.find(c => c.kind === 'sound-ping');
    assert.ok(ping, 'audible unseen gunshot creates acoustic radar ping');
    const expectedPingPos = projectToRadar(p0.position.x, p0.position.z, 0, -8, -4);
    assert.ok(Math.hypot(ping!.x - expectedPingPos.x, ping!.y - expectedPingPos.y) < 0.6, 'ping stays at gunshot origin, never tracks enemy');
  } finally {
    occludedGame.dispose();
  }

  // 2. Open east corridor (x = 6.2, between right-divider 4.6 and east-cover 7.5): clear LOS -> Smoke blocks -> Recon thrown past smoke reveals -> Expiry clears!
  const laneGame = await Game.create(9, [
    { id: 'player', team: 'amber', position: { x: 6.2, y: 0, z: -8 } },
    { id: 'blue-1', team: 'blue', position: { x: 6.2, y: 0, z: 4 } },
  ], {}, { formation: 'squads-v1', utility: 'tactical-v1' });
  try {
    const obsLos = laneGame.observe('player');
    assert.ok(obsLos.enemies.some(e => e.id === 'blue-1'), 'clear east corridor has direct LOS');
    const snapLos = buildRadarSnapshot(laneGame.state, laneGame.state.actors.find(a => a.id === 'player')!, 0, obsLos);
    assert.ok(snapLos.contacts.some(c => c.id === 'blue-1' && c.kind === 'enemy-los'));

    // Throw smoke midway at (6.2, -2) to block direct LOS between (6.2, -8) and (6.2, 4):
    const playerEye = eye(laneGame.state.actors.find(a => a.id === 'player')!);
    const smokeAim = aimUtilityThrow(playerEye, { x: 6.2, y: 0, z: -2 }, 'smoke')!;
    laneGame.step([{ actorId: 'player', type: 'utility', kind: 'smoke', yaw: smokeAim.yaw, pitch: smokeAim.pitch }]);
    for (let i = 0; i < 40; i++) laneGame.step();
    const obsSmoked = laneGame.observe('player');
    assert.equal(obsSmoked.enemies.some(e => e.id === 'blue-1'), false, 'active smoke blocks LOS');
    const snapSmoked = buildRadarSnapshot(laneGame.state, laneGame.state.actors.find(a => a.id === 'player')!, 0, obsSmoked);
    assert.equal(snapSmoked.contacts.some(c => c.id === 'blue-1'), false, 'smoke-occluded enemy disappears from radar');
    assert.ok(snapSmoked.utilities.some(u => u.kind === 'smoke' && u.ally), 'active smoke circle renders on radar');

    // Arc Recon beacon over the smoke to land near (6.2, 3.2) -> reveals blue-1 on the far side of smoke as `enemy-recon`!
    for (let i = 0; i < 20; i++) laneGame.step();
    const reconAim = aimUtilityThrow(playerEye, { x: 6.2, y: 0, z: 3.2 }, 'recon')!;
    laneGame.step([{ actorId: 'player', type: 'utility', kind: 'recon', yaw: reconAim.yaw, pitch: reconAim.pitch }]);
    let sawReconContact = false;
    for (let i = 0; i < 45; i++) {
      laneGame.step();
      const obs = laneGame.observe('player');
      const snap = buildRadarSnapshot(laneGame.state, laneGame.state.actors.find(a => a.id === 'player')!, 0, obs);
      if (snap.contacts.some(c => c.id === 'blue-1' && c.kind === 'enemy-recon')) {
        sawReconContact = true;
        break;
      }
    }
    assert.equal(sawReconContact, true, 'recon pulse thrown past smoke legally reveals enemy on radar');

    // Advance past recon expiry (240t) while smoke (540t) is STILL active -> contact disappears again!
    for (let i = 0; i < 250; i++) laneGame.step();
    const obsExpiredRecon = laneGame.observe('player');
    const snapExpiredRecon = buildRadarSnapshot(laneGame.state, laneGame.state.actors.find(a => a.id === 'player')!, 0, obsExpiredRecon);
    assert.equal(snapExpiredRecon.contacts.some(c => c.id === 'blue-1'), false, 'expired recon clears contact while smoke still blocks LOS');
  } finally {
    laneGame.dispose();
  }

  // 3. Defense side never sees unplanted enemy carrier or dropped bomb location:
  const defGame = await Game.create(8, [
    { id: 'player', team: 'blue', position: { x: 0, y: 0, z: 14 } },
    { id: 'amber-1', team: 'amber', position: { x: 0, y: 0, z: -14 } },
  ]);
  try {
    const defPlayer = defGame.state.actors.find(a => a.id === 'player')!;
    const defSnap = buildRadarSnapshot(defGame.state, defPlayer, Math.PI, defGame.observe('player'));
    assert.equal(defSnap.droppedBomb, null);
    assert.equal(defSnap.contacts.some(c => c.carrier), false);
  } finally {
    defGame.dispose();
  }
});

test('directional threat arcs, headshot killfeed, and squad radio callouts derive deterministically without mutating GameState', async () => {
  const game = await Game.create(11, [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: 10 } },
    { id: 'amber-1', team: 'amber', position: { x: -3, y: 0, z: 10 } },
    { id: 'blue-1', team: 'blue', position: { x: 5, y: 0, z: 10 } },
  ], {}, { formation: 'squads-v1', utility: 'tactical-v1' });
  try {
    game.step([{ actorId: 'blue-1', type: 'shoot', yaw: -Math.PI / 2, pitch: 0 }]);
    const snap = game.state;
    const before = JSON.stringify(snap);
    const player = snap.actors.find(a => a.id === 'player')!;
    assert.ok(player.hp < 100, 'enemy shot hit player in open northern site corridor');

    const arcs = computeThreatArcs(snap, player, 0);
    assert.equal(arcs.length, 1);
    assert.equal(arcs[0]!.kind, 'hit');
    assert.ok(Math.abs(arcs[0]!.angle - Math.PI / 2) < 0.05, `threat from +X points right (+pi/2), got ${arcs[0]!.angle}`);

    game.step([
      { actorId: 'amber-1', type: 'utility', kind: 'smoke', yaw: 0, pitch: 0 },
      { actorId: 'player', type: 'shoot', yaw: Math.PI / 2, pitch: 0 },
    ]);
    for (let i = 0; i < 36 && game.state.phase === 'live'; i++) game.step();
    while (game.state.phase === 'live' && game.state.actors.find(a => a.id === 'blue-1')!.hp > 0) {
      game.step([{ actorId: 'player', type: 'shoot', yaw: Math.PI / 2, pitch: 0 }]);
      for (let i = 0; i < 8 && game.state.phase === 'live'; i++) game.step();
    }
    const afterKill = game.state;
    const p2 = afterKill.actors.find(a => a.id === 'player')!;
    const kills = computeKillfeed(afterKill, p2);
    assert.equal(kills.length, 1);
    assert.equal(kills[0]!.attacker, 'YOU');
    assert.equal(kills[0]!.victim, 'GUARD-1');
    assert.equal(kills[0]!.weapon, 'RX-24');

    const callouts = computeRadioCallouts(afterKill, p2);
    assert.ok(callouts.some(c => c.text.includes('封烟已展开')), 'friendly smoke activation triggers squad radio callout');
    assert.equal(JSON.stringify(snap), before, 'earlier GameState snapshot remained completely untouched');
  } finally {
    game.dispose();
  }
});

test('radar icon de-clustering keeps top-edge contacts inside safe radius without bezel truncation or overlap', () => {
  const center = RADAR_SIZE * 0.5;
  const topEdge = { x: center, y: center - RADAR_SAFE_ICON_RADIUS };
  const separated = declusterRadarIcons([topEdge, topEdge, topEdge, topEdge]);
  assert.equal(separated.length, 4);
  for (let i = 0; i < separated.length; i++) {
    const p = separated[i]!;
    const distFromCenter = Math.hypot(p.x - center, p.y - center);
    assert.ok(distFromCenter <= RADAR_SAFE_ICON_RADIUS + 1e-6, `icon ${i} remains inside safe bezel margin`);
    for (let j = i + 1; j < separated.length; j++) {
      const q = separated[j]!;
      const pairDist = Math.hypot(p.x - q.x, p.y - q.y);
      assert.ok(pairDist >= 9.0, `icons ${i} and ${j} separate cleanly (${pairDist.toFixed(2)}px)`);
    }
  }
});

test('3D spatial HUD markers scale perspective Recon brackets by depth, track planted beacon, and never leak unrevealed enemies', async () => {
  const game = await Game.create(13, [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: -10 } },
    { id: 'blue-near', team: 'blue', position: { x: -1.2, y: 0, z: -2 } },
    { id: 'blue-far', team: 'blue', position: { x: 1.5, y: 0, z: 10 } },
    { id: 'blue-secret', team: 'blue', position: { x: 0, y: 0, z: 4 } },
  ], {}, { formation: 'squads-v1', utility: 'tactical-v1' });
  try {
    const state = game.state;
    const player = state.actors.find(a => a.id === 'player')!;
    const obsNone = { enemies: [], revealedEnemies: [], sounds: [] };
    const emptySnap = buildSpatialHudMarkers(state, player, 0, 0, 1365, 900, obsNone as never);
    assert.equal(emptySnap.reconBrackets.length, 0, 'zero brackets emitted when no enemies are recon-revealed');
    assert.equal(emptySnap.plantedBeacon, null);

    const nearActor = state.actors.find(a => a.id === 'blue-near')!;
    const farActor = state.actors.find(a => a.id === 'blue-far')!;
    const obsRecon = { enemies: [], revealedEnemies: [nearActor, farActor], sounds: [] };
    state.bomb = {
      planted: true,
      carrier: null,
      position: { x: 0, y: 0, z: 10 },
      explodeAt: state.time + 8_000,
    };
    const activeSnap = buildSpatialHudMarkers(state, player, 0, 0, 1365, 900, obsRecon as never);
    assert.equal(activeSnap.reconBrackets.length, 2, 'only recon-revealed enemies get brackets (blue-secret remains hidden)');
    const nearB = activeSnap.reconBrackets.find(b => b.id === 'blue-near')!;
    const farB = activeSnap.reconBrackets.find(b => b.id === 'blue-far')!;
    assert.ok(nearB.height > farB.height * 1.6, `near target (${nearB.height}px) scales larger than far target (${farB.height}px)`);
    assert.ok(nearB.distanceMeters < farB.distanceMeters);
    assert.ok(activeSnap.plantedBeacon, 'planted Relay Beacon emits spatial locator tag');
    assert.equal(activeSnap.plantedBeacon!.urgent, true);
  } finally {
    game.dispose();
  }
});

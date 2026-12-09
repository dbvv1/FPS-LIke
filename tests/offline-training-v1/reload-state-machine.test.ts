import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Controls } from '../../src/candidates/offline-training-v1/input/controls.js';
import { MouseSensitivity } from '../../src/candidates/offline-training-v1/input/sensitivity.js';
import { WEAPONS } from '../../src/candidates/offline-training-v1/content/weapons.js';
import { armJoints, weaponToView } from '../../src/candidates/offline-training-v1/render/arm.js';
import { Soundscape } from '../../src/candidates/offline-training-v1/render/audio.js';
import { synthesize, type Cue } from '../../src/candidates/offline-training-v1/render/synth.js';
import { CAMERA_NEAR, NEAR_PLANE_SAFE_Z, weaponMesh, weaponMuzzle, weaponPartPosition, weaponParts, weaponPose } from '../../src/candidates/offline-training-v1/render/weapon.js';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import { direction } from '../../src/candidates/offline-training-v1/sim/math.js';
import { eye } from '../../src/candidates/offline-training-v1/sim/physics.js';
import {
  beginReload,
  canActorFire,
  commitReloadIfDue,
  getReloadSnapshot,
  interruptReload,
  RELOAD_STAGE_META,
  RELOAD_STAGES,
  RELOAD_TIMINGS,
  SPRINT_RAISE_TICKS,
  SPRINT_SPEED,
  SWITCH_RAISE_TICKS,
  type ReloadStage,
} from '../../src/candidates/offline-training-v1/sim/reload.js';
import { SUBTICKS, type Actor, type Command, type GameState, type PlayerSpec, type WeaponId } from '../../src/candidates/offline-training-v1/sim/types.js';
import { Hud } from '../../src/candidates/offline-training-v1/ui/hud.js';

const DUEL: PlayerSpec[] = [
  { id: 'a', team: 'amber', position: { x: 0, y: 0, z: 0 } },
  { id: 'd', team: 'blue', position: { x: 0, y: 0, z: 8 } },
];

function stepTicks(game: Game, ticks: number, commands: readonly Command[] = []) {
  for (let i = 0; i < ticks; i++) game.step(i === 0 ? commands : []);
}

test('exact 4-stage subtick schedules cover rifle (114t) and pistol (84t) without gaps or total-duration drift', () => {
  assert.equal(RELOAD_TIMINGS.rifle.totalTicks, WEAPONS.rifle.reload);
  assert.equal(RELOAD_TIMINGS.rifle.totalSubticks, 114 * SUBTICKS);
  assert.equal(RELOAD_TIMINGS.pistol.totalTicks, WEAPONS.pistol.reload);
  assert.equal(RELOAD_TIMINGS.pistol.totalSubticks, 84 * SUBTICKS);

  const expectedTicks: Record<WeaponId, readonly [number, number][]> = {
    rifle: [[0, 48], [48, 86], [86, 102], [102, 114]],
    pistol: [[0, 35], [35, 63], [63, 75], [75, 84]],
  };

  for (const weapon of ['rifle', 'pistol'] as const) {
    const timing = RELOAD_TIMINGS[weapon];
    assert.equal(Object.isFrozen(timing), true);
    assert.deepEqual(timing.stages.map(s => s.stage), [...RELOAD_STAGES]);
    timing.stages.forEach((span, idx) => {
      const [startTick, endTick] = expectedTicks[weapon][idx]!;
      assert.equal(span.startTick, startTick);
      assert.equal(span.endTick, endTick);
      assert.equal(span.startSubtick, startTick * SUBTICKS);
      assert.equal(span.endSubtick, endTick * SUBTICKS);

      const reload = { weapon, end: timing.totalSubticks };
      const atStart = getReloadSnapshot(reload, span.startSubtick)!;
      assert.equal(atStart.stage, span.stage);
      assert.equal(atStart.stageIndex, idx);
      assert.equal(atStart.stageProgress, 0);
      assert.equal(atStart.hudLabel, RELOAD_STAGE_META[span.stage].hudLabel);
      assert.equal(atStart.cue, RELOAD_STAGE_META[span.stage].cue);

      const atLastSubtick = getReloadSnapshot(reload, span.endSubtick - 1)!;
      assert.equal(atLastSubtick.stage, span.stage);
      assert.ok(atLastSubtick.stageProgress > 0.99);
      assert.equal(atLastSubtick.completed, false);
    });

    const finished = getReloadSnapshot({ weapon, end: timing.totalSubticks }, timing.totalSubticks)!;
    assert.equal(finished.stage, 'READY');
    assert.equal(finished.progress, 1);
    assert.equal(finished.percent, 100);
    assert.equal(finished.completed, true);
  }
  assert.equal(getReloadSnapshot(null, 5000), null);
});

test('viewmodel poses across 4 reload stages, sprint sway, recoil kick and weapon switch have exact 0 offset on authoritative sim rays', async () => {
  const headless = await Game.create(42, DUEL);
  const rendered = await Game.create(42, DUEL);
  try {
    const script = new Map<number, Command[]>([
      [0, [{ actorId: 'a', type: 'move', x: 1, z: 0.5 }, { actorId: 'a', type: 'shoot', yaw: 0.12, pitch: -0.05, at: 150 }]],
      [6, [{ actorId: 'a', type: 'shoot', yaw: -0.08, pitch: 0.04, at: 400 }]],
      [12, [{ actorId: 'a', type: 'shoot', yaw: 0.03, pitch: -0.02, at: 750 }]],
      [14, [{ actorId: 'a', type: 'reload', at: 200 }]],
      // Interrupt MAG_INSERT with tactical sprint
      [75, [{ actorId: 'a', type: 'sprint', active: true, at: 500 }]],
      [90, [{ actorId: 'a', type: 'sprint', active: false, at: 100 }]],
      // Fire immediately after sprintRaiseTicks (10 ticks) settles
      [101, [{ actorId: 'a', type: 'shoot', yaw: 0.21, pitch: 0.09, at: 250 }]],
      // Switch to pistol, wait switchRaiseTicks (12 ticks), fire, reload through all 4 pistol stages
      [104, [{ actorId: 'a', type: 'switch', weapon: 'pistol', at: 0 }]],
      [117, [{ actorId: 'a', type: 'shoot', yaw: -0.18, pitch: 0.06, at: 300 }]],
      [119, [{ actorId: 'a', type: 'reload', at: 0 }]],
      [205, [{ actorId: 'a', type: 'shoot', yaw: 0.05, pitch: -0.03, at: 600 }]],
      // Switch back to rifle and run full 4-stage rifle reload
      [208, [{ actorId: 'a', type: 'switch', weapon: 'rifle', at: 0 }]],
      [221, [{ actorId: 'a', type: 'reload', at: 0 }]],
      [336, [{ actorId: 'a', type: 'move', x: 0, z: 0 }, { actorId: 'a', type: 'shoot', yaw: 0, pitch: -0.1, at: 120 }]],
    ]);

    const seenStages = new Set<string>();
    let nonZeroViewOffsets = 0;

    for (let tick = 0; tick <= 340; tick++) {
      const cmds = script.get(tick) ?? [];
      const shotCountBefore = rendered.state.shots.length;

      // Evaluate and aggressively mutate returned viewmodel objects before & after every step
      const preState = rendered.state;
      const preActor = preState.actors.find(a => a.id === 'a')!;
      const preEye = eye(preActor);
      const preDir = direction(preActor.yaw, preActor.pitch);
      const pose = weaponPose(preState, preActor);
      if (pose.stage) seenStages.add(`${preActor.weapon}:${pose.stage}`);
      if (Math.hypot(pose.x, pose.y, pose.z) > 0.2) nonZeroViewOffsets++;
      for (const part of weaponParts(preActor.weapon)) {
        const pos = weaponPartPosition(part, pose);
        const mesh = weaponMesh(part, pose);
        pos[0] += 99;
        assert.ok(mesh.vertices.length > 0);
      }
      pose.x = 999; pose.pitch = 1.5; pose.roll = -1.5;

      // Post-pose check: zero mutation of sim eye or aim direction
      const postEye = eye(preActor);
      const postDir = direction(preActor.yaw, preActor.pitch);
      assert.equal(postEye.x - preEye.x, 0);
      assert.equal(postEye.y - preEye.y, 0);
      assert.equal(postEye.z - preEye.z, 0);
      assert.equal(postDir.x - preDir.x, 0);
      assert.equal(postDir.y - preDir.y, 0);
      assert.equal(postDir.z - preDir.z, 0);

      headless.step(cmds);
      rendered.step(cmds);

      // Exact stateHash and shot ray identity (error === 0)
      assert.equal(rendered.stateHash, headless.stateHash, `tick ${tick} stateHash diverged`);
      const hShots = headless.state.shots;
      const rShots = rendered.state.shots;
      assert.equal(rShots.length, hShots.length);
      for (let i = shotCountBefore; i < rShots.length; i++) {
        const hs = hShots[i]!, rs = rShots[i]!;
        assert.equal(rs.yaw - hs.yaw, 0);
        assert.equal(rs.pitch - hs.pitch, 0);
        assert.equal(rs.impact!.origin.x - hs.impact!.origin.x, 0);
        assert.equal(rs.impact!.origin.y - hs.impact!.origin.y, 0);
        assert.equal(rs.impact!.origin.z - hs.impact!.origin.z, 0);
        assert.equal(rs.impact!.end.x - hs.impact!.end.x, 0);
        assert.equal(rs.impact!.end.y - hs.impact!.end.y, 0);
        assert.equal(rs.impact!.end.z - hs.impact!.end.z, 0);

        // Counter-proof: viewmodel muzzle is laterally/vertically offset in camera space,
        // whereas authoritative shot origin is strictly centered on eye(actor).
        const muzzle = weaponMuzzle(rs.weapon);
        assert.notEqual(muzzle[2], 0);
        const dx = rs.impact!.end.x - rs.impact!.origin.x;
        const dy = rs.impact!.end.y - rs.impact!.origin.y;
        const dz = rs.impact!.end.z - rs.impact!.origin.z;
        const len = Math.hypot(dx, dy, dz);
        const expectedDir = direction(rs.yaw, rs.pitch);
        assert.ok(Math.hypot(dx / len - expectedDir.x, dy / len - expectedDir.y, dz / len - expectedDir.z) < 1e-12);
      }
    }

    assert.ok(nonZeroViewOffsets > 300);
    for (const weapon of ['rifle', 'pistol'] as const) {
      for (const stage of RELOAD_STAGES) {
        assert.equal(seenStages.has(`${weapon}:${stage}`), true, `visited ${weapon}:${stage}`);
      }
    }
  } finally {
    headless.dispose();
    rendered.dispose();
  }
});

test('all viewmodel and arm vertices satisfy z <= -0.055 with zero near-plane clipping and magazine stays inside frustum', async () => {
  assert.equal(CAMERA_NEAR, 0.05);
  assert.equal(NEAR_PLANE_SAFE_Z, -0.055);

  const game = await Game.create(1, DUEL);
  const cameras = [
    new THREE.PerspectiveCamera(80, 16 / 9, CAMERA_NEAR, 100),
    new THREE.PerspectiveCamera(80, 1365 / 900, CAMERA_NEAR, 100),
  ];
  for (const c of cameras) { c.updateProjectionMatrix(); c.updateMatrixWorld(); }

  let observedMaxZ = -Infinity;

  function verifyAllParts(state: GameState, actor: Actor, context: string, checkMagFrustum: boolean) {
    const pose = weaponPose(state, actor);
    for (const part of weaponParts(actor.weapon)) {
      const pos = weaponPartPosition(part, pose);
      if (part.arm) {
        const shift = pos.map((n, i) => n - part.position[i]!) as [number, number, number];
        const joint = armJoints(part.arm, pose, shift);
        assert.equal(joint.reachable, true, `arm reachable at ${context} (${part.id})`);
      }
      const mesh = weaponMesh(part, pose);
      const tilt = part.tilt ?? 0;
      const cosT = Math.cos(tilt), sinT = Math.sin(tilt);
      let visibleMagVertices = 0;

      for (const [vx, vy, vz] of mesh.vertices) {
        const ty = vy * cosT - vz * sinT;
        const tz = vy * sinT + vz * cosT;
        const cam = weaponToView([pos[0] + vx, pos[1] + ty, pos[2] + tz], pose);
        assert.ok(cam.every(Number.isFinite));
        if (cam[2] > observedMaxZ) observedMaxZ = cam[2];
        assert.ok(
          cam[2] <= NEAR_PLANE_SAFE_Z + 1e-12,
          `near-plane breach at ${context} (${part.id ?? part.role ?? 'part'}): z=${cam[2]} > ${NEAR_PLANE_SAFE_Z}`,
        );

        if (checkMagFrustum && part.role === 'magazine') {
          for (const camProj of cameras) {
            const ndc = new THREE.Vector3(cam[0], cam[1], cam[2]).project(camProj);
            if (Math.abs(ndc.x) < 1 && Math.abs(ndc.y) < 1 && Math.abs(ndc.z) < 1) visibleMagVertices++;
            if (actor.weapon === 'rifle' || pose.lower > 0.45) {
              assert.ok(
                Math.abs(ndc.x) < 0.95 && Math.abs(ndc.y) < 0.95 && Math.abs(ndc.z) < 1,
                `magazine exited frustum at ${context}: ndc=(${ndc.x.toFixed(4)}, ${ndc.y.toFixed(4)}, ${ndc.z.toFixed(4)})`,
              );
            }
          }
        }
      }
      if (checkMagFrustum && part.role === 'magazine') {
        assert.ok(visibleMagVertices > 0, `magazine remained visible in frustum at ${context}`);
      }
    }
  }

  try {
    for (const weapon of ['rifle', 'pistol'] as const) {
      const state = game.state;
      const actor = state.actors[0]!;
      actor.weapon = weapon;
      const total = RELOAD_TIMINGS[weapon].totalSubticks;

      // 1. Every tick across all 4 reload stages (with movement sway active)
      actor.input.x = 0.8; actor.input.z = 0.6;
      for (let sub = 0; sub <= total; sub += 1000) {
        state.time = sub;
        actor.reload = { weapon, end: total };
        verifyAllParts(state, actor, `${weapon}:reload:${sub}`, true);
      }
      actor.reload = null;

      // 2. Tactical sprint stride cycle + sprintRaiseTicks recovery
      actor.sprint = true;
      for (let sub = 0; sub <= 60_000; sub += 2000) {
        state.time = sub;
        verifyAllParts(state, actor, `${weapon}:sprint:${sub}`, false);
      }
      delete actor.sprint;
      for (let sub = 0; sub <= SPRINT_RAISE_TICKS * SUBTICKS; sub += 1000) {
        state.time = sub;
        actor.sprintRecoverUntil = SPRINT_RAISE_TICKS * SUBTICKS;
        verifyAllParts(state, actor, `${weapon}:sprint-recover:${sub}`, false);
      }
      delete actor.sprintRecoverUntil;

      // 3. Switch raise transition
      for (let sub = 0; sub <= SWITCH_RAISE_TICKS * SUBTICKS; sub += 1000) {
        state.time = sub;
        actor.switchUntil = SWITCH_RAISE_TICKS * SUBTICKS;
        verifyAllParts(state, actor, `${weapon}:switch:${sub}`, false);
      }
      delete actor.switchUntil;

      // 4. Extreme 40-shot synthetic burst recoil + active movement (counter-proof: unclamped kick would breach near plane!)
      state.shots = Array.from({ length: 40 }, (_, k) => ({
        actorId: actor.id,
        weapon,
        time: 50_000 - k * 400,
        yaw: 0,
        pitch: 0,
        hit: null,
        part: null,
        damage: 0,
        visible: true,
        targetId: null,
        targetVisible: false,
      }));
      for (let age = 0; age <= 20_000; age += 1000) {
        state.time = 50_000 + age;
        verifyAllParts(state, actor, `${weapon}:extreme-burst:${age}`, false);
      }
      state.shots = [];
    }

    assert.ok(observedMaxZ <= NEAR_PLANE_SAFE_Z);
  } finally {
    game.dispose();
  }
});

test('interrupting reload at any of the 4 stages via switch, sprint, interact, death or round reset conserves ammo and enforces recovery lockouts', async () => {
  for (const weapon of ['rifle', 'pistol'] as const) {
    const timing = RELOAD_TIMINGS[weapon];
    // Note: g.step([reload]) advances 1 tick (1000 subticks), so extra ticks before interrupt
    // correspond to totalElapsedTicks = 1 + extraTicks.
    const stageProbes: { stage: ReloadStage; extraTicksAfterReloadStep: number; subtickAt: number }[] = [
      { stage: 'MAG_OUT', extraTicksAfterReloadStep: 9, subtickAt: 500 },
      { stage: 'MAG_INSERT', extraTicksAfterReloadStep: timing.stages[1].startTick + 4, subtickAt: 250 },
      { stage: 'BOLT_RACK', extraTicksAfterReloadStep: timing.stages[2].startTick + 3, subtickAt: 400 },
      // Final subtick (totalSubticks - 1) of READY right before commit!
      { stage: 'READY', extraTicksAfterReloadStep: timing.totalTicks - 2, subtickAt: 999 },
    ];

    for (const probe of stageProbes) {
      // 1. Switch interruption
      {
        const g = await Game.create(7, DUEL);
        try {
          const other: WeaponId = weapon === 'rifle' ? 'pistol' : 'rifle';
          if (weapon === 'pistol') {
            g.step([{ actorId: 'a', type: 'switch', weapon: 'pistol' }]);
            stepTicks(g, SWITCH_RAISE_TICKS);
          }
          g.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
          stepTicks(g, WEAPONS[weapon].interval);
          const preAmmo = g.state.actors[0]!.weapons[weapon].ammo;
          const preReserve = g.state.actors[0]!.weapons[weapon].reserve;
          assert.equal(preAmmo, WEAPONS[weapon].magazine - 1);

          g.step([{ actorId: 'a', type: 'reload' }]);
          stepTicks(g, probe.extraTicksAfterReloadStep);
          assert.equal(getReloadSnapshot(g.state.actors[0]!.reload, g.state.time + probe.subtickAt)?.stage, probe.stage);

          g.step([{ actorId: 'a', type: 'switch', weapon: other, at: probe.subtickAt }]);
          assert.equal(g.state.actors[0]!.reload, null);
          assert.equal(g.state.actors[0]!.weapon, other);

          // Cannot fire during SWITCH_RAISE_TICKS cooldown
          const shotsBeforeLockTest = g.state.shots.length;
          g.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
          assert.equal(g.state.shots.length, shotsBeforeLockTest, 'switch raise cooldown blocks firing');

          stepTicks(g, SWITCH_RAISE_TICKS);
          g.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
          assert.equal(g.state.shots.length, shotsBeforeLockTest + 1, 'fires after switch raise completes');

          // Original weapon ammo & reserve strictly conserved even long past original reload deadline
          stepTicks(g, timing.totalTicks);
          assert.equal(g.state.actors[0]!.weapons[weapon].ammo, preAmmo);
          assert.equal(g.state.actors[0]!.weapons[weapon].reserve, preReserve);
        } finally {
          g.dispose();
        }
      }

      // 2. Tactical Sprint interruption + speed boost + sprintRaiseTicks lockout
      {
        const g = await Game.create(11, DUEL);
        try {
          if (weapon === 'pistol') {
            g.step([{ actorId: 'a', type: 'switch', weapon: 'pistol' }]);
            stepTicks(g, SWITCH_RAISE_TICKS);
          }
          g.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
          stepTicks(g, WEAPONS[weapon].interval);
          const preAmmo = g.state.actors[0]!.weapons[weapon].ammo;
          const preReserve = g.state.actors[0]!.weapons[weapon].reserve;

          g.step([{ actorId: 'a', type: 'reload' }]);
          stepTicks(g, probe.extraTicksAfterReloadStep);
          assert.equal(getReloadSnapshot(g.state.actors[0]!.reload, g.state.time + probe.subtickAt)?.stage, probe.stage);

          g.step([
            { actorId: 'a', type: 'sprint', active: true, at: probe.subtickAt },
            { actorId: 'a', type: 'move', x: 0, z: 1, at: probe.subtickAt },
          ]);
          assert.equal(g.state.actors[0]!.reload, null);
          assert.equal(g.state.actors[0]!.sprint, true);

          // Sprint elevates speed to SPRINT_SPEED (6.0 m/s = 0.10 m/tick > 0.075 m/tick) and blocks shooting & reloading
          const zBefore = g.state.actors[0]!.position.z;
          const shotsBefore = g.state.shots.length;
          g.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0 }, { actorId: 'a', type: 'reload' }]);
          const dz = g.state.actors[0]!.position.z - zBefore;
          assert.ok(Math.abs(dz - SPRINT_SPEED / 60) < 0.0015, `expected sprint step ~0.1m, got ${dz}`);
          assert.equal(g.state.shots.length, shotsBefore, 'cannot shoot while sprinting');
          assert.equal(g.state.actors[0]!.reload, null, 'cannot reload while sprinting');

          // Release sprint -> imposes SPRINT_RAISE_TICKS recovery lockout
          g.step([{ actorId: 'a', type: 'sprint', active: false, at: 0 }, { actorId: 'a', type: 'move', x: 0, z: 0, at: 0 }]);
          assert.equal(g.state.actors[0]!.sprint, undefined);
          assert.ok(g.state.actors[0]!.sprintRecoverUntil! > g.state.time);

          for (let t = 0; t < SPRINT_RAISE_TICKS - 1; t++) {
            g.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0, at: 0 }]);
            assert.equal(g.state.shots.length, shotsBefore, `sprint raise tick ${t} must still block shooting`);
          }
          // Once sprintRaiseTicks elapses, firing succeeds and sprintRecoverUntil cleans up
          g.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0, at: 100 }]);
          assert.equal(g.state.shots.length, shotsBefore + 1, 'shooting resumes after sprint raise recovery');
          assert.equal(g.state.actors[0]!.sprintRecoverUntil, undefined);
          assert.equal(g.state.actors[0]!.weapons[weapon].ammo, preAmmo - 1);
          assert.equal(g.state.actors[0]!.weapons[weapon].reserve, preReserve);
        } finally {
          g.dispose();
        }
      }

      // 3. Objective interact (beacon plant) interruption
      {
        const siteDuel: PlayerSpec[] = [
          { id: 'a', team: 'amber', position: { x: 0, y: 0, z: 10 } },
          { id: 'd', team: 'blue', position: { x: 8, y: 0, z: 14 } },
        ];
        const g = await Game.create(13, siteDuel, { plantTicks: 3, roundTicks: probe.extraTicksAfterReloadStep + 30 });
        try {
          if (weapon === 'pistol') {
            g.step([{ actorId: 'a', type: 'switch', weapon: 'pistol' }]);
            stepTicks(g, SWITCH_RAISE_TICKS);
          }
          g.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
          g.step([{ actorId: 'a', type: 'reload' }]);
          stepTicks(g, probe.extraTicksAfterReloadStep);
          assert.equal(getReloadSnapshot(g.state.actors[0]!.reload, g.state.time)?.stage, probe.stage);

          g.step([{ actorId: 'a', type: 'interact', held: true }]);
          assert.equal(g.state.actors[0]!.reload, null, 'objective interact immediately cancels reload');
          assert.equal(g.state.interaction?.kind, 'plant');
          assert.equal(g.state.actors[0]!.weapons[weapon].ammo, WEAPONS[weapon].magazine - 1);
          assert.equal(g.state.actors[0]!.weapons[weapon].reserve, WEAPONS[weapon].reserve);
        } finally {
          g.dispose();
        }
      }
    }
  }

  // Round timeout / death / nextRound leaves zero reload or sprint residue, plus direct state-machine mutation counter-proofs
  const roundGame = await Game.create(19, DUEL, { roundTicks: 15 });
  try {
    // Direct pure-function mutation counter-proofs on real state machine transitions:
    const probeActor = roundGame.state.actors[0]!;
    probeActor.weapons.rifle.ammo = 10;
    probeActor.weapons.rifle.reserve = 50;
    probeActor.reload = beginReload('rifle', 0);
    // 1 subtick early in READY (113,999 < 114,000): commit MUST NOT add ammo, firing MUST BE blocked
    assert.equal(commitReloadIfDue(probeActor, 113_999), false);
    assert.equal(canActorFire(probeActor, 113_999), false);
    assert.equal(probeActor.weapons.rifle.ammo, 10);
    assert.equal(probeActor.weapons.rifle.reserve, 50);
    // Interrupting at 113,999 clears reload and still never commits at 114,000
    assert.equal(interruptReload(probeActor), true);
    assert.equal(commitReloadIfDue(probeActor, 114_000), false);
    assert.equal(probeActor.weapons.rifle.ammo, 10);
    assert.equal(probeActor.weapons.rifle.reserve, 50);

    // Sprint & sprintRaiseTicks firing gate counter-proofs:
    probeActor.sprint = true;
    assert.equal(canActorFire(probeActor, 200_000), false);
    delete probeActor.sprint;
    probeActor.sprintRecoverUntil = 210_000;
    assert.equal(canActorFire(probeActor, 209_999), false);
    assert.equal(canActorFire(probeActor, 210_000), true);

    roundGame.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
    roundGame.step([{ actorId: 'a', type: 'reload' }, { actorId: 'd', type: 'sprint', active: true }]);
    stepTicks(roundGame, 13);
    assert.equal(roundGame.state.phase, 'over');
    for (const actor of roundGame.state.actors) {
      assert.equal(actor.reload, null, 'round settlement clears in-flight reload');
      assert.equal(actor.sprint, undefined, 'round settlement clears active sprint');
    }
    roundGame.nextRound();
    for (const actor of roundGame.state.actors) {
      assert.equal(actor.reload, null);
      assert.equal(actor.sprint, undefined);
      assert.equal(actor.weapons.rifle.ammo, WEAPONS.rifle.magazine);
      assert.equal(actor.weapons.rifle.reserve, WEAPONS.rifle.reserve);
    }
  } finally {
    roundGame.dispose();
  }
});

test('layered 4-stage audio cues, HUD Chinese stage labels and KeyV tactical sprint controls synchronize without leaking post-interrupt cues', async t => {
  const cues: Cue[] = ['reload-out', 'reload-in', 'reload-bolt', 'reload-ready'];
  for (let i = 0; i < cues.length; i++) {
    const samples = synthesize(cues[i]!, 'rifle', 48_000);
    assert.ok(samples.every(Number.isFinite));
    assert.equal(samples[0], 0);
    assert.ok(Math.abs(samples.at(-1)!) < 0.01);
    for (let j = i + 1; j < cues.length; j++) {
      assert.notDeepEqual(samples, synthesize(cues[j]!, 'rifle', 48_000));
    }
  }

  let stops = 0;
  class FakeAudioContext {
    state = 'running';
    sampleRate = 48_000;
    destination = {};
    createBuffer(_c: number, length: number) { return { length, copyToChannel() {} }; }
    createBufferSource() { return { buffer: null, onended: null, connect() { return this; }, disconnect() {}, start() {}, stop() { stops++; } }; }
    createGain() { return { gain: { value: 0 }, connect() { return this; }, disconnect() {} }; }
    createStereoPanner() { return { pan: { value: 0 }, connect() { return this; }, disconnect() {} }; }
    close() { return Promise.resolve(); }
  }

  // Minimal DOM fixture for Hud + Controls verification
  class FakeElement extends EventTarget {
    id = '';
    innerHTML = '';
    textContent = '';
    hidden = false;
    disabled = false;
    checked = true;
    open = false;
    value: string | number = 'normal';
    offsetWidth = 0;
    dataset: Record<string, string> = {};
    firstChild: { textContent: string } = { textContent: '' };
    style = { width: '', setProperty() {} };
    classList = {
      set: new Set<string>(),
      toggle(name: string, force?: boolean) {
        const on = force ?? !this.set.has(name);
        if (on) this.set.add(name); else this.set.delete(name);
      },
      remove(name: string) { this.set.delete(name); },
      add(name: string) { this.set.add(name); },
    };
    showModal() { this.open = true; }
    close() { this.open = false; }
    focus() {}
    contains() { return true; }
    getClientRects() { return [1]; }
    matches() { return false; }
    querySelector() { return new FakeElement(); }
    querySelectorAll() { return []; }
    append() {}
  }

  const elements = new Map<string, FakeElement>();
  const getEl = (id: string) => {
    let el = elements.get(id);
    if (!el) { el = new FakeElement(); el.id = id; elements.set(id, el); }
    return el;
  };
  getEl('fatal').hidden = true;
  getEl('next').hidden = true;

  class FakeDoc extends EventTarget {
    pointerLockElement: unknown = null;
    hidden = false;
    activeElement = getEl('start');
    getElementById(id: string) { return getEl(id); }
    createElement() { return new FakeElement(); }
    exitPointerLock() { this.pointerLockElement = null; this.dispatchEvent(new Event('pointerlockchange')); }
  }

  const fakeDoc = new FakeDoc();
  const fakeWin = new EventTarget();
  const priorAudio = globalThis.AudioContext;
  const priorDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const priorWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  globalThis.AudioContext = FakeAudioContext as unknown as typeof AudioContext;
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true });

  const game = await Game.create(5, DUEL);
  const sound = new Soundscape();
  const hud = new Hud(() => {}, () => {}, () => {}, () => {}, new MouseSensitivity(() => ({ getItem: () => null, setItem() {}, removeItem() {} })));
  const canvas = Object.assign(new EventTarget(), {
    async requestPointerLock() {
      fakeDoc.pointerLockElement = canvas;
      fakeDoc.dispatchEvent(new Event('pointerlockchange'));
    },
  });
  let wall = 0;
  t.mock.method(performance, 'now', () => wall);
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});

  try {
    await sound.unlock();
    await controls.lock();

    // 1. Full uninterrupted rifle reload: verify all 4 audio cues & all 4 Chinese HUD stage labels
    game.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
    game.step([{ actorId: 'a', type: 'reload' }]);
    const observedLabels: string[] = [];
    for (let tick = 1; tick < WEAPONS.rifle.reload; tick++) {
      const s = game.state, player = s.actors[0]!;
      sound.update(s, player, 0, []);
      hud.update(s, player, tick * 16.67);
      const label = getEl('reload').textContent;
      const prefix = label.split(' · ')[0]!;
      if (prefix && observedLabels.at(-1) !== prefix) observedLabels.push(prefix);
      assert.match(label, /\d+%/);
      assert.equal(getEl('reload-progress').hidden, false);
      game.step();
    }
    assert.equal(game.state.actors[0]!.reload, null);
    assert.equal(game.state.actors[0]!.weapons.rifle.ammo, WEAPONS.rifle.magazine);
    hud.update(game.state, game.state.actors[0]!, 3000);
    assert.equal(getEl('reload-progress').hidden, true);
    assert.deepEqual(observedLabels, ['卸匣 1/4', '插匣 2/4', '上膛 3/4', '就绪 4/4']);
    assert.deepEqual(
      sound.history.filter(h => h.cue.startsWith('reload-')).map(h => h.cue),
      ['reload-out', 'reload-in', 'reload-bolt', 'reload-ready'],
    );

    // 2. Mid-reload interruption by KeyV tactical sprint: stops active reload voice and emits ZERO later stage cues
    stepTicks(game, WEAPONS.rifle.interval);
    sound.history.length = 0;
    const stopsBefore = stops;
    game.step([{ actorId: 'a', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
    game.step([{ actorId: 'a', type: 'reload' }]);
    for (let tick = 1; tick <= 52; tick++) {
      const s = game.state;
      sound.update(s, s.actors[0]!, 0, []);
      game.step();
    }
    assert.deepEqual(sound.history.filter(h => h.cue.startsWith('reload-')).map(h => h.cue), ['reload-out', 'reload-in']);

    wall = 10;
    fakeDoc.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { code: 'KeyV', repeat: false }));
    const sprintEnterCmds = controls.commands(game.state.actors[0]!, 0, 16, game.state.time);
    assert.ok(sprintEnterCmds.some(c => c.type === 'sprint' && c.active === true));
    game.step(sprintEnterCmds);

    for (let tick = 0; tick < 80; tick++) {
      const s = game.state;
      sound.update(s, s.actors[0]!, 0, []);
      hud.update(s, s.actors[0]!, 4000 + tick * 16);
      if (tick === 0) assert.match(getEl('reload').textContent, /战术冲刺/);
      game.step();
    }
    assert.ok(stops > stopsBefore, 'interrupted reload immediately stops active reload audio voice');
    assert.deepEqual(
      sound.history.filter(h => h.cue.startsWith('reload-')).map(h => h.cue),
      ['reload-out', 'reload-in'],
      'interrupted reload never plays reload-bolt or reload-ready',
    );

    wall = 30;
    fakeDoc.dispatchEvent(Object.assign(new Event('keyup', { cancelable: true }), { code: 'KeyV' }));
    const sprintExitCmds = controls.commands(game.state.actors[0]!, 20, 36, game.state.time);
    assert.ok(sprintExitCmds.some(c => c.type === 'sprint' && c.active === false));
    game.step(sprintExitCmds);
    assert.equal(game.state.actors[0]!.sprint, undefined);
  } finally {
    controls.dispose();
    sound.dispose();
    game.dispose();
    globalThis.AudioContext = priorAudio;
    if (priorDoc) Object.defineProperty(globalThis, 'document', priorDoc); else Reflect.deleteProperty(globalThis, 'document');
    if (priorWin) Object.defineProperty(globalThis, 'window', priorWin); else Reflect.deleteProperty(globalThis, 'window');
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import * as THREE from 'three';
import { Controls } from '../../src/candidates/offline-training-v1/input/controls.js';
import { MouseSensitivity } from '../../src/candidates/offline-training-v1/input/sensitivity.js';
import { CanvasView } from '../../src/candidates/offline-training-v1/render/canvas.js';
import { utilityVisuals } from '../../src/candidates/offline-training-v1/render/feedback.js';
import { Hud } from '../../src/candidates/offline-training-v1/ui/hud.js';
import { squadBots, squadSpecs } from '../../src/candidates/offline-training-v1/session/squads.js';
import { angles } from '../../src/candidates/offline-training-v1/sim/math.js';
import {
  aimUtilityThrow,
  Bot,
  eye,
  Game,
  initNavigation,
  Navigation,
  segmentIntersectsSmoke,
  SQUAD_UTILITY_LOADOUTS,
  SUBTICKS,
  UTILITY,
  type Command,
  type PlayerSpec,
  type Vec3,
} from '../../src/candidates/offline-training-v1/sim/index.js';

await initNavigation();

test('segmentIntersectsSmoke covers cross-sphere, inside-out, outside-in, both-inside, short-segment and grazing tangent branches', () => {
  const center: Vec3 = { x: 0, y: 1.2, z: 0 };
  const r = 2.8;

  // 1. Cross-smoke piercing (both endpoints outside on opposite sides)
  assert.equal(segmentIntersectsSmoke({ x: 0, y: 1.62, z: -6 }, { x: 0, y: 1.62, z: 6 }, center, r), true);

  // 2. Start inside sphere -> end outside sphere (all directions)
  assert.equal(segmentIntersectsSmoke({ x: 0.4, y: 1.5, z: -0.5 }, { x: 0, y: 1.62, z: -9 }, center, r), true);
  assert.equal(segmentIntersectsSmoke({ x: 0, y: 1.2, z: 2.79 }, { x: 0, y: 1.2, z: 10 }, center, r), true);

  // 3. Start outside sphere -> end inside sphere
  assert.equal(segmentIntersectsSmoke({ x: -8, y: 1.62, z: 4 }, { x: -1.1, y: 1.4, z: 0.8 }, center, r), true);

  // 4. Both endpoints inside sphere
  assert.equal(segmentIntersectsSmoke({ x: -0.5, y: 1.1, z: -0.5 }, { x: 0.6, y: 1.5, z: 0.7 }, center, r), true);

  // 5. Grazing tangency (exact horizontal, vertical and 45-degree rotated tangent vs 1cm outside)
  assert.equal(segmentIntersectsSmoke({ x: -5, y: 1.2, z: r }, { x: 5, y: 1.2, z: r }, center, r), true);
  assert.equal(segmentIntersectsSmoke({ x: -5, y: 1.2 + r, z: 0 }, { x: 5, y: 1.2 + r, z: 0 }, center, r), true);
  const diag = r * Math.SQRT1_2;
  assert.equal(segmentIntersectsSmoke({ x: diag - 4, y: 1.2, z: diag + 4 }, { x: diag + 4, y: 1.2, z: diag - 4 }, center, r), true);
  assert.equal(segmentIntersectsSmoke({ x: -5, y: 1.2, z: r + 0.01 }, { x: 5, y: 1.2, z: r + 0.01 }, center, r), false);

  // 6. Infinite line pierces sphere, but finite segment stops short on one side
  assert.equal(segmentIntersectsSmoke({ x: 0, y: 1.2, z: -10 }, { x: 0, y: 1.2, z: -2.85 }, center, r), false);
  assert.equal(segmentIntersectsSmoke({ x: 0, y: 1.2, z: 2.85 }, { x: 0, y: 1.2, z: 10 }, center, r), false);

  // 7. Degenerate point & invalid radius guards
  assert.equal(segmentIntersectsSmoke({ x: 0, y: 1.2, z: 1 }, { x: 0, y: 1.2, z: 1 }, center, r), true);
  assert.equal(segmentIntersectsSmoke({ x: 0, y: 1.2, z: 4 }, { x: 0, y: 1.2, z: 4 }, center, r), false);
  assert.equal(segmentIntersectsSmoke({ x: -5, y: 1.2, z: 0 }, { x: 5, y: 1.2, z: 0 }, center, 0), false);
  assert.equal(segmentIntersectsSmoke({ x: -5, y: 1.2, z: 0 }, { x: 5, y: 1.2, z: 0 }, center, -2), false);
});

test('all 9 AI bots have LOS blocked across and inside active smoke, bullets still physically penetrate, and LOS restores on exact expiresAt tick', async () => {
  const nav = new Navigation();
  const specs: PlayerSpec[] = [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: 7.5 } },
    { id: 'amber-1', team: 'amber', bot: 'hard', position: { x: -1.6, y: 0, z: 7.8 } },
    { id: 'amber-2', team: 'amber', bot: 'hard', position: { x: -0.6, y: 0, z: 7.8 } },
    { id: 'amber-3', team: 'amber', bot: 'hard', position: { x: 0.6, y: 0, z: 7.8 } },
    { id: 'amber-4', team: 'amber', bot: 'hard', position: { x: 1.6, y: 0, z: 7.8 } },
    { id: 'blue-1', team: 'blue', bot: 'hard', position: { x: -1.8, y: 0, z: 14.8 } },
    { id: 'blue-2', team: 'blue', bot: 'hard', position: { x: -0.9, y: 0, z: 14.8 } },
    { id: 'blue-3', team: 'blue', bot: 'hard', position: { x: 0, y: 0, z: 14.8 } },
    { id: 'blue-4', team: 'blue', bot: 'hard', position: { x: 0.9, y: 0, z: 14.8 } },
    { id: 'blue-5', team: 'blue', bot: 'hard', position: { x: 1.8, y: 0, z: 14.8 } },
  ];
  const game = await Game.create(7, specs, {}, { formation: 'squads-v1' });
  const bots = squadBots('hard', 7, nav);
  try {
    assert.equal(bots.length, 9);
    for (const bot of bots) {
      assert.ok(game.observe(bot.id).enemies.length > 0, `${bot.id} must see enemies before smoke`);
    }

    const playerActor = game.state.actors.find(a => a.id === 'player')!;
    const throwAim = aimUtilityThrow(eye(playerActor), { x: 0, y: 0, z: 11.2 }, 'smoke')!;
    assert.ok(throwAim);
    game.step([{ actorId: 'player', type: 'utility', kind: 'smoke', yaw: throwAim.yaw, pitch: throwAim.pitch }]);
    assert.equal(game.state.utilities?.length, 1);
    const smoke = game.state.utilities![0]!;
    assert.equal(smoke.kind, 'smoke');
    assert.equal(smoke.activeAt, UTILITY.smoke.deployTicks * SUBTICKS);
    assert.equal(smoke.expiresAt, (UTILITY.smoke.deployTicks + UTILITY.smoke.durationTicks) * SUBTICKS);

    while (game.state.tick < UTILITY.smoke.deployTicks - 1) game.step([]);
    for (const bot of bots) {
      assert.ok(game.observe(bot.id).enemies.length > 0, `${bot.id} still sees enemies one tick before smoke bloom`);
    }

    // Step onto exact activeAt tick: smoke blooms and blocks all 9 AI bots.
    game.step([]);
    assert.equal(game.state.time, smoke.activeAt);
    for (const bot of bots) {
      const obs = game.observe(bot.id);
      assert.equal(obs.enemies.length, 0, `${bot.id} LOS must be occluded across active smoke`);
      assert.equal(obs.bodyVisibleIds.length, 0);
      const cmds = bot.commands(obs);
      assert.equal(cmds.some(c => c.type === 'shoot'), false, `${bot.id} must never fire through smoke`);
    }

    // Move amber-2 INSIDE the volumetric smoke sphere: inside-out and outside-in sightlines remain blocked for all 9 bots.
    for (let i = 0; i < 90; i++) {
      game.step([{ actorId: 'amber-2', type: 'move', x: 0, z: 1, walk: true }]);
    }
    game.step([{ actorId: 'amber-2', type: 'move', x: 0, z: 0 }, { actorId: 'amber-2', type: 'aim', yaw: 0, pitch: 0 }]);
    const insideActor = game.state.actors.find(a => a.id === 'amber-2')!;
    assert.ok(Math.hypot(insideActor.position.x - smoke.position.x, insideActor.position.z - smoke.position.z) < smoke.radius * 0.8, 'amber-2 is physically inside smoke sphere');
    for (const bot of bots) {
      const obs = game.observe(bot.id);
      assert.equal(obs.enemies.length, 0, `${bot.id} must not see into, out of, or across smoke`);
      assert.equal(bot.commands(obs).some(c => c.type === 'shoot'), false);
    }

    // Human blind-fire check: bullets still physically penetrate smoke (CS2/Valorant rule).
    const pNow = game.state.actors.find(a => a.id === 'player')!;
    const targetEnemy = game.state.actors.find(a => a.id === 'blue-3')!;
    const blindAim = angles(eye(pNow), eye(targetEnemy));
    game.step([{ actorId: 'player', type: 'shoot', yaw: blindAim.yaw, pitch: blindAim.pitch }]);
    assert.equal(game.state.shots.length, 1);
    assert.equal(game.state.shots[0]!.hit, 'blue-3', 'physical bullet trace penetrates smoke volume');
    assert.equal(game.state.shots[0]!.visible, false, 'shot telemetry records smoke-occluded visibility');

    // Step to one tick before expiresAt: smoke is still active and blocking all 9 bots.
    const lastActiveTick = (UTILITY.smoke.deployTicks + UTILITY.smoke.durationTicks) - 1;
    while (game.state.tick < lastActiveTick) game.step([]);
    assert.equal(game.state.time, smoke.expiresAt - SUBTICKS);
    assert.equal(game.state.utilities?.length, 1);
    for (const bot of bots) {
      assert.equal(game.observe(bot.id).enemies.length, 0, `${bot.id} still occluded on final active tick`);
    }

    // Step 1 tick onto exact expiresAt: smoke dissipates immediately and all 9 bots regain normal LOS!
    game.step([]);
    assert.equal(game.state.time, smoke.expiresAt);
    assert.equal(game.state.utilities?.length, 0);
    for (const bot of bots) {
      assert.ok(game.observe(bot.id).enemies.length > 0, `${bot.id} immediately regains LOS on exact expiresAt tick`);
    }
  } finally {
    game.dispose();
    nav.dispose();
  }
});

test('same-frame smoke bloom cancels a later sub-tick queued bot shot without spending ammo', async () => {
  const specs: PlayerSpec[] = [
    { id: 'thrower', team: 'amber', position: { x: -2, y: 0, z: 7.8 } },
    { id: 'bot-sniper', team: 'blue', bot: 'hard', position: { x: 0, y: 0, z: 14.2 } },
    { id: 'runner', team: 'amber', position: { x: 0, y: 0, z: 8.2 } },
  ];
  const game = await Game.create(11, specs, {}, { utility: 'tactical-v1' });
  try {
    const thrower = game.state.actors.find(a => a.id === 'thrower')!;
    const aim = aimUtilityThrow(eye(thrower), { x: 0, y: 0, z: 11.0 }, 'smoke')!;
    game.step([{ actorId: 'thrower', type: 'utility', kind: 'smoke', yaw: aim.yaw, pitch: aim.pitch, at: 300 }]);
    const smoke = game.state.utilities![0]!;
    assert.equal(smoke.activeAt, UTILITY.smoke.deployTicks * SUBTICKS + 300);

    while (game.state.tick < UTILITY.smoke.deployTicks) game.step([]);
    const sniper = game.state.actors.find(a => a.id === 'bot-sniper')!;
    const runner = game.state.actors.find(a => a.id === 'runner')!;
    const shotAim = angles(eye(sniper), eye(runner));
    game.step([{ actorId: 'bot-sniper', type: 'shoot', yaw: shotAim.yaw, pitch: shotAim.pitch, targetId: 'runner', at: 600 }]);

    assert.equal(game.state.shots.length, 0, 'queued bot shot after same-frame smoke bloom must be cancelled');
    assert.equal(game.state.actors.find(a => a.id === 'bot-sniper')!.weapons.rifle.ammo, 24, 'cancelled queued shot must not spend ammo');
    assert.equal(game.state.utilityStats?.queuedShotsBlocked, 1);
  } finally {
    game.dispose();
  }
});

test('recon beacon enforces faction isolation, wall/range/smoke occlusion, exact expiresAt tick clearance and no-LOS-shot bot discipline', async () => {
  const nav = new Navigation();
  const specs: PlayerSpec[] = [
    { id: 'amber-1', team: 'amber', bot: 'normal', position: { x: -8, y: 0, z: 4 } },
    { id: 'amber-2', team: 'amber', bot: 'hard', position: { x: -11, y: 0, z: -12 } },
    { id: 'blue-open', team: 'blue', bot: 'normal', position: { x: -6.5, y: 0, z: 11 } },
    { id: 'blue-walled', team: 'blue', bot: 'normal', position: { x: -1.5, y: 0, z: 2 } },
    { id: 'blue-far', team: 'blue', bot: 'normal', position: { x: 8, y: 0, z: 14 } },
  ];
  const game = await Game.create(19, specs, {}, { formation: 'squads-v1' });
  const flankerBot = new Bot('amber-2', 'hard', 19, nav);
  try {
    const scout = game.state.actors.find(a => a.id === 'amber-1')!;
    const reconTarget = { x: -6.2, y: 0, z: 9.8 };
    const reconAim = aimUtilityThrow(eye(scout), reconTarget, 'recon')!;
    game.step([{ actorId: 'amber-1', type: 'utility', kind: 'recon', yaw: reconAim.yaw, pitch: reconAim.pitch }]);
    const beacon = game.state.utilities![0]!;
    assert.equal(beacon.kind, 'recon');

    while (game.state.tick < UTILITY.recon.deployTicks - 1) game.step([]);
    assert.deepEqual(game.observe('amber-1').revealedEnemies, []);

    game.step([]);
    assert.equal(game.state.time, beacon.activeAt);
    const amberObs = game.observe('amber-1');
    const allyObs = game.observe('amber-2');
    const blueObs = game.observe('blue-open');

    assert.deepEqual(amberObs.revealedEnemies?.map(e => e.id), ['blue-open']);
    assert.deepEqual(allyObs.revealedEnemies?.map(e => e.id), ['blue-open'], 'friendly teammates share legal recon reveal');
    assert.equal('hp' in amberObs.revealedEnemies![0]!, false, 'recon reveal must never leak private HP');
    assert.equal('weapons' in amberObs.revealedEnemies![0]!, false, 'recon reveal must never leak private ammo/weapons');

    assert.deepEqual(blueObs.revealedEnemies, []);
    assert.equal('revealedIds' in (blueObs.utilities?.[0] ?? {}), false);

    assert.equal(allyObs.enemies.length, 0);
    const botCmds = flankerBot.commands(allyObs);
    assert.equal(botCmds.some(c => c.type === 'shoot'), false, 'bot must never shoot at recon-only targets without direct LOS');
    assert.ok(botCmds.some(c => c.type === 'move' && (c.x !== 0 || c.z !== 0)), 'bot paths toward recon clue');

    const smokeAim = aimUtilityThrow(eye(game.state.actors.find(a => a.id === 'amber-1')!), { x: -6.4, y: 0, z: 10.5 }, 'smoke')!;
    while (game.state.time < (game.state.actors.find(a => a.id === 'amber-1')!.nextUtility ?? 0)) game.step([]);
    game.step([{ actorId: 'amber-1', type: 'utility', kind: 'smoke', yaw: smokeAim.yaw, pitch: smokeAim.pitch }]);
    const blockingSmoke = game.state.utilities!.find(u => u.kind === 'smoke')!;
    while (game.state.time < blockingSmoke.activeAt) game.step([]);
    assert.deepEqual(game.observe('amber-1').revealedEnemies, [], 'active smoke between/around beacon and enemy immediately blocks recon reveal');
  } finally {
    game.dispose();
    nav.dispose();
  }

  const g2 = await Game.create(23, [
    { id: 'a', team: 'amber', position: { x: 0, y: 0, z: 7.5 } },
    { id: 'b', team: 'blue', position: { x: 0, y: 0, z: 14.2 } },
  ], {}, { utility: 'tactical-v1' });
  try {
    const throwAim = aimUtilityThrow(eye(g2.state.actors[0]!), { x: 0, y: 0, z: 10.0 }, 'recon')!;
    g2.step([{ actorId: 'a', type: 'utility', kind: 'recon', yaw: throwAim.yaw, pitch: throwAim.pitch }]);
    const beacon = g2.state.utilities![0]!;
    while (g2.state.time < beacon.activeAt) g2.step([]);
    assert.deepEqual(g2.observe('a').revealedEnemies?.map(e => e.id), ['b']);

    while (g2.state.time < beacon.expiresAt - SUBTICKS) g2.step([]);
    assert.equal(g2.state.time, beacon.expiresAt - SUBTICKS);
    assert.deepEqual(g2.observe('a').revealedEnemies?.map(e => e.id), ['b']);

    g2.step([]);
    assert.equal(g2.state.time, beacon.expiresAt);
    assert.deepEqual(g2.observe('a').revealedEnemies, []);
    assert.equal(g2.state.utilities?.length, 0);
  } finally {
    g2.dispose();
  }
});

test('charges deplete deterministically, reset on nextRound, freeze public definitions, validate atomically and replay identically', async () => {
  assert.equal(Reflect.set(UTILITY.smoke, 'radius', 999), false);
  assert.equal(Reflect.set(SQUAD_UTILITY_LOADOUTS[1]!, 'smoke', 99), false);

  const specs = squadSpecs('normal');
  const a = await Game.create(42, specs, { roundTicks: 40 }, { formation: 'squads-v1' });
  const b = await Game.create(42, specs, { roundTicks: 40 }, { formation: 'squads-v1' });
  try {
    for (const invalid of [
      { actorId: 'player', type: 'utility', kind: 'flash', yaw: 0, pitch: 0 },
      { actorId: 'player', type: 'utility', kind: 'smoke', yaw: Number.NaN, pitch: 0 },
      { actorId: 'player', type: 'utility', kind: 'recon', yaw: 0, pitch: 2.1 },
    ]) {
      const before = a.stateHash;
      assert.throws(() => a.step([invalid as unknown as Command]), /Invalid utility/);
      assert.equal(a.stateHash, before);
    }

    const recordStep = (cmds: Command[]) => {
      a.step(cmds);
      b.step(cmds);
      assert.equal(a.stateHash, b.stateHash);
    };
    recordStep([
      { actorId: 'player', type: 'utility', kind: 'smoke', yaw: 0, pitch: 0.1, at: 125 },
      { actorId: 'amber-1', type: 'utility', kind: 'recon', yaw: 0.2, pitch: 0.15, at: 450 },
    ]);
    assert.equal(a.state.actors.find(x => x.id === 'player')!.utility?.smoke, 0);
    assert.equal(a.state.utilities?.length, 2);

    for (let i = 0; i < 28; i++) recordStep([]);
    recordStep([{ actorId: 'player', type: 'utility', kind: 'smoke', yaw: 0, pitch: 0.1 }]);
    assert.equal(a.state.utilities?.filter(u => u.actorId === 'player').length, 1, 'depleted charge cannot spawn extra smoke');

    while (a.state.phase === 'live') recordStep([]);
    a.nextRound();
    b.nextRound();
    assert.equal(a.stateHash, b.stateHash);
    assert.deepEqual(a.state.utilities, []);
    assert.deepEqual(a.state.actors.find(x => x.id === 'player')!.utility, { smoke: 1, recon: 1 });
  } finally {
    a.dispose();
    b.dispose();
  }
});

test('Controls KeyQ/KeyC, Three.js View, CanvasView and Hud reflect tactical utility state without mutating simulation', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const ev = (type: string, props: Record<string, unknown> = {}) => Object.assign(new Event(type, { cancelable: true }), props);
  const elements = new Map<string, any>();
  const getEl = (id: string): any => {
    if (!elements.has(id)) {
      elements.set(id, {
        id, hidden: true, textContent: '', innerHTML: '', dataset: {}, value: '100', checked: true, disabled: false, open: false,
        firstChild: { textContent: '' },
        style: { width: '', setProperty() {} },
        classList: { toggle() {}, remove() {}, add() {} },
        addEventListener() {}, focus() {}, showModal() { this.open = true; }, close() { this.open = false; },
        querySelector: (sel: string) => getEl(sel),
        contains: () => false, getClientRects: () => [], matches: () => false, offsetWidth: 0,
      });
    }
    return elements.get(id);
  };
  const docTarget = new EventTarget();
  const fakeDoc = Object.assign(docTarget, {
    pointerLockElement: null as unknown,
    hidden: false,
    activeElement: null,
    exitPointerLock() { fakeDoc.pointerLockElement = null; docTarget.dispatchEvent(ev('pointerlockchange')); },
    getElementById: getEl,
    createElement: () => getEl('dynamic'),
    querySelector: (sel: string) => getEl(sel),
  });
  const fakeWin = new EventTarget();
  const fakeCanvas = Object.assign(new EventTarget(), {
    clientWidth: 640, clientHeight: 360, width: 0, height: 0,
    async requestPointerLock() { fakeDoc.pointerLockElement = fakeCanvas; docTarget.dispatchEvent(ev('pointerlockchange')); },
    getContext: () => ({
      fillStyle: '', strokeStyle: '', lineWidth: 1, font: '',
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {}, createLinearGradient: () => ({ addColorStop() {} }),
      fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {}, closePath() {},
      save() {}, restore() {}, clearRect() {}, fillText() {},
    }),
  });
  const originals = new Map(['document', 'window'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true });

  const sceneUrl = new URL('../../src/candidates/offline-training-v1/render/scene.ts', import.meta.url);
  let sceneSource = readFileSync(sceneUrl, 'utf8');
  const viewDeps: Record<string, unknown> = {};
  class MockRenderer {
    domElement = { clientWidth: 640, clientHeight: 360 };
    info = { memory: {}, render: { calls: 0 } };
    setPixelRatio() {} setSize() {} render() {} dispose() {}
  }
  for (const m of sceneSource.matchAll(/^import (.*?) from '(.*?)';$/gm)) {
    if (m[1]!.startsWith('*')) { viewDeps.THREE = { ...THREE, WebGLRenderer: MockRenderer }; continue; }
    const imported = await import(new URL(m[2]!, sceneUrl).href);
    for (const name of m[1]!.slice(1, -1).split(',').map(s => s.trim()).filter(s => s && !s.startsWith('type '))) viewDeps[name] = imported[name];
  }
  sceneSource = stripTypeScriptTypes(sceneSource.replace(/^import .*;\n/gm, '').replace('export class View', 'class View'));
  const ThreeView = new Function(...Object.keys(viewDeps), 'globalThis', 'devicePixelRatio', `${sceneSource}\nreturn View;`)(...Object.values(viewDeps), { location: { search: '?environment=courtyard-v1' } }, 1);
  const threeView = new ThreeView({});

  const game = await Game.create(5, [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: 7.5 } },
    { id: 'enemy', team: 'blue', position: { x: 2.5, y: 0, z: 14.5 } },
  ], {}, { utility: 'tactical-v1' });
  const controls = new Controls(fakeCanvas as unknown as HTMLCanvasElement, () => {}, () => {});
  const canvasView = new CanvasView(fakeCanvas as unknown as HTMLCanvasElement);
  const hud = new Hud(() => {}, () => {}, () => {}, () => {}, new MouseSensitivity(() => ({ getItem: () => null, setItem() {}, removeItem() {} })));
  try {
    await controls.lock();
    now = 5; fakeDoc.dispatchEvent(ev('mousemove', { movementX: -60, movementY: -40 }));
    now = 8; fakeDoc.dispatchEvent(ev('keydown', { code: 'KeyQ', repeat: false }));
    const cmds1 = controls.commands(game.state.actors[0]!, 0, 16, 0);
    const smokeCmd = cmds1.find(c => c.type === 'utility' && c.kind === 'smoke')!;
    assert.ok(smokeCmd && smokeCmd.type === 'utility');
    assert.equal(smokeCmd.at, 500);
    game.step(cmds1);

    for (let i = 0; i < 25; i++) game.step([]);
    now = 22; fakeDoc.dispatchEvent(ev('mousemove', { movementX: 210, movementY: -20 }));
    now = 24; fakeDoc.dispatchEvent(ev('keydown', { code: 'KeyC', repeat: false }));
    const cmds2 = controls.commands(game.state.actors[0]!, 16, 32, game.state.time);
    assert.ok(cmds2.some(c => c.type === 'utility' && c.kind === 'recon'));
    game.step(cmds2);
    for (let i = 0; i < 16; i++) game.step([]);

    const state = game.state, hashBefore = game.stateHash, player = state.actors[0]!;
    const activeSmoke = state.utilities!.find(u => u.kind === 'smoke')!;
    const insideVis = utilityVisuals(state, player, activeSmoke.center);
    assert.equal(insideVis.smokes.length, 1);
    assert.equal(insideVis.recons.length, 1);
    assert.ok(insideVis.insideSmokeAlpha > 0.5, 'camera inside active smoke receives volumetric fog occlusion');

    threeView.render(state, player, controls.yaw, controls.pitch, 1000, 1 / 60, { position: activeSmoke.center, yaw: 0, pitch: 0, fov: 80 });
    assert.equal(threeView.smokes.length, 1);
    assert.equal(threeView.recons.length, 1);
    assert.equal(threeView.smokeVeil.visible, true);
    assert.equal(threeView.textures.size, 11, 'utility rendering never breaks courtyard texture budget');

    canvasView.render(state, player, controls.yaw, controls.pitch, 1000, 1 / 60);
    hud.update(state, player, 1000);
    assert.equal(getEl('utility-smoke-count').textContent, '0');
    assert.match(getEl('utility-smoke-state').textContent, /封烟/);
    assert.equal(getEl('utility-recon-count').textContent, '0');
    assert.match(getEl('utility-recon-state').textContent, /脉冲/);
    assert.equal(game.stateHash, hashBefore, 'presentation and HUD updates never mutate simulation hash');
  } finally {
    threeView.reset();
    threeView.dispose();
    canvasView.dispose();
    controls.dispose();
    game.dispose();
    for (const [k, d] of originals) { if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k); }
  }
});

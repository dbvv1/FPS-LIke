import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, type Observation } from '../../src/candidates/offline-training-v1/sim/game.js';
import { WEAPONS } from '../../src/candidates/offline-training-v1/content/weapons.js';
import { type GameState, type WeaponId } from '../../src/candidates/offline-training-v1/sim/types.js';
import { MouseSensitivity } from '../../src/candidates/offline-training-v1/input/sensitivity.js';
import { reviewedTrainingSearch } from '../../src/default-route.js';
import { buildRadarSnapshot } from '../../src/candidates/offline-training-v1/ui/tactical-radar.js';
import { SECOND } from '../../src/candidates/offline-training-v1/sim/types.js';
import { Hud } from '../../src/candidates/offline-training-v1/ui/hud.js';

// Only DOM storage is substituted. The constructor/update, weapon pose and Game
// are production code; no browser, input event or authoritative state is injected.
function mountHud(search?:string) {
  const nodes = new Map<string, ReturnType<typeof makeNode>>();
  function makeNode() {
    const classes = new Set<string>();
    return {
      innerHTML: '', textContent: '', hidden: false, open: false, value: 0, dataset: {},
      firstChild: { textContent: '' },
      style: { setProperty() {}, width: '' }, offsetWidth: 0,
      classList: {
        add(name: string) { classes.add(name); },
        remove(name: string) { classes.delete(name); },
        toggle(name: string, on: boolean) { if (on) classes.add(name); else classes.delete(name); },
        contains(name: string) { return classes.has(name); },
      },
      addEventListener() {},
      focus() {},
      showModal() { this.open = true; },
      close() { this.open = false; },
      querySelector(selector: string) { return node(selector.slice(1)); },
    };
  }
  function node(id: string): ReturnType<typeof makeNode> {
    if (!nodes.has(id)) nodes.set(id, makeNode());
    return nodes.get(id)!;
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { getElementById: node } });
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis,'location');
  if(search !== undefined) Object.defineProperty(globalThis,'location',{configurable:true,value:{search}});
  const sensitivity = new MouseSensitivity(() => ({ getItem: () => null, setItem() {}, removeItem() {} }));
  const hud = new Hud(() => {}, () => {}, () => {}, () => {}, sensitivity);
  return {
    hud,
    node,
    update(state: GameState, wall = 0, observed?: Observation) {
      const before = JSON.stringify(state);
      hud.update(state, state.actors.find(a => a.id === 'player')!, wall, undefined, observed);
      assert.equal(JSON.stringify(state), before, 'HUD must not rewrite the terminal snapshot');
      return {
        text: node('reload').textContent,
        hidden: node('reload-progress').hidden,
        progress: node('reload-progress').value,
        reloading: node('crosshair').classList.contains('reloading'),
      };
    },
    dispose() {
      if (previous) Object.defineProperty(globalThis, 'document', previous);
      else Reflect.deleteProperty(globalThis, 'document');
      if(search !== undefined) {
        if(previousLocation) Object.defineProperty(globalThis,'location',previousLocation);
        else Reflect.deleteProperty(globalThis,'location');
      }
    },
  };
}

const cleared = { text: '', hidden: true, progress: 0, reloading: false };

for (const weapon of ['rifle', 'pistol'] as const satisfies readonly WeaponId[]) {
  test(`training HUD clears ${weapon} reload only after real timeout, then restores next-round reload`, async t => {
    const game = await Game.create(1, [{ id: 'player', team: 'amber' }, { id: 'enemy', team: 'blue' }]);
    const hud = mountHud();
    try {
      while (game.state.tick < game.rules.roundTicks - 30) game.step();
      if (weapon === 'pistol') {
        game.step([{ actorId: 'player', type: 'switch', weapon }]);
        for (let i = 0; i < 12; i++) game.step();
      }
      game.step([{ actorId: 'player', type: 'shoot', yaw: 0, pitch: 1.4 }]);
      game.step([{ actorId: 'player', type: 'reload' }]);
      const live = game.state;
      assert.equal(live.phase, 'live');
      assert.ok(live.actors.find(a => a.id === 'player')!.reload);
      const active = hud.update(live);
      assert.match(active.text, /卸匣 1\/4 · \d+% · \d+\.\ds/);
      assert.equal(active.hidden, false);
      assert.equal(active.reloading, true);
      assert.ok(active.progress > 0);
      assert.deepEqual(hud.update(live, 10_000), active, 'pause keeps the active phase unchanged');

      while (game.state.phase === 'live') game.step();
      const ended = game.state;
      assert.equal(ended.result?.reason, 'timeout');
      assert.equal(ended.actors.find(a => a.id === 'player')!.reload, null, 'round settlement clears in-flight reload');
      const hash = game.stateHash;
      const terminal = hud.update(ended);
      t.diagnostic(JSON.stringify({ weapon, tick: ended.tick, time: ended.time, phase: ended.phase, hash, active, terminal }));
      assert.deepEqual(terminal, cleared);
      // Defense-in-depth: even if a frozen terminal snapshot carries a non-null reload field, HUD suppresses it.
      const frozenReloadState = structuredClone(ended);
      frozenReloadState.actors.find(a => a.id === 'player')!.reload = { weapon, end: ended.time + 50_000 };
      assert.deepEqual(hud.update(frozenReloadState, 20_000), cleared, 'wall time or frozen snapshot cannot revive a terminal cue');
      game.step();
      assert.equal(game.stateHash, hash, 'terminal simulation stays frozen');

      game.nextRound();
      assert.deepEqual(hud.update(game.state), cleared, 'next round clears without a HUD reset');
      game.step([{ actorId: 'player', type: 'shoot', yaw: 0, pitch: 1.4 }]);
      game.step([{ actorId: 'player', type: 'reload' }]);
      assert.equal(hud.update(game.state).reloading, true, 'new live reload is not suppressed');
      game.step([{ actorId: 'player', type: 'switch', weapon: 'pistol' }]);
      assert.deepEqual(hud.update(game.state), cleared, 'ordinary switch cancellation is preserved');
    } finally { hud.dispose(); game.dispose(); }
  });
}

test('a real death during reload clears the cue and preserves 5v5 survivor census while the team round is live', async () => {
  const specs = [
    { id: 'player', team: 'amber' as const, position: { x: 0, y: 0, z: 0 } },
    ...Array.from({ length: 4 }, (_, i) => ({ id: `ally-${i}`, team: 'amber' as const })),
    { id: 'enemy', team: 'blue' as const, position: { x: 0, y: 0, z: 5 } },
    ...Array.from({ length: 4 }, (_, i) => ({ id: `blue-${i}`, team: 'blue' as const })),
  ];
  const game = await Game.create(1, specs, {}, { formation: 'squads-v1' });
  const hud = mountHud();
  try {
    assert.match(hud.update(game.state).text, /^$/);
    assert.match(hud.node('goal').textContent, /存活 5:5/);
    game.step([{ actorId: 'player', type: 'shoot', yaw: 0, pitch: 1.4 }]);
    game.step([{ actorId: 'player', type: 'reload' }]);
    assert.equal(hud.update(game.state).reloading, true);
    game.step([{ actorId: 'enemy', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
    for (let i = 0; i < 30; i++) game.step();
    game.step([{ actorId: 'enemy', type: 'shoot', yaw: Math.PI, pitch: 0 }]);
    assert.equal(game.state.actors.find(a => a.id === 'player')!.hp, 0);
    assert.equal(game.state.phase, 'live');
    assert.deepEqual(hud.update(game.state), cleared);
    assert.match(hud.node('goal').textContent, /你已被击倒 · 等待本回合结束 · 存活 4:5/);
    assert.equal(hud.node('crosshair').hidden, true);
    assert.equal(hud.node('hint').hidden, true);
    hud.node('fatal').hidden = true;
    hud.hud.menu(true, game.state, game.state.actors.find(a => a.id === 'player')!);
    assert.match(hud.node('menu-title').textContent, /已被击倒/);
  } finally { hud.dispose(); game.dispose(); }
});

test('exhausted weapon reserve guides switching to usable or reloadable backup instead of impossible reload', async () => {
  const game = await Game.create(1, [{ id: 'player', team: 'amber' }, { id: 'enemy', team: 'blue' }]);
  const hud = mountHud();
  const player = () => game.state.actors.find(a => a.id === 'player')!;
  const spendTo = (ammo: number) => {
    while (player().weapons[player().weapon].ammo > ammo) {
      game.step([{ actorId: 'player', type: 'shoot', yaw: 0, pitch: 1.4 }]);
    }
  };
  const consumeReserve = () => {
    while (player().weapons[player().weapon].reserve > 0) {
      spendTo(0);
      game.step([{ actorId: 'player', type: 'reload' }]);
      while (player().reload) game.step();
    }
  };
  try {
    consumeReserve();
    spendTo(Math.floor(WEAPONS.rifle.magazine * .2));
    assert.equal(hud.update(game.state).text, '备用弹药耗尽');
    spendTo(0);
    assert.equal(hud.update(game.state).text, '弹药耗尽 · 2 切换手枪');
    game.step([{ actorId: 'player', type: 'switch', weapon: 'pistol' }]);
    spendTo(0);
    game.step([{ actorId: 'player', type: 'switch', weapon: 'rifle' }]);
    assert.equal(hud.update(game.state).text, '弹药耗尽 · 2 切换手枪后 R 换弹');
    game.step([{ actorId: 'player', type: 'switch', weapon: 'pistol' }]);
    consumeReserve();
    spendTo(0);
    assert.equal(hud.update(game.state).text, '双武器弹药耗尽');
    while (game.state.phase === 'live') game.step();
    assert.deepEqual(hud.update(game.state), cleared, 'settled round clears exhausted ammo prompt');
  } finally { hud.dispose(); game.dispose(); }
});

test('actual HUD objective keeps old structure and displays relay AV only with explicit query',async()=>{
  const game=await Game.create(9,[{id:'player',team:'amber',position:{x:0,y:0,z:10}},{id:'enemy',team:'blue',position:{x:10,y:0,z:14}}],{plantTicks:8,bombTicks:10});
  const visual=reviewedTrainingSearch+'&relayPilot=relay-service-v1';
  const baseline=mountHud(visual);
  try{
    baseline.update(game.state);
    assert.doesNotMatch(baseline.node('hud').innerHTML,/id="relay-state"/);
    assert.match(baseline.node('goal').textContent,/按住 E 安放/);
  }finally{baseline.dispose();}
  const candidate=mountHud(visual+'&relayAV=relay-feedback-v1');
  try{
    candidate.update(game.state);
    assert.match(candidate.node('hud').innerHTML,/id="relay-state" role="status"/);
    assert.match(candidate.node('relay-state').textContent,/07 检修站 ═ 待机/);
    game.step([{actorId:'player',type:'interact',held:true}]); candidate.update(game.state);
    assert.match(candidate.node('relay-state').textContent,/安放进行中/);
    assert.equal(candidate.node('interaction').hidden,false);
    game.step([{actorId:'player',type:'interact',held:false}]);candidate.update(game.state);
    assert.match(candidate.node('relay-state').textContent,/已中断/);
    assert.equal(candidate.node('interaction').hidden,true);
    game.step([{actorId:'player',type:'interact',held:true}]);candidate.update(game.state);
    for(let i=0;i<7;i++)game.step();
    candidate.update(game.state);
    assert.match(candidate.node('relay-state').textContent,/▲ 激活/);
    assert.match(candidate.node('goal').textContent,/守住信标/);
    while(game.state.phase==='live')game.step();
    candidate.update(game.state);
    assert.match(candidate.node('relay-state').textContent,/回合结束／待机/);
    game.nextRound();candidate.hud.reset();candidate.update(game.state);
    assert.match(candidate.node('relay-state').textContent,/═ 待机/);
    assert.doesNotMatch(candidate.node('relay-state').textContent,/中断|进行中/);
  }finally{candidate.dispose();game.dispose();}
});

test('carrier who holds E while moving inside the site sees why planting has not started', async () => {
  const game = await Game.create(9, [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: 10 } },
    { id: 'enemy', team: 'blue', position: { x: 10, y: 0, z: 14 } },
  ], {}, { movement: 'ground-v1' });
  const ui = mountHud();
  const check = (copy: RegExp, progress: boolean) => {
    ui.update(game.state);
    assert.match(ui.node('goal').textContent, copy);
    assert.equal(!ui.node('interaction').hidden, progress);
  };
  try {
    game.step([{ actorId: 'player', type: 'move', x: 1, z: 0 }]);
    check(/松开移动键.*按住 E 安放/, false);
    game.step([{ actorId: 'player', type: 'interact', held: true }]);
    check(/保持 E.*松开移动键/, false);
    game.step([{ actorId: 'player', type: 'move', x: 0, z: 0 }]);
    assert.ok(Math.abs(game.observe('player').self.velocity!.x) >= 0.01);
    check(/保持 E.*等待滑行停止/, false);
    for (let i = 0; !game.state.interaction && i < 120; i++) game.step();
    assert.equal(game.state.interaction?.kind, 'plant');
    check(/已抵达信标点/, true);
    for (let i = 0; !game.state.bomb.planted && i < 200; i++) game.step();
    assert.equal(game.state.bomb.planted, true, 'no second E edge needed');
    check(/守住信标/, false);
  } finally { ui.dispose(); game.dispose(); }
});

test('movement hint is local to the live carrier inside the site', async () => {
  for (const mode of ['outside', 'ally-carrier', 'defender'] as const) {
    const player = { id: 'player', team: mode === 'defender' ? 'blue' as const : 'amber' as const,
      position: { x: 0, y: 0, z: mode === 'outside' ? 0 : 10 } };
    const game = await Game.create(9, [player,
      { id: 'opponent', team: mode === 'defender' ? 'amber' : 'blue' },
      ...(mode === 'ally-carrier' ? [{ id: 'a-carrier', team: 'amber' as const }] : []),
    ], { roundTicks: 8 });
    const ui = mountHud();
    try {
      game.step([{ actorId: 'player', type: 'move', x: 1, z: 0 }]);
      ui.update(game.state);
      assert.doesNotMatch(ui.node('goal').textContent, /松开移动键|等待滑行停止/, mode);
      while (game.state.phase === 'live') game.step();
      ui.update(game.state);
      assert.match(ui.node('goal').textContent, /本回合已结束/);
    } finally { ui.dispose(); game.dispose(); }
  }
});

for (const ending of ['defuse', 'explosion'] as const) {
  test(`radar retires the live beacon when a real round ends by ${ending}`, async () => {
    const game = await Game.create(7, [
      { id: 'attacker', team: 'amber', position: { x: 0, y: 0, z: 10 } },
      { id: 'player', team: 'blue', position: { x: 1, y: 0, z: 10 } },
    ]);
    const ui = mountHud();
    const radar = () => buildRadarSnapshot(game.state, game.observe('player').self, 0);
    try {
      game.step([{ actorId: 'attacker', type: 'interact', held: true }]);
      for (let i=0; !game.state.bomb.planted && i<200; i++) game.step();
      assert.ok(game.state.bomb.planted);
      const deadline = game.state.bomb.explodeAt!;
      for (let i=0; deadline - game.state.time > 9 * SECOND && i<1000; i++) game.step();
      ui.update(game.state);
      assert.equal(ui.node('radar-intel').textContent, '信标激活');
      assert.equal(radar().site.urgent, true);
      assert.ok(radar().droppedBomb);
      assert.match(ui.node('radio-feed').innerHTML, /信标即将引爆/);
      if (ending === 'defuse') {
        game.step([{ actorId: 'player', type: 'interact', held: true }]);
        assert.equal(game.state.interaction?.kind, 'defuse');
        game.step([{ actorId: 'player', type: 'interact', held: false }]);
        assert.equal(game.state.interaction, null);
        ui.update(game.state);
        assert.equal(ui.node('radar-intel').textContent, '信标激活', 'interruption is not successful removal');
        game.step([{ actorId: 'player', type: 'interact', held: true }]);
      }
      for (let i=0; game.state.phase==='live' && i<600; i++) game.step();
      assert.equal(game.state.result?.reason, ending);
      assert.equal(game.state.bomb.planted, true, 'historical plant survives settlement');
      assert.equal(game.state.bomb.explodeAt, deadline);
      ui.update(game.state);
      assert.match(ui.node('goal').textContent, /本回合已结束/);
      assert.equal(ui.node('radio-feed').innerHTML, '');
      assert.equal(ui.node('timer').classList.contains('urgent'), false);
      assert.equal(ui.node('radar-intel').textContent, ending === 'defuse' ? '信标已拆除' : '信标已引爆');
      assert.equal(radar().site.urgent, false);
      assert.equal(radar().site.planted, false, 'site ring returns to neutral');
      assert.equal(radar().droppedBomb, null, 'completed objective is not a live badge');
    } finally { ui.dispose(); game.dispose(); }
  });
}

test('ordinary squad HUD does not ask a second defender to take an occupied beacon', async () => {
  const site = { x: 0, y: 0, z: 10 };
  const game = await Game.create(7, [
    { id: 'a-carrier', team: 'amber', position: site },
    { id: 'player', team: 'blue', position: { ...site, x: -1 } },
    { id: 'ally', team: 'blue', position: { ...site, x: 1 }, bot: 'normal' },
    ...Array.from({length: 4}, (_, n) => ({ id: 'other-a' + n, team: 'amber' as const })),
    ...Array.from({length: 3}, (_, n) => ({ id: 'other-d' + n, team: 'blue' as const })),
  ], {}, { formation: 'squads-v1' });
  const ui = mountHud();
  const update = () => ui.update(game.state, 0, game.observe('player'));
  const interact = (actorId: string, held: boolean) => game.step([{ actorId, type: 'interact', held }]);
  try {
    interact('a-carrier', true);
    update();
    assert.equal(game.observe('player').alliedInteraction, null);
    assert.doesNotMatch(ui.node('goal').textContent, /队友正在拆除/);
    for (let i = 0; !game.state.bomb.planted && i < 185; i++) game.step();
    assert.ok(game.state.bomb.planted);
    interact('ally', true);
    interact('player', true);
    update();
    assert.equal(game.observe('player').alliedInteraction?.actorId, 'ally');
    assert.equal(game.observe('a-carrier').alliedInteraction, null);
    assert.equal(ui.node('interaction').hidden, true);
    assert.match(ui.node('goal').textContent, /队友正在拆除/);
    assert.doesNotMatch(ui.node('goal').textContent, /按住 E/);
    ui.update(game.state); // Legacy/snapshot-only view has no team observation.
    assert.match(ui.node('goal').textContent, /按住 E 拆除/);

    // The player's already-held E takes over on the first eligible tick.
    interact('ally', false);
    update();
    assert.equal(game.state.interaction?.actorId, 'player');
    assert.equal(ui.node('interaction').hidden, false);
    assert.match(ui.node('goal').textContent, /保持 E.*拆除/);
    interact('player', false);
    update();
    assert.equal(game.state.interaction, null);
    assert.match(ui.node('goal').textContent, /按住 E 拆除/);
    assert.equal(ui.node('interaction').hidden, true);
    interact('player', true);
    for (let i = 0; game.state.phase === 'live' && i < 305; i++) game.step();
    update();
    assert.equal(game.state.result?.reason, 'defuse');
    assert.match(ui.node('goal').textContent, /已拆除.*本回合已结束/);
    assert.equal(ui.node('interaction').hidden, true);
  } finally { ui.dispose(); game.dispose(); }
});

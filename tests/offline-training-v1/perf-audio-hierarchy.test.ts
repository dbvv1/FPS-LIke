import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import * as THREE from 'three';
import { reviewedTrainingSearch } from '../../src/default-route.js';
import { frameBudget, resumeFrameBudget, TICK_MS, MAX_CATCHUP_STEPS } from '../../src/candidates/offline-training-v1/frame-budget.js';
import { trainingFeelEnabled } from '../../src/candidate-route.js';
import { interpolateState } from '../../src/candidates/offline-training-v1/render/interpolation.js';
import { squadsRequested, squadSpecs, squadBots } from '../../src/candidates/offline-training-v1/session/squads.js';
import { TrainingMatch, completeMatchRequested } from '../../src/candidates/offline-training-v1/session/match.js';
import { MAP } from '../../src/candidates/offline-training-v1/content/map.js';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import { SECOND, SUBTICKS, type Command, type Vec3 } from '../../src/candidates/offline-training-v1/sim/types.js';
import { synthesize, type Cue } from '../../src/candidates/offline-training-v1/render/synth.js';
import {
  Soundscape,
  MAX_POLYPHONY,
  TIER_BUDGET,
  CLOSE_THREAT_DISTANCE,
  beaconTickInterval,
  classifySoundTier,
  computeDistanceAttenuation,
  computeWallOcclusion,
  type SpatialMixRequest,
} from '../../src/candidates/offline-training-v1/render/audio.js';

function makeCanvas2dMock() {
  return {
    width: 256,
    height: 256,
    getContext: () => ({
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      lineCap: 'butt',
      fillRect() {},
      strokeRect() {},
      clearRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      closePath() {},
      fill() {},
      stroke() {},
      save() {},
      restore() {},
      clip() {},
      translate() {},
      rotate() {},
      scale() {},
      setLineDash() {},
      arc() {},
      ellipse() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
      putImageData() {},
      drawImage() {},
    }),
  };
}

type PassRecord = {
  target: 'default-fb' | 'rt';
  isFullScene: boolean;
  overrideType: string | null;
  overrideAlphaTest: number;
  visibleMeshes: number;
  pbrMeshes: number;
};

test('reviewed default home hits lighting-post depth fast path (zero 2nd PBR pass) and cuts draw calls & shadow casters', async () => {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    value: { createElement: () => makeCanvas2dMock() },
    configurable: true,
  });

  const renderPasses: PassRecord[] = [];
  class InstrumentedRenderer {
    domElement = { clientWidth: 1280, clientHeight: 720 };
    info = { memory: { geometries: 0, textures: 0 }, render: { calls: 0 } };
    outputColorSpace = THREE.SRGBColorSpace;
    toneMapping: THREE.ToneMapping = THREE.NoToneMapping;
    toneMappingExposure = 1;
    autoClear = true;
    shadowMap = { enabled: false, type: THREE.PCFShadowMap, autoUpdate: true };
    capabilities = { getMaxAnisotropy: () => 4 };
    private currentTarget: unknown = null;
    private clearColor = new THREE.Color();
    private clearAlpha = 1;
    setPixelRatio() {}
    getPixelRatio() { return 1; }
    setSize() {}
    setRenderTarget(t: unknown) { this.currentTarget = t; }
    getRenderTarget() { return this.currentTarget; }
    clear() {}
    clearDepth() {}
    getClearColor(target: THREE.Color) { return target.copy(this.clearColor); }
    setClearColor(c: THREE.ColorRepresentation) { this.clearColor.set(c); }
    getClearAlpha() { return this.clearAlpha; }
    setClearAlpha(a: number) { this.clearAlpha = a; }
    render(scene: THREE.Scene, _camera: THREE.Camera) {
      let visibleMeshes = 0, pbrMeshes = 0;
      const walk = (o: THREE.Object3D) => {
        if (!o.visible) return;
        if ((o as THREE.Mesh).isMesh) {
          visibleMeshes++;
          const ov = scene.overrideMaterial;
          const raw = (o as THREE.Mesh).material;
          const mats = ov ? [ov] : (Array.isArray(raw) ? raw : [raw]);
          if (mats.some(m => m instanceof THREE.MeshStandardMaterial)) pbrMeshes++;
        }
        for (let i = 0; i < o.children.length; i++) walk(o.children[i]!);
      };
      walk(scene);
      this.info.render.calls += visibleMeshes;
      renderPasses.push({
        target: this.currentTarget === null ? 'default-fb' : 'rt',
        isFullScene: (scene as THREE.Scene).isScene === true,
        overrideType: scene.overrideMaterial ? scene.overrideMaterial.type : null,
        overrideAlphaTest: scene.overrideMaterial ? scene.overrideMaterial.alphaTest : 0,
        visibleMeshes,
        pbrMeshes,
      });
    }
    dispose() {}
  }

  const url = new URL('../../src/candidates/offline-training-v1/render/scene.ts', import.meta.url);
  let source = readFileSync(url, 'utf8');
  const deps: Record<string, unknown> = {};
  for (const m of source.matchAll(/^import (.*?) from '(.*?)';$/gm)) {
    if (m[1]!.startsWith('*')) {
      deps.THREE = { ...THREE, WebGLRenderer: InstrumentedRenderer };
      continue;
    }
    const imported = await import(new URL(m[2]!, url).href);
    for (const name of m[1]!.slice(1, -1).split(',').map(s => s.trim()).filter(s => s && !s.startsWith('type '))) {
      const [orig, alias] = name.split(/\s+as\s+/);
      deps[alias ?? orig!] = imported[orig!];
    }
  }
  source = stripTypeScriptTypes(source.replace(/^import .*;\n/gm, '').replace('export class View', 'class View'));
  const View = new Function(...Object.keys(deps), 'globalThis', 'devicePixelRatio', `${source}\nreturn View;`)(
    ...Object.values(deps),
    { location: { search: reviewedTrainingSearch } },
    1,
  );

  const origFetch = globalThis.fetch;
  const origTexLoad = THREE.TextureLoader.prototype.loadAsync;
  globalThis.fetch = (async (input: string) => new Response(await readFile(new URL(input)))) as typeof fetch;
  THREE.TextureLoader.prototype.loadAsync = async () => new THREE.Texture<HTMLImageElement>();

  const view = new View({});
  const game = await Game.create(1, squadSpecs('normal'), {}, { formation: 'squads-v1' });
  try {
    for (let i = 0; i < 100 && (view.info.art?.state === 'loading' || view.info.materials?.state === 'loading'); i++) {
      await new Promise(r => setTimeout(r, 5));
    }
    assert.equal(view.info.art.state, 'ready');
    assert.equal(view.info.materials.state, 'ready');
    assert.equal(view.info.dressing.id, 'courtyard-dressing-v1');

    // Preserve BoxGeometry > 10 contract on scene.children
    const boxChildren = view.scene.children.filter((o: { geometry?: { type: string } }) => o.geometry?.type === 'BoxGeometry');
    assert.ok(boxChildren.length > 10, `expected > 10 BoxGeometry direct children, got ${boxChildren.length}`);

    game.step([]);
    const state = game.state;
    const player = state.actors.find(a => a.id === 'player')!;

    // Warmup frame 1 initializes actor meshes & caches
    view.render(state, player, 0, 0, 16, 0.016);

    // Steady-state frame 2
    renderPasses.length = 0;
    view.renderer.info.render.calls = 0;
    view.render(state, player, 0.15, -0.05, 32, 0.016);

    assert.equal(view.post.stats.depthFastPath, true, 'depth reconstruction must hit depthFastPath');
    assert.equal(view.post.stats.pbrDepthDraws, 0, 'zero world meshes may run a second PBR pass for depth');
    assert.ok(view.post.stats.skippedDepthObjects >= 2, 'sky dome and merged grime decal skip depth rebuild');
    assert.ok(view.post.stats.opaqueDepthDraws > 20, 'opaque surfaces batch under depthOnly MeshDepthMaterial');
    assert.equal(view.post.stats.alphaDepthDraws, 2, 'merged alphaTest foliage uses dedicated leafDepth pass');

    // Verify default-fb full-scene passes: opaque depthOnly + alpha leafDepth + non-world cue pass (zero PBR world depth pass)
    const defaultFbScenePasses = renderPasses.filter(p => p.target === 'default-fb' && p.isFullScene);
    assert.equal(defaultFbScenePasses.length, 3);
    assert.equal(defaultFbScenePasses[0]!.overrideType, 'MeshDepthMaterial');
    assert.equal(defaultFbScenePasses[0]!.pbrMeshes, 0);
    assert.equal(defaultFbScenePasses[1]!.overrideType, 'MeshDepthMaterial');
    assert.ok(defaultFbScenePasses[1]!.overrideAlphaTest > 0.4);
    assert.equal(defaultFbScenePasses[1]!.pbrMeshes, 0);

    // Shadow casters, point lights and total draw submissions significantly reduced vs baseline (50 casters, 4 point lights, 231 scene draws)
    let pointLights = 0, visibleShadowCasters = 0;
    const inspect = (o: THREE.Object3D) => {
      if (o instanceof THREE.PointLight) pointLights++;
      if (!o.visible) return;
      if ((o as THREE.Mesh).isMesh && o.castShadow) visibleShadowCasters++;
      for (let i = 0; i < o.children.length; i++) inspect(o.children[i]!);
    };
    inspect(view.scene);

    const totalSceneDraws = renderPasses.filter(p => p.isFullScene).reduce((sum, p) => sum + p.visibleMeshes, 0);
    assert.equal(pointLights, 1, '4 overlapping local PointLights converged to 1 canopy fill light');
    assert.ok(visibleShadowCasters <= 32, `expected <= 32 visible shadow casters (down from 50), got ${visibleShadowCasters}`);
    assert.ok(totalSceneDraws <= 165, `expected <= 165 scene mesh draws (down from 231), got ${totalSceneDraws}`);
  } finally {
    view.dispose();
    game.dispose();
    globalThis.fetch = origFetch;
    THREE.TextureLoader.prototype.loadAsync = origTexLoad;
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('steady-state View.render() executes multiple active combat frames with zero Vector3/Matrix4/reverse/traverse allocations', async () => {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    value: { createElement: () => makeCanvas2dMock() },
    configurable: true,
  });

  let vec3Allocations = 0;
  let mat4Allocations = 0;
  let colorAllocations = 0;

  class TrackedVector3 extends THREE.Vector3 {
    constructor(x?: number, y?: number, z?: number) {
      super(x, y, z);
      vec3Allocations++;
    }
  }
  class TrackedMatrix4 extends THREE.Matrix4 {
    constructor(...args: ConstructorParameters<typeof THREE.Matrix4>) {
      super(...args);
      mat4Allocations++;
    }
  }
  class TrackedColor extends THREE.Color {
    constructor(...args: ConstructorParameters<typeof THREE.Color>) {
      super(...args);
      colorAllocations++;
    }
  }
  class NullRenderer {
    domElement = { clientWidth: 1280, clientHeight: 720 };
    info = { memory: {}, render: { calls: 0 } };
    outputColorSpace = THREE.SRGBColorSpace;
    toneMapping: THREE.ToneMapping = THREE.NoToneMapping;
    toneMappingExposure = 1;
    autoClear = true;
    shadowMap = { enabled: false, type: THREE.PCFShadowMap, autoUpdate: true };
    capabilities = { getMaxAnisotropy: () => 4 };
    private clearColor = new THREE.Color();
    private clearAlpha = 1;
    setPixelRatio() {}
    getPixelRatio() { return 1; }
    setSize() {}
    setRenderTarget() {}
    getRenderTarget() { return null; }
    clear() {}
    clearDepth() {}
    getClearColor(t: THREE.Color) { return t.copy(this.clearColor); }
    setClearColor(c: THREE.ColorRepresentation) { this.clearColor.set(c); }
    getClearAlpha() { return this.clearAlpha; }
    setClearAlpha(a: number) { this.clearAlpha = a; }
    render() {}
    dispose() {}
  }

  const url = new URL('../../src/candidates/offline-training-v1/render/scene.ts', import.meta.url);
  let source = readFileSync(url, 'utf8');
  const deps: Record<string, unknown> = {};
  for (const m of source.matchAll(/^import (.*?) from '(.*?)';$/gm)) {
    if (m[1]!.startsWith('*')) {
      deps.THREE = {
        ...THREE,
        Vector3: TrackedVector3,
        Matrix4: TrackedMatrix4,
        Color: TrackedColor,
        WebGLRenderer: NullRenderer,
      };
      continue;
    }
    const imported = await import(new URL(m[2]!, url).href);
    for (const name of m[1]!.slice(1, -1).split(',').map(s => s.trim()).filter(s => s && !s.startsWith('type '))) {
      const [orig, alias] = name.split(/\s+as\s+/);
      deps[alias ?? orig!] = imported[orig!];
    }
  }
  source = stripTypeScriptTypes(source.replace(/^import .*;\n/gm, '').replace('export class View', 'class View'));
  const View = new Function(...Object.keys(deps), 'globalThis', 'devicePixelRatio', `${source}\nreturn View;`)(
    ...Object.values(deps),
    { location: { search: reviewedTrainingSearch } },
    1,
  );

  const origFetch = globalThis.fetch;
  const origTexLoad = THREE.TextureLoader.prototype.loadAsync;
  globalThis.fetch = (async (input: string) => new Response(await readFile(new URL(input)))) as typeof fetch;
  THREE.TextureLoader.prototype.loadAsync = async () => new THREE.Texture<HTMLImageElement>();

  const view = new View({});
  const game = await Game.create(1, squadSpecs('normal'), {}, { formation: 'squads-v1' });
  try {
    for (let i = 0; i < 100 && (view.info.art?.state === 'loading' || view.info.materials?.state === 'loading'); i++) {
      await new Promise(r => setTimeout(r, 5));
    }

    // Fire a shot to pre-warm impact mesh pool of size 1, then run warmup render
    const initialPlayer = game.state.actors.find(a => a.id === 'player')!;
    game.step([
      { actorId: initialPlayer.id, type: 'move', x: 1, z: -1 },
      { actorId: initialPlayer.id, type: 'shoot', yaw: 0, pitch: 0 },
    ]);
    const warmState = game.state;
    view.render(warmState, warmState.actors.find(a => a.id === 'player')!, 0, 0, 16, 0.016);

    let traverseCalls = 0;
    const origTraverse = view.scene.traverse.bind(view.scene);
    view.scene.traverse = (cb: (o: THREE.Object3D) => void) => {
      traverseCalls++;
      return origTraverse(cb);
    };

    let computeNormalsCalls = 0;
    const origNormals = THREE.BufferGeometry.prototype.computeVertexNormals;
    THREE.BufferGeometry.prototype.computeVertexNormals = function () {
      computeNormalsCalls++;
      return origNormals.call(this);
    };

    let reverseCalls = 0;
    const origReverse = Array.prototype.reverse;
    Array.prototype.reverse = function () {
      reverseCalls++;
      return origReverse.call(this);
    };

    try {
      // Run 12 consecutive frames covering both moving/reloading ticks and stationary sub-tick frames
      for (let f = 1; f <= 12; f++) {
        if (f % 2 === 0) {
          const cmds: Command[] = [
            { actorId: 'player', type: 'move', x: Math.sin(f), z: Math.cos(f) },
            ...(f === 4 ? [{ actorId: 'player', type: 'reload' } as Command] : []),
          ];
          for (const actor of warmState.actors) {
            if (actor.id !== 'player') cmds.push({ actorId: actor.id, type: 'move', x: 0.5, z: -0.5 });
          }
          game.step(cmds);
        }
        const st = game.state;
        const pl = st.actors.find(a => a.id === 'player')!;

        vec3Allocations = 0;
        mat4Allocations = 0;
        colorAllocations = 0;
        computeNormalsCalls = 0;
        reverseCalls = 0;
        traverseCalls = 0;

        view.render(st, pl, f * 0.05, -0.02, 16 + f * 8, 0.008);

        assert.equal(vec3Allocations, 0, `frame ${f} allocated Vector3`);
        assert.equal(mat4Allocations, 0, `frame ${f} allocated Matrix4`);
        assert.equal(colorAllocations, 0, `frame ${f} allocated Color`);
        assert.equal(computeNormalsCalls, 0, `frame ${f} called BufferGeometry.computeVertexNormals`);
        assert.equal(reverseCalls, 0, `frame ${f} called Array.prototype.reverse`);
        assert.equal(traverseCalls, 0, `frame ${f} called scene.traverse`);
      }
    } finally {
      Array.prototype.reverse = origReverse;
      THREE.BufferGeometry.prototype.computeVertexNormals = origNormals;
    }
  } finally {
    view.dispose();
    game.dispose();
    globalThis.fetch = origFetch;
    THREE.TextureLoader.prototype.loadAsync = origTexLoad;
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else Reflect.deleteProperty(globalThis, 'document');
  }
});

test('client sub-tick (steps === 0) render frames skip redundant game.state clone, game.observe raycast, and hidden #debug-state JSON.stringify', async () => {
  const clientSource = stripTypeScriptTypes(
    readFileSync(new URL('../../src/candidates/offline-training-v1/client.ts', import.meta.url), 'utf8').replace(/^import .*;\n/gm, ''),
  );
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

  let start!: () => void, clock = 0, raf!: (now: number) => void;
  let stateReads = 0, observeCalls = 0, debugWrites = 0;
  const created: Game[] = [];
  const window = Object.assign(new EventTarget(), {
    location: { search: '?gameplay=offline-training-v1&match=complete-v1&squads=offline-v1' },
  }) as unknown as Window & typeof globalThis;
  const canvas = new EventTarget();
  const elements = new Map<string, { hidden: boolean; _text: string; textContent: string }>();
  const getEl = (id: string) => {
    if (!elements.has(id)) {
      const el = {
        hidden: true,
        _text: '',
        get textContent() { return this._text; },
        set textContent(v: string) { if (id === 'debug-state') debugWrites++; this._text = v; },
      };
      elements.set(id, el);
    }
    return elements.get(id)!;
  };
  const document = {
    hidden: false,
    hasFocus: () => true,
    querySelector: () => canvas,
    createElement: () => ({ getContext: () => null }),
    getElementById: getEl,
  };
  class StubView { backend = 'canvas2d-cpu'; info = {}; render() {} reset() {} resize() {} dispose() {} }
  class StubHud { difficulty = 'normal' as const; constructor(a: () => void) { start = a; } setBusy() {} menu() {} reset() {} update() {} message() {} }
  class StubControls {
    locked = false; yaw = 0; pitch = 0;
    constructor(_c: unknown, private changed: (l: boolean) => void) {}
    async lock() { this.locked = true; this.changed(true); }
    pause() { this.locked = false; this.changed(false); }
    reset() {} discardBefore() {} commands() { return []; } dispose() {}
  }
  class StubSound { enabled = true; async unlock() {} update() {} reset() {} dispose() {} }
  class StubMatchPanel { update() {} }

  const deps = {
    frameBudget, resumeFrameBudget, TICK_MS, MAX_CATCHUP_STEPS, trainingFeelEnabled, interpolateState,
    squadsRequested, squadSpecs, squadBots: () => [],
    Game: {
      async create(seed: number, specs: Parameters<typeof Game.create>[1], rules: Parameters<typeof Game.create>[2], options: Parameters<typeof Game.create>[3]) {
        const g = await Game.create(seed, specs, rules, options);
        created.push(g);
        const origObserve = g.observe.bind(g);
        return new Proxy(g, {
          get(target, prop, receiver) {
            if (prop === 'state') { stateReads++; return Reflect.get(target, prop, receiver); }
            if (prop === 'observe') return (id: string) => { observeCalls++; return origObserve(id); };
            const val = Reflect.get(target, prop, receiver);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });
      },
    },
    Bot: class { commands() { return []; } },
    initNavigation: async () => {},
    Navigation: class { dispose() {} },
    Controls: StubControls,
    MouseSensitivity: class { dirty = false; value = 1; },
    View: StubView,
    CanvasView: StubView,
    Soundscape: StubSound,
    RESULT_HOLD_MS: 700,
    Hud: StubHud,
    TrainingMatch,
    completeMatchRequested,
    MatchPanel: StubMatchPanel,
    document,
    window,
    performance: { now: () => clock },
    requestAnimationFrame: (fn: (now: number) => void) => { raf = fn; return 1; },
    cancelAnimationFrame: () => {},
    console: { error() {} },
  };

  try {
    await new AsyncFunction(...Object.keys(deps), clientSource)(...Object.values(deps));
    start();
    await new Promise(r => setImmediate(r));

    // Advance one simulation tick to enter steady running state
    clock = 20;
    raf(clock);

    // Sub-tick frames (steps === 0): 24ms, 28ms, 32ms (< 20 + 16.666ms)
    stateReads = 0;
    observeCalls = 0;
    debugWrites = 0;
    for (const subClock of [24, 28, 32]) {
      clock = subClock;
      raf(clock);
    }
    assert.equal(stateReads, 0, 'zero game.state structuredClones on steps === 0 frames');
    assert.equal(observeCalls, 0, 'zero game.observe Rapier raycasts on steps === 0 frames');
    assert.equal(debugWrites, 0, 'zero hidden #debug-state JSON.stringify writes on steps === 0 frames');

    // Next simulation tick (steps === 1) refreshes state, observe, and debug receipt
    clock = 40;
    raf(clock);
    assert.ok(stateReads >= 1, 'tick advance refreshes cached snapshot');
    assert.equal(observeCalls, 1, 'tick advance refreshes player observation once');
    assert.equal(debugWrites, 1, 'tick advance refreshes #debug-state once');
  } finally {
    window.dispatchEvent(new Event('pagehide'));
    for (const g of created) g.dispose();
  }
});

test('5-tier spatial audio mixer enforces polyphony budget, priority preemption, dynamic ducking, 4-stage reload, beacon acceleration and wall occlusion low-pass', async () => {
  // 1. All 18 procedural cues synthesize valid, bounded, DC-free waveforms
  const allCues: Cue[] = [
    'shot', 'step', 'reload-out', 'reload-in', 'reload-bolt', 'bolt', 'reload-ready',
    'hit', 'head', 'kill', 'hurt', 'plant', 'defuse', 'beacon-tick', 'round-end',
    'smoke-bloom', 'smoke-fade', 'recon-pulse',
  ];
  for (const cue of allCues) {
    const wave = synthesize(cue, 'rifle', 48000);
    assert.ok(wave.length > 0 && wave.every(Number.isFinite), `invalid samples for ${cue}`);
    assert.equal(wave[0], 0, `${cue} must start at zero`);
    assert.ok(Math.abs(wave.at(-1)!) < 0.01, `${cue} must decay smoothly to silence`);
    assert.ok(Math.max(...wave.map(Math.abs)) <= 0.751, `${cue} peak bounded`);
  }

  // 2. Tier classification & accelerating beacon-tick monotonicity
  assert.equal(classifySoundTier('beacon-tick', false, false, 12), 1);
  assert.equal(classifySoundTier('kill', true, false, 0), 1);
  assert.equal(classifySoundTier('reload-bolt', true, false, 0), 2);
  assert.equal(classifySoundTier('reload-ready', true, false, 0), 2);
  assert.equal(classifySoundTier('smoke-bloom', false, false, 8), 3);
  assert.equal(classifySoundTier('recon-pulse', false, false, 15), 3);
  assert.equal(classifySoundTier('shot', false, true, CLOSE_THREAT_DISTANCE - 0.5), 4);
  assert.equal(classifySoundTier('step', false, true, 6), 4);
  assert.equal(classifySoundTier('shot', false, true, CLOSE_THREAT_DISTANCE + 1), 5);
  assert.equal(classifySoundTier('step', false, false, 5), 5); // friendly step -> Tier 5

  assert.ok(beaconTickInterval(24) > beaconTickInterval(12));
  assert.ok(beaconTickInterval(12) > beaconTickInterval(5));
  assert.ok(beaconTickInterval(5) > beaconTickInterval(1));

  // 3. Wall occlusion vs direct LOS monotonicity at equal distance
  // MAP.walls includes 'left-divider' at x = -4 (half.x = 0.6, y = 0..3.4, z = -9..7) and 'right-divider' at x = +4.
  const listener: Vec3 = { x: -6.5, y: 1.55, z: 0 };
  const directSource: Vec3 = { x: -6.5, y: 1.1, z: -8 }; // 8m clear corridor along west lane (between west-cover and left-divider)
  const oneWallSource: Vec3 = { x: 1.5, y: 1.1, z: 0 }; // 8m across left-divider (1 wall)
  const twoWallSource: Vec3 = { x: 9.5, y: 1.1, z: 0 }; // 16m across left-divider + right-divider (2 walls)
  const directFarSource: Vec3 = { x: -6.5, y: 1.1, z: -16 }; // 16m clear corridor along west lane

  const occDirect8 = computeWallOcclusion(listener, directSource, MAP.walls);
  const occOneWall8 = computeWallOcclusion(listener, oneWallSource, MAP.walls);
  const occDirect16 = computeWallOcclusion(listener, directFarSource, MAP.walls);
  const occTwoWall16 = computeWallOcclusion(listener, twoWallSource, MAP.walls);

  assert.equal(occDirect8.occluded, false);
  assert.equal(occOneWall8.occluded, true);
  assert.equal(occOneWall8.wallCount, 1);
  assert.equal(occTwoWall16.occluded, true);
  assert.equal(occTwoWall16.wallCount, 2);

  // Equal-distance (8m) occluded vs direct LOS: strictly lower cutoffHz and gainScale
  assert.ok(occOneWall8.cutoffHz < 1800 && occOneWall8.cutoffHz < occDirect8.cutoffHz);
  assert.ok(occOneWall8.gainScale < occDirect8.gainScale);
  // Equal-distance (16m) 2 walls vs 1 wall & direct LOS: strictly lower cutoffHz and gainScale
  assert.ok(occTwoWall16.cutoffHz < occOneWall8.cutoffHz && occTwoWall16.cutoffHz < occDirect16.cutoffHz);
  assert.ok(occTwoWall16.gainScale < occOneWall8.gainScale);
  assert.ok(computeDistanceAttenuation(4, 40) > computeDistanceAttenuation(14, 40));
  assert.ok(computeDistanceAttenuation(14, 40) > computeDistanceAttenuation(30, 40));

  // 4. Live WebAudio graph mock with BiquadFilterNode verifying 16-source priority preemption & ducking
  const createdNodes: Array<{
    stopped: boolean;
    gain: { value: number };
    pan: { value: number };
    filter: { type: string; frequency: { value: number }; Q: { value: number } };
  }> = [];

  class MockAudioContext {
    state = 'running';
    sampleRate = 48000;
    destination = {};
    private pendingGain: { value: number } | null = null;
    private pendingPan: { value: number } | null = null;
    private pendingFilter: { type: string; frequency: { value: number }; Q: { value: number } } | null = null;
    createBuffer(_ch: number, len: number) { return { length: len, copyToChannel() {} }; }
    createGain() {
      const g = { value: 0 };
      this.pendingGain = g;
      return { gain: g, connect(next: unknown) { return next; }, disconnect() {} };
    }
    createStereoPanner() {
      const p = { value: 0 };
      this.pendingPan = p;
      return { pan: p, connect(next: unknown) { return next; }, disconnect() {} };
    }
    createBiquadFilter() {
      const f = { type: 'lowpass', frequency: { value: 20000 }, Q: { value: 1 } };
      this.pendingFilter = f;
      return { ...f, connect(next: unknown) { return next; }, disconnect() {} };
    }
    createBufferSource() {
      const record = {
        stopped: false,
        gain: { value: 0 },
        pan: { value: 0 },
        filter: { type: 'lowpass', frequency: { value: 20000 }, Q: { value: 1 } },
      };
      return {
        buffer: null,
        onended: null as (() => void) | null,
        connect: (next: unknown) => next,
        disconnect() {},
        start: () => {
          if (this.pendingGain) record.gain = this.pendingGain;
          if (this.pendingPan) record.pan = this.pendingPan;
          if (this.pendingFilter) record.filter = this.pendingFilter;
          createdNodes.push(record);
        },
        stop: () => { record.stopped = true; },
      };
    }
    close() { return Promise.resolve(); }
  }

  const origAudio = globalThis.AudioContext;
  globalThis.AudioContext = MockAudioContext as unknown as typeof AudioContext;
  const game = await Game.create(1, squadSpecs('normal'), {}, { formation: 'squads-v1' });
  const sound = new Soundscape();
  try {
    await sound.unlock();
    const state = game.state;
    const player = state.actors.find(a => a.id === 'player')!;
    player.position = { x: -6.5, y: 0, z: 0 };

    // Submit 16 simultaneous multi-tier sources in a single frame
    const burst: SpatialMixRequest[] = [
      // 6 Tier 5 background sources (far shots, ally footsteps, remote reloads)
      { cue: 'shot', position: { x: 8, y: 0, z: 14 }, radius: 40, enemy: true },
      { cue: 'shot', position: { x: 8, y: 0, z: -14 }, radius: 40, enemy: true },
      { cue: 'shot', position: { x: -8, y: 0, z: -16 }, radius: 40, enemy: true },
      { cue: 'step', position: { x: -8, y: 0, z: -5 }, radius: 13, enemy: false },
      { cue: 'step', position: { x: -8, y: 0, z: 6 }, radius: 13, enemy: false },
      { cue: 'reload-out', position: { x: 0, y: 0, z: 2 }, radius: 9, enemy: true },
      // 4 Tier 4 close threats (< 14m enemy shots/steps: direct LOS vs occluded behind left-divider)
      { cue: 'step', position: { x: -6.5, y: 0, z: -8 }, radius: 13, enemy: true }, // 8m direct LOS
      { cue: 'step', position: { x: 1.5, y: 0, z: 0 }, radius: 13, enemy: true }, // 8m occluded behind left-divider
      { cue: 'shot', position: { x: -6.5, y: 0, z: 9 }, radius: 40, enemy: true },
      { cue: 'shot', position: { x: -1, y: 0, z: -2 }, radius: 40, enemy: true },
      // 3 Tier 3 tactical utilities
      { cue: 'smoke-bloom', position: { x: -6, y: 0, z: 4 }, radius: 24 },
      { cue: 'recon-pulse', position: { x: 0, y: 0, z: 8 }, radius: 26 },
      { cue: 'smoke-fade', position: { x: -8, y: 0, z: -10 }, radius: 24 },
      // 2 Tier 2 local weapon cues
      { cue: 'shot', self: true },
      { cue: 'reload-out', self: true },
      // 2 Tier 1 critical cues
      { cue: 'beacon-tick', position: { x: 0, y: 0, z: 10 }, radius: 38 },
      { cue: 'head', self: true },
    ];
    sound.mixBatch(burst, player, 0, MAP.walls);

    const diag1 = sound.diagnostics;
    assert.equal(diag1.activeCount, MAX_POLYPHONY, `polyphony capped at ${MAX_POLYPHONY}`);
    for (const tier of [1, 2, 3, 4, 5] as const) {
      assert.ok(diag1.activeByTier[tier] <= TIER_BUDGET[tier], `tier ${tier} exceeds cap`);
    }
    // Every submitted Tier 1, Tier 2 and Tier 3 voice survived; excess Tier 5 voices were dropped first
    assert.equal(diag1.activeByTier[1], 2);
    assert.equal(diag1.activeByTier[2], 2);
    assert.equal(diag1.activeByTier[3], 3);
    assert.equal(diag1.activeByTier[4], 4);
    assert.equal(diag1.activeByTier[5], 1);
    assert.equal(diag1.droppedByTier[1], 0);
    assert.equal(diag1.droppedByTier[2], 0);
    assert.equal(diag1.droppedByTier[3], 0);
    assert.ok(diag1.droppedByTier[5] >= 5, 'lowest-priority Tier 5 voices dropped when polyphony budget fills');

    // Check occluded vs direct 8m enemy step inside active voices
    const directStep = diag1.voices.find(v => v.cue === 'step' && v.tier === 4 && !v.occluded)!;
    const occludedStep = diag1.voices.find(v => v.cue === 'step' && v.tier === 4 && v.occluded)!;
    assert.ok(directStep && occludedStep);
    assert.ok(occludedStep.cutoffHz < 1800 && occludedStep.cutoffHz < directStep.cutoffHz);
    assert.ok(occludedStep.gain < directStep.gain);

    // Check Tier 5 dynamic ducking when Tier 1/2 active
    const tier5Voice = diag1.voices.find(v => v.tier === 5)!;
    assert.ok(Math.abs(tier5Voice.gain - tier5Voice.baseGain * 0.42) < 1e-6, 'Tier 5 dynamically ducked under Tier 1/2');

    // Cross-frame preemption: a new Tier 1 kill confirmation evicts the remaining active Tier 5 voice
    sound.mixBatch([{ cue: 'kill', self: true }], player, 0, MAP.walls);
    const diag2 = sound.diagnostics;
    assert.equal(diag2.activeCount, MAX_POLYPHONY);
    assert.equal(diag2.activeByTier[1], 3);
    assert.equal(diag2.activeByTier[5], 0, 'Tier 5 voice preempted by incoming Tier 1 cue');
    assert.equal(diag2.preemptedByTier[5], 1);
    assert.ok(createdNodes.some(n => n.stopped), 'evicted WebAudio source node was stopped');

    // 5. Verify 4-stage local reload sequence (reload-out -> reload-in -> reload-bolt -> reload-ready)
    sound.reset();
    const reloadTotal = 114 * SUBTICKS;
    player.weapon = 'rifle';
    player.reload = { weapon: 'rifle', end: reloadTotal };
    state.time = Math.round(reloadTotal * 0.1);
    const observedReloadStages: Cue[] = [];
    const latestCue = () => sound.diagnostics.voices.at(-1)?.cue;
    state.sounds = [{ id: 1, actorId: player.id, position: { ...player.position }, kind: 'reload', radius: 9, time: state.time }];
    state.soundSequence = 2;
    sound.update(state, player, 0, []);
    observedReloadStages.push(latestCue()!);
    state.time = Math.round(reloadTotal * 0.62);
    sound.update(state, player, 0, []);
    observedReloadStages.push(latestCue()!);
    state.time = Math.round(reloadTotal * 0.82);
    sound.update(state, player, 0, []);
    observedReloadStages.push(latestCue()!);
    state.time = Math.round(reloadTotal * 0.96);
    sound.update(state, player, 0, []);
    observedReloadStages.push(latestCue()!);

    assert.deepEqual(observedReloadStages, ['reload-out', 'reload-in', 'reload-bolt', 'reload-ready']);
    assert.equal(sound.diagnostics.activeByTier[2], TIER_BUDGET[2]);
  } finally {
    sound.dispose();
    game.dispose();
    globalThis.AudioContext = origAudio;
  }
});

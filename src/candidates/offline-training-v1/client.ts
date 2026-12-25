import { frameBudget, resumeFrameBudget, TICK_MS, MAX_CATCHUP_STEPS } from './frame-budget.js';
import { trainingFeelEnabled } from '../../candidate-route.js';
import { interpolateState } from './render/interpolation.js';
import { squadsRequested, squadSpecs, squadBots } from './session/squads.js';
import { Game } from './sim/game.js';
import { Bot } from './sim/bot.js';
import { initNavigation, Navigation } from './sim/navigation.js';
import { Controls } from './input/controls.js';
import { MouseSensitivity } from './input/sensitivity.js';
import { View } from './render/scene.js';
import { CanvasView } from './render/canvas.js';
import { Soundscape } from './render/audio.js';
import { RESULT_HOLD_MS } from './render/feedback.js';
import { Hud } from './ui/hud.js';
import type { Actor, GameState } from './sim/types.js';
import { TrainingMatch, completeMatchRequested } from './session/match.js';
import { MatchPanel } from './ui/match-panel.js';
// Fixed, built-in smoke tape; never accepts external commands or mutates simulation state.
const smokeParams = new URLSearchParams(window.location?.search ?? '');
const smokeEnabled = smokeParams.getAll('smoke').length === 1 && smokeParams.get('smoke') === 'ground-v1' && smokeParams.getAll('gameplay').length === 1 && smokeParams.get('gameplay') === 'offline-training-v1';
let smokePass = 0, smokeSteps = 0, smokeComplete = false;
const smokeRuns: { ticks: number; hash: string }[] = [];
const feelEnabled = trainingFeelEnabled(window.location?.search ?? '');
let previousState: GameState | null = null;
let cachedState: GameState | null = null;
let cachedAudibleIds: number[] = [];
let stateDirty = true, debugDirty = true, lastRunningState = false, lastLockedState = false;
let canvas = document.querySelector<HTMLCanvasElement>('#stage')!;
let renderFallback: string | null = null;
let game: Game, nav: Navigation, bot: Bot, bots: Bot[] = [], view: View | CanvasView, controls: Controls;
let ready = false, running = false, restarting = false, frameId = 0, simStart = 0, lastFrame = performance.now();
let resumeWall: number | null = null;
let startupCancelled = false;
const clientEvents = new AbortController();
const startupCancellation = new Error('Scene startup cancelled by navigation');
let resultRevealAt: number | null = null;
let squads = false;
let match: TrainingMatch | null = null, matchPanel: MatchPanel | null = null;
const sound = new Soundscape();
const sensitivity = new MouseSensitivity(() => window.localStorage);
const hud = new Hud(() => void resume(), () => next(), () => void restart(), enabled => { if (startupCancelled) return; sound.enabled = enabled; if (enabled) void sound.unlock().catch(() => { if (!startupCancelled) hud.message('当前浏览器未启用音频，画面与操作仍可继续。'); }); }, sensitivity);
hud.setBusy(true);
function invalidateTickCache() {
  cachedState = null;
  stateDirty = true;
  debugDirty = true;
}
// Shared read-only receipt for DOM-only and programmatic consumers.
function acceptanceState() {
  return { ready, renderFallback, acceptance: { requiredTicksPerRun: 144, requiredRuns: 2, movement: feelEnabled ? 'ground-v1' : 'baseline' }, ...(smokeEnabled ? { smoke: { version: 'ground-v1', pass: smokePass, steps: smokeSteps, complete: smokeComplete, runs: smokeRuns.map(run => ({ ...run })) } } : {}) };
}
function player(state: GameState = cachedState ?? (cachedState = game.state)): Actor {
  for (let i = 0; i < state.actors.length; i++) if (state.actors[i]!.id === 'player') return state.actors[i]!;
  return state.actors[0]!;
}
// Fatal errors and permanent departure share one terminal owner. Mark it first:
// disposal can synchronously invoke input callbacks or settle asynchronous work.
function terminate() {
  if (startupCancelled) return;
  startupCancelled = true; ready = false; running = false;
  resumeWall = null; resultRevealAt = null;
  cancelAnimationFrame(frameId); clientEvents.abort();
  try { hud.disposeLocalRecording?.(); } catch (error) { console.error(error); }
  // Input stops before scene/game resources. One faulty disposer must not retain
  // the remaining owners; preserve its error separately from the original fault.
  for (const resource of [controls, view, game, nav, sound]) {
    try { resource?.dispose(); } catch (error) { console.error(error); }
  }
}
function fail(error: unknown) {
  if (startupCancelled) return;
  terminate();
  hud.menu(false); // Release the modal so the existing fatal message remains accessible.
  const target = document.getElementById('fatal')!;
  target.hidden = false; target.textContent = `场景运行失败：${error instanceof Error ? error.message : String(error)}。请重新加载，或使用支持 Canvas2D / WebGL2 的桌面浏览器。`;
  console.error(error);
}
async function resume() {
  if (!ready || restarting || (cachedState ?? (cachedState = game.state)).phase === 'over') return;
  if (smokeEnabled && smokeComplete) return;
  if (smokeEnabled) { previousState = null; running = true; debugDirty = true; simStart = performance.now(); hud.menu(false); return; }
  hud.message('');
  // Keep pointer lock in the gesture; audio permission must not delay/revive a start.
  void sound.unlock().catch(() => { if (!startupCancelled) hud.message('音频未启用，画面与操作可以继续。'); });
  await controls.lock();
}
function next() {
  const current = cachedState ?? (cachedState = game.state);
  if (!ready || restarting || current.phase !== 'over') return;
  if (match?.summary.complete) { void restart(); return; }
  if (match && !match.canAdvance(current)) return;
  resultRevealAt = null; previousState = null; game.nextRound(); invalidateTickCache();
  const fresh = cachedState = game.state, local = player(fresh);
  controls.reset(local); sound.reset(); view.reset(); hud.reset();
  hud.menu(true, fresh, local); hud.update(fresh, local, performance.now(), controls.yaw, game.observe(local.id)); void resume();
}
async function restart() {
  if (!ready || restarting) return;
  restarting = true; running = false; resultRevealAt = null; debugDirty = true; controls.pause(); hud.setBusy(true);
  let replacing = false;
  try {
    const replacement = await Game.create(1, squads ? squadSpecs(hud.difficulty) : [{ id: 'player', team: 'amber' }, { id: 'bot', team: 'blue', bot: hud.difficulty }], {}, { ...(squads ? { formation: 'squads-v1' as const } : {}), ...(feelEnabled ? { movement: 'ground-v1' as const } : {}) });
    if (startupCancelled) { replacement.dispose(); return; }
    replacing = true; const previous = game; game = replacement; previous.dispose(); previousState = null; invalidateTickCache(); match?.reset(); if (squads) bots = squadBots(hud.difficulty, 1, nav); else bot = new Bot('bot', hud.difficulty, 0x85ebca6a, nav);
    const fresh = cachedState = game.state, local = player(fresh);
    controls.reset(local); view.reset(); sound.reset(); hud.reset(); (hud as { resetMatch?: () => void }).resetMatch?.(); hud.menu(true, fresh, local);
  } catch (error) {
    if (!startupCancelled) {
      if (replacing) fail(error);
      else {
        // A rejected replacement did not consume the current round. Keep its
        // owners and offer the existing Continue/Restart actions, still paused.
        invalidateTickCache();
        const retained = cachedState = game.state;
        hud.menu(true, retained, player(retained));
        hud.message(`重新开始失败：${error instanceof Error ? error.message : String(error)}。原对局已保留，可继续或重试。`);
        console.error(error);
      }
    }
  }
  finally { restarting = false; if (!startupCancelled) hud.setBusy(false); }
}
function frame(now: number) {
  if (startupCancelled) return;
  const previousFrame = lastFrame;
  const dt = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000)); lastFrame = now;
  try {
    if (ready) {
      const tickMs = TICK_MS;
      let advancedSteps = 0;
      if (running) {
        if (!smokeEnabled) {
          const foreground = !document.hidden && document.hasFocus() && controls.locked;
          const resuming = resumeWall !== null;
          const budget = resuming
            ? resumeFrameBudget(now, performance.now(), resumeWall!, foreground)
            : frameBudget(now, previousFrame, simStart, foreground);
          resumeWall = null;
          if (budget.pause) {
            running = false; previousState = null; invalidateTickCache(); controls.pause();
            const paused = cachedState = game.state;
            hud.menu(true, paused, player(paused));
            hud.message('游戏已暂停：窗口失焦或发生长时间停顿。点击继续重新锁定鼠标。');
          } else if (resuming) {
            simStart = budget.start;
          } else if (budget.dropped) {
            controls.discardBefore(budget.start);
            simStart = budget.start;
          }
        }
        // Explicit smoke retains its own one-step tape. Normal foreground play
        // uses wall time, bounded catch-up and no retained stale input bursts.
        const targetTime = smokeEnabled ? simStart + tickMs : now;
        let steps = 0;
        while (running && targetTime >= simStart + tickMs && steps++ < (smokeEnabled ? 1 : MAX_CATCHUP_STEPS)) {
          const prior = cachedState ?? (cachedState = game.state);
          const actor = player(prior);
          if (feelEnabled) previousState = prior;
          game.step([...(smokeEnabled ? [{ actorId: actor.id, type: 'move' as const, x: 0, z: smokeSteps < 60 ? -1 : smokeSteps >= 90 && smokeSteps < 114 ? 1 : 0 }] : controls.commands(actor, simStart, simStart + tickMs, prior.time)), ...(squads ? bots.flatMap(b => b.commands(game.observe(b.id))) : bot.commands(game.observe('bot')))]); simStart += tickMs;
          cachedState = game.state;
          advancedSteps++;
          if (smokeEnabled && ++smokeSteps === 144) {
            running = false;
            debugDirty = true;
            smokeRuns.push({ ticks: cachedState.tick, hash: game.stateHash });
            if (smokePass === 0) {
              const oldGame = game;
              void restart().then(() => { if (!startupCancelled && game !== oldGame) { smokePass = 1; smokeSteps = 0; invalidateTickCache(); void resume(); } });
            } else { smokeComplete = true; hud.menu(true, cachedState, player(cachedState)); }
          }
          if (cachedState.phase === 'over') {
            // The authoritative result is already settled. Leave its visible
            // reaction unobscured briefly; no gameplay or collision is extended.
            match?.observe(cachedState, player(cachedState));
            running = false; debugDirty = true; resultRevealAt = now + RESULT_HOLD_MS; controls.pause(); hud.menu(false);
          }
        }
      }
      if (advancedSteps > 0 || cachedState === null) {
        if (cachedState === null) cachedState = game.state;
        stateDirty = true;
        debugDirty = true;
      }
      const state = cachedState, actor = player(state);
      if (running !== lastRunningState || controls.locked !== lastLockedState) {
        lastRunningState = running;
        lastLockedState = controls.locked;
        debugDirty = true;
      }
      if (resultRevealAt !== null && now >= resultRevealAt) { resultRevealAt = null; debugDirty = true; hud.menu(true, state, actor); }
      const visual = feelEnabled && running ? interpolateState(previousState, state, smokeEnabled ? 0.5 : (now - simStart) / tickMs) : state;
      const materialState = (view.info as {materials?:{state:string}}).materials?.state;
      if (materialState === 'fallback' && !renderFallback) {
        renderFallback = '候选材质加载失败，已恢复默认材质；对局可继续。';
        debugDirty = true;
        const notice = document.getElementById('render-mode')!; notice.textContent = renderFallback; notice.hidden = false;
      }
      let visualActor = actor;
      if (visual !== state) {
        for (let i = 0; i < visual.actors.length; i++) if (visual.actors[i]!.id === actor.id) { visualActor = visual.actors[i]!; break; }
      }
      view.render(visual, visualActor, controls.yaw, controls.pitch, now, dt);
      if (stateDirty) {
        stateDirty = false;
        const observed = game.observe(actor.id);
        const observedSounds = observed.sounds;
        cachedAudibleIds.length = observedSounds.length;
        for (let i = 0; i < observedSounds.length; i++) cachedAudibleIds[i] = observedSounds[i]!.id;
        hud.update(state, actor, now, controls.yaw, observed, controls.pitch);
        if (match) matchPanel!.update(state, actor, match.summary);
        sound.update(state, actor, controls.yaw, cachedAudibleIds);
      } else if (running) {
        (hud as { syncOrientation?: (yaw: number, pitch?: number) => void }).syncOrientation?.(controls.yaw, controls.pitch);
      }
      const debugNode = document.getElementById('debug-state')!;
      if (debugDirty || !debugNode.hidden) {
        debugDirty = false;
        debugNode.textContent = JSON.stringify({ ...acceptanceState(), backend: view.backend, running, locked: controls.locked, tick: state.tick, round: state.round, phase: state.phase, time: state.time, yaw: controls.yaw, pitch: controls.pitch, player: { position: actor.position, hp: actor.hp, weapon: actor.weapon, ammo: actor.weapons[actor.weapon].ammo, reload: actor.reload, input: actor.input }, score: state.score, result: state.result }, null, 2);
      }
    }
  } catch (error) { fail(error); return; }
  frameId = requestAnimationFrame(frame);
}
// Install teardown before asynchronous navigation/game initialization.
// A departed page must not later create a world or resume the disposed client.
window.addEventListener('pagehide', event => {
  if (!event.persisted) { terminate(); return; }
  hud.leaveLocalRecording?.();
  running = false; debugDirty = true; cancelAnimationFrame(frameId); controls?.pause();
}, { signal: clientEvents.signal });
window.addEventListener('pageshow', event => {
  if (event.persisted && ready && !startupCancelled) { lastFrame = performance.now(); simStart = lastFrame; invalidateTickCache(); const current = cachedState = game.state; hud.menu(true, current, player(current)); frameId = requestAnimationFrame(frame); }
}, { signal: clientEvents.signal });
try {
  squads = squadsRequested(window.location?.search ?? '');
  if (completeMatchRequested(window.location?.search ?? '')) { match = new TrainingMatch(); matchPanel = new MatchPanel(); }
  const probe = document.createElement('canvas');
  const webgl = probe.getContext('webgl2');
  if (webgl) {
    webgl.getExtension('WEBGL_lose_context')?.loseContext();
    try { view = new View(canvas); }
    catch {
      // A WebGL-bound canvas cannot acquire a 2D context. Replace it before input ownership starts.
      const replacement = canvas.cloneNode(false) as HTMLCanvasElement;
      canvas.replaceWith(replacement); canvas = replacement;
      view = new CanvasView(canvas); renderFallback = '场景表现初始化失败，已退回默认 CPU 渲染；候选 3D 效果未启用。';
    }
  } else { view = new CanvasView(canvas); renderFallback = '此浏览器未启用 WebGL2，已退回默认 CPU 渲染；候选 3D 效果未启用。'; }
  // The View owns a live context before navigation/physics finish loading.
  canvas.addEventListener('webglcontextlost', event => { event.preventDefault(); fail(new Error('WebGL context lost; reload the page to recover')); }, { signal: clientEvents.signal });
  document.getElementById('render-mode')!.hidden = !renderFallback;
  if (renderFallback) document.getElementById('render-mode')!.textContent = renderFallback;
  await initNavigation(); if (startupCancelled) throw startupCancellation;
  nav = new Navigation();
  game = await Game.create(1, squads ? squadSpecs(hud.difficulty) : [{ id: 'player', team: 'amber' }, { id: 'bot', team: 'blue', bot: hud.difficulty }], {}, { ...(squads ? { formation: 'squads-v1' as const } : {}), ...(feelEnabled ? { movement: 'ground-v1' as const } : {}) });
  if (startupCancelled) { game.dispose(); throw startupCancellation; }
  if (squads) bots = squadBots(hud.difficulty, 1, nav); else bot = new Bot('bot', hud.difficulty, 0x85ebca6a, nav);
  cachedState = game.state;
  controls = new Controls(canvas, locked => {
    if (startupCancelled) return;
    // A delayed pointer-lock acquisition must not resume behind a new settings draft.
    if (locked && sensitivity.dirty) { controls.pause(); hud.message('灵敏度尚未应用，请先保存或取消修改。'); return; }
    const current = cachedState ?? (cachedState = game.state);
    previousState = null; running = locked && current.phase === 'live'; debugDirty = true;
    if (!running) { sound.pauseRelayFeedback?.(); hud.pauseRelayFeedback?.(); }
    else { const local = player(current); sound.resumeRelayFeedback?.(current, local); hud.resumeRelayFeedback?.(current, local); }
    resumeWall = running ? performance.now() : null;
    hud.menu(!running && resultRevealAt === null, current, player(current));
  }, text => hud.message(text), () => sensitivity.value);
  controls.reset(player(cachedState));
  document.getElementById('pause-button')!.onclick = () => { if (startupCancelled) return; resultRevealAt = null; debugDirty = true; controls.pause(); const current = cachedState ?? (cachedState = game.state); hud.menu(true, current, player(current)); };
  window.addEventListener('resize', () => view.resize(), { signal: clientEvents.signal });
  const setScoreboard = (visible: boolean) => (hud as { setScoreboardVisible?: (v: boolean) => void }).setScoreboardVisible?.(visible);
  window.addEventListener('keydown', event => {
    if (event.code !== 'Tab' || !running || !controls.locked) return;
    event.preventDefault();
    setScoreboard(true);
  }, { signal: clientEvents.signal });
  window.addEventListener('keyup', event => { if (event.code === 'Tab') setScoreboard(false); }, { signal: clientEvents.signal });
  window.addEventListener('blur', () => setScoreboard(false), { signal: clientEvents.signal });
  ready = true; invalidateTickCache(); const initial = cachedState = game.state; hud.setBusy(false); hud.menu(true, initial, player(initial));
  hud.mountLocalRecording?.(sound);
  if (view.backend === 'canvas2d-cpu') hud.message('此浏览器未启用 WebGL2，已使用 CPU 场景。操作和对局规则相同，3D 画面仍需另验。');
  // Read-only observability for smoke tests; no command injection or simulation mutation.
  Object.defineProperty(window, 'fpsClient', { value: Object.freeze({
    snapshot: (): GameState => game.state,
    state: () => ({ ...acceptanceState(), ...(squads ? { squads: { version: 'offline-v1', formation: game.options.formation, botIds: bots.map(b=>b.id) } } : {}), ...(match ? { match: match.summary } : {}), running, locked: controls.locked, backend: view.backend, yaw: controls.yaw, pitch: controls.pitch, ...view.info }),
  }) });
  if (smokeEnabled) void resume();
  frameId = requestAnimationFrame(frame);
} catch (error) { if (!startupCancelled) fail(error); }

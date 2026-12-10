import type { Actor, Command } from '../sim/types.js';
type Action = Command extends infer C ? C extends Command ? Omit<C, 'actorId' | 'at'> : never : never;
type Trigger = { type: 'trigger'; held: boolean };
type Queued = { time: number; action: Action | Trigger };
// A new instance may reuse the canvas before an old request settles.
const lockOwners = new WeakMap<HTMLCanvasElement, symbol>();
const REENTRY_SHIELD_MS = 4;

export class Controls {
  yaw = 0; pitch = 0; locked = false; shooting = false;
  private ownerToken = Symbol('controls');
  private held = new Set<string>();
  private queue: Queued[] = [];
  private triggerHeld = false;
  private sprinting = false;
  private requestPending = false;
  private promisePending = false;
  private rawAttempt = false;
  private rawFallbackErrorsToIgnore = 0;
  private pointerDownWhileUnlocked = false;
  private unlockedPressEvent: Event | null = null;
  private hasEverLocked = false;
  private wasUnlockedMidSession = false;
  private reentryShieldActive = false;
  private reentryLockTime = -Infinity;
  private lastLockAcquiredAt = -Infinity;
  private reentryFrameId: number | null = null;
  private lockGeneration = 0;
  private abort = new AbortController();
  private removeCaptureDown: () => void;

  constructor(private canvas: HTMLCanvasElement, private changed: (locked: boolean) => void, private error: (message: string) => void, private sensitivity: () => number = () => 1) {
    lockOwners.set(canvas, this.ownerToken);
    const signal = this.abort.signal;
    const capturePointerDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      if (!this.isActivelyLocked()) {
        this.pointerDownWhileUnlocked = true;
        this.unlockedPressEvent = e;
      } else if (this.unlockedPressEvent !== e) {
        this.pointerDownWhileUnlocked = false;
        this.unlockedPressEvent = null;
      }
    };
    document.addEventListener('mousedown', capturePointerDown, true);
    canvas.addEventListener('mousedown', capturePointerDown, true);
    this.removeCaptureDown = () => {
      document.removeEventListener('mousedown', capturePointerDown, true);
      canvas.removeEventListener('mousedown', capturePointerDown, true);
    };
    document.addEventListener('pointerlockchange', () => {
      if (lockOwners.get(canvas) !== this.ownerToken) return;
      const focused = !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
      // A lock can arrive after blur/Escape/hidden-tab canceled its asynchronous request.
      if (document.pointerLockElement === canvas && ((!this.requestPending && !this.locked) || !focused)) {
        this.requestPending = false; this.promisePending = false; this.rawAttempt = false;
        const wasLocked = this.locked;
        this.locked = false;
        this.cancelReentryShield();
        this.resetUnlockedPointerLatch();
        this.clear();
        document.exitPointerLock();
        if (wasLocked) this.changed(false);
        return;
      }
      const wasLocked = this.locked;
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked) {
        this.requestPending = false;
        if (this.hasEverLocked) this.wasUnlockedMidSession = true;
        this.cancelReentryShield();
        this.resetUnlockedPointerLatch();
        this.clear();
        if (wasLocked) this.changed(false);
      } else {
        this.requestPending = false;
        this.rawFallbackErrorsToIgnore = 0;
        this.error('');
        if (!wasLocked) {
          this.lastLockAcquiredAt = performance.now();
          if (this.wasUnlockedMidSession) this.armReentryShield();
        }
        this.hasEverLocked = true;
        if (!wasLocked) this.changed(true);
      }
    }, { signal });
    document.addEventListener('pointerlockerror', () => {
      if (lockOwners.get(canvas) !== this.ownerToken) return;
      if (this.rawFallbackErrorsToIgnore > 0) {
        this.rawFallbackErrorsToIgnore--;
        return;
      }
      // Isolate raw-input fallback error events while a promise-based request or raw attempt is settling.
      if (this.requestPending && !this.locked && !this.promisePending && !this.rawAttempt) {
        this.requestPending = false;
        this.error('未能锁定鼠标。请再点一次“进入靶场”；若浏览器不支持，请使用桌面 Chromium。');
      }
    }, { signal });
    document.addEventListener('mousemove', e => {
      if (!this.isActivelyLocked() || this.isReentryMovementShielded()) return;
      const mx = Number.isFinite(e.movementX) ? e.movementX : 0;
      const my = Number.isFinite(e.movementY) ? e.movementY : 0;
      if (mx === 0 && my === 0) return;
      // Drop synthetic cursor-centering warp spikes (>350px) emitted by Chromium on initial pointer-lock entry.
      if (performance.now() - this.lastLockAcquiredAt < 400 && Math.hypot(mx, my) > 350) return;
      const scale = 0.002 * this.sensitivity();
      this.yaw += mx * scale; this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - my * scale));
      this.add({ type: 'aim', yaw: this.yaw, pitch: this.pitch });
      if (this.moving) this.move();
    }, { signal });
    document.addEventListener('keydown', e => {
      if (e.code === 'Escape' && (this.locked || this.requestPending)) { this.pause(); return; }
      if (!this.isActivelyLocked() || e.repeat) return;
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyV', 'KeyQ', 'KeyC', 'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'KeyE', 'KeyR', 'Digit1', 'Digit2', 'Space'].includes(e.code)) e.preventDefault();
      this.held.add(e.code);
      if (e.code === 'KeyR') this.add({ type: 'reload' });
      else if (e.code === 'KeyQ') this.add({ type: 'utility', kind: 'smoke', yaw: this.yaw, pitch: this.pitch });
      else if (e.code === 'KeyC') this.add({ type: 'utility', kind: 'recon', yaw: this.yaw, pitch: this.pitch });
      else if (e.code === 'Digit1' || e.code === 'Digit2') this.add({ type: 'switch', weapon: e.code === 'Digit1' ? 'rifle' : 'pistol' });
      else if (e.code === 'KeyV') { this.sprinting = true; this.add({ type: 'sprint', active: true }); }
      else { this.move(); if (e.code === 'KeyE') this.add({ type: 'interact', held: true }); }
    }, { signal });
    document.addEventListener('keyup', e => {
      if (!this.isActivelyLocked()) { this.held.delete(e.code); return; }
      this.held.delete(e.code);
      if (e.code === 'KeyV') {
        if (this.sprinting) { this.sprinting = false; this.add({ type: 'sprint', active: false }); }
        return;
      }
      this.move();
      if (e.code === 'KeyE') this.add({ type: 'interact', held: false });
    }, { signal });
    canvas.addEventListener('mousedown', e => {
      if (e.button !== 0 || !this.isActivelyLocked()) {
        if (e.button === 0) { this.pointerDownWhileUnlocked = true; this.unlockedPressEvent = e; }
        return;
      }
      if (this.pointerDownWhileUnlocked || this.unlockedPressEvent === e) return;
      this.shooting = true;
      this.add({ type: 'trigger', held: true });
      this.add({ type: 'shoot', yaw: this.yaw, pitch: this.pitch });
    }, { signal });
    document.addEventListener('mouseup', e => {
      if (e.button !== 0) return;
      this.pointerDownWhileUnlocked = false;
      this.unlockedPressEvent = null;
      if (!this.shooting) return;
      this.shooting = false;
      this.add({ type: 'trigger', held: false });
    }, { signal });
    canvas.addEventListener('contextmenu', e => e.preventDefault(), { signal });
    window.addEventListener('blur', () => this.pause(), { signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.pause(); }, { signal });
  }
  private isActivelyLocked() {
    if (!this.locked || document.pointerLockElement !== this.canvas || document.hidden) return false;
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) return false;
    return true;
  }
  private armReentryShield() {
    this.cancelReentryShield();
    this.reentryShieldActive = true;
    this.reentryLockTime = performance.now();
    if (typeof globalThis.requestAnimationFrame === 'function') {
      this.reentryFrameId = globalThis.requestAnimationFrame(() => {
        this.reentryFrameId = null;
        this.reentryShieldActive = false;
      });
    }
  }
  private cancelReentryShield() {
    if (this.reentryFrameId !== null && typeof globalThis.cancelAnimationFrame === 'function') {
      globalThis.cancelAnimationFrame(this.reentryFrameId);
    }
    this.reentryFrameId = null;
    this.reentryShieldActive = false;
  }
  private isReentryMovementShielded() {
    if (!this.reentryShieldActive) return false;
    const elapsed = performance.now() - this.reentryLockTime;
    if (this.reentryFrameId !== null) {
      if (elapsed < 16) return true;
      this.cancelReentryShield();
      return false;
    }
    if (elapsed < REENTRY_SHIELD_MS) return true;
    this.reentryShieldActive = false;
    return false;
  }
  private resetUnlockedPointerLatch() {
    this.pointerDownWhileUnlocked = false;
    this.unlockedPressEvent = null;
  }
  private get moving() { return ['KeyW', 'KeyA', 'KeyS', 'KeyD'].some(k => this.held.has(k)); }
  private add(action: Action | Trigger) { this.queue.push({ time: performance.now(), action }); }
  private move() {
    const forward = Number(this.held.has('KeyW')) - Number(this.held.has('KeyS'));
    const right = Number(this.held.has('KeyD')) - Number(this.held.has('KeyA'));
    this.add({ type: 'move', x: Math.sin(this.yaw) * forward + Math.cos(this.yaw) * right, z: Math.cos(this.yaw) * forward - Math.sin(this.yaw) * right, walk: this.held.has('ShiftLeft') || this.held.has('ShiftRight'), crouch: this.held.has('ControlLeft') || this.held.has('ControlRight') });
  }
  async lock() {
    if (this.abort.signal.aborted || this.locked || this.requestPending || this.promisePending || document.pointerLockElement === this.canvas) return;
    this.clear();
    this.requestPending = true; const generation = ++this.lockGeneration;
    try {
      try { await this.callPointerLock({ unadjustedMovement: true }); }
      finally { if (generation === this.lockGeneration) this.promisePending = false; }
    } catch (error) {
      if (generation !== this.lockGeneration || this.abort.signal.aborted) return;
      if (error instanceof DOMException && error.name === 'NotSupportedError') {
        this.requestPending = true;
        this.rawFallbackErrorsToIgnore++;
        try {
          try { await this.callPointerLock(); }
          finally { if (generation === this.lockGeneration) this.promisePending = false; }
        } catch (fallbackError) {
          if (generation !== this.lockGeneration || this.abort.signal.aborted) return;
          this.requestPending = false;
          this.error(`鼠标锁定失败（${fallbackError instanceof Error ? fallbackError.name + ': ' + fallbackError.message : String(fallbackError)}）。请将游戏窗口置于前台后再点击进入。`);
        }
      } else {
        this.requestPending = false;
        this.error(`鼠标锁定失败（${error instanceof Error ? error.name + ': ' + error.message : String(error)}）。请将游戏窗口置于前台后再点击进入。`);
      }
    } finally {
      // Teardown removes event listeners; a pending promise can still acquire our canvas.
      if (this.abort.signal.aborted && lockOwners.get(this.canvas) === this.ownerToken && document.pointerLockElement === this.canvas) document.exitPointerLock();
    }
  }
  private callPointerLock(options?: PointerLockOptions) {
    this.rawAttempt = Boolean(options?.unadjustedMovement);
    let result: unknown;
    try { result = this.canvas.requestPointerLock(options); }
    finally { this.rawAttempt = false; }
    // Promise-based browsers settle failure in catch; their queued error event
    // may belong to the raw-input attempt while its fallback is already pending.
    this.promisePending = !!result && typeof (result as PromiseLike<void>).then === 'function';
    return result;
  }
  commands(actor: Actor, start: number, end: number, simTime: number): Command[] {
    const result: Command[] = [];
    const at = (time: number) => Math.max(0, Math.min(999, Math.floor((time - start) / (end - start) * 1000)));
    const due = Math.max(0, actor.nextShot - simTime, (actor.sprintRecoverUntil ?? 0) - simTime);
    if (this.isActivelyLocked() && !this.pointerDownWhileUnlocked && actor.weapon === 'rifle' && due < 1000) {
      const shotTime = start + (end - start) * due / 1000;
      let held = this.triggerHeld, sprinting = !!actor.sprint, yaw = actor.yaw, pitch = actor.pitch, pressedAtDue = false;
      // Replay trigger edges at the shot's time, not the latest DOM state. A
      // release received before a catch-up tick must not erase an earlier shot.
      for (const q of this.queue) {
        if (q.time > shotTime) break;
        if (q.action.type === 'trigger') held = q.action.held;
        else if (q.action.type === 'sprint') sprinting = q.action.active;
        else if (q.action.type === 'aim') { yaw = q.action.yaw; pitch = q.action.pitch; }
        else if (q.action.type === 'shoot' && at(q.time) === due) pressedAtDue = true;
      }
      if (held && !sprinting && !pressedAtDue) result.push({ actorId: actor.id, type: 'shoot', yaw, pitch, at: due });
    }
    let consumed = 0;
    for (const q of this.queue) {
      if (q.time > end) break;
      if (q.action.type === 'trigger') this.triggerHeld = q.action.held;
      else result.push({ ...q.action, actorId: actor.id, at: at(q.time) });
      consumed++;
    }
    this.queue.splice(0, consumed);
    return result;
  }
  /** Keep the latest intent per action across bounded foreground catch-up.
   * Collapse clicks to one shot, not a historical burst. Pause still clears all. */
  discardBefore(time: number) {
    const continuous = new Map<string, Queued>();
    let consumed = 0;
    for (const queued of this.queue) {
      if (queued.time >= time) break;
      const action = queued.action;
      if (action.type === 'trigger') this.triggerHeld = action.held;
      else {
        // A later weapon selection or sprint entry cancels prior weapon-specific intents.
        // Never replay an old pistol click/reload against the final rifle or active sprint.
        if (action.type === 'switch' || (action.type === 'sprint' && action.active)) { continuous.delete('shoot'); continuous.delete('reload'); }
        const key = action.type === 'utility' ? `utility:${action.kind}` : action.type;
        continuous.set(key, queued);
      }
      consumed++;
    }
    const carried = [...continuous.values()].sort((a, b) => a.time - b.time).map(q => ({ time, action: q.action }));
    this.queue.splice(0, consumed, ...carried);
  }
  clear() {
    const wasSprinting = this.sprinting;
    this.sprinting = false;
    this.held.clear(); this.shooting = false; this.triggerHeld = false; this.queue = [];
    this.add({ type: 'move', x: 0, z: 0, walk: false, crouch: false }); this.add({ type: 'interact', held: false });
    if (wasSprinting) this.add({ type: 'sprint', active: false });
  }
  reset(actor: Actor) {
    this.yaw = actor.yaw; this.pitch = actor.pitch;
    this.wasUnlockedMidSession = false;
    this.cancelReentryShield();
    this.resetUnlockedPointerLatch();
    this.clear();
  }
  pause() {
    this.requestPending = false; this.promisePending = false; this.rawAttempt = false;
    this.rawFallbackErrorsToIgnore = 0;
    this.lockGeneration++;
    if (this.hasEverLocked) this.wasUnlockedMidSession = true;
    this.cancelReentryShield();
    this.resetUnlockedPointerLatch();
    this.clear();
    if (lockOwners.get(this.canvas) === this.ownerToken && document.pointerLockElement === this.canvas) document.exitPointerLock();
    if (this.locked) { this.locked = false; this.changed(false); }
  }
  dispose() { this.pause(); this.removeCaptureDown(); this.abort.abort(); }
}

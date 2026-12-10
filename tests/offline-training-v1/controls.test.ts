import test from 'node:test';
import assert from 'node:assert/strict';
import { Controls } from '../../src/candidates/offline-training-v1/input/controls.js';
import type { Actor } from '../../src/candidates/offline-training-v1/sim/types.js';
function actorFixture(): Actor { return { id: 'player', team: 'amber', side: 'attack', hp: 100, position: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, weapon: 'rifle', weapons: { rifle: { ammo: 24, reserve: 72, shots: 0, lastShot: -60000 }, pistol: { ammo: 10, reserve: 30, shots: 0, lastShot: -60000 } }, input: { x: 0, z: 0, crouch: false, walk: false, interact: false }, reload: null, nextShot: 0, nextFootstep: 0, bot: null }; }
function event(type: string, properties: Record<string, unknown> = {}) { return Object.assign(new Event(type, { cancelable: true }), properties); }
class FakeDocument extends EventTarget {
  pointerLockElement: unknown = null; hidden = false;
  exitPointerLock() { this.pointerLockElement = null; this.dispatchEvent(event('pointerlockchange')); }
}
class FakeCanvas extends EventTarget {
  calls = 0;
  constructor(private document: FakeDocument, private rejectRaw = false) { super(); }
  async requestPointerLock(options?: { unadjustedMovement?: boolean }) {
    this.calls++;
    if (options?.unadjustedMovement && this.rejectRaw) throw new DOMException('raw unsupported', 'NotSupportedError');
    this.document.pointerLockElement = this; this.document.dispatchEvent(event('pointerlockchange'));
  }
}
function environment() {
  const document = new FakeDocument(), window = new EventTarget();
  const originals = new Map(['document', 'window'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: window, configurable: true });
  return { document, window, restore() { for (const [k, value] of originals) { if (value) Object.defineProperty(globalThis, k, value); else Reflect.deleteProperty(globalThis, k); } } };
}
test('mouse-down records its own view and sub-tick before later mouse movement', async t => {
  const env = environment(), canvas = new FakeCanvas(env.document), actor = actorFixture();
  let now = 0; t.mock.method(performance, 'now', () => now);
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});
  try {
    await controls.lock();
    now = 4; env.document.dispatchEvent(event('mousemove', { movementX: 30, movementY: 0 }));
    now = 7; canvas.dispatchEvent(event('mousedown', { button: 0 }));
    now = 12; env.document.dispatchEvent(event('mousemove', { movementX: 20, movementY: 0 }));
    const commands = controls.commands(actor, 0, 16, 0);
    const shot = commands.find(c => c.type === 'shoot')!;
    assert.equal(shot.type, 'shoot'); if (shot.type !== 'shoot') return;
    assert.equal(shot.at, 437); assert.equal(shot.yaw, 0.06); assert.equal(controls.yaw, 0.1);
  } finally { controls.dispose(); env.restore(); }
});
test('held rifle fires at its cooldown sub-tick using only the view available then', async t => {
  const env = environment(), canvas = new FakeCanvas(env.document), actor = actorFixture();
  let now = -1; t.mock.method(performance, 'now', () => now);
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});
  try {
    await controls.lock(); canvas.dispatchEvent(event('mousedown', { button: 0 }));
    controls.commands(actor, -16, 0, 0); actor.nextShot = 625;
    now = 4; env.document.dispatchEvent(event('mousemove', { movementX: 30, movementY: 0 }));
    now = 14; env.document.dispatchEvent(event('mousemove', { movementX: 20, movementY: 0 }));
    const shot = controls.commands(actor, 0, 16, 0).find(c => c.type === 'shoot')!;
    assert.equal(shot.type, 'shoot'); if (shot.type !== 'shoot') return;
    assert.equal(shot.at, 625); assert.equal(shot.yaw, 0.06);
  } finally { controls.dispose(); env.restore(); }
});
test('pause clears held movement, interaction and queued shots before resume', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document), actor = actorFixture();
  const changes: boolean[] = [], controls = new Controls(canvas as unknown as HTMLCanvasElement, locked => changes.push(locked), () => {});
  try {
    await controls.lock(); env.document.dispatchEvent(event('keydown', { code: 'KeyW', repeat: false })); env.document.dispatchEvent(event('keydown', { code: 'KeyE', repeat: false })); canvas.dispatchEvent(event('mousedown', { button: 0 }));
    controls.pause(); assert.equal(controls.locked, false); assert.equal(controls.shooting, false);
    await controls.lock();
    const commands = controls.commands(actor, 0, performance.now() + 1, 0);
    assert.ok(commands.every(c => c.type !== 'shoot'));
    assert.ok(commands.some(c => c.type === 'move' && c.x === 0 && c.z === 0));
    assert.ok(commands.some(c => c.type === 'interact' && !c.held)); assert.deepEqual(changes, [true, false, true]);
  } finally { controls.dispose(); env.restore(); }
});
test('raw pointer lock has a supported fallback and successful lock clears the error', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document, true), messages: string[] = [];
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, m => messages.push(m));
  try { await controls.lock(); assert.equal(canvas.calls, 2); assert.equal(controls.locked, true); assert.equal(messages.at(-1), ''); }
  finally { controls.dispose(); env.restore(); }
});
test('a canceled pointer-lock request cannot relock after a delayed failure', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document);
  let reject!: (reason: unknown) => void;
  canvas.requestPointerLock = () => { canvas.calls++; return new Promise<void>((_, fail) => { reject = fail; }); };
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});
  try {
    const pending = controls.lock(); controls.pause(); reject(new DOMException('raw unsupported', 'NotSupportedError')); await pending;
    assert.equal(canvas.calls, 1); assert.equal(controls.locked, false);
  } finally { controls.dispose(); env.restore(); }
});
test('Escape and hidden-tab events clear lock and held controls', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document);
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});
  try {
    await controls.lock(); env.document.dispatchEvent(event('keydown', { code: 'Escape', repeat: false })); assert.equal(controls.locked, false);
    await controls.lock(); env.document.hidden = true; env.document.dispatchEvent(event('visibilitychange')); assert.equal(controls.locked, false);
  } finally { controls.dispose(); env.restore(); }
});
test('a canceled pointer-lock request cannot resume after delayed acquisition', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document), changes: boolean[] = [];
  let acquire!: () => void;
  canvas.requestPointerLock = () => new Promise<void>(resolve => { acquire = () => { env.document.pointerLockElement = canvas; env.document.dispatchEvent(event('pointerlockchange')); resolve(); }; });
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, locked => changes.push(locked), () => {});
  try { const pending = controls.lock(); env.document.dispatchEvent(event('keydown', { code: 'Escape', repeat: false })); acquire(); await pending; assert.equal(controls.locked, false); assert.equal(env.document.pointerLockElement, null); assert.ok(!changes.includes(true)); }
  finally { controls.dispose(); env.restore(); }
});
test('pointer-lock failure keeps the exact browser cause without bypass or retry', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document); let message = '';
  canvas.requestPointerLock = async () => { canvas.calls++; throw new DOMException('document not active', 'WrongDocumentError'); };
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, text => { message=text; });
  try { await controls.lock(); assert.equal(canvas.calls,1); assert.equal(controls.locked,false); assert.match(message,/WrongDocumentError: document not active/); }
  finally { controls.dispose(); env.restore(); }
});
test('saved sensitivity scales yaw/pitch once, preserves shot sampling, and UI input never reaches gameplay',async t=>{
 const env=environment(),canvas=new FakeCanvas(env.document),actor=actorFixture();let gain=.5,now=0;t.mock.method(performance,'now',()=>now);
 const controls=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{},()=>gain);
 try{
  // Slider arrows/clicks/mouse motion while unlocked do not aim, shoot or move.
  env.document.dispatchEvent(event('mousemove',{movementX:100,movementY:50}));env.document.dispatchEvent(event('keydown',{code:'ArrowRight',repeat:false}));canvas.dispatchEvent(event('mousedown',{button:0}));assert.equal(controls.yaw,0);assert.equal(controls.shooting,false);
  await controls.lock();now=4;env.document.dispatchEvent(event('mousemove',{movementX:100,movementY:50}));now=7;canvas.dispatchEvent(event('mousedown',{button:0}));now=12;env.document.dispatchEvent(event('mousemove',{movementX:50,movementY:0}));
  const shot=controls.commands(actor,0,16,0).find(c=>c.type==='shoot')!;assert.equal(shot.type,'shoot');if(shot.type!=='shoot')return;assert.equal(shot.yaw,.1);assert.equal(shot.pitch,-.05);assert.equal(shot.at,437);assert.ok(Math.abs(controls.yaw-.15)<1e-12);
  controls.pause();gain=2;env.document.dispatchEvent(event('mousemove',{movementX:100,movementY:50}));assert.ok(Math.abs(controls.yaw-.15)<1e-12);await controls.lock();now=20;env.document.dispatchEvent(event('mousemove',{movementX:100,movementY:50}));assert.ok(Math.abs(controls.yaw-.55)<1e-12);assert.equal(controls.pitch,-.25);assert.equal(controls.shooting,false);
 }finally{controls.dispose();env.restore();}
});

type TimedInput = { time: number; type: string; fields?: Record<string, unknown> };
async function runTimedInput(frameMs: number, inputs: TimedInput[], setNow: (time: number) => void, until = 260) {
  // Initialize Rapier before exposing the fake DOM; this is the real simulation,
  // not an ammunition counter copied into the controls fixture.
  const { Game } = await import('../../src/candidates/offline-training-v1/sim/game.js');
  const game = await Game.create(1), env = environment(), canvas = new FakeCanvas(env.document);
  setNow(0);
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});
  try {
    await controls.lock();
    let next = 0, start = 0;
    for (let frame = frameMs; frame <= until + frameMs; frame += frameMs) {
      while (next < inputs.length && inputs[next]!.time <= frame) {
        const input = inputs[next++]!; setNow(input.time);
        if (input.type === 'resume') await controls.lock();
        else (input.type === 'mousedown' ? canvas : env.document).dispatchEvent(event(input.type, input.fields));
      }
      setNow(frame);
      while (frame >= start + 1000 / 60) {
        const state = game.state;
        game.step(controls.commands(state.actors[0]!, start, start + 1000 / 60, state.time)); start += 1000 / 60;
      }
    }
    return game.state;
  } finally { controls.dispose(); env.restore(); game.dispose(); }
}
const press = (time: number): TimedInput => ({ time, type: 'mousedown', fields: { button: 0 } });
const release = (time: number): TimedInput => ({ time, type: 'mouseup', fields: { button: 0 } });
const key = (time: number, code: string): TimedInput => ({ time, type: 'keydown', fields: { code, repeat: false } });

test('a held rifle keeps its legal tail shot across render rates without firing after an early release', async t => {
  let now = 0; t.mock.method(performance, 'now', () => now);
  for (const releasedAt of [109, 110, 120, 130]) {
    let expected;
    for (const frameMs of [1000 / 60, 1000 / 30, 50]) {
      const state = await runTimedInput(frameMs, [press(10), release(releasedAt)], value => { now = value; });
      const shots = state.shots.map(shot => ({ time: shot.time, yaw: shot.yaw, pitch: shot.pitch, weapon: shot.weapon }));
      assert.deepEqual(shots.map(shot => shot.time), releasedAt <= 110 ? [600] : [600, 6600]);
      expected ??= shots;
      assert.deepEqual(shots, expected, `same input at ${1000 / frameMs} fps`);
      assert.equal(state.actors[0]!.weapons.rifle.ammo, 24 - shots.length);
    }
  }
});

test('release then re-press in one catch-up frame preserves the previous burst and the new aim', async t => {
  let now = 0; t.mock.method(performance, 'now', () => now);
  const inputs = [press(10), { time: 106, type: 'mousemove', fields: { movementX: 20, movementY: 0 } }, release(120), press(125), { time: 190, type: 'mousemove', fields: { movementX: 30, movementY: 0 } }, release(225)];
  let expected;
  for (const frameMs of [1000 / 60, 1000 / 30, 50]) {
    const state = await runTimedInput(frameMs, inputs, value => { now = value; });
    assert.deepEqual(state.shots.map(shot => shot.time), [600, 6600, 12600]);
    expected ??= state.shots;
    assert.deepEqual(state.shots, expected);
  }
});

test('trigger history obeys reload, switch lock and semi-automatic fire at every render rate', async t => {
  let now = 0; t.mock.method(performance, 'now', () => now);
  const inputs = [press(10), key(70, 'KeyR'), release(120), key(130, 'Digit2'), press(140), release(145), press(340), key(480, 'Digit1'), release(800)];
  let expected;
  for (const frameMs of [1000 / 60, 1000 / 30, 50]) {
    const state = await runTimedInput(frameMs, inputs, value => { now = value; }, 850);
    assert.deepEqual(state.shots.map(shot => shot.weapon), ['rifle', 'pistol', 'rifle', 'rifle']);
    assert.equal(state.actors[0]!.reload, null);
    expected ??= state.shots;
    assert.deepEqual(state.shots, expected);
  }
});

test('pause drops historical trigger edges rather than replaying them after resume', async t => {
  let now = 0; t.mock.method(performance, 'now', () => now);
  const state = await runTimedInput(50, [press(10), release(120), key(125, 'Escape'), { time: 160, type: 'resume' }], value => { now = value; });
  assert.deepEqual(state.shots.map(shot => shot.time), [600]);
});

test('discarded slow-frame interval retains one discrete intent and released continuous states', async t => {
 const env=environment(), canvas=new FakeCanvas(env.document), actor=actorFixture();
 let now=0; t.mock.method(performance,'now',()=>now);
 const controls=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{});
 try {
  await controls.lock();
  now=10; env.document.dispatchEvent(event('keydown',{code:'KeyW',repeat:false}));
  env.document.dispatchEvent(event('keydown',{code:'KeyE',repeat:false}));
  canvas.dispatchEvent(event('mousedown',{button:0}));
  env.document.dispatchEvent(event('keydown',{code:'KeyR',repeat:false}));
  now=20; env.document.dispatchEvent(event('keyup',{code:'KeyW'}));
  env.document.dispatchEvent(event('keyup',{code:'KeyE'}));
  env.document.dispatchEvent(event('mouseup',{button:0}));
  now=30; env.document.dispatchEvent(event('mousemove',{movementX:25,movementY:0}));
  controls.discardBefore(233);
  const cmds=controls.commands(actor,233,250,0);
  assert.equal(cmds.filter(c=>c.type==='shoot').length,1);
  assert.equal(cmds.filter(c=>c.type==='reload').length,1);
  assert.equal(cmds.filter(c=>c.type==='move').length,1);
  assert.ok(cmds.some(c=>c.type==='move'&&c.x===0&&c.z===0));
  assert.ok(cmds.some(c=>c.type==='interact'&&!c.held));
  assert.ok(cmds.some(c=>c.type==='aim'&&c.yaw===0.05));
  assert.equal(controls.commands(actor,250,267,1000).length,0);
 } finally { controls.dispose();env.restore(); }
});
test('slow-frame carry retains held movement and later release ordering, pause/resume clears carry', async t => {
 const env=environment(),canvas=new FakeCanvas(env.document),actor=actorFixture();
 let now=0;t.mock.method(performance,'now',()=>now);
 const controls=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{});
 try {
  await controls.lock();now=10;env.document.dispatchEvent(event('keydown',{code:'KeyW',repeat:false}));
  now=245;env.document.dispatchEvent(event('keyup',{code:'KeyW'}));
  controls.discardBefore(233);
  const cmds=controls.commands(actor,233,250,0).filter(c=>c.type==='move');
  assert.equal(cmds.length,2);assert.equal(cmds[0]!.z,1);assert.equal(cmds[1]!.z,0);assert.ok(cmds[1]!.at!>cmds[0]!.at!);
  now=300;env.document.dispatchEvent(event('keydown',{code:'KeyW',repeat:false}));
  controls.discardBefore(533);controls.pause();now=10000;await controls.lock();
  assert.ok(controls.commands(actor,10000,10017,0).every(c=>c.type!=='shoot'&&(c.type!=='move'||c.z===0)));
 } finally {controls.dispose();env.restore();}
});
test('held trigger crossing discarded interval permits one due shot, then respects retained release', async t => {
 const env=environment(),canvas=new FakeCanvas(env.document),actor=actorFixture();
 let now=0;t.mock.method(performance,'now',()=>now);
 const controls=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{});
 try {
  await controls.lock();now=10;canvas.dispatchEvent(event('mousedown',{button:0}));
  now=245;env.document.dispatchEvent(event('mouseup',{button:0}));
  controls.discardBefore(233);
  assert.equal(controls.commands(actor,233,250,0).filter(c=>c.type==='shoot').length,1,'held auto fire at current cooldown, not replay of old press');
  assert.equal(controls.commands(actor,250,267,1000).filter(c=>c.type==='shoot').length,0,'retained release stops subsequent auto fire');
 } finally {controls.dispose();env.restore();}
});

test('disposing during a pointer-lock request releases its delayed grant', async () => {
  const env=environment(),canvas=new FakeCanvas(env.document),changes:boolean[]=[],messages:string[]=[];
  let acquire!:()=>void;
  canvas.requestPointerLock=()=>new Promise<void>(resolve=>{acquire=()=>{env.document.pointerLockElement=canvas;env.document.dispatchEvent(event('pointerlockchange'));resolve();};});
  const controls=new Controls(canvas as unknown as HTMLCanvasElement,value=>changes.push(value),value=>messages.push(value));
  try{const pending=controls.lock();controls.dispose();acquire();await pending;assert.equal(env.document.pointerLockElement,null);assert.equal(controls.locked,false);assert.deepEqual(changes,[]);assert.deepEqual(messages,[]);}
  finally{controls.dispose();env.restore();}
});

test('disposed Controls cannot request a new pointer lock',async()=>{
  const env=environment(),canvas=new FakeCanvas(env.document);
  const controls=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{});
  try{controls.dispose();await controls.lock();assert.equal(canvas.calls,0);assert.equal(env.document.pointerLockElement,null);}
  finally{env.restore();}
});
test('disposed request completion leaves another element lock untouched',async()=>{
  const env=environment(),canvas=new FakeCanvas(env.document),other=new FakeCanvas(env.document);let finish!:()=>void;
  canvas.requestPointerLock=()=>new Promise<void>(resolve=>{finish=resolve;});
  const controls=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{});
  try{const pending=controls.lock();controls.dispose();env.document.pointerLockElement=other;finish();await pending;assert.equal(env.document.pointerLockElement,other);}
  finally{env.document.exitPointerLock();env.restore();}
});
test('a disposed fallback rejection does not report into the old HUD',async()=>{
  const env=environment(),canvas=new FakeCanvas(env.document),messages:string[]=[];let reject!:(error:unknown)=>void;
  canvas.requestPointerLock=async(options?:{unadjustedMovement?:boolean})=>{canvas.calls++;if(options?.unadjustedMovement)throw new DOMException('unsupported','NotSupportedError');await new Promise<void>((_,fail)=>{reject=fail;});};
  const controls=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},value=>messages.push(value));
  try{const pending=controls.lock();await Promise.resolve();assert.equal(canvas.calls,2);controls.dispose();reject(new Error('late denied'));await pending;assert.deepEqual(messages,[]);}
  finally{controls.dispose();env.restore();}
});

for(const completion of ['resolve','reject'] as const)test(`old disposed ${completion} cannot unlock a new owner on the same canvas`,async()=>{
  const env=environment(),canvas=new FakeCanvas(env.document);let finish!:()=>void;
  const original=canvas.requestPointerLock.bind(canvas);
  canvas.requestPointerLock=()=>new Promise<void>((resolve,reject)=>{finish=()=>completion==='resolve'?resolve():reject(new Error('late rejection'));});
  const old=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{throw new Error('old HUD callback');});
  let current:Controls|undefined;
  try{const pending=old.lock();old.dispose();canvas.requestPointerLock=original;current=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{});await current.lock();assert.equal(current.locked,true);finish();await pending;assert.equal(env.document.pointerLockElement,canvas);assert.equal(current.locked,true);old.dispose();assert.equal(env.document.pointerLockElement,canvas);}
  finally{current?.dispose();old.dispose();env.restore();}
});

test('slow frames preserve the last weapon choice and one shot without replaying a burst', async t => {
 const env=environment(),canvas=new FakeCanvas(env.document),actor=actorFixture();
 let now=0;t.mock.method(performance,'now',()=>now);
 const controls=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{});
 try {
  await controls.lock();
  now=10;env.document.dispatchEvent(event('keydown',{code:'Digit1',repeat:false}));
  now=20;env.document.dispatchEvent(event('keydown',{code:'Digit2',repeat:false}));
  for (const time of [30,40,50]) {now=time;canvas.dispatchEvent(event('mousedown',{button:0}));env.document.dispatchEvent(event('mouseup',{button:0}));}
  now=60;env.document.dispatchEvent(event('keydown',{code:'KeyR',repeat:false}));
  controls.discardBefore(233);
  controls.discardBefore(500);
  const actions=controls.commands(actor,500,517,0).filter(c=>['switch','shoot','reload'].includes(c.type));
  assert.deepEqual(actions.map(c=>c.type),['switch','shoot','reload']);
  assert.equal(actions[0]!.type==='switch'&&actions[0]!.weapon,'pistol');
  assert.ok(actions.every(c=>c.at===0));
  assert.equal(controls.commands(actor,517,534,1000).length,0);
  now=600;env.document.dispatchEvent(event('keydown',{code:'Digit1',repeat:false}));
  controls.discardBefore(833);controls.pause();now=1000;await controls.lock();
  assert.ok(controls.commands(actor,1000,1017,0).every(c=>!['switch','shoot','reload'].includes(c.type)));
 } finally {controls.dispose();env.restore();}
});

test('a final weapon selection cancels earlier dropped-window shot and reload',async t=>{
 const env=environment(),canvas=new FakeCanvas(env.document),actor=actorFixture();
 let now=0;t.mock.method(performance,'now',()=>now);
 const controls=new Controls(canvas as unknown as HTMLCanvasElement,()=>{},()=>{});
 try {
  await controls.lock();now=10;env.document.dispatchEvent(event('keydown',{code:'Digit2',repeat:false}));
  now=20;canvas.dispatchEvent(event('mousedown',{button:0}));env.document.dispatchEvent(event('mouseup',{button:0}));
  env.document.dispatchEvent(event('keydown',{code:'KeyR',repeat:false}));
  now=30;env.document.dispatchEvent(event('keydown',{code:'Digit1',repeat:false}));
  controls.discardBefore(233);
  const cmds=controls.commands(actor,233,250,0);
  assert.equal(cmds.filter(c=>c.type==='shoot'||c.type==='reload').length,0);
  const selection=cmds.filter(c=>c.type==='switch');assert.equal(selection.length,1);
  assert.equal(selection[0]!.type==='switch'&&selection[0]!.weapon,'rifle');
 }finally{controls.dispose();env.restore();}
});

test('repeated enter clicks and already-locked canvas keep pointer-lock requests idempotent', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document), messages: string[] = [];
  let acquire!: () => void;
  canvas.requestPointerLock = () => {
    canvas.calls++;
    return new Promise<void>(resolve => {
      acquire = () => { env.document.pointerLockElement = canvas; env.document.dispatchEvent(event('pointerlockchange')); resolve(); };
    });
  };
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, message => messages.push(message));
  try {
    const pending = controls.lock(), repeated = controls.lock(), third = controls.lock();
    assert.equal(canvas.calls, 1);
    acquire();
    await Promise.all([pending, repeated, third]);
    assert.equal(controls.locked, true);
    assert.deepEqual(messages, ['']);
    await controls.lock();
    assert.equal(canvas.calls, 1, 'calling lock while already locked is a no-op');
    controls.pause();
    env.document.pointerLockElement = canvas;
    await controls.lock();
    assert.equal(canvas.calls, 1, 'calling lock when pointerLockElement is already canvas is idempotent');
  } finally { controls.dispose(); env.restore(); }
});

test('rejected promise and event-only pointerlockerror both permit an explicit retry', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document);
  const acquire = canvas.requestPointerLock.bind(canvas);
  canvas.requestPointerLock = async () => { canvas.calls++; throw new DOMException('inactive document', 'WrongDocumentError'); };
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});
  try {
    await controls.lock();
    assert.equal(controls.locked, false);
    canvas.requestPointerLock = (() => { canvas.calls++; }) as unknown as typeof canvas.requestPointerLock;
    await controls.lock();
    env.document.dispatchEvent(event('pointerlockerror'));
    canvas.requestPointerLock = acquire;
    await controls.lock();
    assert.equal(canvas.calls, 3);
    assert.equal(controls.locked, true);
  } finally { controls.dispose(); env.restore(); }
});

test('synchronous and queued raw-input pointerlockerror events are isolated from standard fallback', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document), messages: string[] = [];
  let acquire!: () => void;
  canvas.requestPointerLock = options => {
    canvas.calls++;
    if (options?.unadjustedMovement) {
      env.document.dispatchEvent(event('pointerlockerror'));
      return Promise.reject(new DOMException('unsupported', 'NotSupportedError'));
    }
    return new Promise<void>(resolve => {
      acquire = () => { env.document.pointerLockElement = canvas; env.document.dispatchEvent(event('pointerlockchange')); resolve(); };
    });
  };
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, m => messages.push(m));
  try {
    const pending = controls.lock();
    for (let i = 0; i < 8 && canvas.calls < 2; i++) await Promise.resolve();
    assert.equal(canvas.calls, 2);
    env.document.dispatchEvent(event('pointerlockerror'));
    await controls.lock();
    assert.equal(canvas.calls, 2, 'queued raw error must not cancel or duplicate pending fallback');
    assert.deepEqual(messages, [], 'raw fallback must not flash premature error message');
    acquire();
    await pending;
    assert.equal(controls.locked, true);
    assert.deepEqual(messages, ['']);
  } finally { controls.dispose(); env.restore(); }
});

test('late raw-input pointerlockerror arriving after fallback promise settles does not abort pointerlockchange', async () => {
  const env = environment(), canvas = new FakeCanvas(env.document), messages: string[] = [];
  canvas.requestPointerLock = options => {
    canvas.calls++;
    if (options?.unadjustedMovement) return Promise.reject(new DOMException('unsupported', 'NotSupportedError'));
    return Promise.resolve();
  };
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, m => messages.push(m));
  try {
    await controls.lock();
    assert.equal(canvas.calls, 2);
    // Stale error event from the rejected raw attempt arrives after fallback promise settles, before pointerlockchange.
    env.document.dispatchEvent(event('pointerlockerror'));
    env.document.pointerLockElement = canvas;
    env.document.dispatchEvent(event('pointerlockchange'));
    assert.equal(controls.locked, true);
    assert.equal(env.document.pointerLockElement, canvas);
    assert.deepEqual(messages, ['']);
  } finally { controls.dispose(); env.restore(); }
});

for (const loss of ['blur', 'visibilitychange', 'pointerlockchange'] as const) {
  test(`${loss} immediately clears held movement, walk, crouch, interact and trigger state`, async t => {
    const env = environment(), canvas = new FakeCanvas(env.document), actor = actorFixture();
    let now = 0; t.mock.method(performance, 'now', () => now);
    const changes: boolean[] = [];
    const controls = new Controls(canvas as unknown as HTMLCanvasElement, locked => changes.push(locked), () => {});
    try {
      await controls.lock();
      now = 5;
      for (const code of ['KeyW', 'KeyD', 'ShiftLeft', 'ControlLeft', 'KeyE']) {
        env.document.dispatchEvent(event('keydown', { code, repeat: false }));
      }
      canvas.dispatchEvent(event('mousedown', { button: 0 }));
      assert.equal(controls.shooting, true);

      now = 10;
      if (loss === 'blur') env.window.dispatchEvent(event('blur'));
      else if (loss === 'visibilitychange') { env.document.hidden = true; env.document.dispatchEvent(event('visibilitychange')); }
      else { env.document.pointerLockElement = null; env.document.dispatchEvent(event('pointerlockchange')); }

      assert.equal(controls.locked, false);
      assert.equal(controls.shooting, false);
      assert.deepEqual(changes, [true, false]);

      const flushed = controls.commands(actor, 0, 16, 0);
      assert.ok(flushed.every(c => c.type !== 'shoot'));
      assert.deepEqual(flushed.filter(c => c.type === 'move'), [{ actorId: 'player', type: 'move', x: 0, z: 0, walk: false, crouch: false, at: 625 }]);
      assert.deepEqual(flushed.filter(c => c.type === 'interact'), [{ actorId: 'player', type: 'interact', held: false, at: 625 }]);

      // Key repeats or releases while unlocked must not revive movement, crouch, walk or interaction.
      env.document.hidden = false;
      now = 20;
      env.document.dispatchEvent(event('keydown', { code: 'KeyW', repeat: true }));
      env.document.dispatchEvent(event('keyup', { code: 'ShiftLeft' }));
      env.document.dispatchEvent(event('keyup', { code: 'ControlLeft' }));
      env.document.dispatchEvent(event('keyup', { code: 'KeyE' }));
      env.document.dispatchEvent(event('mouseup', { button: 0 }));
      await controls.lock();
      now = 30;
      const afterResume = controls.commands(actor, 20, 36, 1000);
      assert.ok(afterResume.every(c => c.type !== 'shoot'));
      assert.ok(afterResume.every(c => c.type !== 'move' || (c.x === 0 && c.z === 0 && !c.walk && !c.crouch)));
      assert.ok(afterResume.every(c => c.type !== 'interact' || !c.held));
    } finally { controls.dispose(); env.restore(); }
  });
}

test('clicking Continue or canvas while unlocked never misfires across synchronous or held pointer-lock reentry', async t => {
  const env = environment(), canvas = new FakeCanvas(env.document), actor = actorFixture();
  let now = 0; t.mock.method(performance, 'now', () => now);
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});
  try {
    await controls.lock();
    now = 10; controls.pause();

    // Case 1: Clicking pause menu "Continue" button (mousedown -> lock while held -> mouseup) must not fire.
    now = 20;
    const resumeDown = event('mousedown', { button: 0 });
    env.document.dispatchEvent(resumeDown);
    await controls.lock();
    assert.equal(controls.locked, true);
    assert.equal(controls.shooting, false);
    // Even if the same or a held press reaches canvas before mouseup, pointerDownWhileUnlocked blocks it.
    canvas.dispatchEvent(resumeDown);
    assert.equal(controls.shooting, false);
    assert.ok(controls.commands(actor, 16, 32, 0).every(c => c.type !== 'shoot'));
    now = 25;
    env.document.dispatchEvent(event('mouseup', { button: 0 }));
    assert.ok(controls.commands(actor, 32, 48, 1000).every(c => c.type !== 'shoot'));

    // Case 2: Clicking canvas directly while unlocked where a mousedown handler calls controls.lock() synchronously.
    now = 50; controls.pause();
    const clickToRelock = () => { if (!controls.locked) void controls.lock(); };
    canvas.addEventListener('mousedown', clickToRelock);
    now = 60;
    const canvasDown = event('mousedown', { button: 0 });
    canvas.dispatchEvent(canvasDown);
    await Promise.resolve();
    assert.equal(controls.locked, true);
    assert.equal(controls.shooting, false, 'canvas click that acquires pointer lock must not fire a shot');
    assert.ok(controls.commands(actor, 48, 64, 2000).every(c => c.type !== 'shoot'));
    now = 65;
    env.document.dispatchEvent(event('mouseup', { button: 0 }));
    canvas.removeEventListener('mousedown', clickToRelock);

    // Case 3: A fresh mouse press after already locked fires normally.
    now = 80;
    canvas.dispatchEvent(event('mousedown', { button: 0 }));
    assert.equal(controls.shooting, true);
    const shots = controls.commands(actor, 70, 86, 3000).filter(c => c.type === 'shoot');
    assert.equal(shots.length, 1);
  } finally { controls.dispose(); env.restore(); }
});

test('re-entering pointer lock shields residual movementX/movementY on the lock frame to prevent view snap', async t => {
  const env = environment(), canvas = new FakeCanvas(env.document), actor = actorFixture();
  let now = 0; t.mock.method(performance, 'now', () => now);
  let rafCallback: ((time: number) => void) | null = null;
  const priorRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');
  const priorCancel = Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame');
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: (cb: (time: number) => void) => { rafCallback = cb; return 77; },
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    configurable: true,
    value: () => { rafCallback = null; },
  });
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});
  try {
    await controls.lock();
    now = 5;
    env.document.dispatchEvent(event('mousemove', { movementX: 50, movementY: -25 }));
    assert.ok(Math.abs(controls.yaw - 0.1) < 1e-12);
    assert.ok(Math.abs(controls.pitch - 0.05) < 1e-12);
    controls.commands(actor, 0, 16, 0);

    // Unlock and move cursor across pause UI; unlocked deltas must be ignored.
    now = 20;
    env.window.dispatchEvent(event('blur'));
    env.document.dispatchEvent(event('mousemove', { movementX: -900, movementY: 700 }));
    assert.ok(Math.abs(controls.yaw - 0.1) < 1e-12);
    assert.ok(Math.abs(controls.pitch - 0.05) < 1e-12);

    // Re-lock: browser cursor-warp delta arriving in the first frame before rAF settles must be completely shielded.
    now = 40;
    await controls.lock();
    now = 42;
    env.document.dispatchEvent(event('mousemove', { movementX: 850, movementY: -650 }));
    assert.ok(Math.abs(controls.yaw - 0.1) < 1e-12, 'reentry warp movementX must not snap yaw');
    assert.ok(Math.abs(controls.pitch - 0.05) < 1e-12, 'reentry warp movementY must not snap pitch');
    assert.ok(controls.commands(actor, 32, 48, 1000).every(c => c.type !== 'aim'));

    // Once the first post-lock frame completes, normal mouse movement resumes cleanly.
    assert.ok(rafCallback !== null);
    now = 56;
    const settle = rafCallback as (time: number) => void;
    settle(now);
    now = 58;
    env.document.dispatchEvent(event('mousemove', { movementX: 25, movementY: 25 }));
    assert.ok(Math.abs(controls.yaw - 0.15) < 1e-12);
    assert.ok(Math.abs(controls.pitch - 0) < 1e-12);
  } finally {
    controls.dispose();
    if (priorRaf) Object.defineProperty(globalThis, 'requestAnimationFrame', priorRaf);
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    if (priorCancel) Object.defineProperty(globalThis, 'cancelAnimationFrame', priorCancel);
    else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
    env.restore();
  }
});

test('initial pointer-lock cursor-centering warp spike (>350px) on first deployment is filtered without blocking normal aim', async t => {
  const env = environment(), canvas = new FakeCanvas(env.document);
  let now = 100; t.mock.method(performance, 'now', () => now);
  const controls = new Controls(canvas as unknown as HTMLCanvasElement, () => {}, () => {});
  try {
    await controls.lock();
    now = 104;
    env.document.dispatchEvent(event('mousemove', { movementX: -3180, movementY: -725 }));
    assert.equal(controls.yaw, 0, 'first-lock browser cursor-centering warp must not snap yaw');
    assert.equal(controls.pitch, 0, 'first-lock browser cursor-centering warp must not snap pitch to ceiling');
    now = 112;
    env.document.dispatchEvent(event('mousemove', { movementX: 50, movementY: -25 }));
    assert.ok(Math.abs(controls.yaw - 0.1) < 1e-12, 'ordinary mouse motion right after initial lock works normally');
    assert.ok(Math.abs(controls.pitch - 0.05) < 1e-12);
  } finally {
    controls.dispose();
    env.restore();
  }
});

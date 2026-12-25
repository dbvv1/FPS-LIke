import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import { reviewedTrainingSearch } from '../../src/default-route.js';
import { RelayFeedbackTracker, relayFeedbackEnabled } from '../../src/candidates/offline-training-v1/render/relay-feedback.js';
import { Soundscape } from '../../src/candidates/offline-training-v1/render/audio.js';
import { synthesize } from '../../src/candidates/offline-training-v1/render/synth.js';

const visual=reviewedTrainingSearch+'&relayPilot=relay-service-v1';
const av=visual+'&relayAV=relay-feedback-v1';
test('AV is separately gated and default/visual-only untouched',()=>{
  assert.equal(relayFeedbackEnabled(''),false);
  assert.equal(relayFeedbackEnabled(visual),false);
  assert.equal(relayFeedbackEnabled(av),true);
  assert.equal(relayFeedbackEnabled(av+'&relayAV=relay-feedback-v1'),false);
  assert.equal(relayFeedbackEnabled(reviewedTrainingSearch+'&relayAV=relay-feedback-v1'),false);
});

test('original electronic non-music samples have bounded energy, peak and silence tails', t=>{
  for(const cue of ['relay-start','relay-cancel','relay-confirm'] as const){
    for(const rate of [44100,48000]){
      const pcm=synthesize(cue,'rifle',rate);
      const peak=pcm.reduce((peak,v)=>Math.max(peak,Math.abs(v)),0);
      const rms=Math.sqrt(pcm.reduce((sum,v)=>sum+v*v,0)/pcm.length);
      assert.ok(pcm.every(Number.isFinite));
      assert.ok(peak>.65&&peak<=.751);
      assert.ok(rms>.04&&rms<.37);
      assert.equal(pcm[0],0);
      assert.ok(Math.abs(pcm.at(-1)!)<.0001);
      t.diagnostic(JSON.stringify({cue,rate,duration:pcm.length/rate,peak,rms}));
    }
  }
});

class Node {
  links: Node[]=[];
  gain={value:0};
  pan={value:0};
  connect(next:Node){this.links.push(next);return next;}
  disconnect(){this.links=[];}
}
class Source extends Node {
  buffer: {samples:Float32Array}|null=null; onended:(()=>void)|null=null;
  stopped=false;
  constructor(private owner:Context){super();}
  start(){
    if(this.owner.rejectRelay && this.buffer?.samples.length===synthesize(this.owner.rejectRelay,'rifle',this.owner.sampleRate).length){
      this.owner.rejectRelay=null; throw new Error('injected optional relay source failure');
    }
    this.owner.started.push(this);
  }
  stop(){this.stopped=true;this.onended?.();}
}
class Context {
  static last: Context;
  sampleRate=48000;state='running';destination=new Node(); started:Source[]=[];
  capture=new Node() as Node & {stream:{getTracks:()=>{stop:()=>void}[]}};
  stoppedTracks=0;closed=0;rejectRelay:'relay-start'|'relay-confirm'|null=null;
  constructor(){Context.last=this;this.capture.stream={getTracks:()=>[{stop:()=>{this.stoppedTracks++;}}]};}
  createBuffer(_ch:number,length:number){return {length,samples:new Float32Array(),copyToChannel(x:Float32Array){this.samples=x.slice();}};}
  createBufferSource(){return new Source(this);}
  createGain(){return new Node();}
  async decodeAudioData(_bytes:ArrayBuffer){return {samples:new Float32Array([0,.2,0])};}
  createStereoPanner(){return new Node();}
  createMediaStreamDestination(){return this.capture;}
  async close(){this.closed++;}
}
function hasRoute(from:Node,to:Node):boolean {
  return from===to || from.links.some(next=>hasRoute(next,to));
}
const cues=['relay-start','relay-cancel','relay-confirm'] as const;
const isRelay=(s:Source)=>cues.some(c=>{
  const a=synthesize(c,'rifle',48000),b=s.buffer?.samples;
  return !!b&&a.length===b.length&&a.every((v,i)=>v===b[i]);
});
const playerId='player';
const makeGame=()=>Game.create(9,[{id:playerId,team:'amber',position:{x:0,y:0,z:10}},
  {id:'other',team:'blue',position:{x:10,y:0,z:14}}],{plantTicks:8,bombTicks:20});

test('real game interaction events feed one optional output bus; lifecycle consumes once and clears',async()=>{
  const old=globalThis.AudioContext;globalThis.AudioContext=Context as unknown as typeof AudioContext;
  const game=await makeGame();
  const sound=new Soundscape('baseline',true), hudTracker=new RelayFeedbackTracker();
  const update=()=>{
    const state=game.state,player=state.actors.find(a=>a.id===playerId)!;
    const hash=game.stateHash;
    sound.update(state,player,0,[]);
    const label=hudTracker.advance(state,player).label;
    assert.equal(game.stateHash,hash);
    return label;
  };
  const change=(held:boolean)=>game.step([{actorId:playerId,type:'interact',held}]);
  const heard=()=>sound.history.map(x=>x.cue).filter(x=>x.startsWith('relay-'));
  try{
    await sound.unlock(); const ctx=Context.last;
    assert.ok(sound.relayMixedAudioStream);
    assert.match(update(),/待机/);
    change(true);assert.match(update(),/安放进行中/);update();
    assert.deepEqual(heard(),['relay-start']);
    const start=ctx.started.find(isRelay)!;
    assert.ok(start);
    let master:Node=start; while(master.links.length===1)master=master.links[0]!;
    assert.equal(master.links.length,2,'all paths share the single bifurcation');
    assert.deepEqual(master.links,[ctx.destination,ctx.capture]);
    assert.ok(hasRoute(start,ctx.destination)&&hasRoute(start,ctx.capture));
    change(false);assert.match(update(),/已中断/);update();
    assert.deepEqual(heard(),['relay-start','relay-cancel']);assert.equal(start.stopped,true);

    change(true);update();
    const beforePause=heard().length;
    sound.pauseRelayFeedback();hudTracker.reset();
    change(false);update();sound.resumeRelayFeedback(game.state,game.state.actors.find(a=>a.id===playerId)!);hudTracker.seed(game.state,game.state.actors.find(a=>a.id===playerId)!);update();
    assert.equal(heard().length,beforePause,'pause and resumed snapshot cannot replay relay cue');
    assert.ok(ctx.started.filter(isRelay).every(s=>s.stopped));

    sound.enabled=false;assert.equal(master.gain.value,0);
    change(true);update();change(false);update();
    sound.enabled=true;assert.equal(master.gain.value,1);update();
    assert.equal(heard().length,beforePause,'muted events consumed rather than queued');

    change(true);update();
    for(let i=0;i<7;i++){game.step();update();}
    assert.equal(game.state.bomb.planted,true);
    assert.match(update(),/激活/);
    assert.equal(heard().filter(c=>c==='relay-confirm').length,1);
    assert.equal(sound.history.filter(c=>c.cue==='plant').length,0,'local confirm replaces, never layers over the old plant cue');
    const audible=ctx.started.filter(isRelay).at(-1)!;
    assert.ok(hasRoute(audible,ctx.destination)&&hasRoute(audible,ctx.capture));
    while(game.state.phase==='live'){game.step();update();}
    assert.ok(game.state.bomb.planted,'terminal still planted');
    assert.match(update(),/回合结束／待机/);
    assert.ok(ctx.started.filter(isRelay).every(s=>s.stopped));
    game.nextRound();sound.reset();hudTracker.reset();assert.match(update(),/待机/);
    assert.deepEqual(heard(),[]);
  }finally{
    sound.dispose();game.dispose();globalThis.AudioContext=old;
  }
  assert.equal(Context.last.stoppedTracks,1);
  assert.equal(Context.last.closed,1);
});

test('enemy-only interaction is not a new local status or cue',async()=>{
  const game=await makeGame();const tracker=new RelayFeedbackTracker();
  try{
    const state=game.state,other=state.actors.find(x=>x.id==='other')!;
    tracker.advance(state,other);
    game.step([{actorId:playerId,type:'interact',held:true}]);
    const started=tracker.advance(game.state,other);
    assert.equal(started.cue,null);
    assert.doesNotMatch(started.label,/进行中/);
  }finally{game.dispose();}
});

test('legacy result and combat route through the same optional bus, never the recorder twice',async()=>{
  const oldAudio=globalThis.AudioContext,oldFetch=globalThis.fetch;
  globalThis.AudioContext=Context as unknown as typeof AudioContext;
  globalThis.fetch=async()=>new Response(new Uint8Array([0,1,2,3]));
  const game=await Game.create(2,[{id:'player',team:'amber'},{id:'other',team:'blue'}],{roundTicks:1});
  const sound=new Soundscape('result-cues-v1',true);
  try{
    await sound.unlock();const ctx=Context.last;
    game.step();const state=game.state,player=state.actors.find(a=>a.id==='player')!;
    sound.update(state,player,0,[]);assert.equal(sound.resultAudioState.decision,'played');
    const result=ctx.started[0]!;
    let master:Node=result;while(master.links.length===1)master=master.links[0]!;
    assert.deepEqual(master.links,[ctx.destination,ctx.capture]);
    sound.mixBatch([{cue:'step',self:true}],player,0);
    const combat=ctx.started[1]!;
    let combatMaster:Node=combat;while(combatMaster.links.length===1)combatMaster=combatMaster.links[0]!;
    assert.equal(combatMaster,master);
    sound.enabled=false;
    assert.equal(master.gain.value,0);assert.ok(ctx.started.every(s=>s.stopped));
  }finally{
    sound.dispose();game.dispose();globalThis.AudioContext=oldAudio;globalThis.fetch=oldFetch;
  }
});

test('closed route retains original local plant cue, original gain and direct speaker graph',async()=>{
  const old=globalThis.AudioContext;globalThis.AudioContext=Context as unknown as typeof AudioContext;
  const game=await makeGame(),sound=new Soundscape('baseline',false);
  const update=()=>{const s=game.state;sound.update(s,s.actors.find(a=>a.id===playerId)!,0,[]);};
  try{
    await sound.unlock();const ctx=Context.last;
    update();game.step([{actorId:playerId,type:'interact',held:true}]);update();
    for(let i=0;i<7;i++){game.step();update();}
    assert.equal(game.state.bomb.planted,true);
    assert.equal(sound.history.filter(x=>x.cue==='plant').length,1);
    assert.equal(sound.history.filter(x=>x.cue.startsWith('relay-')).length,0);
    assert.equal(sound.diagnostics.voices.find(v=>v.cue==='plant')?.baseGain,.28);
    assert.equal(sound.relayMixedAudioStream,null);
    assert.ok(ctx.started.every(s=>hasRoute(s,ctx.destination)&&!hasRoute(s,ctx.capture)));
  }finally{sound.dispose();game.dispose();globalThis.AudioContext=old;}
});

test('actual first tick after resume: local start admitted once at original priority, continued interaction does not replay',async()=>{
  const old=globalThis.AudioContext;globalThis.AudioContext=Context as unknown as typeof AudioContext;
  const game=await Game.create(7,[{id:'carrier',team:'amber',position:{x:0,y:0,z:10}},{id:'player',team:'blue',position:{x:1,y:0,z:10}}],{plantTicks:1,bombTicks:60,defuseTicks:30});
  const sound=new Soundscape('baseline',true), tracker=new RelayFeedbackTracker();
  const snap=()=>{const state=game.state;return {state,player:state.actors.find(x=>x.id==='player')!};};
  const update=()=>{const {state,player}=snap();sound.update(state,player,0,[]);return tracker.advance(state,player);};
  const resume=()=>{const {state,player}=snap();sound.resumeRelayFeedback(state,player);tracker.seed(state,player);};
  try{
    await sound.unlock();game.step([{actorId:'carrier',type:'interact',held:true}]);assert.equal(game.state.bomb.planted,true);
    resume();game.step([{actorId:'player',type:'interact',held:true}]);
    assert.equal(update().cue,'relay-start');
    assert.equal(sound.history.filter(x=>x.cue==='relay-start').length,1);assert.equal(sound.history.filter(x=>x.cue==='defuse').length,0);
    const initial=sound.diagnostics.voices.find(x=>x.cue==='relay-start')!;
    assert.equal(initial.tier,1);assert.equal(initial.baseGain,.28);
    sound.pauseRelayFeedback();tracker.reset();resume();
    game.step();assert.equal(update().cue,null);
    assert.equal(sound.history.filter(x=>x.cue==='relay-start'||x.cue==='defuse').length,1);
    game.step([{actorId:'player',type:'interact',held:false}]);update();
    Context.last.rejectRelay='relay-start';
    game.step([{actorId:'player',type:'interact',held:true}]);update();update();
    assert.equal(sound.history.filter(x=>x.cue==='relay-start').length,1);
    assert.equal(sound.history.filter(x=>x.cue==='defuse').length,1);
    assert.equal(sound.diagnostics.voices.some(x=>x.cue==='relay-start'),false);
    const legacy=sound.diagnostics.voices.find(x=>x.cue==='defuse')!;
    assert.equal(legacy.tier,1);assert.equal(legacy.baseGain,.28);
  }finally{sound.dispose();game.dispose();globalThis.AudioContext=old;}
});
test('remote first-tick defuse retains the original spatial event, no local relay cue',async()=>{
  const old=globalThis.AudioContext;globalThis.AudioContext=Context as unknown as typeof AudioContext;
  const game=await Game.create(7,[{id:'player',team:'amber',position:{x:0,y:0,z:10}},{id:'remote',team:'blue',position:{x:1,y:0,z:10}}],{plantTicks:1,bombTicks:60,defuseTicks:30});
  const sound=new Soundscape('baseline',true);
  try {
    await sound.unlock();game.step([{actorId:'player',type:'interact',held:true}]);
    const initial=game.state;sound.resumeRelayFeedback(initial,initial.actors.find(x=>x.id==='player')!);
    game.step([{actorId:'remote',type:'interact',held:true}]);
    const state=game.state;sound.update(state,state.actors.find(x=>x.id==='player')!,0,[]);
    assert.equal(sound.history.filter(x=>x.cue==='defuse').length,1);
    assert.equal(sound.history.filter(x=>x.cue.startsWith('relay-')).length,0);
    assert.equal(sound.diagnostics.voices.find(x=>x.cue==='defuse')?.tier,1);
  }finally{sound.dispose();game.dispose();globalThis.AudioContext=old;}
});
test('failed local plant confirmation preserves one original cue and priority',async()=>{
  const old=globalThis.AudioContext;globalThis.AudioContext=Context as unknown as typeof AudioContext;
  const game=await makeGame(),sound=new Soundscape('baseline',true);
  const update=()=>{const s=game.state;sound.update(s,s.actors.find(a=>a.id===playerId)!,0,[]);};
  try{
    await sound.unlock();const s=game.state;sound.resumeRelayFeedback(s,s.actors.find(a=>a.id===playerId)!);
    game.step([{actorId:playerId,type:'interact',held:true}]);update();Context.last.rejectRelay='relay-confirm';
    for(let i=0;i<7;i++){game.step();update();}
    update();assert.equal(game.state.bomb.planted,true);
    assert.equal(sound.history.filter(x=>x.cue==='relay-confirm').length,0);
    assert.equal(sound.history.filter(x=>x.cue==='plant').length,1);
    assert.equal(sound.diagnostics.voices.find(x=>x.cue==='plant')?.baseGain,.28);
  }finally{sound.dispose();game.dispose();globalThis.AudioContext=old;}
});

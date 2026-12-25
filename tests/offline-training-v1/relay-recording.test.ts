import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewedTrainingSearch } from '../../src/default-route.js';
import { relayRecordingEnabled, RelayTabRecorder } from '../../src/candidates/offline-training-v1/capture/local-relay-recording.js';

const av=reviewedTrainingSearch+'&relayPilot=relay-service-v1&relayAV=relay-feedback-v1';
const query=av+'&relayRecord=current-tab-v1';
test('recording is a third explicit opt-in, never a quality/smoke replay or normal entry',()=>{
  for(const input of ['',av,reviewedTrainingSearch+'&relayRecord=current-tab-v1',query+'&relayRecord=current-tab-v1',query+'&qualityCapture=courtyard-gap',query+'&smoke=ground-v1'])assert.equal(relayRecordingEnabled(input),false);
  assert.equal(relayRecordingEnabled(query),true);
});

class Track extends EventTarget {
  readyState:'live'|'ended'='live';
  stopped=0;cloned:Track|null=null;
  constructor(readonly kind:'video'|'audio',public handle='unique',public origin='https://example.test',public displaySurface='browser'){super();}
  getCaptureHandle(){return {handle:this.handle,origin:this.origin};}
  getSettings(){return {displaySurface:this.displaySurface};}
  clone(){this.cloned=new Track(this.kind);return this.cloned;}
  stop(){this.readyState='ended';this.stopped++;}
  externalEnd(){this.stop();this.dispatchEvent(new Event('ended'));}
}
class Stream {
  constructor(readonly tracks:Track[]){}
  getTracks(){return this.tracks;}
  getVideoTracks(){return this.tracks.filter(t=>t.kind==='video');}
  getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio');}
}
class Recorder {
  state:'inactive'|'recording'='inactive';
  stopped=0;
  ondataavailable:((event:{data:Blob})=>void)|null=null;
  onstop:(()=>void)|null=null;
  onerror:(()=>void)|null=null;
  constructor(readonly stream:Stream){}
  start(){this.state='recording';}
  data(){this.ondataavailable?.({data:new Blob(['fake container bytes'])});}
  stop(){this.state='inactive';this.stopped++;this.data();this.onstop?.();}
}
type Environment = NonNullable<ConstructorParameters<typeof RelayTabRecorder>[2]>;
function fixture(opts:{chosen?:Track[]; unsupported?:boolean; missingAudio?:boolean; deny?:boolean; delayed?:Promise<Stream>; unsupportedMime?:boolean; audioDelay?:Promise<void>; hiddenAfterPick?:boolean}={}){
  const video=new Track('video'), original=new Track('audio');
  const configured: unknown[]=[];const reports: {phase:string;message:string;url?:string}[]=[];
  const urls:Blob[]=[];const revoked:string[]=[];
  let picked=0,unlocked=0,rec:Recorder|null=null;
  const device={
    enabled:true,async unlock(){unlocked++;await opts.audioDelay;},
    relayMixedAudioStream: new Stream(opts.missingAudio?[]:[original]) as unknown as MediaStream,
  };
  const env:Environment={
    supported:!opts.unsupported,origin:'https://example.test',visible:()=>!opts.hiddenAfterPick||picked===0,randomHandle:()=> 'unique',
    setHandle:c=>{configured.push(c);},
    pick:async()=>{picked++;if(opts.deny)throw Error('user denied');
      return (opts.delayed?await opts.delayed:new Stream(opts.chosen??[video])) as unknown as MediaStream;},
    combine:ts=>new Stream(ts as unknown as Track[]) as unknown as MediaStream,
    mime:()=>opts.unsupportedMime?undefined:'video/webm',
    recorder:(stream)=>{rec=new Recorder(stream as unknown as Stream);return rec as unknown as MediaRecorder;},
    url:b=>{urls.push(b);return 'blob:local';},revoke:u=>{revoked.push(u);},
  };
  const controller=new RelayTabRecorder(device,v=>reports.push(v),env);
  return {controller,device,video,original,configured,reports,urls,revoked,get rec(){return rec;},get picked(){return picked;},get unlocked(){return unlocked;}};
}

test('manual current-tab capture combines one verified video with a clone of the real game mix, local stop releases and exports',async()=>{
  const f=fixture();
  try{
    assert.equal(f.picked,0);assert.equal(f.unlocked,0);
    await f.controller.start();
    assert.equal(f.picked,1);assert.equal(f.reports.at(-1)?.phase,'recording');
    assert.deepEqual(f.configured[0],{handle:'unique',exposeOrigin:true,permittedOrigins:['https://example.test']});
    assert.ok(f.rec);
    assert.deepEqual(f.rec.stream.tracks,[f.video,f.original.cloned]);
    assert.notEqual(f.original.cloned,f.original);
    f.rec.data();f.controller.stop();
    assert.equal(f.reports.at(-1)?.phase,'ready');assert.equal(f.reports.at(-1)?.url,'blob:local');
    assert.equal(f.urls.length,1);assert.ok(f.urls[0]!.size>0);
    assert.equal(f.video.stopped,1);assert.equal(f.original.cloned!.stopped,1);assert.equal(f.original.stopped,0);
    assert.equal(f.rec.ondataavailable,null);assert.equal(f.rec.onstop,null);
    assert.deepEqual(f.configured.at(-1),{handle:'',exposeOrigin:false,permittedOrigins:[]});
    f.controller.leave();assert.deepEqual(f.revoked,['blob:local']);
  }finally{f.controller.dispose();}
});

test('wrong tab, wrong origin, screen, or unexpected audio are stopped before constructing any recorder',async()=>{
  const sources=[
    [new Track('video','other')],
    [new Track('video','unique','https://other.test')],
    [new Track('video','unique','https://example.test','monitor')],
    [new Track('video'),new Track('audio')],
  ];
  for(const chosen of sources){
    const f=fixture({chosen});
    try{
      await f.controller.start();assert.equal(f.rec,null);assert.equal(f.urls.length,0);
      assert.ok(chosen.every(t=>t.stopped===1));assert.equal(f.original.cloned,null);
      assert.equal(f.reports.at(-1)?.phase,'error');
    }finally{f.controller.dispose();}
  }
});

test('no permission attempt on missing capabilities or muted audio; denial and unavailable mix safely release',async()=>{
  for(const setting of [{unsupported:true},{unsupportedMime:true}]){
    const f=fixture(setting);
    try{await f.controller.start();assert.equal(f.picked,0);assert.equal(f.rec,null);}finally{f.controller.dispose();}
  }
  const muted=fixture();muted.device.enabled=false;
  try{await muted.controller.start();assert.equal(muted.picked,0);assert.equal(muted.unlocked,0);}finally{muted.controller.dispose();}
  const denied=fixture({deny:true});
  try{
    await denied.controller.start();assert.equal(denied.rec,null);assert.equal(denied.urls.length,0);
    assert.deepEqual(denied.configured.at(-1),{handle:'',exposeOrigin:false,permittedOrigins:[]});
  }finally{denied.controller.dispose();}
  const missing=fixture({missingAudio:true});
  try{await missing.controller.start();assert.equal(missing.rec,null);assert.equal(missing.video.stopped,1);}finally{missing.controller.dispose();}
});

test('identity changes, external share stop, and hidden/leave invalidate all chunks instead of exposing possibly unrelated pixels',async()=>{
  for(const fault of ['change','silent-change','ended','leave'] as const) {
    const f=fixture();
    try {
      await f.controller.start();assert.ok(f.rec);f.rec.data();
      if(fault==='change'){f.video.handle='other';f.video.dispatchEvent(new Event('capturehandlechange'));}
      if(fault==='silent-change'){f.video.handle='other';f.rec.data();}
      if(fault==='ended')f.video.externalEnd();
      if(fault==='leave')f.controller.leave();
      assert.equal(f.urls.length,0);assert.equal(f.rec.state,'inactive');
      assert.equal(f.original.cloned!.stopped,1);assert.equal(f.original.stopped,0);
      assert.ok(f.video.stopped>0);assert.equal(f.rec.ondataavailable,null);
    }finally{f.controller.dispose();}
  }
});

test('a late granted picker after page departure is immediately stopped; no session leaks or second capture attempt',async()=>{
  let grant:(stream:Stream)=>void=()=>{};
  const f=fixture({delayed:new Promise<Stream>(resolve=>{grant=resolve;})});
  try {
    const pending=f.controller.start();assert.equal(f.picked,1);
    f.controller.leave();
    await f.controller.start();assert.equal(f.picked,1);
    grant(new Stream([f.video]));
    await pending;
    assert.equal(f.video.stopped,1);assert.equal(f.rec,null);assert.equal(f.urls.length,0);
    assert.equal(f.original.cloned,null);assert.equal(f.reports.at(-1)?.phase,'idle');
  }finally{f.controller.dispose();}
});

test('memory limit and encoding failure discard, stop owned clone and display, and never auto-download',async()=>{
  for(const fault of ['bytes','error'] as const){
    const f=fixture();
    try{
      await f.controller.start();assert.ok(f.rec);
      if(fault==='bytes')f.rec.ondataavailable?.({data:{size:65*1024*1024} as Blob});
      else f.rec.onerror?.();
      assert.equal(f.urls.length,0);assert.equal(f.original.cloned!.stopped,1);
      assert.equal(f.video.stopped,1);assert.equal(f.rec.state,'inactive');
      assert.equal(f.reports.at(-1)?.phase,'error');
    }finally{f.controller.dispose();}
  }
});

test('late game audio completion after a verified picker and departure cannot start a second recorder',async()=>{
  let ready:()=>void=()=>{};
  const f=fixture({audioDelay:new Promise<void>(resolve=>{ready=resolve;})});
  try {
    const pending=f.controller.start();
    // Let the picker resolve and verify the video, while game audio stays pending.
    for(let i=0;i<4;i++)await Promise.resolve();
    assert.equal(f.rec,null);assert.equal(f.video.stopped,0);
    f.controller.leave();assert.equal(f.video.stopped,1);
    ready();await pending;
    assert.equal(f.rec,null);assert.equal(f.original.cloned,null);
    assert.equal(f.urls.length,0);
  }finally{f.controller.dispose();}
});

test('a hidden game document cannot begin a recording even when the source identity matched',async()=>{
  const f=fixture({hiddenAfterPick:true});
  try{
    await f.controller.start();
    assert.ok(f.video.stopped>0);assert.equal(f.urls.length,0);
    assert.equal(f.rec,null);assert.equal(f.original.cloned,null);
  }finally{f.controller.dispose();}
});

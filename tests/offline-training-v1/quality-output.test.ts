import {localGroundArm,localGroundReady,type GroundArm} from '../../src/candidates/offline-training-v1/render/local-ground.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {createCaptureCanvas,captureOutput} from '../../src/capture/output.js';
import {relayInfo} from '../quality-relay-fixture.js';
import {qualityCaptureOptions,CAPTURE_SIZE,RELAY_PAIR_QUERY,relayResourceState,relayDrawEvidence} from '../../src/candidates/offline-training-v1/capture/quality-route.js';
import {CaptureLifetime} from '../../src/capture/lifetime.js';
const source=stripTypeScriptTypes(readFileSync(new URL('../../src/candidates/offline-training-v1/capture/quality-client.ts',import.meta.url),'utf8').replace(/^import .*;\n/gm,'').replaceAll('import.meta.url', JSON.stringify('https://example.test/quality-client.js')));
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
async function fixture(webgl=true, relay?:{compiled:Promise<void>; failedLink?:boolean; noDraw?:boolean; failedShader?:boolean; resourceFallback?:boolean;ground?:{requested:GroundArm;state?:{arm:GroundArm;state:string;bound:boolean;samplerMatched:boolean}}}){
  const host=new EventTarget() as EventTarget & {__shot?:any;__shotNext?:()=>any};
  const gl={isContextLost:()=>false,finish(){},getParameter:()=>[],getProgramParameter:()=>!relay?.failedLink,getError:()=>0,NO_ERROR:0,LINK_STATUS:4,SAMPLES:1,MAX_SAMPLES:2,COMPRESSED_TEXTURE_FORMATS:3};
  const canvas=Object.assign(new EventTarget(),{width:0,height:0,clientWidth:317,clientHeight:233,getContext:()=>webgl?gl:null,toDataURL:()=> 'data:image/png;base64,AA=='});
  const document={createElement:()=>canvas,getElementById:()=>({hidden:false}),getAnimations:()=>[]};
  let size:any, draws=0, compileCalls=0, strictCapture=false;
  class View {
    info=relay?{...relayInfo(relay.ground?'relay-a':'relay-b'),localGround:relay.ground?.state}:{art:{state:'ready'}};
    relayCaptureEvidence={skySettled:true,environmentBound:false,shaderFailed:!!relay?.failedShader};
    renderer={getContext:()=>gl,capabilities:{getMaxAnisotropy:()=>1},info:{render:{calls:relay?.noDraw?0:1},programs:[{program:{}}],memory:{}},shadowMap:{enabled:false}};
    constructor(_canvas:unknown,captureSize:unknown,strict:boolean){size=captureSize;strictCapture=strict;if(relay?.resourceFallback&&'pbrPipeline' in this.info)this.info.pbrPipeline!.pack.state='fallback';}
    resize(){}render(){draws++;}dispose(){}async compileRelayCapture(){compileCalls++;await relay!.compiled;}
  }
  class Hud {menu(){}update(){}}class TrainingMatch {summary={};observe(){}}class MatchPanel {update(){}}
  const state={tick:120,actors:[{id:'player',yaw:0,pitch:0,hp:100,position:{x:0,y:0,z:0},input:{crouch:false}}],phase:'live'};
  const deps={localGroundArm:relay?.ground?localGroundArm:undefined,localGroundReady:relay?.ground?localGroundReady:undefined,createCaptureCanvas,captureOutput,qualityCaptureOptions,CAPTURE_SIZE,relayResourceState,relayDrawEvidence,CaptureLifetime,View,Hud,MatchPanel,TrainingMatch,MouseSensitivity:class {},
    prepareReplay:async()=>({game:{state,stateHash:'fixed'},advance(){state.tick++;},commands:[],botIds:[]}),REPLAY:{hz:60},eye:()=>({x:0,y:1.6,z:0}),rendererEvidence:()=>relay?{unmasked:true,rendererClass:'software',renderer:'SwiftShader'}:{unmasked:false},
    location:{protocol:'http:',hostname:'127.0.0.1',hash:relay?.ground?(relay.ground.requested==='reference'?'#local-ground-reference':'#local-ground-v2b'):'',
      search:relay?RELAY_PAIR_QUERY+(relay.ground?'':'&relayPanels=relay-panels-v3')+'&qualityCapture=courtyard-gap':'?gameplay=offline-training-v1&match=complete-v1&squads=offline-v1&environment=courtyard-v1&art=standards-v1&qualityCapture=cross-lane'},
    window:host,document,innerWidth:317,innerHeight:233,devicePixelRatio:3,performance,setTimeout,clearTimeout,structuredClone};
  const done=new AsyncFunction(...Object.keys(deps),source)(...Object.values(deps));
  return {host,canvas,done,size:()=>size,draws:()=>draws,compileCalls:()=>compileCalls,strict:()=>strictCapture};
}
test('production qualityCapture publishes fixed PNG/camera despite a small DPR3 window and resize',async()=>{
  const f=await fixture();await f.done;
  assert.deepEqual(f.size(),CAPTURE_SIZE);assert.equal(f.host.__shot.ready,true);assert.equal(f.host.__shot.backend,'webgl2');assert.equal(f.host.__shot.name,'cross-lane');
  assert.deepEqual(f.host.__shot.image,{width:1280,height:720,dpr:1});assert.equal(f.host.__shot.pngDataUrl,'data:image/png;base64,AA==');
  f.host.dispatchEvent(new Event('resize'));assert.equal(f.host.__shot.ready,true);assert.equal(f.host.__shotNext!().frame,1);
  f.canvas.dispatchEvent(new Event('webglcontextlost'));assert.equal(f.host.__shot.ready,false);assert.equal(f.host.__shot.pngDataUrl,undefined);
});
test('production qualityCapture reports missing WebGL2 instead of accepting a CPU image',async()=>{
  const f=await fixture(false);await assert.rejects(f.done,/WebGL2/);assert.equal(f.host.__shot.ready,false);assert.equal(f.host.__shot.backend,null);assert.equal(f.host.__shot.pngDataUrl,undefined);
});

test('strict relay production capture publishes no PNG until awaited compile and verified draw',async()=>{
 let resolve!:()=>void;const compiled=new Promise<void>(r=>{resolve=r;});const f=await fixture(true,{compiled});await new Promise(r=>setTimeout(r,0));
 assert.equal(f.strict(),true);assert.equal(f.draws(),1);assert.equal(f.compileCalls(),1);assert.equal(f.host.__shot.ready,false);assert.equal(f.host.__shot.pngDataUrl,undefined);
 resolve();await f.done;assert.equal(f.draws(),13);assert.equal(f.host.__shot.ready,true);assert.deepEqual(f.host.__shot.relayCapture,{variant:'relay-b',skySettled:true,environmentBound:false,compile:'resolved-and-link-verified',setupDraws:1,linkedPrograms:1,drawCalls:1});
});
test('strict relay failure cannot publish ready/PNG: actual resource, link, draw and rejected compile negatives',async()=>{
 for(const [opts,pattern] of [[{resourceFallback:true},/pack unavailable/],[{failedLink:true},/link failed/],[{noDraw:true},/no draw calls/],[{failedShader:true},/shader\/context failure/]] as const){
   const f=await fixture(true,{compiled:Promise.resolve(),...opts});await assert.rejects(f.done,pattern);assert.equal(f.host.__shot.ready,false);assert.equal(f.host.__shot.pngDataUrl,undefined);
 }
 const f=await fixture(true,{compiled:Promise.reject(new Error('compile rejected'))});await assert.rejects(f.done,/compile rejected/);assert.equal(f.host.__shot.ready,false);assert.equal(f.host.__shot.pngDataUrl,undefined);
});

test('private ground quality frame requires the requested bound, sampler-matched arm',async()=>{
 for(const arm of ['reference','v2b'] as const){
  const ok={arm,state:'ready',bound:true,samplerMatched:true};
  for(const bad of [undefined,{...ok,arm:arm==='v2b'?'reference' as const:'v2b' as const},{...ok,bound:false},{...ok,samplerMatched:false},{...ok,state:'fallback'}]){
   const f=await fixture(true,{compiled:Promise.resolve(),ground:{requested:arm,state:bad}});
   await assert.rejects(f.done,/Private ground maps not bound/);assert.equal(f.host.__shot.ready,false);assert.equal(f.host.__shot.pngDataUrl,undefined);
  }
  const f=await fixture(true,{compiled:Promise.resolve(),ground:{requested:arm,state:ok}});
  await f.done;assert.equal(f.host.__shot.ready,true);assert.equal(f.host.__shot.renderInfo.localGround.arm,arm);
 }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { qualityPairQuery, validatePairQuery, DEFAULT_PAIR_QUERY, validateQualityShot, comparableQualityShot, QUALITY_SHOTS } from '../tools/quality-pair-support.js';
import { relayInfo } from './quality-relay-fixture.js';
import { qualityCaptureOptions, RELAY_PAIR_QUERY, relayResourceState } from '../src/candidates/offline-training-v1/capture/quality-route.js';
import { REPLAY } from '../src/candidates/offline-training-v1/capture/replay.js';
import { CAMERAS } from '../src/capture/cameras.js';
function fixture(shot = 'cross-lane', variant = 'default', renderer='software'): any {
  const relay=variant==='relay-a'||variant==='relay-b';
  return { ready: true, name: shot, backend: 'webgl2', frame: 0, t: 2, hz:60, state: { tick: 120 }, warmFrames:12, replay: REPLAY, botIds: Array.from({length:9},(_,i)=>`${i}`), viewport: {width:1280,height:720,pixelRatio:1,bufferWidth:1280,bufferHeight:720}, renderInfo: relay?relayInfo(variant):{art:{state:'ready',active:true}, lighting:{id:'courtyard-light-v1'}, ...(variant==='materials'?{materials:{id:'ai-courtyard-full-v1',state:'ready'}}:{})}, renderer:renderer==='gpu'?'NVIDIA':'SwiftShader', rendererEvidence:{rendererClass:renderer,unmasked:true}, ...(relay?{relayCapture:{variant,skySettled:true,environmentBound:renderer==='gpu',compile:'resolved-and-link-verified',setupDraws:1,linkedPrograms:12,drawCalls:1}}:{}), camera: CAMERAS['cross-lane'], pngDataUrl:'data:image/png;base64,eA==' };
}
test('paired queries use existing current-route parser and only differ in materials',()=>{
 for(const shot of QUALITY_SHOTS){
  const a=new URLSearchParams(qualityPairQuery(shot,'default')),b=new URLSearchParams(qualityPairQuery(shot,'materials'));
  assert.equal(qualityCaptureOptions(a.toString())?.name,shot); assert.equal(qualityCaptureOptions(b.toString())?.name,shot);
  assert.equal(b.get('materials'),'ai-courtyard-full-v1');b.delete('materials');assert.equal(a.toString(),b.toString());
 }
 assert.throws(()=>qualityPairQuery('bad','default'));assert.throws(()=>qualityPairQuery('gameplay','bad'));
});
test('current metadata accepts frozen ready pair and compares state without material differences',()=>{
 const a=fixture(),b=fixture('cross-lane','materials'); validateQualityShot(a,'cross-lane','default');validateQualityShot(b,'cross-lane','materials');assert.deepEqual(comparableQualityShot(a),comparableQualityShot(b));
});
test('reject incomplete, wrong replay, fallback, wrong dimensions or wrong renderer',()=>{
 for(const mutate of [(m:any)=>m.ready=false,(m:any)=>m.frame=1,(m:any)=>m.state.tick=121,(m:any)=>m.viewport.height=900,(m:any)=>m.renderInfo.art.active=false,(m:any)=>m.renderInfo.materials.state='fallback',(m:any)=>m.rendererEvidence.rendererClass='gpu',(m:any)=>m.replay={...REPLAY,seed:2},(m:any)=>m.camera={...m.camera,yaw:9}]){
  const m=structuredClone(fixture('cross-lane','materials'));mutate(m);assert.throws(()=>validateQualityShot(m,'cross-lane','materials'));
 }
 assert.throws(()=>validateQualityShot({},'gameplay','default'));
});

import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { captureBuildInvocation } from '../tools/capture-support.js';
const scriptUrl = new URL('../tools/capture-quality-pair.mjs',import.meta.url);
const source=readFileSync(scriptUrl,'utf8').replace(/^#!.*\n/,'').replace(/^import .*;\n/gm,'').replaceAll('import.meta.url',JSON.stringify(scriptUrl.href));
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
async function runMock(out:string, failClose=false, sha='a'.repeat(40), cli: Record<string,string>={}, uniform=false) {
 let previewClosed=false, browserClosed=false, printed='';
 const image=new PNG({width:1280,height:720});image.data.fill(0);if(!uniform)image.data[4]=255;
 const png=PNG.sync.write(image);
 const processStub={platform:'linux',env:{},exitCode:undefined as number|undefined};
 const browser={on(){},version:()=> 'mock-no-browser',isConnected:()=>!browserClosed,async close(){browserClosed=true;if(failClose)throw new Error('mock close failure');},async newContext(){return{async route(){},async close(){},async newPage(){let meta:any;return{on(){},async goto(url:string){const p=new URL(url).searchParams;meta=fixture(p.get('qualityCapture')!,p.has('relayPilot')?p.has('relayPanels')?'relay-b':'relay-a':p.has('materials')?'materials':'default',cli.renderer??'software');meta.pngDataUrl='data:image/png;base64,'+png.toString('base64');meta.camera=CAMERAS[p.get('qualityCapture')! as keyof typeof CAMERAS];if(p.get('qualityCapture')==='gameplay'){meta.camera={fov:80};meta.cameraKind='player';}},async waitForFunction(){},locator:()=>({async waitFor(){}}),async waitForTimeout(){},async evaluate(){return structuredClone(meta);},async close(){}};}};}};
 const deps={assert,parseArgs:()=>({values:{sha,out,...cli}}),mkdir,writeFile,readFile,readdir:async()=>[],resolve,join,relative,fileURLToPath,createHash,PNG,captureBuildInvocation,QUALITY_SHOTS,qualityPairQuery,validatePairQuery,DEFAULT_PAIR_QUERY,validateQualityShot,comparableQualityShot,process:processStub,console:{log:(x:string)=>printed=x},execFileSync:(f:string,args:string[])=>f==='git'?(args[0]==='status'?'':args[1]==='HEAD'?'a'.repeat(40):'b'.repeat(40)):'',chromium:{launch:async()=>browser},preview:async()=>({httpServer:{address:()=>({port:4321}),get listening(){return !previewClosed;},closeAllConnections(){},close(fn:Function){previewClosed=true;fn();}}})};
 await new AsyncFunction(...Object.keys(deps),source)(...Object.values(deps));return{report:JSON.parse(printed),previewClosed,browserClosed,exit:processStub.exitCode};
}
test('real CLI orchestration writes twelve exclusive paired PNGs and cleans browser/preview',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'quality-runner-'));
 try{const out=join(dir,'pair'),r=await runMock(out);assert.equal(r.report.passed,true);assert.equal(r.report.shots.length,12);assert.equal((await readdir(out)).length,25);assert.equal(r.previewClosed,true);assert.equal(r.browserClosed,true);await assert.rejects(runMock(out));}finally{await rm(dir,{recursive:true,force:true});}
});
test('cleanup failure still closes preview and writes failed receipt; wrong SHA never starts',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'quality-runner-fail-'));
 try{const r=await runMock(join(dir,'pair'),true);assert.equal(r.report.passed,false);assert.equal(r.exit,1);assert.equal(r.previewClosed,true);await assert.rejects(runMock(join(dir,'wrong'),false,'c'.repeat(40)));}finally{await rm(dir,{recursive:true,force:true});}
});

test('explicit task queries preserve current pair and reject weakened or ambiguous input',()=>{
 const q=DEFAULT_PAIR_QUERY;
 assert.equal(qualityPairQuery('cross-lane','default',q),qualityPairQuery('cross-lane','default'));
 assert.equal(qualityPairQuery('cross-lane','materials',q+'&materials=ai-courtyard-full-v1'),qualityPairQuery('cross-lane','materials'));
 for(const bad of [q+'&smoke=ground-v1',q+'&qualityCapture=gameplay',q+'&art=standards-v1',q.replace('courtyard-v1','old'),q+'&unknown=x','https://example.test/'+q])assert.throws(()=>validatePairQuery(bad,'default'));
 assert.throws(()=>validatePairQuery(q,'materials'));assert.throws(()=>validatePairQuery(q+'&materials=ai-courtyard-full-v1','default'));
});

test('CLI accepts explicit commit and pair queries, rejecting conflicting commit aliases',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'quality-runner-args-'));
 try{const r=await runMock(join(dir,'pair'),false,'a'.repeat(40),{commit:'a'.repeat(40),query:DEFAULT_PAIR_QUERY,'candidate-query':DEFAULT_PAIR_QUERY+'&materials=ai-courtyard-full-v1'});assert.equal(r.report.passed,true);assert.equal(r.report.queries.default,DEFAULT_PAIR_QUERY);await assert.rejects(runMock(join(dir,'conflict'),false,'a'.repeat(40),{commit:'b'.repeat(40)}));}finally{await rm(dir,{recursive:true,force:true});}
});


test('strict relay A/B uses identical fixed query except panel asset; rejects unsupported camera or variants',()=>{
 const a=qualityPairQuery('courtyard-gap','relay-a'),b=qualityPairQuery('courtyard-gap','relay-b');
 assert.equal(qualityCaptureOptions(a)?.relay,'relay-a');assert.equal(qualityCaptureOptions(b)?.relay,'relay-b');
 const p=new URLSearchParams(b);p.delete('relayPanels');assert.equal(`?${p}`,a);
 for(const bad of [a+'&relayPanels=wrong',b+'&relayPanels=relay-panels-v3',b+'&relayAV=relay-feedback-v1',b.replace('courtyard-gap','cross-lane'),b.replace('dressing=courtyard-dressing-v1','dressing=off')])assert.throws(()=>qualityCaptureOptions(bad));
 assert.throws(()=>validatePairQuery(RELAY_PAIR_QUERY,'relay-b'));assert.throws(()=>validatePairQuery(RELAY_PAIR_QUERY+'&relayPanels=relay-panels-v3','relay-a'));
});
test('relay metadata rejects settled fallbacks, incomplete assets, failed compile/draw or software claiming IBL',()=>{
 const good=fixture('courtyard-gap','relay-b');good.camera=CAMERAS['courtyard-gap'];validateQualityShot(good,'courtyard-gap','relay-b');
 const gpu=fixture('courtyard-gap','relay-b','gpu');gpu.camera=CAMERAS['courtyard-gap'];validateQualityShot(gpu,'courtyard-gap','relay-b','gpu');
 for(const mutate of [(m:any)=>m.renderInfo.art.pieces=2,(m:any)=>m.renderInfo.materials.state='fallback',(m:any)=>m.renderInfo.pbrPipeline.pack.state='fallback',(m:any)=>m.renderInfo.pbrPipeline.archKit.state='fallback',(m:any)=>m.renderInfo.pbrPipeline.sky.hdrLoaded=false,(m:any)=>m.renderInfo.pbrPipeline.sky.pmremActive=false,(m:any)=>m.renderInfo.pbrPipeline.tacticalModels.beaconLoaded=false,(m:any)=>m.renderInfo.relayPilot.panels.state='fallback',(m:any)=>m.renderInfo.relayPilot.panels.instances=1,(m:any)=>m.relayCapture.skySettled=false,(m:any)=>m.relayCapture.compile='pending',(m:any)=>m.relayCapture.linkedPrograms=0,(m:any)=>m.relayCapture.drawCalls=0,(m:any)=>m.relayCapture.environmentBound=true]){
   const bad=structuredClone(good);mutate(bad);assert.throws(()=>validateQualityShot(bad,'courtyard-gap','relay-b'));
 }
 const a=fixture('courtyard-gap','relay-a');a.camera=CAMERAS['courtyard-gap'];validateQualityShot(a,'courtyard-gap','relay-a');a.renderInfo.relayPilot.panels={state:'ready',panels:'glb',instances:2};assert.throws(()=>validateQualityShot(a,'courtyard-gap','relay-a'));
 const pending=relayInfo('relay-b');pending.pbrPipeline.pack.state='loading';assert.equal(relayResourceState(pending,false,'relay-b'),'loading');
});
test('same existing runner emits only courtyard-gap relay pair with strict renderer evidence',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'relay-quality-runner-'));
 try{const r=await runMock(join(dir,'pair'),false,'a'.repeat(40),{pair:'relay-panels',renderer:'gpu'});assert.equal(r.report.passed,true);assert.equal(r.report.shots.length,4);assert.ok(r.report.shots.every((s:any)=>s.file.startsWith('courtyard-gap-relay-')));assert.equal(r.report.rendererMode,'gpu');assert.deepEqual(r.report.launch.args,['--enable-gpu']);assert.equal(r.previewClosed,true);assert.equal(r.browserClosed,true);const blank=await runMock(join(dir,'blank'),false,'a'.repeat(40),{pair:'relay-panels'},true);assert.equal(blank.report.passed,false);assert.match(blank.report.errors.join(' '),/PNG is uniform/);assert.equal(blank.browserClosed,true);assert.equal(blank.previewClosed,true);}finally{await rm(dir,{recursive:true,force:true});}
});

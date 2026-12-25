import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { MAP } from '../../src/candidates/offline-training-v1/content/map.js';
import { buildRelayStation, relayPanelsEnabled } from '../../src/candidates/offline-training-v1/render/relay-service.js';
import { RELAY_PANELS_BYTES } from '../../src/candidates/offline-training-v1/render/relay-panel-assets.js';
import { reviewedTrainingSearch } from '../../src/default-route.js';
import { parsedAsset } from './relay-panels-fixture.js';
const q=reviewedTrainingSearch+'&relayPilot=relay-service-v1';
const bytes=await readFile(new URL('../../assets/environment/relay-panels-v3/relay-panels-v3.glb',import.meta.url));
const SHA='34e317b81b6dec77ad2d7a28db370c3ab0a39ecbbea8bf8dbbca4db3d14413f8';
const tick=()=>new Promise<void>(r=>setTimeout(r,0));
function deferred<T>(){let resolve!:(v:T)=>void,reject!:(reason?:unknown)=>void;const promise=new Promise<T>((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};}
function tracker(){const g=new Set<THREE.BufferGeometry>(),m=new Set<THREE.Material>(),t=new Set<THREE.Texture>();return {g,m,t,track:{geometry:(v:THREE.BufferGeometry)=>g.add(v),material:(v:THREE.Material)=>m.add(v),texture:(v:THREE.Texture)=>t.add(v)},dispose(){for(const o of [...g,...m,...t])o.dispose();}};}
function owners(root:THREE.Object3D){const all=new Set<THREE.BufferGeometry|THREE.Material|THREE.Texture>();root.traverse(o=>{if(o instanceof THREE.Mesh){all.add(o.geometry);for(const m of Array.isArray(o.material)?o.material:[o.material]){all.add(m);for(const v of Object.values(m))if(v instanceof THREE.Texture)all.add(v);}}});return all;}


test('V3 only reachable via explicit unambiguous existing pilot opt-in',()=>{
  const b=q+'&relayPanels=relay-panels-v3';assert.equal(relayPanelsEnabled(reviewedTrainingSearch),false);assert.equal(relayPanelsEnabled(q),false);assert.equal(relayPanelsEnabled(b),true);assert.equal(relayPanelsEnabled(b+'&relayPanels=relay-panels-v3'),false);assert.equal(relayPanelsEnabled(reviewedTrainingSearch+'&relayPanels=relay-panels-v3'),false);assert.equal(bytes.length,RELAY_PANELS_BYTES);assert.equal(createHash('sha256').update(bytes).digest('hex'),SHA);
});
test('actual GLB loads, replaces only static panels on both faces, keeps all glyphs and ground, one release',async()=>{
  const {obj,closed}=await parsedAsset();const own=owners(obj);let freed=0;for(const o of own)o.addEventListener('dispose',()=>freed++);
  const wait=deferred<THREE.Object3D>(),a=tracker();let changes=0;
  const station=buildRelayStation(a.track,{changed:()=>changes++,load:()=>wait.promise});
  try{
    const old=station.root.children.filter(o=>o.name==='relay-service-fallback-panel');assert.ok(old.length>0);assert.ok(old.every(o=>o.visible));assert.equal(station.info.panels?.state,'loading');
    const fixed=station.root.children.filter(o=>!old.includes(o));const standby=station.root.getObjectByName('relay-service-standby')!,active=station.root.getObjectByName('relay-service-active')!;
    station.update(true);assert.equal(active.visible,true);assert.equal(standby.visible,false);
    wait.resolve(obj);await tick();assert.equal(station.info.panels?.state,'ready',JSON.stringify(station.info.panels));assert.equal(changes,1);assert.ok(old.every(o=>!o.visible));assert.ok(fixed.every(o=>station.root.children.includes(o)));assert.equal(active.visible,true);assert.equal(standby.visible,false);
    const cover=MAP.walls.find(w=>w.id==='site-cover')!;const z=-cover.center.z;
    const front=station.root.getObjectByName('relay-panels-v3-front')!,back=station.root.getObjectByName('relay-panels-v3-back')!;
    assert.equal(front.rotation.y,0);assert.equal(back.rotation.y,Math.PI);assert.ok(front.getObjectByName('RS07_intake')&&back.getObjectByName('RS07_status'));
    const A=new THREE.Box3().setFromObject(front),B=new THREE.Box3().setFromObject(back);assert.ok(A.min.z>=z+cover.half.z-1e-5&&A.max.z<=z+cover.half.z+.0471);assert.ok(B.max.z<=z-cover.half.z+1e-5&&B.min.z>=z-cover.half.z-.0471);assert.ok(A.min.y>=.1099&&A.max.y<=.7001);
    front.traverse(o=>{if(o instanceof THREE.Mesh){assert.equal(o.material.userData.pbrRole,undefined);if(o.material.name==='powdercoat_shutter')assert.ok(Math.abs(o.material.roughness-.73)<1e-6);}});
    const twin=owners(back);assert.equal(twin.size,own.size);assert.ok([...own].every(o=>twin.has(o)));
    station.update(false);assert.equal(standby.visible,true);assert.equal(active.visible,false);assert.equal(station.info.panels?.state,'ready');
    station.dispose();station.dispose();assert.equal(station.info.panels?.state,'disposed');assert.ok(old.every(o=>o.visible));assert.equal(front.parent,null);assert.equal(back.parent,null);assert.equal(freed,own.size);assert.equal(closed(),1);
  }finally{station.dispose();a.dispose();}
});
test('failed load and bad/partial asset keep procedural station and release returned resources',async()=>{
  const t=tracker();const fail=buildRelayStation(t.track,{changed:()=>assert.fail('unexpected commit'),load:async()=>{throw Error('missing asset');}});await tick();assert.equal(fail.info.panels?.state,'fallback');assert.ok(fail.root.children.filter(o=>o.name==='relay-service-fallback-panel').every(o=>o.visible));fail.dispose();t.dispose();
  const {obj,closed}=await parsedAsset();obj.getObjectByName('RS07_status')!.position.x+=3;
  const t2=tracker();const bad=buildRelayStation(t2.track,{changed:()=>assert.fail('unexpected commit'),load:async()=>obj});await tick();assert.equal(bad.info.panels?.state,'fallback');assert.ok(bad.root.children.every(o=>!o.name.startsWith('relay-panels-v3-')));assert.equal(closed(),1);bad.dispose();t2.dispose();
});
test('timeout or disposal while loading keeps fallback; late binary resources released once',async()=>{
  for(const mode of ['timeout','dispose'] as const){
    const {obj,closed}=await parsedAsset();const wait=deferred<THREE.Object3D>();let signal:AbortSignal|undefined;const t=tracker();
    const station=buildRelayStation(t.track,{changed:()=>assert.fail('late commit'),load:s=>{signal=s;return wait.promise;},timeoutMs:mode==='timeout'?1:12000});
    if(mode==='timeout')await new Promise(r=>setTimeout(r,8));else station.dispose();assert.ok(signal?.aborted);assert.equal(station.info.panels?.state,mode==='timeout'?'fallback':'disposed');wait.resolve(obj);await tick();assert.equal(closed(),1);assert.ok(station.root.children.filter(o=>o.name==='relay-service-fallback-panel').every(o=>o.visible));assert.equal(station.root.getObjectByName('relay-panels-v3-front'),undefined);station.dispose();t.dispose();
  }
});

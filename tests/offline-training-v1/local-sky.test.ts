import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { createCourtyardSky } from '../../src/candidates/offline-training-v1/render/courtyard-sky.js';
import { wantsLocalSky, loadLocalDome, localSkyURL } from '../../src/candidates/offline-training-v1/render/courtyard-sky.js';

test('local sky trial requires exact loopback hash; public and default remain off', () => {
  assert.equal(wantsLocalSky(undefined), false);
  assert.equal(wantsLocalSky({hostname:'127.0.0.1',hash:''}), false);
  assert.equal(wantsLocalSky({hostname:'example.com',hash:'#local-sky-rgbe8'}), false);
  assert.equal(wantsLocalSky({hostname:'127.0.0.1',hash:'#local-sky-rgbe8'}), true);
});
test('loads exact path with correct filtering and hands accepted texture to dome only', async () => {
  const good = new THREE.DataTexture(undefined, 2048, 1024);
  let selected: THREE.DataTexture | undefined;
  assert.equal(await loadLocalDome(async url => { assert.equal(url, localSkyURL); return good; },()=>false, t=>{selected=t}), 'ready');
  assert.equal(selected, good);
  assert.equal(good.minFilter, THREE.LinearFilter);
  assert.equal(good.magFilter, THREE.LinearFilter);
});
test('wrong dimensions or fetch failure keeps old dome', async () => {
  const bad = new THREE.DataTexture(undefined, 1024, 1024);
  let disposed=false; bad.addEventListener('dispose',()=>{disposed=true});
  const swap=()=>{assert.fail('must not swap')};
  assert.equal(await loadLocalDome(async()=>bad,()=>false,swap),'fallback');
  assert.equal(disposed,true);
  assert.equal(await loadLocalDome(async()=>{throw new Error('404')},()=>false,swap),'fallback');
});
test('disposed during load drops late texture without replacing original', async () => {
  const tex = new THREE.DataTexture(undefined,2048,1024);
  let gone=false, releases=0;
  tex.addEventListener('dispose',()=>{releases++});
  let finish!: (value:THREE.DataTexture)=>void;
  const pending=loadLocalDome(()=>new Promise(resolve=>{finish=resolve}),()=>gone,()=>{assert.fail('late swap')});
  gone=true;
  finish(tex);
  assert.equal(await pending,'disposed');
  assert.equal(releases,1);
});


for (const mode of ['default','ready','fallback','late'] as const) {
  test(`actual courtyard constructor: ${mode} maintains PMREM and owns each HDR source once`, async t => {
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,'window');
    Object.defineProperty(globalThis,'window',{configurable:true,value:{location:{hostname:'127.0.0.1',hash:mode==='default'?'':'#local-sky-rgbe8'}}});
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'window',descriptor);else Reflect.deleteProperty(globalThis,'window')});
    const old=new THREE.DataTexture(undefined,2048,1024);
    const next=new THREE.DataTexture(undefined,2048,1024);
    const probe=new THREE.WebGLRenderTarget(1,1), pmrem=new THREE.WebGLRenderTarget(1,1);
    let oldDisposals=0, nextDisposals=0, pmremDisposals=0, originalPMREM=0;
    old.addEventListener('dispose',()=>oldDisposals++);
    next.addEventListener('dispose',()=>nextDisposals++);
    pmrem.addEventListener('dispose',()=>pmremDisposals++);
    t.mock.method(THREE.PMREMGenerator.prototype,'fromScene',()=>probe);
    t.mock.method(THREE.PMREMGenerator.prototype,'compileEquirectangularShader',()=>{});
    t.mock.method(THREE.PMREMGenerator.prototype,'fromEquirectangular',(texture:THREE.Texture)=>{
      assert.equal(texture,old); originalPMREM++; return pmrem;
    });
    t.mock.method(THREE.PMREMGenerator.prototype,'dispose',()=>{});
    const urls:string[]=[];
    let resolveLate!: (texture:THREE.DataTexture)=>void;
    t.mock.method(HDRLoader.prototype,'loadAsync',(url:string)=>{
      urls.push(url);
      if(url!==localSkyURL)return Promise.resolve(old);
      if(mode==='late')return new Promise<THREE.DataTexture>(resolve=>{resolveLate=resolve});
      if(mode==='fallback')return Promise.reject(new Error('private file unavailable'));
      return Promise.resolve(next);
    });
    let received:THREE.Texture|undefined;
    const sky=createCourtyardSky({} as THREE.WebGLRenderer,new THREE.Vector3(18,21,16), texture=>{received=texture});
    await new Promise<void>(resolve=>setImmediate(resolve));
    assert.equal(originalPMREM,1);
    assert.equal(received,pmrem.texture);
    assert.equal(sky.environment,pmrem);
    assert.equal(sky.info.hdrLoaded,true);
    if(mode==='late'){
      assert.equal(sky.settled,false);
      sky.dispose(); resolveLate(next);
      await new Promise<void>(resolve=>setImmediate(resolve));
      assert.equal(oldDisposals,1);
      assert.equal(nextDisposals,1);
      assert.equal(pmremDisposals,1);
      assert.equal(sky.info.hdrLoaded,false);
      return;
    }
    assert.equal(sky.settled,true);
    assert.equal(urls.length,mode==='default'?1:2);
    assert.equal(sky.info.localDome?.state,mode==='default'?undefined:mode);
    assert.equal(sky.mesh.material.uniforms['uEquirectMap']!.value,mode==='ready'?next:old);
    assert.equal(oldDisposals,mode==='ready'?1:0);
    assert.equal(pmremDisposals,0);
    sky.dispose();
    assert.equal(oldDisposals,1);
    assert.equal(nextDisposals,mode==='ready'?1:0);
    assert.equal(pmremDisposals,1);
  });
}

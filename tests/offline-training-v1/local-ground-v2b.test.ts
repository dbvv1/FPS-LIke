import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FullAiMaterials } from '../../src/candidates/offline-training-v1/render/ai-materials.js';
import { CourtyardPbrPack } from '../../src/candidates/offline-training-v1/render/pbr-courtyard.js';
import { LocalGround, wantsLocalGround, localGroundReady } from '../../src/candidates/offline-training-v1/render/local-ground.js';
import { RELAY_PAIR_QUERY } from '../../src/candidates/offline-training-v1/capture/quality-route.js';

const loc = {protocol:'http:',hostname:'127.0.0.1',search:RELAY_PAIR_QUERY+'&qualityCapture=courtyard-gap',hash:'#local-ground-v2b'};
test('requires exact loopback A capture with independent fragment', () => {
  assert.equal(wantsLocalGround(loc),true);
  for (const off of [undefined,{...loc,hash:''},{...loc,hostname:'example.com'},{...loc,protocol:'https:'},
    {...loc,search:''},{...loc,hash:'#local-ground-normal1'},{...loc,hash:'#local-ground-v2b&local-sky-rgbe8'},
    {...loc,search:loc.search+'&relayPanels=relay-panels-v3'}]) assert.equal(wantsLocalGround(off),false);
});
for (const mode of ['ready','missing','wrong-size','base-fallback','dispose-late'] as const) {
  test('actual full materials + PBR pack + private ground: '+mode, async t => {
    const base=new FullAiMaterials(), pack=new CourtyardPbrPack(), trial=new LocalGround();
    const floor=new THREE.MeshStandardMaterial({map:new THREE.Texture()});
    const original=new Map<string,THREE.Texture>(), loaded=new Map<string,THREE.Texture>(), disposals=new Map<string,number>();
    let finish!:()=>void, privateRequests=0;
    t.mock.method(THREE.TextureLoader.prototype,'loadAsync',async (url:string) => {
      const name=url.split('/').pop()!;
      if(!url.startsWith('/__fps-local-ground/')) {
        if(mode==='base-fallback' && name==='wall.webp')throw Error('base unavailable');
        const tex=new THREE.Texture(); original.set(name,tex);return tex;
      }
      ++privateRequests;
      if(name==='ground_orm.webp')await new Promise<void>(resolve=>{finish=resolve;});
      if(name==='ground_orm.webp' && mode==='missing')throw Error('404');
      const side=name==='ground.webp'?2048:1024, tex=new THREE.Texture({width:side,height:mode==='wrong-size' && name==='ground_orm.webp'?1:side} as HTMLImageElement);
      loaded.set(name,tex);
      tex.addEventListener('dispose',()=>disposals.set(name,1+(disposals.get(name)??0)));return tex;
    });
    const both=Promise.all([base.start(floor,[]),pack.start({floor,walls:[],scene:new THREE.Scene(),weapons:[],maxAnisotropy:4})])
      .then(()=>base.info.state==='ready' && pack.info.state==='ready');
    const running=trial.start(floor,both);
    await new Promise<void>(r=>setImmediate(r));
    const a=[floor.map,floor.normalMap,floor.aoMap,floor.roughnessMap], aSampling=pack.info.floorAnisotropy;
    if(mode==='base-fallback') {
      await running; assert.equal(privateRequests,0); assert.throws(()=>localGroundReady(trial.info));return;
    }
    assert.deepEqual(a,[original.get('ground.webp'),original.get('ground_normal.webp'),original.get('ground_orm.webp'),original.get('ground_orm.webp')]);
    assert.equal(privateRequests,3); assert.equal(localGroundReady(trial.info),false);
    if(mode==='dispose-late')trial.dispose();
    finish(); await running;
    if(mode==='ready') {
      assert.equal(localGroundReady(trial.info),true);
      assert.ok(aSampling); assert.deepEqual(pack.info.floorAnisotropy,aSampling);
      assert.deepEqual([floor.map,floor.normalMap,floor.aoMap,floor.roughnessMap],
        [loaded.get('ground.webp'),loaded.get('ground_normal.webp'),loaded.get('ground_orm.webp'),loaded.get('ground_orm.webp')]);
      for(const [i,tex] of [floor.map!,floor.normalMap!,floor.aoMap!].entries()){
        assert.equal(tex.anisotropy,a[i]!.anisotropy); assert.equal(tex.colorSpace,a[i]!.colorSpace);
        assert.equal(tex.wrapS,a[i]!.wrapS); assert.equal(tex.channel,a[i]!.channel);
      }
      assert.deepEqual(floor.normalScale.toArray(),[2.75,2.75]); assert.equal(floor.roughness,0.92); assert.equal(floor.aoMapIntensity,0.56);
      const orm=floor.roughnessMap; floor.roughnessMap=null; assert.throws(()=>localGroundReady(trial.info)); floor.roughnessMap=orm;
    } else {
      assert.equal(trial.info.state,mode==='dispose-late'?'disposed':'fallback');
      assert.throws(()=>localGroundReady(trial.info));
    }
    trial.dispose(); trial.dispose();
    assert.deepEqual([floor.map,floor.normalMap,floor.aoMap,floor.roughnessMap],a);
    assert.equal(disposals.size,loaded.size); for(const count of disposals.values())assert.equal(count,1);
    base.dispose();pack.dispose();
  });
}

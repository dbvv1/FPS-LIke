import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { MAP } from '../../src/candidates/offline-training-v1/content/map.js';
import { buildRelayStation, relayPilotEnabled } from '../../src/candidates/offline-training-v1/render/relay-service.js';
import { reviewedTrainingSearch } from '../../src/default-route.js';

test('relay station valid only as an unambiguous courtyard candidate',()=>{
  const q=reviewedTrainingSearch+'&relayPilot=relay-service-v1';
  assert.equal(relayPilotEnabled(reviewedTrainingSearch),false);
  assert.equal(relayPilotEnabled(q),true);
  assert.equal(relayPilotEnabled(q+'&relayPilot=relay-service-v1'),false);
  assert.equal(relayPilotEnabled('?relayPilot=relay-service-v1'),false);
  assert.equal(relayPilotEnabled(q.replace('dressing=courtyard-dressing-v1','dressing=off')),false);
});
test('station geometry does not add cover; status follows existing planted flag',()=>{
  const ownedG=new Set<THREE.BufferGeometry>(), ownedM=new Set<THREE.Material>();
  const station=buildRelayStation({geometry:g=>ownedG.add(g),material:m=>ownedM.add(m),texture:()=>{}});
  const cover=MAP.walls.find(w=>w.id==='site-cover')!;
  try{
    assert.ok(station.info.meshes<=8);
    for(const mesh of station.root.children){
      assert.ok(mesh instanceof THREE.Mesh);
      assert.ok(ownedG.has(mesh.geometry));
      assert.ok(mesh.material instanceof THREE.Material && ownedM.has(mesh.material));
      const p=mesh.geometry.getAttribute('position');
      for(let i=0;i<p.count;i++){
        const y=p.getY(i), x=p.getX(i), z=-p.getZ(i);
        assert.ok(Number.isFinite(x+y+z));
        if(y>.05){
          assert.ok(Math.abs(x-cover.center.x)<=cover.half.x+.001);
          assert.ok(Math.abs(z-cover.center.z)<=cover.half.z+.062);
          assert.ok(y<=cover.center.y+cover.half.y);
        }else{
          assert.ok(y>=0);
        }
      }
    }
    const standby=station.root.getObjectByName('relay-service-standby')!;
    const active=station.root.getObjectByName('relay-service-active')!;
    assert.equal(station.info.state,'standby');
    assert.equal(standby.visible,true);assert.equal(active.visible,false);
    station.update(true); assert.equal(station.info.state,'active');
    assert.equal(standby.visible,false); assert.equal(active.visible,true);
    station.update(true); station.update(false);
    assert.equal(standby.visible,true);assert.equal(active.visible,false);
    assert.equal(station.info.state,'standby');
  }finally{ownedG.forEach(g=>g.dispose());ownedM.forEach(m=>m.dispose());}
});

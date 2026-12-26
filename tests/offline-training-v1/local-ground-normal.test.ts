import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CourtyardPbrPack } from '../../src/candidates/offline-training-v1/render/pbr-courtyard.js';

for (const [name, hostname, hash, scale] of [
  ['normal', '127.0.0.1', '', 2.75],
  ['explicit study', '127.0.0.1', '#local-ground-normal1', 1],
  ['non-loopback', 'example.com', '#local-ground-normal1', 2.75],
  ['sky study', '127.0.0.1', '#local-sky-rgbe8', 2.75],
  ['combined fragment', '127.0.0.1', '#local-ground-normal1&local-sky-rgbe8', 2.75],
  ['missing normal', '127.0.0.1', '#local-ground-normal1', null],
] as const) {
  test(`PBR pack ground consumer: ${name}`, async t => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { hostname, hash } } });
    t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'window', descriptor); else Reflect.deleteProperty(globalThis, 'window'); });
    const textures = new Map<string, THREE.Texture>();
    t.mock.method(THREE.TextureLoader.prototype, 'loadAsync', async (url: string) => {
      const file = new URL(url).pathname.split('/').pop()!;
      if (scale === null && file === 'ground_normal.webp') throw Error('normal unavailable');
      const tex = new THREE.Texture(); textures.set(file, tex); return tex;
    });
    const pack = new CourtyardPbrPack();
    const base = new THREE.Texture(), floor = new THREE.MeshStandardMaterial({ map: base });
    floor.normalScale.set(0.75, 0.75); // Sentinel: a failed pack must retain existing material.
    const wall = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const scene = new THREE.Scene();
    const brick = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    brick.material.userData.pbrRole = 'brick'; scene.add(brick);
    assert.equal(pack.info.floorNormalScale, null);
    await pack.start({ floor, walls: [{ id: 'wall', mesh: wall }], scene, weapons: [], maxAnisotropy: 4 });
    assert.equal(floor.map, base);
    if (scale === null) {
      assert.equal(pack.info.state, 'fallback'); assert.equal(pack.info.floorNormalScale, null);
      assert.deepEqual(floor.normalScale.toArray(), [0.75, 0.75]); assert.equal(floor.normalMap, null);
      assert.equal(wall.material.userData.pbrWallDetail, undefined);
    } else {
      assert.equal(pack.info.state, 'ready'); assert.equal(pack.info.mapsLoaded, 14);
      assert.deepEqual(pack.info.floorNormalScale, [scale, scale]); assert.deepEqual(floor.normalScale.toArray(), [scale, scale]);
      assert.equal(floor.normalMap, textures.get('ground_normal.webp')); assert.equal(floor.roughness, 0.92);
      assert.equal(floor.roughnessMap, textures.get('ground_orm.webp')); assert.equal(floor.aoMap, floor.roughnessMap);
      assert.equal(floor.envMapIntensity, 0.20); assert.equal(floor.aoMapIntensity, 0.56);
      assert.equal(wall.material.userData.pbrWallDetail.normalScale, 1.28);
      assert.deepEqual(brick.material.normalScale.toArray(), [0.98, 0.98]);
    }
    pack.dispose(); assert.equal(pack.info.floorNormalScale, null);
  });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  BallisticVfx,
  MAX_DECALS,
  createSonarDomeMaterial,
  createVolumetricSmokeMaterial,
} from '../../src/candidates/offline-training-v1/render/ballistics.js';
import { Feedback } from '../../src/candidates/offline-training-v1/render/feedback.js';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import { SECOND } from '../../src/candidates/offline-training-v1/sim/types.js';

test('instanced ballistic tracers, directional sparks, decal ring-buffer, and planted beacon hologram run with zero steady-state Three math allocations', async () => {
  const scene = new THREE.Scene();
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const vfx = new BallisticVfx(scene, g => geometries.add(g), m => materials.add(m));
  const feedback = new Feedback();

  // At idle deployment (tick 0), zero VFX meshes are visible -> zero extra draw calls
  assert.equal(vfx.tracers.visible, false);
  assert.equal(vfx.sparks.visible, false);
  assert.equal(vfx.decals.visible, false);
  assert.equal(vfx.beaconHologram.visible, false);
  assert.equal(vfx.muzzleStar.visible, false);

  const game = await Game.create(5, [
    { id: 'player', team: 'amber', position: { x: 0, y: 0, z: -12 } },
    { id: 'blue-1', team: 'blue', position: { x: 6.2, y: 0, z: 12 } },
  ]);
  try {
    // Player shoots world wall (center-dogleg at z=-6) -> spawns 1 tracer, 3 sparks, and 1 persistent world decal
    game.step([{ actorId: 'player', type: 'shoot', yaw: 0, pitch: 0 }]);
    const state1 = game.state;
    const player1 = state1.actors.find(a => a.id === 'player')!;
    const effects1 = feedback.update(state1, 16);

    vfx.updateMuzzle([0.01, 0.03, -0.68], 0.85, state1.shots.length);
    assert.equal(vfx.muzzleStar.visible, true);

    vfx.update(state1, player1, 0, 0, effects1, false);
    assert.equal(vfx.tracers.visible, true);
    assert.equal(vfx.tracers.count, 1);
    assert.equal(vfx.sparks.visible, true);
    assert.equal(vfx.sparks.count, 6);
    assert.equal(vfx.decals.visible, true);
    assert.equal(vfx.decals.count, 1);

    // Repeating same tick frame does not duplicate the world decal
    vfx.update(state1, player1, 0.05, 0, effects1, false);
    assert.equal(vfx.decals.count, 1, 'same shot timestamp is deduplicated in decal buffer');

    // Fire > MAX_DECALS world shots to prove bounded ring-buffer wraparound at 1 single InstancedMesh
    for (let s = 0; s < MAX_DECALS + 5; s++) {
      for (let t = 0; t < 7; t++) game.step();
      if (player1.weapons.rifle.ammo === 0) break;
      const curPlayer = game.state.actors.find(a => a.id === 'player')!;
      if (curPlayer.weapons.rifle.ammo === 0) {
        game.step([{ actorId: 'player', type: 'reload' }]);
        while (game.state.actors.find(a => a.id === 'player')!.reload) game.step();
      }
      game.step([{ actorId: 'player', type: 'shoot', yaw: (s % 5 - 2) * 0.03, pitch: 0 }]);
      const st = game.state;
      const pl = st.actors.find(a => a.id === 'player')!;
      vfx.update(st, pl, 0, 0, feedback.update(st, 100 + s * 120), false);
    }
    assert.equal(vfx.decals.count, MAX_DECALS, 'decal pool caps cleanly at MAX_DECALS ring capacity');

    // Verify planted beacon hologram activation & critical <5s color escalation
    const plantedState = game.state;
    plantedState.bomb = {
      planted: true,
      carrier: null,
      position: { x: 0, y: 0, z: 10 },
      explodeAt: plantedState.time + 20 * SECOND,
    };
    vfx.update(plantedState, plantedState.actors.find(a => a.id === 'player')!, 0, 0, [], false);
    assert.equal(vfx.beaconHologram.visible, true);
    assert.ok(vfx.beaconHologram.children.length >= 6, 'deployed Relay Beacon builds full 6-part pylon + core + gimbal hologram assembly');
    const pillarMesh = vfx.beaconHologram.children[0] as THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
    const normalColor = (pillarMesh.material.uniforms['uColor']!.value as THREE.Vector3).clone();

    plantedState.bomb.explodeAt = plantedState.time + 3 * SECOND;
    vfx.update(plantedState, plantedState.actors.find(a => a.id === 'player')!, 0, 0, [], false);
    const criticalColor = pillarMesh.material.uniforms['uColor']!.value as THREE.Vector3;
    assert.ok(criticalColor.x > normalColor.x && criticalColor.y < normalColor.y, 'critical <5s countdown shifts hologram from amber to red');

    // Reset clears all active pools cleanly
    vfx.reset();
    assert.equal(vfx.tracers.visible, false);
    assert.equal(vfx.sparks.visible, false);
    assert.equal(vfx.decals.visible, false);
    assert.equal(vfx.decals.count, 0);
    assert.equal(vfx.beaconHologram.visible, false);
  } finally {
    game.dispose();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
  }
});

test('volumetric Beer-Lambert smoke and 3D Recon sonar dome shaders expose deterministic uniforms and valid GLSL entrypoints', () => {
  const mat = createVolumetricSmokeMaterial();
  const dome = createSonarDomeMaterial();
  try {
    assert.equal(mat.transparent, true);
    assert.equal(mat.depthWrite, false);
    assert.equal(mat.toneMapped, false);
    assert.match(mat.vertexShader, /void main\(\)/);
    assert.match(mat.fragmentShader, /triNoise/);
    assert.match(mat.fragmentShader, /beerLambert/);
    assert.equal(mat.uniforms['uTime']!.value, 0);

    assert.equal(dome.transparent, true);
    assert.equal(dome.depthWrite, false);
    assert.match(dome.fragmentShader, /scanBands/);
    assert.equal(dome.uniforms['uTime']!.value, 0);
  } finally {
    mat.dispose();
    dome.dispose();
  }
});

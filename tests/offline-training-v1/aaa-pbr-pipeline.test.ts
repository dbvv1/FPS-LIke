import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { MAP } from '../../src/candidates/offline-training-v1/content/map.js';
import { attachPbrWallDetail, bindSurface } from '../../src/candidates/offline-training-v1/render/ai-surface.js';
import { buildCourtyardDressing, CourtyardPbrPack } from '../../src/candidates/offline-training-v1/render/courtyard-dressing.js';
import { buildCourtyardContactShadowSkirt, CourtyardArchKit } from '../../src/candidates/offline-training-v1/render/courtyard-arch-kit.js';
import { makeKitWall } from '../../src/candidates/offline-training-v1/render/environment-kit.js';
import { createHoloSightReticleMesh, TacticalGlbAssets } from '../../src/candidates/offline-training-v1/render/tactical-glb-assets.js';
import { buildSculptedCourtyardLuminaires, createSculptedImpactSpallGeometry, createSculptedReconPuckGeometry, createSculptedRevealBracketGeometry } from '../../src/candidates/offline-training-v1/render/courtyard-sculpted-fixtures.js';
import { buildTacticalOperatorGeometry } from '../../src/candidates/offline-training-v1/render/target.js';
import { weaponParts } from '../../src/candidates/offline-training-v1/render/weapon.js';
import { BallisticVfx, MAX_SHELLS, MAX_WORLD_FLASHES } from '../../src/candidates/offline-training-v1/render/ballistics.js';
import { classifyFootstepSurface, Soundscape } from '../../src/candidates/offline-training-v1/render/audio.js';
import { synthesize } from '../../src/candidates/offline-training-v1/render/synth.js';
import { Game } from '../../src/candidates/offline-training-v1/sim/game.js';
import { squadSpecs } from '../../src/candidates/offline-training-v1/session/squads.js';

const manifestURL = new URL('../../assets/environment/pbr-courtyard-v2/manifest.json', import.meta.url);
const skyHdrURL = new URL('../../assets/environment/pbr-courtyard-v2/sky_equirect.hdr', import.meta.url);
const operatorGlbURL = new URL('../../assets/characters/tactical-operator-v2/tactical_operator.glb', import.meta.url);
const fpRx24GlbURL = new URL('../../assets/weapons/rx24-aaa-v2/fp_rx24_rig.glb', import.meta.url);
const courtyardArchKitGlbURL = new URL('../../assets/environment/courtyard-kit-v2/courtyard_arch_kit.glb', import.meta.url);

test('Nano Banana PBR manifest obeys a1dbv Wave AAA-1 packed ORM bounds and seam closure', async () => {
  const raw = JSON.parse(await readFile(manifestURL, 'utf8')) as {
    pipeline: string;
    targetLookPhotometricBenchmark: { p5: number; p50: number; p95: number; rms: number };
    materials: Record<string, {
      sourceMaster: string;
      audit: {
        medianSrgbLuminance: number;
        p5SrgbLuminance: number;
        p95SrgbLuminance: number;
        normalMeanZ: number;
        badUnitNormalRatio?: number;
        laplacianSharpnessStd?: number;
        sourceMasterResolution?: [number, number];
        watermarkCornerHealed?: boolean;
        meanAoU8: number;
        meanRoughnessU8: number;
        meanMetallicU8: number;
        rawBoundarySeamRmseU8: number;
        postBoundarySeamRmseU8: number;
        issues: string[];
      };
      files: Record<string, { bytes: number; sha256: string }>;
    }>;
    skyEnvironment: {
      hdr: {
        size: [number, number];
        aspectRatio: number;
        peakLinearRadiance: number;
        zenithUniqueColors: number;
        nadirUniqueColors: number;
        bytes: number;
      };
    };
  };

  assert.equal(raw.pipeline, 'tools/pbr-pipeline/build_pbr_family.py');
  assert.ok(raw.targetLookPhotometricBenchmark.rms >= 46);
  for (const key of ['concrete', 'ground', 'brick', 'metal', 'wood'] as const) {
    const mat = raw.materials[key];
    assert.ok(mat, `missing material ${key}`);
    assert.equal(mat.sourceMaster, `sources/${key}_nb_master.webp`);
    const audit = mat.audit;
    assert.deepEqual(audit.sourceMasterResolution, [2048, 2048], `${key} Nano Banana master must be true native 2048x2048`);
    assert.ok((audit.laplacianSharpnessStd ?? 0) >= 42, `${key} micro-grain Laplacian sharpness must stay >= 42 (got ${audit.laplacianSharpnessStd})`);
    assert.ok(audit.p5SrgbLuminance >= 45 && audit.p95SrgbLuminance <= 215, `${key} delighted albedo must stay out of pure black/white clipping`);
    assert.ok(audit.normalMeanZ >= 240, `${key} OpenGL normal map Z mean must stay > 240 (got ${audit.normalMeanZ})`);
    assert.equal(audit.badUnitNormalRatio, 0, `${key} VP8L lossless normal map must keep badUnitNormalRatio === 0`);
    assert.equal(audit.watermarkCornerHealed, true, `${key} Nano Banana master must self-heal bottom-right corner watermark prior to C1 closure`);
    assert.ok(audit.meanAoU8 >= 150, `${key} packed ORM R=AO mean must stay physically grounded`);
    assert.ok(audit.meanRoughnessU8 >= 45 && audit.meanRoughnessU8 <= 245, `${key} packed ORM G=Roughness must stay non-clipped`);
    if (key === 'metal') {
      assert.ok(audit.meanMetallicU8 >= 180, 'gunmetal packed ORM B=Metallic must reflect true metallic surface');
    } else {
      assert.equal(audit.meanMetallicU8, 0, `${key} dielectric packed ORM B=Metallic must be 0`);
    }
    assert.ok(audit.postBoundarySeamRmseU8 < audit.rawBoundarySeamRmseU8, `${key} toroidal C1 seam closure must reduce boundary RMSE`);
    assert.ok(audit.postBoundarySeamRmseU8 <= 1.0, `${key} boundary seam RMSE must stay <= 1.0 u8 (got ${audit.postBoundarySeamRmseU8})`);
    assert.deepEqual(audit.issues, []);
    for (const ch of ['albedo', 'normal', 'orm']) {
      assert.ok((mat.files[ch]?.bytes ?? 0) > 4000, `${key}.${ch} WebP must exist and be non-trivial`);
    }
  }

  const hdr = raw.skyEnvironment.hdr;
  assert.deepEqual(hdr.size, [2048, 1024]);
  assert.equal(hdr.aspectRatio, 2.0);
  assert.ok(hdr.peakLinearRadiance >= 8.0, 'HDR sky must carry super-white solar linear radiance for PMREM speculars');
  assert.equal(hdr.zenithUniqueColors, 1, 'zenith row must converge to 1 unique color');
  assert.equal(hdr.nadirUniqueColors, 1, 'nadir row must converge to 1 unique color');
  assert.ok(hdr.bytes <= 1.35 * 1024 * 1024, `RLE-optimized 2K sky_equirect.hdr must stay <= 1.35 MiB (got ${hdr.bytes})`);
});

test('Three.js HDRLoader parses generated 2048x1024 Radiance Adaptive RLE sky_equirect.hdr cleanly', async () => {
  const bytes = await readFile(skyHdrURL);
  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const loader = new HDRLoader();
  const parsed = loader.parse(arrayBuffer);
  assert.equal(parsed.width, 2048);
  assert.equal(parsed.height, 1024);
  assert.ok((parsed.data?.length ?? 0) >= 2048 * 1024 * 3, 'parsed HDR buffer must populate full 2048x1024 RGB/RGBA float texels');
});

test('sculpted tactical_operator.glb and fp_rx24_rig.glb satisfy 3A triangle, uv1, and kinematics hierarchy contracts', async () => {
  const readGlbJson = async (url: URL) => {
    const buf = await readFile(url);
    assert.equal(buf.toString('ascii', 0, 4), 'glTF');
    const jsonLen = buf.readUInt32LE(12);
    return {
      byteLength: buf.byteLength,
      gltf: JSON.parse(buf.toString('utf8', 20, 20 + jsonLen)) as {
        extensionsUsed?: string[];
        nodes: Array<{ name?: string; skin?: number; extras?: Record<string, unknown> }>;
        meshes: Array<{ name?: string; primitives: Array<{ attributes: Record<string, number>; indices: number }> }>;
        materials: Array<{ name?: string }>;
        skins?: Array<{ name?: string; joints: number[]; inverseBindMatrices?: number }>;
        animations?: Array<{ name?: string; samplers: unknown[]; channels: unknown[] }>;
        accessors: Array<{ count: number }>;
        asset: { extras?: Record<string, unknown> };
      },
    };
  };

  const { byteLength: opBytes, gltf: opJson } = await readGlbJson(operatorGlbURL);
  assert.ok(opBytes <= 4.5 * 1024 * 1024, `meshopt-packed Blender 4.5 skinned tactical_operator.glb must stay <= 4.5 MiB (got ${opBytes} bytes)`);
  assert.ok(opJson.extensionsUsed?.includes('KHR_mesh_quantization'), 'operator GLB must enable KHR_mesh_quantization');
  assert.ok(opJson.extensionsUsed?.includes('EXT_meshopt_compression'), 'operator GLB must enable EXT_meshopt_compression');
  assert.equal(opJson.skins?.length, 1, 'operator GLB must expose dynamic glTF Mixamo humanoid skin');
  assert.ok((opJson.skins?.[0]?.joints.length ?? 0) >= 15, 'operator skin must bind standard humanoid joints');
  const opAnimNames = new Set((opJson.animations ?? []).map(a => a.name).filter(Boolean));
  for (const reqClip of ['ready_idle', 'walk', 'crouch_idle', 'death']) {
    assert.ok(opAnimNames.has(reqClip), `operator GLB missing skeletal animation clip ${reqClip}`);
  }
  const opNodeNames = new Set(opJson.nodes.map(n => n.name).filter(Boolean));
  assert.ok(opNodeNames.has('OperatorFriendly') && opNodeNames.has('OperatorEnemy'), 'operator GLB must expose Friendly and Enemy skinned roots');
  for (const reqBone of ['mixamorig:Hips', 'mixamorig:Spine', 'mixamorig:Head', 'mixamorig:LeftUpLeg', 'mixamorig:LeftLeg', 'mixamorig:RightUpLeg', 'mixamorig:RightLeg']) {
    assert.ok(opNodeNames.has(reqBone), `operator GLB missing Mixamo core bone ${reqBone}`);
  }
  const opMatNames = new Set(opJson.materials.map(m => m.name).filter(Boolean));
  for (const reqMat of ['OperatorMatteBDU', 'OperatorCarrierAndHelmet', 'OperatorVisorAndWeapon']) {
    assert.ok(opMatNames.has(reqMat), `operator GLB missing calibrated material ${reqMat}`);
  }
  for (const m of opJson.meshes) {
    for (const pr of m.primitives) {
      assert.ok('TEXCOORD_0' in pr.attributes && 'TEXCOORD_1' in pr.attributes, 'operator GLB primitives must bind TEXCOORD_0 and uv1 (TEXCOORD_1)');
      assert.ok('JOINTS_0' in pr.attributes && 'WEIGHTS_0' in pr.attributes, 'operator GLB primitives must bind JOINTS_0 and WEIGHTS_0');
    }
  }
  const opTris = Number(opJson.asset.extras?.trianglesPerOperator ?? 0);
  assert.ok(opTris >= 15000, `expected >= 15,000 sculpted triangles per operator, got ${opTris}`);

  const { byteLength: fpBytes, gltf: fpJson } = await readGlbJson(fpRx24GlbURL);
  assert.ok(fpBytes <= 6.0 * 1024 * 1024, `meshopt-packed Blender 4.5 fp_rx24_rig.glb must stay <= 6.0 MiB (got ${fpBytes} bytes)`);
  assert.ok(fpJson.extensionsUsed?.includes('KHR_mesh_quantization'), '1P rig GLB must enable KHR_mesh_quantization');
  assert.ok(fpJson.extensionsUsed?.includes('EXT_meshopt_compression'), '1P rig GLB must enable EXT_meshopt_compression');
  assert.equal(fpJson.skins?.length, 1, 'Blender 4.5 1P RX-24 + Forearm/Glove GLB must expose real FP_Armature skin');
  const fpAnimNames = new Set((fpJson.animations ?? []).map(a => a.name).filter(Boolean));
  for (const reqClip of ['idle', 'fire', 'reload']) {
    assert.ok(fpAnimNames.has(reqClip), `Blender 4.5 1P rig GLB missing skeletal animation clip ${reqClip}`);
  }
  const fpNodeNames = new Set(fpJson.nodes.map(n => n.name).filter(Boolean));
  for (const reqNode of [
    'FP_Armature', 'Weapon_Root', 'Magazine_Bone', 'Bolt_Bone', 'L_Forearm', 'L_Hand', 'R_Forearm', 'R_Hand',
    'rx24-static', 'rx24-magazine', 'rx24-bolt', 'rx24-trigger-arm', 'rx24-support-arm', 'rx24-holo-aperture', 'rx24-muzzle',
    'Muzzle_Socket', 'Sight_Aim_Socket', 'Grip_R_Socket', 'Mag_Grab_Socket',
    'p9-aaa-root', 'p9-slide', 'p9-magazine', 'relay-beacon-root',
  ]) {
    assert.ok(fpNodeNames.has(reqNode), `1P RX-24/P9/Beacon GLB missing required node ${reqNode}`);
  }
  const fpTris = Number(fpJson.asset.extras?.totalTriangles ?? 0);
  assert.ok(fpTris >= 25000, `expected >= 25,000 beveled/subdivided Blender 4.5 1P carbine + forearm/glove triangles, got ${fpTris}`);

  const { byteLength: archBytes, gltf: archJson } = await readGlbJson(courtyardArchKitGlbURL);
  assert.ok(archBytes > 20000 && archBytes <= 1.5 * 1024 * 1024, `meshopt-packed Blender 4.5 courtyard_arch_kit.glb size out of range (${archBytes})`);
  assert.ok(archJson.extensionsUsed?.includes('KHR_mesh_quantization') && archJson.extensionsUsed?.includes('EXT_meshopt_compression'));
  const archNodeNames = new Set(archJson.nodes.map(n => n.name).filter(Boolean));
  for (const reqMod of [
    'Arch_CornerPilaster', 'Arch_HvacCondenser', 'Arch_FlangedPipeRun',
    'Arch_PortalSpan8m', 'Arch_PortalSpan7m', 'Arch_BlastDoorAlcove',
    'Arch_TacticalCoverUpgrade', 'Arch_LowJerseyBarrier',
  ]) {
    assert.ok(archNodeNames.has(reqMod), `courtyard_arch_kit.glb missing Blender modular prefab ${reqMod}`);
  }
  const skirt = buildCourtyardContactShadowSkirt(MAP.walls);
  assert.ok(skirt.geometry.getAttribute('position').count >= 80, 'contact shadow skirt must ground courtyard wall perimeters');
  skirt.geometry.dispose();
  skirt.material.dispose();
  const archKit = new CourtyardArchKit();
  assert.equal(archKit.info.state, 'idle');
  archKit.dispose();
  assert.equal(archKit.info.state, 'disposed');

  const holoLens = createHoloSightReticleMesh();
  assert.equal(holoLens.material.toneMapped, false);
  holoLens.geometry.dispose();
  holoLens.material.dispose();
  void GLTFLoader;
});

test('courtyard wall shader replaces 124x124 stretched stickers with world-metre concrete bands & packed ORM', () => {
  const wall = makeKitWall(MAP.walls[0]!);
  const plasterTex = new THREE.DataTexture(new Uint8Array([160, 158, 152, 255]), 1, 1);
  const normTex = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  const ormTex = new THREE.DataTexture(new Uint8Array([240, 195, 0, 255]), 1, 1);
  const binding = bindSurface(wall.mesh, plasterTex, 'atlas');
  try {
    attachPbrWallDetail(wall.material, { normalMap: normTex, ormMap: ormTex, normalScale: 0.96 });
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: 'void main() {\n#include <uv_vertex>\n}',
      fragmentShader: [
        'void main() {',
        '#include <map_fragment>',
        '#include <roughnessmap_fragment>',
        '#include <normal_fragment_maps>',
        '#include <aomap_fragment>',
        '}',
      ].join('\n'),
    };
    wall.material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
    assert.equal(shader.uniforms.aiPlasterOrm?.value, ormTex);
    assert.equal(shader.uniforms.aiPbrScale?.value, 0.96);
    assert.match(shader.fragmentShader, /worldX = vAiSurfaceUv\.x \* 4\.0/);
    assert.match(shader.fragmentShader, /texture2D\(aiPlasterOrm, vAiActivePbrUv\)\.g/);
    assert.match(shader.fragmentShader, /texture2D\(aiPlasterOrm, vAiActivePbrUv\)\.r/);
  } finally {
    binding.restore();
    wall.geometry.dispose();
    wall.material.dispose();
    wall.texture.dispose();
    plasterTex.dispose();
    normTex.dispose();
    ormTex.dispose();
  }
});

test('courtyard dressing purges primitive IcosahedronGeometry foliage and tags architectural pbrRoles', () => {
  const scene = new THREE.Scene();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const root = buildCourtyardDressing(scene, {
    geometry: g => geometries.push(g),
    material: m => materials.push(m),
    texture: t => textures.push(t),
  });
  try {
    const roles = new Set<string>();
    root.traverse(obj => {
      if (!(obj instanceof THREE.Mesh)) return;
      assert.notEqual(obj.geometry.type, 'IcosahedronGeometry', 'primitive icosahedron bush lumps are forbidden');
      const mat = obj.material;
      if (mat instanceof THREE.MeshStandardMaterial && typeof mat.userData.pbrRole === 'string') {
        roles.add(mat.userData.pbrRole);
      }
    });
    for (const expected of ['brick', 'concrete', 'cover-concrete', 'metal', 'trim', 'shutter', 'wood', 'hazard']) {
      assert.ok(roles.has(expected), `expected architectural pbrRole '${expected}' in courtyard dressing`);
    }
  } finally {
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
  }
});

test('first-person RX-24 rifle and BallisticVfx expose holographic sight, tactical gloves, and pooled brass shells', () => {
  const rifle = weaponParts('rifle');
  const ids = new Set(rifle.map(p => p.id).filter(Boolean));
  assert.ok(ids.has('rx24-holo-hood-top'), 'RX-24 must include holographic sight hood');
  assert.ok(ids.has('rx24-holo-pillar-l') && ids.has('rx24-holo-pillar-r'), 'RX-24 must include holographic sight pillars');
  assert.ok(ids.has('rx24-holo-reticle-dot'), 'RX-24 must include emissive holographic reticle dot');
  assert.ok(ids.has('rx24-peq-body'), 'RX-24 must include rail laser module');
  assert.ok(ids.has('rx24-bolt-carrier'), 'RX-24 must include reciprocating bolt carrier');
  assert.ok(ids.has('trigger-knuckle-armor') && ids.has('support-knuckle-armor'), '1P hands must include armored tactical knuckle guards');

  const scene = new THREE.Scene();
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const vfx = new BallisticVfx(scene, g => geos.push(g), m => mats.push(m));
  try {
    assert.equal(vfx.shells.instanceMatrix.count, MAX_SHELLS);
    assert.equal(vfx.shells.visible, false);
    assert.equal(vfx.shells.userData.lightingCue, true);
    assert.equal(vfx.shells.userData.noShadow, true);
  } finally {
    for (const g of geos) g.dispose();
    for (const m of mats) m.dispose();
  }

  const pack = new CourtyardPbrPack();
  assert.equal(pack.info.state, 'idle');
  pack.dispose();
  assert.equal(pack.info.state, 'disposed');
});

test('3A tactical operator geometry replaces 120-tri voxel box with >2000-tri smooth anatomical PBR rig', () => {
  const friendly = buildTacticalOperatorGeometry(true);
  const enemy = buildTacticalOperatorGeometry(false);
  try {
    const pos = friendly.getAttribute('position');
    const pbr = friendly.getAttribute('aOperatorPbr');
    assert.ok(pos.count >= 6000, `expected >= 2000 triangles (6000 verts), got ${pos.count / 3} triangles`);
    friendly.computeBoundingBox();
    const bb = friendly.boundingBox!;
    assert.ok(bb.min.y >= -0.02 && bb.min.y <= 0.05, 'operator boots must plant cleanly on floor y=0');
    assert.ok(bb.max.y >= 1.68 && bb.max.y <= 1.80, 'operator helmet crown must match 1.74m human tactical scale');

    let hasGlossyVisor = false;
    let hasMetallicCarbine = false;
    let hasMatteBdu = false;
    for (let i = 0; i < pbr.count; i++) {
      const rough = pbr.getX(i), metal = pbr.getY(i);
      if (rough <= 0.12 && metal >= 0.65) hasGlossyVisor = true;
      if (rough <= 0.30 && metal >= 0.80) hasMetallicCarbine = true;
      if (rough >= 0.84 && metal <= 0.05) hasMatteBdu = true;
    }
    assert.ok(hasGlossyVisor, 'operator must include glossy polycarbonate ballistic visor');
    assert.ok(hasMetallicCarbine, 'operator must include metallic carbine');
    assert.ok(hasMatteBdu, 'operator must include matte ripstop BDU fabric');
    assert.equal(enemy.getAttribute('position').count, pos.count);
  } finally {
    friendly.dispose();
    enemy.dispose();
  }
});

test('Soundscape activates true 3D Web Audio HRTF PannerNode and syncs AudioListener orientation when supported', async () => {
  const createdPanners: Array<{ panningModel: string; x: number; y: number; z: number }> = [];
  const listenerState = {
    positionX: { value: 0 }, positionY: { value: 0 }, positionZ: { value: 0 },
    forwardX: { value: 0 }, forwardY: { value: 0 }, forwardZ: { value: -1 },
    upX: { value: 0 }, upY: { value: 1 }, upZ: { value: 0 },
  };
  class HrtfMockAudioContext {
    state = 'running';
    sampleRate = 48000;
    destination = {};
    listener = listenerState;
    createBuffer(_ch: number, len: number) { return { length: len, copyToChannel() {} }; }
    createGain() { return { gain: { value: 0 }, connect(n: unknown) { return n; }, disconnect() {} }; }
    createStereoPanner() { return { pan: { value: 0 }, connect(n: unknown) { return n; }, disconnect() {} }; }
    createPanner() {
      const rec = { panningModel: 'equalpower', x: 0, y: 0, z: 0 };
      createdPanners.push(rec);
      return {
        get panningModel() { return rec.panningModel; },
        set panningModel(v: string) { rec.panningModel = v; },
        distanceModel: 'inverse',
        refDistance: 1,
        maxDistance: 10000,
        rolloffFactor: 1,
        positionX: { set value(v: number) { rec.x = v; } },
        positionY: { set value(v: number) { rec.y = v; } },
        positionZ: { set value(v: number) { rec.z = v; } },
        connect(n: unknown) { return n; },
        disconnect() {},
      };
    }
    createBiquadFilter() { return { type: 'lowpass', frequency: { value: 20000 }, Q: { value: 1 }, connect(n: unknown) { return n; }, disconnect() {} }; }
    createBufferSource() { return { buffer: null, playbackRate: { value: 1 }, onended: null, connect(n: unknown) { return n; }, disconnect() {}, start() {}, stop() {} }; }
    close() { return Promise.resolve(); }
  }

  const origAudio = globalThis.AudioContext;
  globalThis.AudioContext = HrtfMockAudioContext as unknown as typeof AudioContext;
  const game = await Game.create(1, squadSpecs('normal'), {}, { formation: 'squads-v1' });
  const sound = new Soundscape();
  try {
    await sound.unlock();
    const player = game.state.actors.find(a => a.id === 'player')!;
    player.position = { x: 2.0, y: 0.0, z: -6.0 };
    sound.mixBatch([{ cue: 'shot', position: { x: 6.5, y: 0.0, z: -2.0 }, radius: 40, enemy: true }], player, Math.PI * 0.25, MAP.walls);
    assert.equal(createdPanners.length, 1);
    assert.equal(createdPanners[0]!.panningModel, 'HRTF');
    assert.equal(createdPanners[0]!.x, 6.5);
    assert.equal(createdPanners[0]!.z, 2.0);
    assert.equal(listenerState.positionX.value, 2.0);
    assert.equal(listenerState.positionZ.value, 6.0);
    assert.ok(Math.abs(listenerState.forwardX.value - Math.SQRT1_2) < 1e-5);
  } finally {
    sound.dispose();
    game.dispose();
    globalThis.AudioContext = origAudio;
  }

  // Verify layered physical foley cues carry crisp high-frequency transient energy (not flat pure-sine beeps)
  for (const cue of ['shot', 'step', 'plant', 'reload-out', 'reload-bolt'] as const) {
    const wave = synthesize(cue, 'rifle', 48000);
    let diffEnergy = 0;
    const earlySamples = Math.min(wave.length - 1, Math.floor(48000 * 0.015));
    for (let i = 1; i <= earlySamples; i++) {
      const d = wave[i]! - wave[i - 1]!;
      diffEnergy += d * d;
    }
    assert.ok(diffEnergy > 0.25, `${cue} early transient must carry real broadband mechanical/grit energy (got ${diffEnergy})`);
  }

  // Verify surface-differentiated footstep classification and distinct material waveforms
  assert.equal(classifyFootstepSurface({ x: MAP.site.x, y: 0, z: MAP.site.z }), 'metal-plinth');
  assert.equal(classifyFootstepSurface({ x: -11.4, y: 0, z: 0 }), 'iron-grate');
  assert.equal(classifyFootstepSurface({ x: 0, y: 0, z: -4 }), 'stone-paver');
  const stoneWave = synthesize('step', 'rifle', 48000, 'stone-paver');
  const grateWave = synthesize('step', 'rifle', 48000, 'iron-grate');
  const plinthWave = synthesize('step', 'rifle', 48000, 'metal-plinth');
  let diffStoneGrate = 0;
  let diffStonePlinth = 0;
  for (let i = 0; i < stoneWave.length; i++) {
    diffStoneGrate += Math.abs(stoneWave[i]! - grateWave[i]!);
    diffStonePlinth += Math.abs(stoneWave[i]! - plinthWave[i]!);
  }
  assert.ok(diffStoneGrate / stoneWave.length > 0.04, 'iron-grate footstep must synthesize distinct metallic clatter vs stone-paver');
  assert.ok(diffStonePlinth / stoneWave.length > 0.04, 'metal-plinth footstep must synthesize distinct armored plate resonance vs stone-paver');
});

test('Leapfrog 4-6: sculpted courtyard fixtures purge AT-01 primitives, 20-joint 3P combat kinematics replace ankle-hinged fall, and active HUD purges native <progress>', async () => {
  const sceneSrc = await readFile(new URL('../../src/candidates/offline-training-v1/render/scene.ts', import.meta.url), 'utf8');
  const ballisticsSrc = await readFile(new URL('../../src/candidates/offline-training-v1/render/ballistics.ts', import.meta.url), 'utf8');
  const hudSrc = await readFile(new URL('../../src/candidates/offline-training-v1/ui/hud.ts', import.meta.url), 'utf8');

  assert.ok(!sceneSrc.includes('OctahedronGeometry'), 'scene.ts must purge all primitive OctahedronGeometry markers');
  assert.ok(!ballisticsSrc.includes('OctahedronGeometry'), 'ballistics.ts must purge primitive OctahedronGeometry beaconCore');
  assert.ok(!sceneSrc.includes('SphereGeometry(.032'), 'scene.ts must replace primitive SphereGeometry(.032) impacts with sculpted spall clusters');
  assert.ok(!hudSrc.includes('<progress'), 'hud.ts must purge native <progress> widgets in favor of custom .tac-progress bars (AT-05)');

  const lum = buildSculptedCourtyardLuminaires([[-11.5, 0, 13], [11.5, 0, -6]]);
  const puck = createSculptedReconPuckGeometry();
  const bracket = createSculptedRevealBracketGeometry();
  const spall = createSculptedImpactSpallGeometry();
  try {
    assert.ok(lum.housingGeometry.getAttribute('position').count > 300, 'sculpted luminaire housing must carry bevelled octagonal/gooseneck geometry');
    assert.ok(lum.housingGeometry.getAttribute('uv1'), 'sculpted luminaire housing must expose uv1 for ORM');
    assert.ok(puck.getAttribute('position').count > 120, 'sculpted recon puck must carry multi-part transponder geometry');
    assert.ok(bracket.getAttribute('position').count > 48, 'sculpted reveal reticle must replace 8-face octahedron');
    assert.ok(spall.getAttribute('position').count > 36, 'sculpted impact spall must replace 5x3 UV sphere');
  } finally {
    lum.housingGeometry.dispose();
    lum.lensGeometry.dispose();
    puck.dispose();
    bracket.dispose();
    spall.dispose();
  }

  // Verify 3P world-space muzzle flash InstancedMesh emits crossed starbursts for remote operator fire
  const vfxScene = new THREE.Scene();
  const vfxGeos: THREE.BufferGeometry[] = [];
  const vfxMats: THREE.Material[] = [];
  const vfx = new BallisticVfx(vfxScene, g => vfxGeos.push(g), m => vfxMats.push(m));
  const game = await Game.create(1, squadSpecs('normal'), {}, { formation: 'squads-v1' });
  try {
    const player = game.state.actors.find(a => a.id === 'player')!;
    const enemy = game.state.actors.find(a => a.team !== player.team)!;
    vfx.update(game.state, player, 0, 0, [{
      born: 0,
      age: 18,
      shot: {
        actorId: enemy.id,
        weapon: 'rifle',
        time: game.state.time,
        yaw: 0,
        pitch: 0,
        hit: null,
        part: 'body',
        damage: 0,
        visible: true,
        targetId: null,
        targetVisible: false,
        impact: {
          kind: 'world',
          killed: false,
          origin: { x: enemy.position.x, y: 1.45, z: enemy.position.z },
          end: { x: player.position.x, y: 1.35, z: player.position.z },
        },
      },
    }], false);
    assert.equal(vfx.worldFlashes.visible, true);
    assert.equal(vfx.worldFlashes.count, 2);
    assert.ok(MAX_WORLD_FLASHES >= 8 && MAX_SHELLS >= 24);
  } finally {
    vfx.reset();
    for (const g of vfxGeos) g.dispose();
    for (const m of vfxMats) m.dispose();
    game.dispose();
  }

  // Verify 20-joint Mixamo skeletal kinematics on a live synthetic 20-bone hierarchy:
  // upper-body pitch aiming, skeletal hit-flinch, and grounded knee-buckle death (root rotation.x stays 0, hips y >= 0.14m)
  const assets = new TacticalGlbAssets();
  const root = new THREE.Group();
  const hips = new THREE.Bone(); hips.name = 'mixamorig:Hips'; hips.position.set(0, 0.96, 0);
  const spine = new THREE.Bone(); spine.name = 'mixamorig:Spine'; spine.position.set(0, 0.12, 0);
  const spine1 = new THREE.Bone(); spine1.name = 'mixamorig:Spine1'; spine1.position.set(0, 0.14, 0);
  const spine2 = new THREE.Bone(); spine2.name = 'mixamorig:Spine2'; spine2.position.set(0, 0.14, 0);
  const neck = new THREE.Bone(); neck.name = 'mixamorig:Neck'; neck.position.set(0, 0.14, 0);
  const head = new THREE.Bone(); head.name = 'mixamorig:Head'; head.position.set(0, 0.10, 0);
  const lShoulder = new THREE.Bone(); lShoulder.name = 'mixamorig:LeftShoulder';
  const lArm = new THREE.Bone(); lArm.name = 'mixamorig:LeftArm';
  const lForeArm = new THREE.Bone(); lForeArm.name = 'mixamorig:LeftForeArm';
  const lHand = new THREE.Bone(); lHand.name = 'mixamorig:LeftHand';
  const rShoulder = new THREE.Bone(); rShoulder.name = 'mixamorig:RightShoulder';
  const rArm = new THREE.Bone(); rArm.name = 'mixamorig:RightArm';
  const rForeArm = new THREE.Bone(); rForeArm.name = 'mixamorig:RightForeArm';
  const rHand = new THREE.Bone(); rHand.name = 'mixamorig:RightHand';
  const lUpLeg = new THREE.Bone(); lUpLeg.name = 'mixamorig:LeftUpLeg';
  const lLeg = new THREE.Bone(); lLeg.name = 'mixamorig:LeftLeg';
  const lFoot = new THREE.Bone(); lFoot.name = 'mixamorig:LeftFoot';
  const rUpLeg = new THREE.Bone(); rUpLeg.name = 'mixamorig:RightUpLeg';
  const rLeg = new THREE.Bone(); rLeg.name = 'mixamorig:RightLeg';
  const rFoot = new THREE.Bone(); rFoot.name = 'mixamorig:RightFoot';
  root.add(hips);
  hips.add(spine, lUpLeg, rUpLeg);
  spine.add(spine1); spine1.add(spine2); spine2.add(neck, lShoulder, rShoulder);
  neck.add(head);
  lShoulder.add(lArm); lArm.add(lForeArm); lForeArm.add(lHand);
  rShoulder.add(rArm); rArm.add(rForeArm); rForeArm.add(rHand);
  lUpLeg.add(lLeg); lLeg.add(lFoot);
  rUpLeg.add(rLeg); rLeg.add(rFoot);

  assets.updateOperatorPose(root, false, false, 0, 0.35, 0, 0, 0.8);
  assert.notEqual(spine1.quaternion.x, 0, '3P aimPitch + fireKick must pitch upper spine joints directly');
  assert.equal(root.rotation.x, 0, '3P operator root must never tilt rigidly around ankles');

  assets.updateOperatorPose(root, false, false, 0, 0, 0.22, 0, 0);
  const flinchChestQ = spine2.quaternion.clone();
  assert.ok(Math.abs(flinchChestQ.x) > 0.01 || Math.abs(flinchChestQ.z) > 0.01, 'hit flinch must drive skeletal upper-chest snap');

  assets.updateOperatorPose(root, false, false, 0, 0, 0, 1.0, 0);
  assert.ok(hips.position.y >= 0.14 && hips.position.y < 0.45, `knee-buckle death collapse must drop pelvis cleanly above ground floor (got ${hips.position.y})`);
  assert.ok(Math.abs(lLeg.quaternion.x) > 0.3, 'knee-buckle death collapse must flex knee joints rather than rigid ankle rotation');
  assets.dispose();
});


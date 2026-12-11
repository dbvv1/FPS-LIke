import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import type { WeaponPoseState } from './weapon.js';

const operatorGlbURL = new URL(
  '../../../../assets/characters/tactical-operator-v2/tactical_operator.glb',
  import.meta.url,
).href;
const fpRx24GlbURL = new URL(
  '../../../../assets/weapons/rx24-aaa-v2/fp_rx24_rig.glb',
  import.meta.url,
).href;

function operatorEnvIntensity(m: THREE.MeshStandardMaterial): number {
  switch (m.name) {
    case 'OperatorMatteBDU':
      return 0.62;
    case 'OperatorCarrierAndHelmet':
      return 0.82;
    case 'OperatorVisorAndWeapon':
      return 2.65;
    default:
      return m.metalness > 0.5 ? 2.15 : 0.62;
  }
}
/**
 * Coated cyan anti-reflective optical glass + crisp glowing SDF crimson 68-MOA EOTech EXPS3
 * ring-and-dot holographic reticle mounted inside the open HoloOptic sight window.
 */
export function createHoloSightReticleMesh(
  width = 0.048,
  height = 0.038,
): THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> {
  const geometry = new THREE.PlaneGeometry(width, height);
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      uAspect: { value: width / Math.max(1e-4, height) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uAspect;
      varying vec2 vUv;

      float sdBox(vec2 q, vec2 b) {
        vec2 d = abs(q) - b;
        return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
      }

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        vec2 pa = vec2(p.x * uAspect, p.y);
        float r = length(pa);
        // Screen-space size of one pixel in reticle units (razor-sharp analytic anti-aliasing)
        float px = max(max(fwidth(pa.x), fwidth(pa.y)), 1e-4);

        // Subtle dark anti-reflective optical glass coating inset strictly within the EXPS3 hood (zero cyan bleed)
        float edge = max(abs(p.x), abs(p.y));
        float frameMask = 1.0 - smoothstep(0.92, 1.0, edge);
        float rimCoat = smoothstep(0.62, 0.96, edge);
        vec3 glassCol = mix(vec3(0.04, 0.12, 0.14), vec3(0.08, 0.24, 0.26), rimCoat);
        float glassAlpha = mix(0.015, 0.11, rimCoat * rimCoat) * frameMask;

        // 68-MOA ring (r = 0.58), 4 cardinal stadia ticks, and bold 1-MOA center aiming dot with wide clear gap
        float wRing = max(0.042, px * 1.10);
        float wTick = max(0.035, px * 1.00);
        float wDot = max(0.118, px * 1.95);
        float sdRing = abs(r - 0.58) - wRing;
        float sdDot = r - wDot;
        float sdTickH = sdBox(vec2(abs(pa.x) - 0.65, pa.y), vec2(0.16, wTick));
        float sdTickV = sdBox(vec2(pa.x, abs(pa.y) - 0.65), vec2(wTick, 0.16));
        float sd = min(min(sdRing, sdDot), min(sdTickH, sdTickV));

        float stroke = (1.0 - smoothstep(-px, px, sd)) * frameMask;
        // Dark optical contrast halo within 2.8px of the strokes keeps the HDR crimson vivid over sunlit walls & smoke
        float halo = (1.0 - smoothstep(px, 2.8 * px, sd)) * frameMask;

        vec3 outCol = glassCol;
        float outAlpha = glassAlpha;
        float haloA = 0.50 * halo;
        float a1 = haloA + outAlpha * (1.0 - haloA);
        outCol = (outCol * outAlpha * (1.0 - haloA) + vec3(6.0, 12.0, 16.0) / 255.0 * haloA) / max(a1, 1e-4);
        outAlpha = a1;
        float strokeA = stroke * 0.998;
        float a2 = strokeA + outAlpha * (1.0 - strokeA);
        vec3 crimson = vec3(12.5, 0.14, 0.18);
        outCol = (outCol * outAlpha * (1.0 - strokeA) + crimson * strokeA) / max(a2, 1e-4);
        gl_FragColor = vec4(outCol, clamp(a2, 0.0, 0.998));
      }
    `,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'rx24-exps3-holo-lens';
  mesh.renderOrder = 8;
  mesh.userData.lightingCue = true;
  mesh.userData.noShadow = true;
  return mesh;
}

export type TacticalGlbInfo = {
  state: 'idle' | 'loading' | 'ready' | 'fallback' | 'disposed';
  operatorLoaded: boolean;
  operatorTriangles: number;
  fpRifleLoaded: boolean;
  fpRifleTriangles: number;
  fpSidearmLoaded: boolean;
  beaconLoaded: boolean;
};

type BoneBindRecord = {
  node: THREE.Object3D;
  bindPos: THREE.Vector3;
  bindQuat: THREE.Quaternion;
  parentModelQuat: THREE.Quaternion;
  invParentModelQuat: THREE.Quaternion;
};

type OperatorRigCache = {
  hips: BoneBindRecord;
  spine: BoneBindRecord;
  spine1: BoneBindRecord | null;
  spine2: BoneBindRecord | null;
  neck: BoneBindRecord;
  head: BoneBindRecord | null;
  lShoulder: BoneBindRecord | null;
  lArm: BoneBindRecord | null;
  rShoulder: BoneBindRecord | null;
  rArm: BoneBindRecord | null;
  lUpLeg: BoneBindRecord;
  lLeg: BoneBindRecord;
  lFoot: BoneBindRecord;
  rUpLeg: BoneBindRecord;
  rLeg: BoneBindRecord;
  rFoot: BoneBindRecord;
  crouchDropY: number;
  crouchShiftZ: number;
  thThigh: number;
  thShin: number;
  thFoot: number;
};

const scratchRigEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const scratchDeltaQuat = new THREE.Quaternion();
const scratchLocalQuat = new THREE.Quaternion();
const scratchHipsDelta = new THREE.Vector3();

function resetBoneQuat(rec: BoneBindRecord | null): void {
  if (rec) rec.node.quaternion.copy(rec.bindQuat);
}

function setQuatRx(rec: BoneBindRecord | null, angle: number): void {
  if (!rec) return;
  const half = angle * 0.5;
  scratchDeltaQuat.set(Math.sin(half), 0, 0, Math.cos(half));
  scratchLocalQuat.copy(rec.invParentModelQuat).multiply(scratchDeltaQuat).multiply(rec.parentModelQuat);
  rec.node.quaternion.copy(scratchLocalQuat).multiply(rec.bindQuat);
}

function setQuatYxz(rec: BoneBindRecord | null, rx: number, ry: number, rz: number): void {
  if (!rec) return;
  scratchRigEuler.set(rx, ry, rz, 'YXZ');
  scratchDeltaQuat.setFromEuler(scratchRigEuler);
  scratchLocalQuat.copy(rec.invParentModelQuat).multiply(scratchDeltaQuat).multiply(rec.parentModelQuat);
  rec.node.quaternion.copy(scratchLocalQuat).multiply(rec.bindQuat);
}

function setHipsModelOffset(hips: BoneBindRecord, dx: number, dy: number, dz: number): void {
  scratchHipsDelta.set(dx, dy, dz).applyQuaternion(hips.invParentModelQuat);
  hips.node.position.copy(hips.bindPos).add(scratchHipsDelta);
}

export class TacticalGlbAssets {
  private disposed = false;
  private state: TacticalGlbInfo['state'] = 'idle';
  private operatorSceneTemplate: THREE.Group | null = null;
  private friendlyTemplate: THREE.Object3D | null = null;
  private enemyTemplate: THREE.Object3D | null = null;
  private operatorTriangles = 0;

  private fpRigRoot: THREE.Group | null = null;
  private fpMixer: THREE.AnimationMixer | null = null;
  private fpIdleAction: THREE.AnimationAction | null = null;
  private fpFireAction: THREE.AnimationAction | null = null;
  private fpReloadAction: THREE.AnimationAction | null = null;
  private fpFireDuration = 0.3;
  private fpReloadDuration = 2.0;
  private fpMagNode: THREE.Object3D | null = null;
  private fpMagRest = new THREE.Vector3();
  private fpBoltNode: THREE.Object3D | null = null;
  private fpBoltRest = new THREE.Vector3();
  private fpSupportNode: THREE.Object3D | null = null;
  private fpSupportRest = new THREE.Vector3();
  private fpSupportGripOffset: [number, number, number] = [-0.024, -0.114, 0.167];
  private fpMuzzle: [number, number, number] = [-0.0875, 0.0985, -0.9173];
  private fpRifleTriangles = 0;
  private fpFlashMaterials: THREE.MeshStandardMaterial[] = [];

  private fpSidearmRoot: THREE.Group | null = null;
  private fpSidearmSlide: THREE.Object3D | null = null;
  private fpSidearmSlideRest = new THREE.Vector3();
  private fpSidearmMag: THREE.Object3D | null = null;
  private fpSidearmMagRest = new THREE.Vector3();
  private fpSidearmSupport: THREE.Object3D | null = null;
  private fpSidearmSupportRest = new THREE.Vector3();
  private fpSidearmMuzzle: [number, number, number] = [0.0, 0.022, -0.385];
  private beaconTemplate: THREE.Group | null = null;

  private ownedGeometries = new Set<THREE.BufferGeometry>();
  private ownedMaterials = new Set<THREE.Material>();
  private ownedTextures = new Set<THREE.Texture>();

  get operatorReady(): boolean {
    return this.friendlyTemplate !== null && this.enemyTemplate !== null;
  }

  get fpRifleReady(): boolean {
    return this.fpRigRoot !== null;
  }

  get fpSidearmReady(): boolean {
    return this.fpSidearmRoot !== null;
  }

  get beaconReady(): boolean {
    return this.beaconTemplate !== null;
  }

  get muzzle(): readonly [number, number, number] {
    return this.fpMuzzle;
  }

  get sidearmMuzzle(): readonly [number, number, number] {
    return this.fpSidearmMuzzle;
  }

  get flashMaterials(): readonly THREE.MeshStandardMaterial[] {
    return this.fpFlashMaterials;
  }

  get settled(): boolean {
    return this.state === 'ready' || this.state === 'fallback' || this.state === 'disposed';
  }

  get info(): TacticalGlbInfo {
    return {
      state: this.state,
      operatorLoaded: this.operatorReady,
      operatorTriangles: this.operatorTriangles,
      fpRifleLoaded: this.fpRifleReady,
      fpRifleTriangles: this.fpRifleTriangles,
      fpSidearmLoaded: this.fpSidearmReady,
      beaconLoaded: this.beaconReady,
    };
  }

  async start(
    fpParent: THREE.Group,
    maxAnisotropy: number,
    onReady?: () => void,
    fpSidearmParent?: THREE.Group,
  ): Promise<void> {
    if (this.disposed || this.state !== 'idle') return;
    if (typeof window === 'undefined' || typeof fetch !== 'function') {
      this.state = 'fallback';
      return;
    }
    this.state = 'loading';
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const aniso = Math.max(1, Math.min(8, maxAnisotropy || 4));

    try {
      const [opGltf, fpGltf] = await Promise.all([
        loader.loadAsync(operatorGlbURL),
        loader.loadAsync(fpRx24GlbURL),
      ]);
      if (this.disposed) {
        this.disposeSceneResources(opGltf.scene);
        this.disposeSceneResources(fpGltf.scene);
        return;
      }

      this.trackSceneResources(opGltf.scene, aniso, false);
      this.trackSceneResources(fpGltf.scene, aniso, true);

      // 1. Extract dynamic glTF skinned Friendly & Enemy Tactical Operator templates (Mixamo humanoid skeleton)
      const friendlyNode = opGltf.scene.getObjectByName('OperatorFriendly');
      const enemyNode = opGltf.scene.getObjectByName('OperatorEnemy');
      if (friendlyNode && enemyNode) {
        this.operatorSceneTemplate = opGltf.scene;
        this.friendlyTemplate = friendlyNode;
        this.enemyTemplate = enemyNode;
        let tris = 0;
        const prepOpGroup = (grp: THREE.Object3D | null, countTris: boolean) => {
          grp?.traverse(obj => {
            if (obj instanceof THREE.Mesh) {
              const g = obj.geometry;
              if (countTris) {
                tris += g.index ? g.index.count / 3 : (g.getAttribute('position')?.count ?? 0) / 3;
              }
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
              for (const m of mats) {
                if (m instanceof THREE.MeshStandardMaterial) {
                  m.userData.standardDepthSafe = true;
                  m.envMapIntensity = operatorEnvIntensity(m);
                  m.needsUpdate = true;
                }
              }
            }
          });
        };
        prepOpGroup(this.friendlyTemplate, true);
        prepOpGroup(this.enemyTemplate, false);
        this.operatorTriangles = Math.round(tris);
      }

      // 2. Attach sculpted 1P RX-24 Carbine + DJMaesen Tactical Gloved Hands rig
      const rigRoot = (fpGltf.scene.getObjectByName('rx24-aaa-root') ?? fpGltf.scene) as THREE.Group;
      rigRoot.userData.lightingCue = true;
      let fpTris = 0;
      const prepCueMaterials = (rootObj: THREE.Object3D, countTris: boolean) => {
        rootObj.traverse(obj => {
          obj.userData.noShadow = true;
          if (obj instanceof THREE.Mesh) {
            obj.frustumCulled = false;
            const g = obj.geometry;
            if (countTris) {
              fpTris += g.index ? g.index.count / 3 : (g.getAttribute('position')?.count ?? 0) / 3;
            }
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) {
              if (m instanceof THREE.MeshStandardMaterial) {
                const isMetalOrAnodized = m.name.startsWith('RX24_');
                const isGlove = m.name === 'TacticalGlovePBR';
                const isSleeve = m.name === 'CombatSleeveRipstop';
                m.envMapIntensity = isMetalOrAnodized ? 2.65 : isGlove ? 1.30 : isSleeve ? 1.05 : 1.15;
                if (isMetalOrAnodized && !this.fpFlashMaterials.includes(m)) {
                  this.fpFlashMaterials.push(m);
                }
                m.needsUpdate = true;
              }
            }
          }
        });
      };
      prepCueMaterials(rigRoot, true);
      this.fpRifleTriangles = Math.round(fpTris);

      const mag = rigRoot.getObjectByName('rx24-magazine');
      if (mag) {
        this.fpMagNode = mag;
        this.fpMagRest.copy(mag.position);
      }
      const bolt = rigRoot.getObjectByName('rx24-bolt');
      if (bolt) {
        this.fpBoltNode = bolt;
        this.fpBoltRest.copy(bolt.position);
      }
      const supp = rigRoot.getObjectByName('rx24-support-arm');
      if (supp) {
        this.fpSupportNode = supp;
        this.fpSupportRest.copy(supp.position);
        const go = supp.userData?.gripOffset;
        if (Array.isArray(go) && go.length === 3) {
          this.fpSupportGripOffset = [Number(go[0]), Number(go[1]), Number(go[2])];
        }
      }
      const muz = rigRoot.getObjectByName('Muzzle_Socket') ?? rigRoot.getObjectByName('rx24-muzzle');
      if (muz) {
        this.fpMuzzle = [muz.position.x, muz.position.y, muz.position.z];
      }
      const holoAnchor = rigRoot.getObjectByName('rx24-holo-aperture') ?? rigRoot.getObjectByName('Sight_Aim_Socket');
      if (holoAnchor) {
        const ws = holoAnchor.userData?.windowSize;
        const w = Array.isArray(ws) ? Number(ws[0]) : 0.048;
        const h = Array.isArray(ws) ? Number(ws[1]) : 0.038;
        const lens = createHoloSightReticleMesh(w, h);
        this.ownedGeometries.add(lens.geometry);
        this.ownedMaterials.add(lens.material);
        holoAnchor.add(lens);
      }

      fpParent.add(rigRoot);
      this.fpRigRoot = rigRoot;

      if (Array.isArray(fpGltf.animations) && fpGltf.animations.length > 0) {
        const mixer = new THREE.AnimationMixer(rigRoot);
        this.fpMixer = mixer;
        const idleClip = THREE.AnimationClip.findByName(fpGltf.animations, 'idle');
        const fireClip = THREE.AnimationClip.findByName(fpGltf.animations, 'fire');
        const reloadClip = THREE.AnimationClip.findByName(fpGltf.animations, 'reload');
        if (idleClip) {
          this.fpIdleAction = mixer.clipAction(idleClip);
          this.fpIdleAction.play();
        }
        if (fireClip) {
          this.fpFireDuration = Math.max(0.05, fireClip.duration);
          this.fpFireAction = mixer.clipAction(fireClip);
          this.fpFireAction.setLoop(THREE.LoopOnce, 1);
          this.fpFireAction.clampWhenFinished = true;
          this.fpFireAction.play();
          this.fpFireAction.weight = 0;
        }
        if (reloadClip) {
          this.fpReloadDuration = Math.max(0.1, reloadClip.duration);
          this.fpReloadAction = mixer.clipAction(reloadClip);
          this.fpReloadAction.setLoop(THREE.LoopOnce, 1);
          this.fpReloadAction.clampWhenFinished = true;
          this.fpReloadAction.play();
          this.fpReloadAction.weight = 0;
        }
        mixer.update(0);
      }

      // 3. Optional sculpted 1P P9 Tactical Sidearm & Armored Relay Beacon (eliminating AT-01/AT-02 boxes)
      const p9Node = fpGltf.scene.getObjectByName('p9-aaa-root') as THREE.Group | undefined;
      if (p9Node && fpSidearmParent) {
        p9Node.userData.lightingCue = true;
        prepCueMaterials(p9Node, false);
        this.fpSidearmSlide = p9Node.getObjectByName('p9-slide') ?? null;
        if (this.fpSidearmSlide) this.fpSidearmSlideRest.copy(this.fpSidearmSlide.position);
        this.fpSidearmMag = p9Node.getObjectByName('p9-magazine') ?? null;
        if (this.fpSidearmMag) this.fpSidearmMagRest.copy(this.fpSidearmMag.position);
        this.fpSidearmSupport = p9Node.getObjectByName('p9-support-arm') ?? null;
        if (this.fpSidearmSupport) this.fpSidearmSupportRest.copy(this.fpSidearmSupport.position);
        const p9Muz = p9Node.getObjectByName('p9-muzzle');
        if (p9Muz) this.fpSidearmMuzzle = [p9Muz.position.x, p9Muz.position.y, p9Muz.position.z];
        fpSidearmParent.add(p9Node);
        this.fpSidearmRoot = p9Node;
      }

      const beaconNode = fpGltf.scene.getObjectByName('relay-beacon-root') as THREE.Group | undefined;
      if (beaconNode) {
        beaconNode.traverse(obj => {
          if (obj instanceof THREE.Mesh) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) {
              if (m instanceof THREE.MeshStandardMaterial) {
                m.userData.standardDepthSafe = true;
                m.envMapIntensity = 1.4;
              }
            }
          }
        });
        this.beaconTemplate = beaconNode;
      }

      this.state = 'ready';
      onReady?.();
    } catch {
      if (!this.disposed) this.state = 'fallback';
    }
  }

  /** Instantiates a GPU-skinned shared-geometry Tactical Operator via SkeletonUtils.clone(). */
  createOperatorInstance(friendly: boolean): THREE.Group | null {
    if (!this.operatorSceneTemplate) return null;
    const group = SkeletonUtils.clone(this.operatorSceneTemplate) as THREE.Group;
    group.rotation.order = 'YXZ';

    const dropNode = group.getObjectByName(friendly ? 'OperatorEnemy' : 'OperatorFriendly');
    dropNode?.parent?.remove(dropNode);

    group.traverse(node => {
      if (node instanceof THREE.Mesh) {
        node.castShadow = true;
        node.receiveShadow = true;
        if ((node as THREE.SkinnedMesh).isSkinnedMesh) {
          const sm = node as THREE.SkinnedMesh;
          sm.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.95, 0), 2.35);
          sm.frustumCulled = true;
        } else {
          node.frustumCulled = false;
        }
      }
    });

    const rig = this.extractOperatorRigCache(group);
    if (rig) {
      group.userData.rig = rig;
    }

    group.userData.friendly = friendly;
    group.userData.isSculptedGlb = true;
    return group;
  }

  private extractOperatorRigCache(group: THREE.Object3D): OperatorRigCache | undefined {
    group.updateMatrixWorld(true);
    const invGroupWorldQ = group.getWorldQuaternion(new THREE.Quaternion()).invert();
    const arm = group.getObjectByName('OperatorArmature');
    const getBone = (short: string): BoneBindRecord | null => {
      const node = group.getObjectByName(`mixamorig${short}`) ?? group.getObjectByName(`mixamorig:${short}`) ?? null;
      if (!node) return null;
      const parentWorldQ = node.parent ? node.parent.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion();
      const parentModelQuat = invGroupWorldQ.clone().multiply(parentWorldQ);
      return {
        node,
        bindPos: node.position.clone(),
        bindQuat: node.quaternion.clone(),
        parentModelQuat,
        invParentModelQuat: parentModelQuat.clone().invert(),
      };
    };
    const hips = getBone('Hips');
    const spine = getBone('Spine');
    const spine1 = getBone('Spine1');
    const spine2 = getBone('Spine2');
    const neck = getBone('Neck');
    const head = getBone('Head');
    const lShoulder = getBone('LeftShoulder');
    const lArm = getBone('LeftArm');
    const rShoulder = getBone('RightShoulder');
    const rArm = getBone('RightArm');
    const lUpLeg = getBone('LeftUpLeg');
    const lLeg = getBone('LeftLeg');
    const lFoot = getBone('LeftFoot');
    const rUpLeg = getBone('RightUpLeg');
    const rLeg = getBone('RightLeg');
    const rFoot = getBone('RightFoot');
    if (!(hips && spine && neck && lUpLeg && lLeg && lFoot && rUpLeg && rLeg && rFoot)) {
      return undefined;
    }
    const ud = arm?.userData ?? {};
    const angles = Array.isArray(ud.crouchAngles) ? ud.crouchAngles : [0.82, -1.42, 0.60];
    return {
      hips,
      spine,
      spine1,
      spine2,
      neck,
      head,
      lShoulder,
      lArm,
      rShoulder,
      rArm,
      lUpLeg,
      lLeg,
      lFoot,
      rUpLeg,
      rLeg,
      rFoot,
      crouchDropY: -0.26,
      crouchShiftZ: 0.04,
      thThigh: Number(angles[0] ?? 0.82),
      thShin: Number(angles[1] ?? -1.42),
      thFoot: Number(angles[2] ?? 0.60),
    };
  }

  /**
   * Zero-allocation 20-joint GPU-skinned Mixamo combat kinematics:
   * - Authoritative upper-body pitch aiming (Spine/Spine1/Spine2/Neck/Head) keeping both hands locked to held carbine
   * - Live-fire 3P upper-torso recoil impulse
   * - Directional skeletal hit-flinch (zero rigid ankle-hinged bowling-pin tilt)
   * - Anatomical knee-buckle & torso-collapse grounded death (y >= 0.0m, zero floor clipping)
   */
  updateOperatorPose(
    model: THREE.Object3D,
    crouch: boolean,
    moving: boolean,
    stridePhase: number,
    aimPitch = 0,
    flinch = 0,
    deathProgress = 0,
    fireKick = 0,
  ): void {
    let rig = model.userData.rig as OperatorRigCache | undefined;
    if (!rig && model.userData.rigChecked !== true) {
      rig = this.extractOperatorRigCache(model);
      model.userData.rig = rig;
      model.userData.rigChecked = true;
    }
    model.scale.set(1, 1, 1);
    if (!rig) return;

    const clampedPitch = Math.max(-0.75, Math.min(0.75, aimPitch));

    // 1. Anatomical 20-joint knee-buckle & grounded torso collapse on elimination (replaces root ankle-hinge rotation)
    if (deathProgress > 0.001) {
      const d = Math.max(0, Math.min(1, deathProgress));
      const k1 = Math.min(1, d / 0.48);
      const e1 = k1 * k1 * (3 - 2 * k1);
      const k2 = Math.max(0, Math.min(1, (d - 0.28) / 0.72));
      const e2 = k2 * k2 * (3 - 2 * k2);

      const baseDrop = crouch ? rig.crouchDropY : 0;
      const dropDy = baseDrop * (1 - e1) - 0.58 * e1 * (1 - e2) - 0.70 * e2;
      const slideDz = -0.08 * e1 + 0.14 * e2;
      setHipsModelOffset(rig.hips, 0.05 * e2, dropDy, slideDz);
      setQuatYxz(rig.hips, -0.78 * e2, 0.22 * e2, 0.34 * e2);

      setQuatYxz(rig.spine, -0.22 * e1 - 0.18 * e2, 0.12 * e1, 0.08 * e2);
      if (rig.spine1) setQuatYxz(rig.spine1, -0.18 * e1 - 0.16 * e2, -0.10 * e2, 0.06 * e2);
      if (rig.spine2) setQuatYxz(rig.spine2, -0.14 * e1 - 0.14 * e2, 0.08 * e1, -0.05 * e2);
      setQuatYxz(rig.neck, 0.24 * e1 - 0.22 * e2, 0.18 * e2, 0.12 * e2);
      if (rig.head) setQuatYxz(rig.head, -0.15 * e2, 0.14 * e2, 0);

      resetBoneQuat(rig.lShoulder);
      resetBoneQuat(rig.rShoulder);
      if (rig.lArm) setQuatYxz(rig.lArm, -0.18 * e2, 0, 0.34 * e2);
      if (rig.rArm) setQuatYxz(rig.rArm, -0.14 * e2, 0, -0.28 * e2);

      const lt = (crouch ? rig.thThigh : 0) * (1 - e1) + 1.16 * e1 - 0.32 * e2;
      const ls = (crouch ? rig.thShin : 0) * (1 - e1) - 1.98 * e1 + 0.34 * e2;
      const rt = (crouch ? rig.thThigh : 0) * (1 - e1) + 0.94 * e1 - 0.22 * e2;
      const rs = (crouch ? rig.thShin : 0) * (1 - e1) - 1.82 * e1 + 0.28 * e2;
      setQuatYxz(rig.lUpLeg, lt, 0, 0.10 * e2);
      setQuatRx(rig.lLeg, ls);
      setQuatRx(rig.lFoot, -0.45 * (lt + ls));
      setQuatYxz(rig.rUpLeg, rt, 0, -0.12 * e2);
      setQuatRx(rig.rLeg, rs);
      setQuatRx(rig.rFoot, -0.45 * (rt + rs));
      return;
    }

    // 2. Live combat upper-body pitch aiming + 3P firing recoil + directional skeletal hit-flinch
    const flinchNorm = Math.max(0, Math.min(1, flinch / 0.075));
    const kickNorm = Math.max(0, Math.min(1, fireKick));
    const torsoRx = clampedPitch + flinchNorm * 0.36 + kickNorm * 0.10;
    const torsoRy = flinchNorm * 0.18 + kickNorm * 0.04;
    const torsoRz = -flinchNorm * 0.11;

    resetBoneQuat(rig.lArm);
    resetBoneQuat(rig.rArm);
    if (rig.lShoulder) setQuatYxz(rig.lShoulder, kickNorm * 0.03, 0, flinchNorm * 0.06);
    if (rig.rShoulder) setQuatYxz(rig.rShoulder, kickNorm * 0.05, 0, -flinchNorm * 0.08);
    resetBoneQuat(rig.hips);

    if (crouch) {
      const sw = moving ? Math.sin(stridePhase) * 0.18 : 0;
      const bob = moving ? Math.abs(Math.sin(stridePhase)) * 0.014 : 0;
      setHipsModelOffset(rig.hips, 0, rig.crouchDropY - bob - flinchNorm * 0.025, rig.crouchShiftZ);
      setQuatYxz(rig.spine, -0.12 + torsoRx * 0.25, torsoRy * 0.35, torsoRz * 0.35);
      if (rig.spine1) setQuatYxz(rig.spine1, torsoRx * 0.35, torsoRy * 0.35, torsoRz * 0.35);
      if (rig.spine2) setQuatYxz(rig.spine2, torsoRx * 0.40, torsoRy * 0.30, torsoRz * 0.30);
      setQuatYxz(rig.neck, 0.12 + clampedPitch * 0.12 + flinchNorm * 0.14, -torsoRy * 0.25, 0);
      if (rig.head) setQuatRx(rig.head, clampedPitch * 0.08);
      const lt = rig.thThigh + sw;
      const ls = rig.thShin - sw * 0.5;
      const rt = rig.thThigh - sw;
      const rs = rig.thShin + sw * 0.5;
      setQuatRx(rig.lUpLeg, lt);
      setQuatRx(rig.lLeg, ls);
      setQuatRx(rig.lFoot, -(lt + ls));
      setQuatRx(rig.rUpLeg, rt);
      setQuatRx(rig.rLeg, rs);
      setQuatRx(rig.rFoot, -(rt + rs));
      return;
    }

    if (moving) {
      const s = Math.sin(stridePhase);
      const c = Math.cos(stridePhase);
      setHipsModelOffset(rig.hips, 0, -Math.abs(s) * 0.024 - flinchNorm * 0.03, 0);
      setQuatYxz(rig.spine, torsoRx * 0.25, -s * 0.055 + torsoRy * 0.35, torsoRz * 0.35);
      if (rig.spine1) setQuatYxz(rig.spine1, torsoRx * 0.35, torsoRy * 0.35, torsoRz * 0.35);
      if (rig.spine2) setQuatYxz(rig.spine2, torsoRx * 0.40, torsoRy * 0.30, torsoRz * 0.30);
      setQuatYxz(rig.neck, clampedPitch * 0.12 + flinchNorm * 0.14, s * 0.055 - torsoRy * 0.25, 0);
      if (rig.head) setQuatRx(rig.head, clampedPitch * 0.08);
      const lt = s * 0.44 + flinchNorm * 0.08;
      const lk = -0.10 - Math.max(0, -c) * 0.36 - flinchNorm * 0.14;
      const rt = -s * 0.44 + flinchNorm * 0.06;
      const rk = -0.10 - Math.max(0, c) * 0.36 - flinchNorm * 0.12;
      setQuatRx(rig.lUpLeg, lt);
      setQuatRx(rig.lLeg, lk);
      setQuatRx(rig.lFoot, -0.35 * (lt + lk));
      setQuatRx(rig.rUpLeg, rt);
      setQuatRx(rig.rLeg, rk);
      setQuatRx(rig.rFoot, -0.35 * (rt + rk));
      return;
    }

    setHipsModelOffset(rig.hips, 0, -flinchNorm * 0.03, 0);
    setQuatYxz(rig.spine, torsoRx * 0.25, torsoRy * 0.35, torsoRz * 0.35);
    if (rig.spine1) setQuatYxz(rig.spine1, torsoRx * 0.35, torsoRy * 0.35, torsoRz * 0.35);
    if (rig.spine2) setQuatYxz(rig.spine2, torsoRx * 0.40, torsoRy * 0.30, torsoRz * 0.30);
    setQuatYxz(rig.neck, clampedPitch * 0.12 + flinchNorm * 0.14, -torsoRy * 0.25, 0);
    if (rig.head) setQuatRx(rig.head, clampedPitch * 0.08);
    setQuatRx(rig.lUpLeg, flinchNorm * 0.09);
    setQuatRx(rig.lLeg, -flinchNorm * 0.16);
    setQuatRx(rig.lFoot, flinchNorm * 0.07);
    setQuatRx(rig.rUpLeg, flinchNorm * 0.07);
    setQuatRx(rig.rLeg, -flinchNorm * 0.14);
    setQuatRx(rig.rFoot, flinchNorm * 0.07);
  }

  /** Instantiates a shared-geometry sculpted Relay Transponder Beacon to replace the 2-box bomb. */
  createBeaconInstance(): THREE.Group | null {
    if (!this.beaconTemplate) return null;
    const group = this.beaconTemplate.clone(true);
    group.traverse(node => {
      if (node instanceof THREE.Mesh) {
        node.castShadow = true;
        node.receiveShadow = true;
      }
    });
    return group;
  }

  /** Zero-allocation Blender 4.5 FP_Armature skeletal reload/fire playback + 4-stage angular tactical cant. */
  updateFpRiflePose(pose: WeaponPoseState, visible: boolean): void {
    if (!this.fpRigRoot) return;
    this.fpRigRoot.visible = visible;
    if (!visible) return;
    // Balanced inspection cant + magazine seat slap + live-fire recoil counter-pitch keeping forearm cuffs anchored off-screen
    // Rest offset (+0.012, +0.032, -0.058) frames BOTH left watch/forearm & right rolled-cuff/forearm clearly in 16:9!
    this.fpRigRoot.position.set(
      0.006 + pose.lower * 0.016 - pose.seatImpulse * 0.005,
      0.018 - pose.lower * 0.018 + pose.seatImpulse * 0.016,
      -0.038 - pose.lower * 0.008,
    );
    this.fpRigRoot.rotation.set(
      pose.lower * 0.05 + pose.seatImpulse * 0.055 - pose.kick * 0.032,
      pose.lower * 0.09,
      pose.lower * 0.15 - pose.seatImpulse * 0.045,
    );

    if (this.fpMixer) {
      if (pose.stage !== null && this.fpReloadAction) {
        if (this.fpIdleAction) this.fpIdleAction.weight = 0;
        if (this.fpFireAction) this.fpFireAction.weight = 0;
        this.fpReloadAction.weight = 1;
        this.fpReloadAction.paused = false;
        this.fpReloadAction.time = Math.max(0, Math.min(0.999, pose.progress)) * this.fpReloadDuration;
      } else if (pose.kick > 0.01 && this.fpFireAction) {
        const w = Math.min(1, pose.kick * 1.35);
        if (this.fpReloadAction) this.fpReloadAction.weight = 0;
        if (this.fpIdleAction) this.fpIdleAction.weight = 1 - w;
        this.fpFireAction.weight = w;
        this.fpFireAction.paused = false;
        this.fpFireAction.time = Math.min(this.fpFireDuration * 0.55, (1 - Math.min(1, pose.kick)) * this.fpFireDuration * 0.65 + 0.03);
      } else {
        if (this.fpReloadAction) this.fpReloadAction.weight = 0;
        if (this.fpFireAction) this.fpFireAction.weight = 0;
        if (this.fpIdleAction) {
          this.fpIdleAction.weight = 1;
          this.fpIdleAction.time = 0;
        }
      }
      this.fpMixer.update(0);
    }
    if (this.fpMagNode) {
      this.fpMagNode.position.set(
        this.fpMagRest.x - pose.magazine * 0.028,
        this.fpMagRest.y - pose.magazine * 0.125 + pose.seatImpulse * 0.010,
        this.fpMagRest.z + pose.magazine * 0.024,
      );
      this.fpMagNode.rotation.set(pose.magazine * 0.30, 0, -pose.magazine * 0.14);
    }
    if (this.fpBoltNode) {
      const boltPull = Math.max(pose.bolt * 0.064, pose.kick * 0.042);
      this.fpBoltNode.position.set(
        this.fpBoltRest.x,
        this.fpBoltRest.y,
        this.fpBoltRest.z + boltPull,
      );
    }
    if (this.fpSupportNode) {
      this.fpSupportNode.position.set(
        this.fpSupportRest.x + pose.grasp * this.fpSupportGripOffset[0] - pose.magazine * 0.028,
        this.fpSupportRest.y + pose.grasp * this.fpSupportGripOffset[1] - pose.magazine * 0.125 + pose.seatImpulse * 0.010,
        this.fpSupportRest.z + pose.grasp * this.fpSupportGripOffset[2] + pose.magazine * 0.024,
      );
      this.fpSupportNode.rotation.set(pose.magazine * 0.22, 0, -pose.grasp * 0.08);
    }
  }

  /** Zero-allocation 4-stage reload & reciprocating slide blowback for the sculpted 1P P9 sidearm. */
  updateFpSidearmPose(pose: WeaponPoseState, visible: boolean): void {
    if (!this.fpSidearmRoot) return;
    this.fpSidearmRoot.visible = visible;
    if (!visible) return;
    this.fpSidearmRoot.position.set(pose.lower * 0.04, -pose.lower * 0.05 + pose.seatImpulse * 0.014, pose.lower * 0.10);
    this.fpSidearmRoot.rotation.set(pose.lower * 0.12 - pose.kick * 0.06, pose.lower * 0.15, pose.lower * 0.24);
    if (this.fpSidearmSlide) {
      const slideBack = Math.max(pose.bolt * 0.038, pose.kick * 0.034);
      this.fpSidearmSlide.position.set(this.fpSidearmSlideRest.x, this.fpSidearmSlideRest.y, this.fpSidearmSlideRest.z + slideBack);
    }
    if (this.fpSidearmMag) {
      this.fpSidearmMag.position.set(
        this.fpSidearmMagRest.x - pose.magazine * 0.018,
        this.fpSidearmMagRest.y - pose.magazine * 0.115,
        this.fpSidearmMagRest.z + pose.magazine * 0.032,
      );
    }
    if (this.fpSidearmSupport) {
      this.fpSidearmSupport.position.set(
        this.fpSidearmSupportRest.x - pose.grasp * 0.018 - pose.magazine * 0.018,
        this.fpSidearmSupportRest.y - pose.grasp * 0.035 - pose.magazine * 0.115,
        this.fpSidearmSupportRest.z + pose.grasp * 0.025 + pose.magazine * 0.032,
      );
    }
  }

  private trackSceneResources(root: THREE.Object3D, aniso: number, isCue: boolean): void {
    root.traverse(obj => {
      if (!(obj instanceof THREE.Mesh)) return;
      const g = obj.geometry;
      this.ownedGeometries.add(g);
      if (!g.getAttribute('uv1') && g.getAttribute('uv')) {
        g.setAttribute('uv1', g.getAttribute('uv'));
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        this.ownedMaterials.add(m);
        for (const val of Object.values(m)) {
          if (val instanceof THREE.Texture) {
            this.ownedTextures.add(val);
            val.anisotropy = aniso;
            val.needsUpdate = true;
          }
        }
        if (isCue && m instanceof THREE.MeshStandardMaterial) {
          m.shadowSide = THREE.FrontSide;
        }
      }
    });
  }

  private disposeSceneResources(root: THREE.Object3D): void {
    root.traverse(obj => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        for (const val of Object.values(m)) {
          if (val instanceof THREE.Texture) val.dispose();
        }
        m.dispose();
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    this.state = 'disposed';
    this.fpMixer?.stopAllAction();
    if (this.fpMixer && this.fpRigRoot) this.fpMixer.uncacheRoot(this.fpRigRoot);
    this.fpMixer = null;
    this.fpIdleAction = null;
    this.fpFireAction = null;
    this.fpReloadAction = null;
    this.fpRigRoot?.removeFromParent();
    this.fpRigRoot = null;
    this.fpSidearmRoot?.removeFromParent();
    this.fpSidearmRoot = null;
    this.operatorSceneTemplate = null;
    this.friendlyTemplate = null;
    this.enemyTemplate = null;
    this.beaconTemplate = null;
    this.fpFlashMaterials.length = 0;
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
    for (const t of this.ownedTextures) t.dispose();
    this.ownedGeometries.clear();
    this.ownedMaterials.clear();
    this.ownedTextures.clear();
  }
}

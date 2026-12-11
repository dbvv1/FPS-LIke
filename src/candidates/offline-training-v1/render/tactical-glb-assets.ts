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

        // Cyan-teal Fresnel coating hugging the outer bezel; crystal-clear center glass
        float edge = max(abs(p.x), abs(p.y));
        float frameMask = 1.0 - smoothstep(0.92, 1.0, edge);
        float rimCoat = smoothstep(0.55, 0.96, edge);
        vec3 glassCol = mix(vec3(0.10, 0.56, 0.70), vec3(0.20, 0.82, 0.96), rimCoat);
        float glassAlpha = mix(0.03, 0.34, rimCoat * rimCoat) * frameMask;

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

type OperatorRigCache = {
  hips: THREE.Object3D;
  spine: THREE.Object3D;
  neck: THREE.Object3D;
  lUpLeg: THREE.Object3D;
  lLeg: THREE.Object3D;
  lFoot: THREE.Object3D;
  rUpLeg: THREE.Object3D;
  rLeg: THREE.Object3D;
  rFoot: THREE.Object3D;
  hipsBindY: number;
  hipsBindZ: number;
  crouchHipsY: number;
  crouchHipsZ: number;
  thThigh: number;
  thShin: number;
  thFoot: number;
};

function setQuatRx(obj: THREE.Object3D, angle: number): void {
  const half = angle * 0.5;
  obj.quaternion.set(Math.sin(half), 0, 0, Math.cos(half));
}

function setQuatRy(obj: THREE.Object3D, angle: number): void {
  const half = angle * 0.5;
  obj.quaternion.set(0, Math.sin(half), 0, Math.cos(half));
}

export class TacticalGlbAssets {
  private disposed = false;
  private state: TacticalGlbInfo['state'] = 'idle';
  private operatorSceneTemplate: THREE.Group | null = null;
  private friendlyTemplate: THREE.Object3D | null = null;
  private enemyTemplate: THREE.Object3D | null = null;
  private operatorTriangles = 0;

  private fpRigRoot: THREE.Group | null = null;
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

  get settled(): boolean {
    return this.state === 'ready' || this.state === 'fallback' || this.state === 'disposed';
  }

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
            const g = obj.geometry;
            if (countTris) {
              fpTris += g.index ? g.index.count / 3 : (g.getAttribute('position')?.count ?? 0) / 3;
            }
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) {
              if (m instanceof THREE.MeshStandardMaterial) {
                const isMetalOrAnodized = m.name.startsWith('RX24_');
                const isGlove = m.name === 'TacticalGlovePBR';
                m.envMapIntensity = isMetalOrAnodized ? 2.45 : isGlove ? 1.35 : 0.90;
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
        node.frustumCulled = false;
      }
    });

    const arm = group.getObjectByName('OperatorArmature');
    const hips = group.getObjectByName('mixamorigHips') ?? group.getObjectByName('mixamorig:Hips');
    const spine = group.getObjectByName('mixamorigSpine') ?? group.getObjectByName('mixamorig:Spine');
    const neck = group.getObjectByName('mixamorigNeck') ?? group.getObjectByName('mixamorig:Neck');
    const lUpLeg = group.getObjectByName('mixamorigLeftUpLeg') ?? group.getObjectByName('mixamorig:LeftUpLeg');
    const lLeg = group.getObjectByName('mixamorigLeftLeg') ?? group.getObjectByName('mixamorig:LeftLeg');
    const lFoot = group.getObjectByName('mixamorigLeftFoot') ?? group.getObjectByName('mixamorig:LeftFoot');
    const rUpLeg = group.getObjectByName('mixamorigRightUpLeg') ?? group.getObjectByName('mixamorig:RightUpLeg');
    const rLeg = group.getObjectByName('mixamorigRightLeg') ?? group.getObjectByName('mixamorig:RightLeg');
    const rFoot = group.getObjectByName('mixamorigRightFoot') ?? group.getObjectByName('mixamorig:RightFoot');

    if (hips && spine && neck && lUpLeg && lLeg && lFoot && rUpLeg && rLeg && rFoot) {
      const ud = arm?.userData ?? {};
      const angles = Array.isArray(ud.crouchAngles) ? ud.crouchAngles : [0.94, -1.60, 0.66];
      const rig: OperatorRigCache = {
        hips,
        spine,
        neck,
        lUpLeg,
        lLeg,
        lFoot,
        rUpLeg,
        rLeg,
        rFoot,
        hipsBindY: typeof ud.hipsBindY === 'number' ? ud.hipsBindY : hips.position.y,
        hipsBindZ: typeof ud.hipsBindZ === 'number' ? ud.hipsBindZ : hips.position.z,
        crouchHipsY: typeof ud.crouchHipsY === 'number' ? ud.crouchHipsY : hips.position.y - 0.28,
        crouchHipsZ: typeof ud.crouchHipsZ === 'number' ? ud.crouchHipsZ : hips.position.z + 0.045,
        thThigh: Number(angles[0] ?? 0.94),
        thShin: Number(angles[1] ?? -1.60),
        thFoot: Number(angles[2] ?? 0.66),
      };
      group.userData.rig = rig;
    }

    group.userData.friendly = friendly;
    group.userData.isSculptedGlb = true;
    return group;
  }

  /** Zero-allocation GPU-skinned Mixamo humanoid stance & bipedal stride articulation. */
  updateOperatorPose(model: THREE.Object3D, crouch: boolean, moving: boolean, stridePhase: number): void {
    const rig = model.userData.rig as OperatorRigCache | undefined;
    model.scale.set(1, 1, 1);
    if (!rig) return;

    if (crouch) {
      const sw = moving ? Math.sin(stridePhase) * 0.18 : 0;
      const bob = moving ? Math.abs(Math.sin(stridePhase)) * 0.014 : 0;
      rig.hips.position.set(0, rig.crouchHipsY - bob, rig.crouchHipsZ);
      setQuatRx(rig.spine, -0.12);
      setQuatRx(rig.neck, 0.12);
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
      rig.hips.position.set(0, rig.hipsBindY - Math.abs(s) * 0.024, rig.hipsBindZ);
      setQuatRy(rig.spine, -s * 0.055);
      setQuatRy(rig.neck, s * 0.055);
      const lt = s * 0.44;
      const lk = -0.10 - Math.max(0, -c) * 0.36;
      const rt = -s * 0.44;
      const rk = -0.10 - Math.max(0, c) * 0.36;
      setQuatRx(rig.lUpLeg, lt);
      setQuatRx(rig.lLeg, lk);
      setQuatRx(rig.lFoot, -0.35 * (lt + lk));
      setQuatRx(rig.rUpLeg, rt);
      setQuatRx(rig.rLeg, rk);
      setQuatRx(rig.rFoot, -0.35 * (rt + rk));
      return;
    }

    rig.hips.position.set(0, rig.hipsBindY, rig.hipsBindZ);
    rig.spine.quaternion.set(0, 0, 0, 1);
    rig.neck.quaternion.set(0, 0, 0, 1);
    rig.lUpLeg.quaternion.set(0, 0, 0, 1);
    rig.lLeg.quaternion.set(0, 0, 0, 1);
    rig.lFoot.quaternion.set(0, 0, 0, 1);
    rig.rUpLeg.quaternion.set(0, 0, 0, 1);
    rig.rLeg.quaternion.set(0, 0, 0, 1);
    rig.rFoot.quaternion.set(0, 0, 0, 1);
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

  /** Zero-allocation 4-stage angular tactical reload & live-fire bolt blowback for the 1P RX-24 rig. */
  updateFpRiflePose(pose: WeaponPoseState, visible: boolean): void {
    if (!this.fpRigRoot) return;
    this.fpRigRoot.visible = visible;
    if (!visible) return;
    // Angular inspection cant + magazine seat slap + live-fire recoil counter-pitch
    this.fpRigRoot.position.set(
      pose.lower * 0.058 - pose.seatImpulse * 0.006,
      -pose.lower * 0.052 + pose.seatImpulse * 0.018,
      pose.lower * 0.138,
    );
    this.fpRigRoot.rotation.set(
      pose.lower * 0.11 + pose.seatImpulse * 0.065 - pose.kick * 0.035,
      pose.lower * 0.16,
      pose.lower * 0.26 - pose.seatImpulse * 0.05,
    );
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

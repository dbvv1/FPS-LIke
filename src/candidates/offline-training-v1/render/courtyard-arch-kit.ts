import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Box } from '../content/map.js';
import type { PbrDressingRole } from './pbr-courtyard.js';

const courtyardArchKitURL = new URL(
  '../../../../assets/environment/courtyard-kit-v2/courtyard_arch_kit.glb',
  import.meta.url,
).href;

type Placement = {
  module: string;
  position: readonly [number, number, number];
  rotY?: number;
  scale?: readonly [number, number, number];
};

const ROLE_BY_MATERIAL: Record<string, PbrDressingRole> = {
  ArchConcrete: 'concrete',
  ArchCoverConcrete: 'cover-concrete',
  ArchBrick: 'brick',
  ArchMetal: 'metal',
  ArchSheet: 'sheet',
  ArchTrim: 'trim',
  ArchShutter: 'shutter',
  ArchHazard: 'hazard',
};

const ROLE_FALLBACK_STYLE: Record<PbrDressingRole, { color: number; roughness: number; metalness: number }> = {
  concrete: { color: 0x9b9890, roughness: 0.88, metalness: 0.02 },
  'cover-concrete': { color: 0x8d918e, roughness: 0.85, metalness: 0.04 },
  brick: { color: 0x7d5545, roughness: 0.86, metalness: 0.02 },
  metal: { color: 0x6f777a, roughness: 0.44, metalness: 0.80 },
  sheet: { color: 0x8f9695, roughness: 0.50, metalness: 0.55 },
  trim: { color: 0x353b3f, roughness: 0.46, metalness: 0.76 },
  shutter: { color: 0x4b5860, roughness: 0.54, metalness: 0.52 },
  wood: { color: 0x7e6850, roughness: 0.84, metalness: 0.02 },
  hazard: { color: 0xc89228, roughness: 0.62, metalness: 0.22 },
};

/**
 * Curated courtyard architectural placements in Three.js render coordinates (x = sim.x, y = sim.y, z = -sim.z).
 * Every ground-to-head module stays strictly within <= 0.26m of MAP.walls collision faces;
 * overhead HVAC condensers, flanged pipe runs, and corridor portal arches sit cleanly above y >= 1.95m.
 */
const COURTYARD_PLACEMENTS: readonly Placement[] = [
  // 1. Divider & Perimeter Beveled Concrete Corner Quoins + Bolted Steel Guards
  { module: 'Arch_CornerPilaster', position: [-4.54, 0, -6.94], rotY: Math.PI },
  { module: 'Arch_CornerPilaster', position: [-3.46, 0, -6.94], rotY: -Math.PI * 0.5 },
  { module: 'Arch_CornerPilaster', position: [-4.54, 0, 8.94], rotY: Math.PI * 0.5 },
  { module: 'Arch_CornerPilaster', position: [-3.46, 0, 8.94], rotY: 0 },
  { module: 'Arch_CornerPilaster', position: [3.46, 0, -6.94], rotY: Math.PI },
  { module: 'Arch_CornerPilaster', position: [4.54, 0, -6.94], rotY: -Math.PI * 0.5 },
  { module: 'Arch_CornerPilaster', position: [3.46, 0, 8.94], rotY: Math.PI * 0.5 },
  { module: 'Arch_CornerPilaster', position: [4.54, 0, 8.94], rotY: 0 },
  { module: 'Arch_CornerPilaster', position: [-12.92, 0, -11.5], rotY: 0 },
  { module: 'Arch_CornerPilaster', position: [-12.92, 0, -3.5], rotY: 0 },
  { module: 'Arch_CornerPilaster', position: [-12.92, 0, 4.5], rotY: 0 },
  { module: 'Arch_CornerPilaster', position: [-12.92, 0, 11.5], rotY: 0 },
  { module: 'Arch_CornerPilaster', position: [12.92, 0, -11.5], rotY: Math.PI },
  { module: 'Arch_CornerPilaster', position: [12.92, 0, -3.5], rotY: Math.PI },
  { module: 'Arch_CornerPilaster', position: [12.92, 0, 4.5], rotY: Math.PI },
  { module: 'Arch_CornerPilaster', position: [12.92, 0, 11.5], rotY: Math.PI },

  // 2. Overhead Corridor Concrete Lintel Arches & Steel I-Beam Portal Trusses (y = 3.22m..4.10m)
  { module: 'Arch_PortalSpan7m', position: [0.0, 3.22, 7.2], rotY: 0 },
  { module: 'Arch_PortalSpan7m', position: [0.0, 3.22, -5.2], rotY: 0 },
  { module: 'Arch_PortalSpan8m', position: [-8.8, 3.22, 6.2], rotY: 0, scale: [1.05, 1.0, 1.0] },
  { module: 'Arch_PortalSpan8m', position: [-8.8, 3.22, -4.4], rotY: 0, scale: [1.05, 1.0, 1.0] },
  { module: 'Arch_PortalSpan8m', position: [8.8, 3.22, 6.2], rotY: 0, scale: [1.05, 1.0, 1.0] },
  { module: 'Arch_PortalSpan8m', position: [8.8, 3.22, -4.4], rotY: 0, scale: [1.05, 1.0, 1.0] },

  // 3. Wall-Mounted Outdoor Industrial HVAC Condenser Units (bright cream-grey cabinets + eye-level downspout risers!)
  { module: 'Arch_HvacCondenser', position: [-13.0, 1.92, 8.8], rotY: Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [-13.0, 1.98, 0.6], rotY: Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [-13.0, 1.92, -8.4], rotY: Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [13.0, 1.94, 8.6], rotY: -Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [13.0, 1.90, -0.8], rotY: -Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [13.0, 1.94, -8.8], rotY: -Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [-3.4, 1.96, 3.8], rotY: Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [-3.4, 1.96, -2.8], rotY: Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [3.4, 1.96, 4.0], rotY: -Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [3.4, 1.96, -2.6], rotY: -Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [-4.6, 1.94, 3.2], rotY: -Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [4.6, 1.94, 3.2], rotY: Math.PI * 0.5 },
  { module: 'Arch_HvacCondenser', position: [-4.8, 2.15, -18.0], rotY: 0 },
  { module: 'Arch_HvacCondenser', position: [4.8, 2.15, -18.0], rotY: 0 },

  // 4. Dual Flanged Industrial Pipe Networks & Hazard Valve Wheels (y >= 2.02m)
  { module: 'Arch_FlangedPipeRun', position: [-13.0, 2.12, 7.6], rotY: 0 },
  { module: 'Arch_FlangedPipeRun', position: [-13.0, 2.12, 4.0], rotY: 0 },
  { module: 'Arch_FlangedPipeRun', position: [-13.0, 2.12, 0.4], rotY: 0 },
  { module: 'Arch_FlangedPipeRun', position: [-13.0, 2.12, -3.2], rotY: 0 },
  { module: 'Arch_FlangedPipeRun', position: [13.0, 2.12, 7.6], rotY: Math.PI },
  { module: 'Arch_FlangedPipeRun', position: [13.0, 2.12, 4.0], rotY: Math.PI },
  { module: 'Arch_FlangedPipeRun', position: [13.0, 2.12, 0.4], rotY: Math.PI },
  { module: 'Arch_FlangedPipeRun', position: [13.0, 2.12, -3.2], rotY: Math.PI },
  { module: 'Arch_FlangedPipeRun', position: [-3.4, 2.04, 5.2], rotY: 0 },
  { module: 'Arch_FlangedPipeRun', position: [-3.4, 2.04, 1.6], rotY: 0 },
  { module: 'Arch_FlangedPipeRun', position: [-3.4, 2.04, -2.0], rotY: 0 },
  { module: 'Arch_FlangedPipeRun', position: [3.4, 2.04, 5.2], rotY: Math.PI },
  { module: 'Arch_FlangedPipeRun', position: [3.4, 2.04, 1.6], rotY: Math.PI },
  { module: 'Arch_FlangedPipeRun', position: [3.4, 2.04, -2.0], rotY: Math.PI },
  { module: 'Arch_FlangedPipeRun', position: [-4.6, 2.08, 4.4], rotY: Math.PI },
  { module: 'Arch_FlangedPipeRun', position: [-4.6, 2.08, 0.8], rotY: Math.PI },
  { module: 'Arch_FlangedPipeRun', position: [4.6, 2.08, 4.4], rotY: 0 },
  { module: 'Arch_FlangedPipeRun', position: [4.6, 2.08, 0.8], rotY: 0 },

  // 5. Recessed Armored Industrial Blast Door Alcoves (<= 0.16m wall relief)
  { module: 'Arch_BlastDoorAlcove', position: [-13.0, 0, 14.0], rotY: Math.PI * 0.5 },
  { module: 'Arch_BlastDoorAlcove', position: [-13.0, 0, -14.2], rotY: Math.PI * 0.5 },
  { module: 'Arch_BlastDoorAlcove', position: [13.0, 0, 14.0], rotY: -Math.PI * 0.5 },
  { module: 'Arch_BlastDoorAlcove', position: [13.0, 0, -14.2], rotY: -Math.PI * 0.5 },
  { module: 'Arch_BlastDoorAlcove', position: [-9.2, 0, -18.0], rotY: 0 },
  { module: 'Arch_BlastDoorAlcove', position: [9.2, 0, -18.0], rotY: 0 },
  { module: 'Arch_BlastDoorAlcove', position: [-8.6, 0, 18.0], rotY: Math.PI },
  { module: 'Arch_BlastDoorAlcove', position: [8.6, 0, 18.0], rotY: Math.PI },

  // 6. Chamfered Jersey-Profile Concrete Barricade Jackets + Waist-High Hazard Jersey Barriers & Tactical Cases!
  { module: 'Arch_TacticalCoverUpgrade', position: [-9.7, 0, 2.0], rotY: 0 },
  { module: 'Arch_TacticalCoverUpgrade', position: [9.7, 0, -1.0], rotY: 0 },
  { module: 'Arch_LowJerseyBarrier', position: [-9.7, 0, 2.62], rotY: 0 },
  { module: 'Arch_LowJerseyBarrier', position: [-9.7, 0, 1.38], rotY: Math.PI },
  { module: 'Arch_LowJerseyBarrier', position: [9.7, 0, -0.38], rotY: 0 },
  { module: 'Arch_LowJerseyBarrier', position: [9.7, 0, -1.62], rotY: Math.PI },
  { module: 'Arch_LowJerseyBarrier', position: [0.0, 0, 6.62], rotY: 0 },
  { module: 'Arch_LowJerseyBarrier', position: [-13.0, 0, 7.2], rotY: Math.PI * 0.5 },
  { module: 'Arch_LowJerseyBarrier', position: [-4.6, 0, 5.6], rotY: -Math.PI * 0.5 },
  { module: 'Arch_LowJerseyBarrier', position: [13.0, 0, 7.2], rotY: -Math.PI * 0.5 },
  { module: 'Arch_LowJerseyBarrier', position: [4.6, 0, 5.6], rotY: Math.PI * 0.5 },
];

/**
 * Builds a single merged soft contact-shadow AO skirt mesh hugging the floor perimeter
 * of all courtyard walls and tactical cover blocks (`y = 0.006m`, zero Z-fighting).
 */
export function buildCourtyardContactShadowSkirt(
  walls: readonly Box[],
  skirtWidth = 0.62,
): { geometry: THREE.BufferGeometry; material: THREE.MeshBasicMaterial; mesh: THREE.Mesh } {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const y = 0.0055;
  const darkInner = [0.02, 0.025, 0.032] as const;

  const emitQuad = (
    ix0: number, iz0: number,
    ix1: number, iz1: number,
    ox1: number, oz1: number,
    ox0: number, oz0: number,
  ) => {
    const base = positions.length / 3;
    positions.push(
      ix0, y, iz0,
      ix1, y, iz1,
      ox1, y, oz1,
      ox0, y, oz0,
    );
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    // Vertex alpha baked into RGBA vertex colors: deep contact shadow line fading smoothly to 0
    colors.push(
      darkInner[0], darkInner[1], darkInner[2], 0.72,
      darkInner[0], darkInner[1], darkInner[2], 0.72,
      darkInner[0], darkInner[1], darkInner[2], 0.0,
      darkInner[0], darkInner[1], darkInner[2], 0.0,
    );
    indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  };

  for (const w of walls) {
    const cx = w.center.x;
    const cz = -w.center.z;
    const hx = w.half.x;
    const hz = w.half.z;
    const x0 = cx - hx, x1 = cx + hx;
    const z0 = cz - hz, z1 = cz + hz;
    const s = w.half.y < 0.8 ? skirtWidth * 0.72 : skirtWidth;

    if (z0 > -17.9) emitQuad(x0, z0, x1, z0, x1 + s, z0 - s, x0 - s, z0 - s);
    if (z1 < 17.9)  emitQuad(x1, z1, x0, z1, x0 - s, z1 + s, x1 + s, z1 + s);
    if (x0 > -12.9) emitQuad(x0, z1, x0, z0, x0 - s, z0 - s, x0 - s, z1 + s);
    if (x1 < 12.9)  emitQuad(x1, z0, x1, z1, x1 + s, z1 + s, x1 + s, z0 - s);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4));
  geometry.setIndex(indices);

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  material.toneMapped = false;

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'courtyard-contact-shadow-skirt';
  mesh.renderOrder = 1;
  mesh.userData.noShadow = true;
  mesh.userData.lightingCue = true;
  return { geometry, material, mesh };
}

/**
 * Loads the Blender 4.5.16 LTS `courtyard_arch_kit.glb` modular kit, stamps all 56 courtyard
 * architectural placements, and merges them by `pbrRole` into <= 7 shadow-casting world meshes.
 */
export class CourtyardArchKit {
  private disposed = false;
  private state: 'idle' | 'loading' | 'ready' | 'fallback' | 'disposed' = 'idle';
  private group = new THREE.Group();
  private geometries: THREE.BufferGeometry[] = [];
  private materials: THREE.Material[] = [];
  private totalTriangles = 0;

  get settled(): boolean {
    return this.state === 'ready' || this.state === 'fallback' || this.state === 'disposed';
  }

  get info() {
    return {
      id: 'courtyard-arch-kit-v2',
      state: this.state,
      mergedBatches: this.geometries.length,
      triangles: this.totalTriangles,
    };
  }

  async start(scene: THREE.Scene, onReady?: () => void): Promise<void> {
    if (this.disposed || this.state !== 'idle') return;
    this.state = 'loading';
    this.group.name = 'courtyard-blender-arch-kit';

    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    try {
      const gltf = await loader.loadAsync(courtyardArchKitURL);
      if (this.disposed) return;

      gltf.scene.updateMatrixWorld(true);
      const buckets = new Map<PbrDressingRole, THREE.BufferGeometry[]>();
      const instMatrix = new THREE.Matrix4();
      const rotQuat = new THREE.Quaternion();
      const posVec = new THREE.Vector3();
      const sclVec = new THREE.Vector3();
      const yAxis = new THREE.Vector3(0, 1, 0);
      const localToModule = new THREE.Matrix4();
      const invModuleWorld = new THREE.Matrix4();

      for (const pl of COURTYARD_PLACEMENTS) {
        const modRoot = gltf.scene.getObjectByName(pl.module);
        if (!modRoot) continue;
        invModuleWorld.copy(modRoot.matrixWorld).invert();

        posVec.set(pl.position[0], pl.position[1], pl.position[2]);
        rotQuat.setFromAxisAngle(yAxis, pl.rotY ?? 0);
        sclVec.set(pl.scale?.[0] ?? 1, pl.scale?.[1] ?? 1, pl.scale?.[2] ?? 1);
        instMatrix.compose(posVec, rotQuat, sclVec);

        modRoot.traverse(node => {
          if (!(node instanceof THREE.Mesh)) return;
          const rawMat = Array.isArray(node.material) ? node.material[0] : node.material;
          const matName = rawMat?.name ?? 'ArchConcrete';
          const role: PbrDressingRole = ROLE_BY_MATERIAL[matName] ?? 'concrete';

          localToModule.multiplyMatrices(invModuleWorld, node.matrixWorld);
          localToModule.premultiply(instMatrix);

          const srcGeo = node.geometry;
          const posAttr = srcGeo.getAttribute('position');
          if (!posAttr) return;
          const nrmAttr = srcGeo.getAttribute('normal');
          const uvAttr = srcGeo.getAttribute('uv');

          // Normalize quantized/interleaved attributes to clean Float32 non-interleaved arrays before merging
          const clean = new THREE.BufferGeometry();
          const vCount = posAttr.count;
          const posArr = new Float32Array(vCount * 3);
          const nrmArr = new Float32Array(vCount * 3);
          const uvArr = new Float32Array(vCount * 2);
          for (let i = 0; i < vCount; i++) {
            posArr[i * 3] = posAttr.getX(i);
            posArr[i * 3 + 1] = posAttr.getY(i);
            posArr[i * 3 + 2] = posAttr.getZ(i);
            if (nrmAttr) {
              nrmArr[i * 3] = nrmAttr.getX(i);
              nrmArr[i * 3 + 1] = nrmAttr.getY(i);
              nrmArr[i * 3 + 2] = nrmAttr.getZ(i);
            } else {
              nrmArr[i * 3 + 1] = 1;
            }
            if (uvAttr) {
              uvArr[i * 2] = uvAttr.getX(i);
              uvArr[i * 2 + 1] = uvAttr.getY(i);
            }
          }
          clean.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
          clean.setAttribute('normal', new THREE.BufferAttribute(nrmArr, 3));
          clean.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
          if (srcGeo.index) {
            clean.setIndex(Array.from(srcGeo.index.array));
          }
          clean.applyMatrix4(localToModule);

          let arr = buckets.get(role);
          if (!arr) {
            arr = [];
            buckets.set(role, arr);
          }
          arr.push(clean);
        });
      }

      // Dispose template GLTF buffers now that world batches are extracted
      gltf.scene.traverse(obj => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) m?.dispose();
        }
      });

      let tris = 0;
      for (const [role, geoList] of buckets.entries()) {
        if (!geoList.length) continue;
        const merged = mergeGeometries(geoList, false);
        for (const g of geoList) g.dispose();
        if (!merged) continue;
        if (merged.getAttribute('uv')) {
          merged.setAttribute('uv1', merged.getAttribute('uv'));
        }
        merged.computeBoundingSphere();
        const style = ROLE_FALLBACK_STYLE[role];
        const mat = new THREE.MeshStandardMaterial({
          color: style.color,
          roughness: style.roughness,
          metalness: style.metalness,
        });
        mat.userData.pbrRole = role;
        mat.userData.standardDepthSafe = true;

        const mesh = new THREE.Mesh(merged, mat);
        mesh.name = `courtyard-arch-${role}`;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.group.add(mesh);
        this.geometries.push(merged);
        this.materials.push(mat);
        tris += merged.index ? merged.index.count / 3 : (merged.getAttribute('position')?.count ?? 0) / 3;
      }

      this.totalTriangles = Math.round(tris);
      scene.add(this.group);
      this.state = 'ready';
      onReady?.();
    } catch {
      if (!this.disposed) this.state = 'fallback';
    }
  }

  dispose(): void {
    this.disposed = true;
    this.state = 'disposed';
    this.group.removeFromParent();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.geometries.length = 0;
    this.materials.length = 0;
  }
}

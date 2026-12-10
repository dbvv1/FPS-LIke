import * as THREE from 'three';
import { attachPbrWallDetail, type KitSurface, type PbrWallDetailMaps } from './ai-surface.js';

const concreteAlbedoURL = new URL('../../../../assets/environment/pbr-courtyard-v2/concrete_albedo.webp', import.meta.url).href;
const concreteNormalURL = new URL('../../../../assets/environment/pbr-courtyard-v2/concrete_normal.webp', import.meta.url).href;
const concreteOrmURL = new URL('../../../../assets/environment/pbr-courtyard-v2/concrete_orm.webp', import.meta.url).href;

const groundNormalURL = new URL('../../../../assets/environment/pbr-courtyard-v2/ground_normal.webp', import.meta.url).href;
const groundOrmURL = new URL('../../../../assets/environment/pbr-courtyard-v2/ground_orm.webp', import.meta.url).href;

const brickAlbedoURL = new URL('../../../../assets/environment/pbr-courtyard-v2/brick_albedo.webp', import.meta.url).href;
const brickNormalURL = new URL('../../../../assets/environment/pbr-courtyard-v2/brick_normal.webp', import.meta.url).href;
const brickOrmURL = new URL('../../../../assets/environment/pbr-courtyard-v2/brick_orm.webp', import.meta.url).href;

const metalAlbedoURL = new URL('../../../../assets/environment/pbr-courtyard-v2/metal_albedo.webp', import.meta.url).href;
const metalNormalURL = new URL('../../../../assets/environment/pbr-courtyard-v2/metal_normal.webp', import.meta.url).href;
const metalOrmURL = new URL('../../../../assets/environment/pbr-courtyard-v2/metal_orm.webp', import.meta.url).href;

export type PbrDressingRole = 'brick' | 'concrete' | 'cover-concrete' | 'metal' | 'sheet' | 'trim' | 'shutter';

export type CourtyardPbrTargets = {
  floor: THREE.MeshStandardMaterial;
  walls: readonly KitSurface[];
  scene: THREE.Scene;
  weapons: readonly THREE.Group[];
  maxAnisotropy: number;
};

/**
 * Loads the packed a1dbv Wave AAA-1 Nano Banana PBR material family:
 * - Albedo in THREE.SRGBColorSpace
 * - OpenGL +Y Tangent-Space Normal in THREE.NoColorSpace
 * - Packed Linear ORM (R=Horizon AO, G=Roughness, B=Metallic) in THREE.NoColorSpace
 */
export class CourtyardPbrPack {
  private disposed = false;
  private textures: THREE.Texture[] = [];
  private wallDetail: PbrWallDetailMaps | null = null;
  private state: 'idle' | 'loading' | 'ready' | 'fallback' | 'disposed' = 'idle';

  get info() {
    return { id: 'pbr-courtyard-v2', state: this.state, mapsLoaded: this.textures.length };
  }

  get settled(): boolean {
    return this.state === 'ready' || this.state === 'fallback' || this.state === 'disposed';
  }

  async start(targets: CourtyardPbrTargets): Promise<void> {
    if (this.disposed || this.state !== 'idle') return;
    this.state = 'loading';
    const aniso = Math.max(1, Math.min(8, targets.maxAnisotropy || 4));
    const loader = new THREE.TextureLoader();

    const loadTex = async (url: string, srgb: boolean): Promise<THREE.Texture> => {
      const tex = await loader.loadAsync(url);
      if (this.disposed) {
        tex.dispose();
        throw new Error('pbr-pack-disposed');
      }
      this.textures.push(tex);
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = aniso;
      tex.needsUpdate = true;
      return tex;
    };

    try {
      const [
        concreteAlbedo, concreteNormal, concreteOrm,
        groundNormal, groundOrm,
        brickAlbedo, brickNormal, brickOrm,
        metalAlbedo, metalNormal, metalOrm,
      ] = await Promise.all([
        loadTex(concreteAlbedoURL, true),
        loadTex(concreteNormalURL, false),
        loadTex(concreteOrmURL, false),
        loadTex(groundNormalURL, false),
        loadTex(groundOrmURL, false),
        loadTex(brickAlbedoURL, true),
        loadTex(brickNormalURL, false),
        loadTex(brickOrmURL, false),
        loadTex(metalAlbedoURL, true),
        loadTex(metalNormalURL, false),
        loadTex(metalOrmURL, false),
      ]);

      if (this.disposed) return;

      concreteOrm.channel = 0;
      groundOrm.channel = 0;
      brickOrm.channel = 0;
      metalOrm.channel = 0;

      // 1. Tactical precast limestone-concrete paver floor normal + balanced ORM AO + sunlit Mediterranean warmth
      const floor = targets.floor;
      if (floor.map) {
        floor.map.anisotropy = aniso;
        floor.map.needsUpdate = true;
      }
      floor.color.setHex(0xfff8ee);
      floor.bumpMap = null;
      floor.normalMap = groundNormal;
      floor.normalScale.set(2.15, 2.15);
      floor.aoMap = groundOrm;
      floor.aoMapIntensity = 0.42;
      floor.roughnessMap = groundOrm;
      floor.roughness = 0.90;
      floor.envMapIntensity = 0.85;
      floor.needsUpdate = true;

      // 2. All 10 courtyard walls & cover blocks (4m physical world-space cotangent normal + ORM)
      this.wallDetail = {
        normalMap: concreteNormal,
        ormMap: concreteOrm,
        normalScale: 1.28,
      };
      for (const wall of targets.walls) {
        if (wall.mesh.material.map) {
          wall.mesh.material.map.anisotropy = aniso;
        }
        attachPbrWallDetail(wall.mesh.material, this.wallDetail);
      }

      // 3. Architectural dressing materials & ArtStandards GLBs in scene
      this.syncSceneMaterials(targets.scene, {
        concreteAlbedo, concreteNormal, concreteOrm,
        brickAlbedo, brickNormal, brickOrm,
        metalAlbedo, metalNormal, metalOrm,
      });

      // 4. First-person tactical rifle & sidearm CNC brushed gunmetal normal + ORM micro-roughness + HDR IBL boost
      for (const group of targets.weapons) {
        group.traverse(obj => {
          if (!(obj instanceof THREE.Mesh)) return;
          const mat = obj.material;
          if (!(mat instanceof THREE.MeshStandardMaterial)) return;
          if (mat.userData.weaponSurface === 'gunmetal') {
            mat.normalMap = metalNormal;
            mat.normalScale.set(1.05, 1.05);
            mat.roughnessMap = metalOrm;
            mat.roughness = 0.62;
            mat.metalness = 0.90;
            mat.envMapIntensity = 2.25;
            mat.needsUpdate = true;
          } else if (mat.userData.weaponSurface === 'anodized') {
            mat.normalMap = metalNormal;
            mat.normalScale.set(0.75, 0.75);
            mat.envMapIntensity = 1.65;
            mat.needsUpdate = true;
          }
        });
      }

      this.state = 'ready';
    } catch {
      if (!this.disposed) this.state = 'fallback';
    }
  }

  /** Idempotently binds concrete PBR detail to late-loaded ArtStandards GLBs ('center-dogleg', 'site-cover'). */
  syncArtStandards(scene: THREE.Scene): void {
    if (!this.wallDetail || this.disposed) return;
    scene.traverse(obj => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mat = obj.material;
      if (
        mat instanceof THREE.MeshStandardMaterial &&
        mat.name === 'Shared_Matte_VertexPalette' &&
        mat.vertexColors &&
        !mat.userData.pbrWallDetail
      ) {
        attachPbrWallDetail(mat, this.wallDetail);
      }
    });
  }

  private syncSceneMaterials(
    scene: THREE.Scene,
    maps: {
      concreteAlbedo: THREE.Texture; concreteNormal: THREE.Texture; concreteOrm: THREE.Texture;
      brickAlbedo: THREE.Texture; brickNormal: THREE.Texture; brickOrm: THREE.Texture;
      metalAlbedo: THREE.Texture; metalNormal: THREE.Texture; metalOrm: THREE.Texture;
    },
  ): void {
    scene.traverse(obj => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mat = obj.material;
      if (!(mat instanceof THREE.MeshStandardMaterial)) return;
      if (mat.name === 'Shared_Matte_VertexPalette' && mat.vertexColors) {
        attachPbrWallDetail(mat, this.wallDetail);
        return;
      }
      const role = mat.userData.pbrRole as PbrDressingRole | undefined;
      if (!role) return;
      if (role === 'brick') {
        mat.map = maps.brickAlbedo;
        mat.color.setHex(0xffffff);
        mat.normalMap = maps.brickNormal;
        mat.normalScale.set(0.98, 0.98);
        mat.roughnessMap = maps.brickOrm;
        mat.roughness = 1.0;
        mat.aoMap = maps.brickOrm;
        mat.aoMapIntensity = 0.68;
      } else if (role === 'concrete' || role === 'cover-concrete') {
        mat.map = maps.concreteAlbedo;
        mat.color.setHex(role === 'cover-concrete' ? 0xd8dedc : 0xf4f3ee);
        mat.normalMap = maps.concreteNormal;
        mat.normalScale.set(0.92, 0.92);
        mat.roughnessMap = maps.concreteOrm;
        mat.roughness = 1.0;
        mat.aoMap = maps.concreteOrm;
        mat.aoMapIntensity = 0.62;
      } else if (role === 'metal' || role === 'trim' || role === 'shutter' || role === 'sheet') {
        mat.map = maps.metalAlbedo;
        mat.color.setHex(role === 'sheet' ? 0xd5dad8 : role === 'trim' ? 0xbec5c4 : role === 'shutter' ? 0x9aa3a6 : 0xaeb6b8);
        mat.normalMap = maps.metalNormal;
        mat.normalScale.set(0.54, 0.54);
        mat.roughnessMap = maps.metalOrm;
        mat.roughness = role === 'sheet' ? 0.92 : 0.88;
        mat.metalness = role === 'sheet' ? 0.25 : 0.68;
        mat.aoMap = maps.metalOrm;
        mat.aoMapIntensity = 0.50;
      }
      mat.userData.standardDepthSafe = true;
      mat.needsUpdate = true;
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.wallDetail = null;
    for (const t of this.textures) t.dispose();
    this.textures = [];
    this.state = 'disposed';
  }
}

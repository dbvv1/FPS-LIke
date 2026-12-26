import * as THREE from 'three';
import { reviewedTrainingSearch } from '../../../default-route.js';

const captureQuery = reviewedTrainingSearch + '&relayPilot=relay-service-v1&qualityCapture=courtyard-gap';
export type GroundArm = 'reference' | 'v2b';
export function localGroundArm(loc?: Pick<Location,'protocol'|'hostname'|'search'|'hash'>): GroundArm | undefined {
  if (loc?.protocol !== 'http:' || loc.hostname !== '127.0.0.1' || loc.search !== captureQuery) return;
  if (loc.hash === '#local-ground-reference') return 'reference';
  if (loc.hash === '#local-ground-v2b') return 'v2b';
}
const files = ['ground.webp','ground_normal.webp','ground_orm.webp'] as const;
type Trio = [THREE.Texture, THREE.Texture, THREE.Texture];

/** A preview-only, all-or-nothing overlay. The two game material owners retain their A textures. */
export class LocalGround {
  private state: 'loading'|'ready'|'fallback'|'disposed' = 'loading';
  private owned = new Set<THREE.Texture>();
  constructor(private readonly arm: GroundArm) {}
  private referenceSampler?: {map: THREE.Texture; original: number};
  private binding?: {floor: THREE.MeshStandardMaterial; previous: Trio; current: Trio};
  get info() {
    const b = this.binding;
    const bound = !!b && b.floor.map === b.current[0] && b.floor.normalMap === b.current[1] &&
      b.floor.aoMap === b.current[2] && b.floor.roughnessMap === b.current[2];
    const samplerMatched = bound && b.current[0].anisotropy === b.current[1].anisotropy &&
      b.current[0].anisotropy === b.current[2].anisotropy;
    return { id: 'local-ground-v2b', arm: this.arm, state: this.state, bound, samplerMatched };
  }
  async start(floor: THREE.MeshStandardMaterial, originalReady: Promise<boolean>) {
    try {
      if (!await originalReady || this.state === 'disposed') throw Error('Base floor unavailable');
      if (!floor.map || !floor.normalMap || !floor.aoMap || floor.roughnessMap !== floor.aoMap) throw Error('Incomplete base floor');
      const previous: Trio = [floor.map, floor.normalMap, floor.aoMap];
      if (previous[1].anisotropy !== previous[2].anisotropy) throw Error('Inconsistent base PBR samplers');
      // The game's albedo and packed maps have independent async owners. Hold only
      // this floor's albedo sampler at the PBR value in *both* private arms.
      if (this.arm === 'reference') {
        this.referenceSampler = {map: previous[0], original: previous[0].anisotropy};
        previous[0].anisotropy = previous[1].anisotropy; previous[0].needsUpdate = true;
        this.binding = {floor, previous, current:previous}; this.state = 'ready'; return;
      }
      const loader = new THREE.TextureLoader();
      const current = await Promise.all(files.map(async (name, i) => {
        const t = await loader.loadAsync('/__fps-local-ground/' + name);
        // A sibling might have already failed, or the scene might have closed.
        if (this.state !== 'loading') { t.dispose(); throw Error('Trial closed'); }
        this.owned.add(t);
        const side = i === 0 ? 2048 : 1024;
        if (t.image?.width !== side || t.image?.height !== side) throw Error('Invalid image size');
        const a = previous[i]!;
        t.colorSpace = a.colorSpace; t.flipY = a.flipY; t.channel = a.channel;
        t.wrapS = a.wrapS; t.wrapT = a.wrapT; t.generateMipmaps = a.generateMipmaps;
        t.minFilter = a.minFilter; t.magFilter = a.magFilter; t.anisotropy = i === 0 ? previous[1].anisotropy : a.anisotropy;
        t.repeat.copy(a.repeat); t.offset.copy(a.offset); t.center.copy(a.center); t.rotation = a.rotation;
        t.needsUpdate = true;
        return t;
      })) as Trio;
      if (this.state !== 'loading' || floor.map !== previous[0] || floor.normalMap !== previous[1] ||
          floor.aoMap !== previous[2] || floor.roughnessMap !== previous[2]) throw Error('Base floor changed');
      // The primary and oblique macro albedo lookups both use the shader's built-in map.
      [floor.map, floor.normalMap, floor.aoMap] = current; floor.roughnessMap = current[2];
      floor.needsUpdate = true;
      this.binding = {floor, previous, current}; this.state = 'ready';
    } catch {
      if (this.state !== 'disposed') this.state = 'fallback';
      this.release();
    }
  }
  private release() { for (const t of this.owned) t.dispose(); this.owned.clear(); }
  dispose() {
    const b = this.binding;
    if (b) {
      if (b.floor.map === b.current[0]) b.floor.map = b.previous[0];
      if (b.floor.normalMap === b.current[1]) b.floor.normalMap = b.previous[1];
      if (b.floor.aoMap === b.current[2]) b.floor.aoMap = b.previous[2];
      if (b.floor.roughnessMap === b.current[2]) b.floor.roughnessMap = b.previous[2];
      b.floor.needsUpdate = true; this.binding = undefined;
    }
    if (this.referenceSampler) {
      this.referenceSampler.map.anisotropy = this.referenceSampler.original;
      this.referenceSampler.map.needsUpdate = true; this.referenceSampler = undefined;
    }
    this.state = 'disposed'; this.release();
  }
}
export function localGroundReady(arm: GroundArm, info?: {arm: GroundArm; state: string; bound: boolean; samplerMatched: boolean}) {
  if (info?.arm === arm && info.state === 'loading') return false;
  if (info?.arm !== arm || info.state !== 'ready' || !info.bound || !info.samplerMatched) throw Error('Private ground maps not bound');
  return true;
}

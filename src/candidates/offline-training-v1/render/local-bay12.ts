import * as THREE from 'three';
import { reviewedTrainingSearch } from '../../../default-route.js';

type Loc = Pick<Location, 'protocol'|'hostname'|'hash'|'search'>;
export const bayCaptureSearch = reviewedTrainingSearch + '&relayPilot=relay-service-v1&qualityCapture=courtyard-gap';
export function wantsBay12(loc?: Loc) {
  return loc?.protocol === 'http:' && loc.hostname === '127.0.0.1' &&
    loc.search === bayCaptureSearch && loc.hash === '#local-bay12-ink';
}

export type BayFace = 'lintel' | 'jamb';
// Root-space lower left x/y, metre span, inward +Z face, ink selector, source pixel size.
const faces = {
  lintel: [1.825, 2.475, 2.650, .414, -16.98, 1, 1320, 270],
  jamb:   [4.695, 1.640,  .274, .369, -17.68, 2, 192, 252],
} as const;
const key = 'bay12UV';
type Load = (url: string) => Promise<THREE.Texture>;

/** Applies after material-group merging. Faces come from northRepairBay's actual two source
 * meshes; no mesh names, flattened batch indices or texture filenames identify the host. */
export class LocalBay12 {
  readonly parts = new WeakMap<THREE.Mesh, BayFace>();
  state: 'loading'|'ready'|'fallback'|'disposed' = 'loading';
  ready: Promise<void> = Promise.resolve();
  private release?: () => void;
  private textures: THREE.Texture[] = [];
  constructor(private readonly load: Load = url => new THREE.TextureLoader().loadAsync(url)) {}

  bind(merged: THREE.BufferGeometry, material: THREE.MeshStandardMaterial, meshes: THREE.Mesh[], pieces: THREE.BufferGeometry[]) {
    if (!meshes.some(m => this.parts.has(m))) return;
    const coords = new Float32Array(3 * merged.getAttribute('position').count);
    let offset = 0; const counts = {lintel:0, jamb:0};
    for (let i = 0; i < pieces.length; ++i) {
      const pos = pieces[i]!.getAttribute('position'), normal = pieces[i]!.getAttribute('normal');
      const face = this.parts.get(meshes[i]!);
      if (face) {
        const [x,y,w,h,z,id] = faces[face];
        for (let j=0; j < pos.count; ++j) {
          if (normal.getZ(j) < .9999 || Math.abs(pos.getZ(j)-z) > .00025) continue;
          const dst = 3*(offset+j);
          coords[dst] = (pos.getX(j)-x)/w; coords[dst+1] = (pos.getY(j)-y)/h;
          coords[dst+2] = id; counts[face]++;
        }
      }
      offset += pos.count;
    }
    // Refuse to paint if the intended two box-front quads disappeared or split materials.
    if (counts.lintel!==6 || counts.jamb!==6 || offset*3 !== coords.length) {this.state='fallback'; return;}
    this.ready = this.apply(merged,material,new THREE.BufferAttribute(coords,3));
  }
  private async apply(g: THREE.BufferGeometry, m: THREE.MeshStandardMaterial, attr: THREE.BufferAttribute) {
    const results = await Promise.allSettled((['lintel','jamb'] as const).map(async name => {
      const t = await this.load('/art/bay12/'+name+'.png');
      if (this.state !== 'loading') {t.dispose(); throw Error('trial closed');}
      this.textures.push(t);
      const image = t.image as {width:number;height:number} | undefined;
      if (image?.width !== faces[name][6] || image?.height !== faces[name][7]) throw Error('bad ink size');
      t.colorSpace = THREE.SRGBColorSpace; t.flipY=true; t.wrapS=t.wrapT=THREE.ClampToEdgeWrapping;
      t.generateMipmaps=true; t.minFilter=THREE.LinearMipmapLinearFilter; t.magFilter=THREE.LinearFilter; t.needsUpdate=true;
      return t;
    }));
    if (this.state !== 'loading' || results.some(r=>r.status==='rejected')) {
      if (this.state !== 'disposed') this.state='fallback';
      this.freeTextures(); return;
    }
    const [a,b] = results.map(r=>(r as PromiseFulfilledResult<THREE.Texture>).value);
    const prev=m.onBeforeCompile, cache=m.customProgramCacheKey, priorKey=cache.call(m);
    const hook: typeof prev = function(this: THREE.MeshStandardMaterial,shader,renderer) {
      prev.call(this,shader,renderer);
      shader.uniforms.uBayLintel={value:a}; shader.uniforms.uBayJamb={value:b};
      shader.vertexShader = shader.vertexShader.replace('#include <common>',
        '#include <common>\nattribute vec3 bay12UV; varying vec3 vBay12;').replace('#include <begin_vertex>',
        '#include <begin_vertex>\nvBay12 = bay12UV;');
      shader.fragmentShader=shader.fragmentShader.replace('#include <common>',
        '#include <common>\nvarying vec3 vBay12; uniform sampler2D uBayLintel; uniform sampler2D uBayJamb;')
        .replace('#include <map_fragment>', `#include <map_fragment>
vec2 uv12=vBay12.xy, dx12=dFdx(uv12), dy12=dFdy(uv12);
if (gl_FrontFacing && vBay12.z>.5 && all(greaterThanEqual(uv12,vec2(0.))) && all(lessThanEqual(uv12,vec2(1.)))) {
  vec4 ink=vBay12.z<1.5 ? textureGrad(uBayLintel,uv12,dx12,dy12) : textureGrad(uBayJamb,uv12,dx12,dy12);
  diffuseColor.rgb=mix(diffuseColor.rgb,ink.rgb,.90*ink.a);
}`);
    };
    const nextKey=()=>priorKey+'|bay12-r1';
    g.setAttribute(key,attr); m.onBeforeCompile=hook; m.customProgramCacheKey=nextKey; m.needsUpdate=true;
    this.release=()=>{
      if (g.getAttribute(key)===attr) g.deleteAttribute(key);
      if (m.onBeforeCompile===hook) m.onBeforeCompile=prev;
      if (m.customProgramCacheKey===nextKey) m.customProgramCacheKey=cache;
      m.needsUpdate=true;
    };
    this.state='ready';
  }
  private freeTextures(){for(const t of this.textures)t.dispose(); this.textures=[];}
  dispose(){this.state='disposed'; this.release?.(); this.release=undefined; this.freeTextures();}
}

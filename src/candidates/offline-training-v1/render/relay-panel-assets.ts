import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MAP } from '../content/map.js';

export const RELAY_PANELS_ID = 'relay-panels-v3';
export const RELAY_PANELS_BYTES = 638008;
export const RELAY_PANELS_URL = new URL('../../../../assets/environment/relay-panels-v3/relay-panels-v3.glb', import.meta.url).href;
const mounts = new Map([['RS07_intake', -.70], ['RS07_identification', .008], ['RS07_status', .715]]);
const authoredMaterials = new Set(['powdercoat_shutter', 'satin_aluminium', 'dark_recess', 'teal_enamel', 'printed_atlas', 'folded_anodized_aluminium', 'smoked_window_back']);
export type RelayPanelLoad = (signal: AbortSignal) => Promise<THREE.Object3D>;
export async function loadRelayPanels(signal: AbortSignal) {
  const response = await fetch(RELAY_PANELS_URL, { signal });
  if (!response.ok) throw new Error('relay-panel-http');
  const data = await response.arrayBuffer();
  if (data.byteLength !== RELAY_PANELS_BYTES || signal.aborted) throw new Error('relay-panel-bytes');
  // Fixed self-contained asset: reject external references before GLTFLoader parses it.
  const view = new DataView(data);
  if (view.getUint32(0,true)!==0x46546c67 || view.getUint32(4,true)!==2 || view.getUint32(8,true)!==data.byteLength || view.getUint32(16,true)!==0x4e4f534a) throw new Error('relay-panel-glb');
  const size = view.getUint32(12,true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(data,20,size))) as { buffers?: {uri?:string}[], images?: {uri?:string}[] };
  if (!json.buffers || json.buffers.length!==1 || json.buffers.some(b=>b.uri!==undefined) || json.images?.length!==1 || json.images.some(i=>i.uri!==undefined)) throw new Error('relay-panel-external');
  return (await new GLTFLoader().parseAsync(data, '')).scene;
}

function release(root: THREE.Object3D) {
  const geometries=new Set<THREE.BufferGeometry>(), materials=new Set<THREE.Material>(), textures=new Set<THREE.Texture>(), bitmaps=new Set<{close():void}>();
  root.removeFromParent();
  root.traverse(o=>{ if(o instanceof THREE.Mesh){
    geometries.add(o.geometry);
    for(const m of Array.isArray(o.material)?o.material:[o.material]){
      materials.add(m);
      for(const v of Object.values(m))if(v instanceof THREE.Texture)textures.add(v);
    }
  }});
  for(const g of geometries)g.dispose();
  for(const m of materials)m.dispose();
  for(const t of textures){ const image=t.source.data as {close?:()=>void}|null; if(image&&typeof image.close==='function')bitmaps.add(image as {close():void});t.dispose(); }
  for(const image of bitmaps)image.close();
}

function inspect(root: THREE.Object3D) {
  root.updateMatrixWorld(true);
  if(root.children.length!==mounts.size)throw new Error('relay-panel-mounts');
  const seen=new Set<string>();
  for(const part of root.children){
    const x=mounts.get(part.name);
    if(x===undefined || seen.has(part.name) || Math.abs(part.position.x-x)>1e-4 || Math.abs(part.position.y)+Math.abs(part.position.z)>1e-4)throw new Error('relay-panel-mount');
    seen.add(part.name);
  }
  const b=new THREE.Box3().setFromObject(root);
  if(![b.min.x,b.min.y,b.min.z,b.max.x,b.max.y,b.max.z].every(Number.isFinite) || Math.abs(b.min.x+.965)>1e-3 || Math.abs(b.max.x-.965)>1e-3 || Math.abs(b.min.y+.295)>1e-3 || Math.abs(b.max.y-.295)>1e-3 || b.min.z<-.0001 || b.max.z>.0471)throw new Error('relay-panel-envelope');
  let meshes=0, triangles=0, labels=0;
  const materials=new Set<THREE.Material>();
  root.traverse(o=>{
    if(!(o instanceof THREE.Mesh))return;
    const m=o.material;
    if(!(m instanceof THREE.MeshStandardMaterial)||!authoredMaterials.has(m.name)||m.transparent||(m.side!==THREE.FrontSide&&m.side!==THREE.DoubleSide))throw new Error('relay-panel-material');
    if(m.name==='printed_atlas'){
      const image=m.map?.image as {width?:number;height?:number}|undefined;
      if(!m.map || m.map.colorSpace!==THREE.SRGBColorSpace || image?.width!==1024 || image?.height!==1024 || !o.geometry.getAttribute('uv'))throw new Error('relay-panel-atlas');
      labels++;
    }else if(m.map)throw new Error('relay-panel-map');
    // Preserve the reviewed GLB's authored scalar roughness/metalness & atlas.
    // Courtyard pack's shutter override is intended for the old procedural mesh.
    if(m.userData.pbrRole){m.userData.authoredPbrRole=m.userData.pbrRole;delete m.userData.pbrRole;}
    m.userData.standardDepthSafe=true;o.userData.standardDepthSafe=true;o.userData.noShadow=true;o.castShadow=false;o.receiveShadow=true;
    meshes++;triangles+=(o.geometry.index?.count??o.geometry.getAttribute('position').count)/3;materials.add(m);
  });
  if(meshes!==17 || triangles!==8634 || materials.size!==7 || labels!==3)throw new Error('relay-panel-budget');
}

/** One optional, self-contained asset and its two wall-facing instances. The old
 * static panels stay mounted until both copies are validated and attached. Ground
 * guides and authoritative status glyphs never belong to this replacement. */
export class RelayPanelAssets {
  private controller=new AbortController();
  private timer:ReturnType<typeof setTimeout>|undefined;
  private asset?:THREE.Object3D;
  private twin?:THREE.Object3D;
  private failure?:string;
  private state:'idle'|'loading'|'ready'|'fallback'|'disposed'='idle';
  constructor(private root:THREE.Group, private fallback:THREE.Object3D[], private changed:()=>void, private load:RelayPanelLoad=loadRelayPanels, private timeoutMs=12000){}
  get info(){return {id:RELAY_PANELS_ID,state:this.state,panels:this.state==='ready'?'glb':this.state==='disposed'?'none':'procedural',instances:this.state==='ready'?2:0,...(this.failure?{reason:this.failure}:{})};}
  async start(){
    if(this.state!=='idle')return;
    this.state='loading';
    this.timer=setTimeout(()=>{ if(this.state==='loading'){this.state='fallback';this.failure='timeout';this.controller.abort();} },this.timeoutMs);
    let loaded:THREE.Object3D|undefined;
    try{
      loaded=await this.load(this.controller.signal);
      if(this.controller.signal.aborted){release(loaded);loaded=undefined;return;}
      inspect(loaded);
      const cover=MAP.walls.find(w=>w.id==='site-cover')!;
      const twin=loaded.clone(true);
      for(const [object,side] of [[loaded,1],[twin,-1]] as const){
        object.name=`${RELAY_PANELS_ID}-${side===1?'front':'back'}`;
        object.position.set(cover.center.x,.405,-cover.center.z+side*cover.half.z);
        object.rotation.y=side===1?0:Math.PI;
      }
      this.asset=loaded;this.twin=twin;loaded=undefined;
      this.root.add(this.asset,this.twin);
      for(const mesh of this.fallback)mesh.visible=false;
      this.state='ready';this.changed();
    }catch(error){
      if(!this.failure && this.info.state!=='disposed')this.failure=error instanceof Error && /^relay-panel-[a-z]+$/.test(error.message)?error.message:'load';
      if(loaded)release(loaded);
      this.detach();
      if(this.info.state!=='disposed')this.state='fallback';
    }finally{if(this.timer!==undefined){clearTimeout(this.timer);this.timer=undefined;}}
  }
  private detach(){
    // clone(true) shares geometry/material/texture with source: release only once.
    this.twin?.removeFromParent();this.twin=undefined;
    if(this.asset){release(this.asset);this.asset=undefined;}
    for(const mesh of this.fallback)mesh.visible=true;
  }
  dispose(){
    if(this.state==='disposed')return;
    this.state='disposed';this.controller.abort();
    if(this.timer!==undefined){clearTimeout(this.timer);this.timer=undefined;}
    this.detach();
  }
}

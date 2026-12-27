import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import * as T from 'three';
import {addCourtyardDressing, CourtyardPbrPack} from '../../src/candidates/offline-training-v1/render/courtyard-dressing.js';
import {bayCaptureSearch, wantsBay12} from '../../src/candidates/offline-training-v1/render/local-bay12.js';
import {CAMERAS} from '../../src/capture/cameras.js';
import {cameraPose} from '../../src/candidates/offline-training-v1/render/coordinates.js';
const loc={protocol:'http:',hostname:'127.0.0.1',hash:'#local-bay12-ink',search:bayCaptureSearch};
const track={geometry(){},material(){},texture(){}};
const meshes=(s:T.Scene)=>{const a:T.Mesh<T.BufferGeometry,T.MeshStandardMaterial>[]=[];s.traverse(o=>{if(o instanceof T.Mesh)a.push(o);});return a;};
const ink=['lintel','jamb'].map(name=>PNG.sync.read(readFileSync(new URL('../../public/art/bay12/'+name+'.png',import.meta.url))));
const idx=(u:string)=>u.endsWith('/lintel.png')?0:1;
const load=async (url:string)=>{assert.match(url,/^\/art\/bay12\/(lintel|jamb)\.png$/);return new T.Texture(ink[idx(url)] as unknown as HTMLImageElement);};
test('only the exact local observer starts two requests; ordinary and off-host dressing has no ink attribute',()=>{
  for(const v of [undefined,{...loc,protocol:'https:'},{...loc,hostname:'example.com'},{...loc,hash:'#local-other'},{...loc,search:''}]) assert.equal(wantsBay12(v),false);
  const s=new T.Scene();
  const b=addCourtyardDressing(s,track,{...loc,hostname:'example.com'},async()=>{throw Error('must not load');});
  assert.equal(b,undefined);assert.ok(meshes(s).every(m=>!m.geometry.hasAttribute('bay12UV')));
});
for(const mode of ['missing','size','dispose'] as const)test('original material remains untouched when '+mode,async()=>{
  const s=new T.Scene(),disposed:number[]=[]; let resume!:()=>void;
  const pending=new Promise<void>(done=>{resume=done;});
  const b=addCourtyardDressing(s,track,loc,async url=>{
    await pending;const i=idx(url);if(mode==='missing'&&i===1)throw Error('404');
    const t=await load(url);
    if(mode==='size'&&i===1)t.image={width:1,height:1} as HTMLImageElement;
    t.addEventListener('dispose',()=>disposed.push(i));return t;
  })!;
  if(mode==='dispose')b.dispose();resume();await b.ready;
  assert.equal(b.state,mode==='dispose'?'disposed':'fallback');
  assert.deepEqual(disposed.sort(),mode==='missing'?[0]:[0,1]);
  assert.ok(meshes(s).every(m=>!m.geometry.hasAttribute('bay12UV')));
});
test('actual merged Three constructor preserves geometry, calls and base PBR; sampler material consumes both PNGs',async t=>{
  const a=new T.Scene(),b=new T.Scene();
  addCourtyardDressing(a,track,{...loc,hash:''});
  const trial=addCourtyardDressing(b,track,loc,load)!;
  await trial.ready;assert.equal(trial.state,'ready');
  const ma=meshes(a),mb=meshes(b);
  assert.equal(ma.length,mb.length);
  for(let i=0;i<ma.length;i++){
    const ga=ma[i]!.geometry,gb=mb[i]!.geometry;
    for(const k of Object.keys(ga.attributes))assert.deepEqual(gb.getAttribute(k).array,ga.getAttribute(k).array);
    assert.deepEqual(ga.index,gb.index);assert.deepEqual(ma[i]!.material.type,mb[i]!.material.type);
  }
  const selected=mb.filter(m=>m.geometry.hasAttribute('bay12UV')); assert.equal(selected.length,1);
  const {geometry:g,material:m}=selected[0]!;assert.equal(m.userData.pbrRole,'concrete');
  const n=g.getAttribute('normal'),v=g.getAttribute('position'),uv=g.getAttribute('bay12UV'),counts=[0,0,0];
  for(let i=0;i<uv.count;i++){const id=uv.getZ(i);counts[id]!++;
    if(id){assert.equal(n.getZ(i),1);assert.ok(Math.abs(v.getZ(i)-(id===1?-16.98:-17.68))<.00001);}
  }
  assert.deepEqual(counts.slice(1),[6,6]);
  t.mock.method(T.TextureLoader.prototype,'loadAsync',async()=>new T.Texture());
  const pack=new CourtyardPbrPack();await pack.start({floor:new T.MeshStandardMaterial(),walls:[],scene:b,weapons:[],maxAnisotropy:4});
  assert.equal(pack.info.state,'ready');assert.ok(m.map && m.roughnessMap && m.normalMap);assert.equal(m.roughnessMap,m.aoMap);
  const base=m.map,norm=m.normalMap,orm=m.roughnessMap;
  const shader={vertexShader:T.ShaderLib.standard.vertexShader,fragmentShader:T.ShaderLib.standard.fragmentShader,uniforms:{} as Record<string,{value:T.Texture}>};
  m.onBeforeCompile(shader as unknown as Parameters<typeof m.onBeforeCompile>[0],{} as T.WebGLRenderer);
  assert.match(shader.vertexShader,/vBay12 = bay12UV/);
  assert.match(shader.fragmentShader,/gl_FrontFacing/);
  assert.match(shader.fragmentShader,/#include <map_fragment>[\s\S]*mix\(diffuseColor.rgb,ink.rgb,.90\*ink.a\)[\s\S]*#include <roughnessmap_fragment>/);
  assert.equal(shader.uniforms.uBayLintel!.value.image,ink[0]);assert.equal(shader.uniforms.uBayJamb!.value.image,ink[1]);
  assert.equal(shader.uniforms.uBayLintel!.value.colorSpace,T.SRGBColorSpace);
  trial.dispose();assert.equal(m.map,base);assert.equal(m.normalMap,norm);assert.equal(m.roughnessMap,orm);
  assert.equal(g.hasAttribute('bay12UV'),false);assert.doesNotMatch(m.customProgramCacheKey(),/bay12-r1/);pack.dispose();
});
test('two real-space observers: first visible dressing surfaces sampled against original PNG alpha',async()=>{
  const sources=['bfa0fc54a1cee7e5aa52832bb2d8f503477d0c065c02286a84a19b0c9afa2dcf','fb1bc387211e5451819d23ea7c10fc209baf02a6178829215ab29a6cef39ba21'];
  for(const [i,name] of ['lintel','jamb'].entries())assert.equal(createHash('sha256').update(readFileSync(new URL('../../public/art/bay12/'+name+'.png',import.meta.url))).digest('hex'),sources[i]);
  const s=new T.Scene(), trial=addCourtyardDressing(s,track,loc,load)!;await trial.ready;s.updateMatrixWorld(true);
  const cam=new T.PerspectiveCamera(CAMERAS['courtyard-gap'].fov,1280/720,.025,100);
  const ray=new T.Raycaster(), ndc=new T.Vector2(), tmp=new T.Vector3(), viewer=new T.Vector3(),intersect=new T.Vector3(),bary=new T.Vector3();
  type Facet={a:T.Vector3;b:T.Vector3;c:T.Vector3;uv:T.Vector3[];double:boolean;minX:number;maxX:number;minY:number;maxY:number};
  for(const view of ['wide','near'] as const){
    const c=CAMERAS['courtyard-gap'];cameraPose(cam,c.position,c.yaw,c.pitch);
    if(view==='near'){cam.position.set(3.75,1.62,-12.9);cam.lookAt(3.41,2.12,-17.14);}cam.updateMatrixWorld(true);
    const rect=view==='wide'?[728,284,871,345] as const:[478,275,791,412] as const;
    const [left,top,right,bottom]=rect;const tris:Facet[]=[];
    for(const m of meshes(s)){const p=m.geometry.getAttribute('position'),uv=m.geometry.getAttribute('bay12UV');
      assert.equal(m.geometry.index,null);
      for(let j=0;j<p.count;j+=3){const [a,b,c]=[0,1,2].map(i=>new T.Vector3().fromBufferAttribute(p,j+i).applyMatrix4(m.matrixWorld)) as [T.Vector3,T.Vector3,T.Vector3];
        const points=[a,b,c],depth=points.map(v=>-viewer.copy(v).applyMatrix4(cam.matrixWorldInverse).z);
        if(depth.every(z=>z<cam.near))continue;
        let minX=left as number,maxX=right as number,minY=top as number,maxY=bottom as number;
        if(depth.every(z=>z>cam.near)){const xy=points.map(v=>{tmp.copy(v).project(cam);return [640*(1+tmp.x),360*(1-tmp.y)] as const;});
          minX=Math.min(...xy.map(p=>p[0]));maxX=Math.max(...xy.map(p=>p[0]));
          minY=Math.min(...xy.map(p=>p[1]));maxY=Math.max(...xy.map(p=>p[1]));
          if(maxX<left||minX>right||maxY<top||minY>bottom)continue;
        }
        const coord=uv&&uv.getZ(j)>0?[0,1,2].map(i=>new T.Vector3().fromBufferAttribute(uv,j+i)):[];
        tris.push({a,b,c,uv:coord,double:m.material.side===T.DoubleSide,minX,maxX,minY,maxY});
      }
    }
    const inkPx=[0,0],visible=[0,0];
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){const sx=x+.5,sy=y+.5;
      ndc.set(sx/640-1,1-sy/360);ray.setFromCamera(ndc,cam);let nearest=Infinity,hit:Facet|undefined;const point=new T.Vector3();
      for(const f of tris){if(sx<f.minX||sx>f.maxX||sy<f.minY||sy>f.maxY||!ray.ray.intersectTriangle(f.a,f.b,f.c,!f.double,intersect))continue;
        const d=cam.position.distanceToSquared(intersect);if(d<nearest){nearest=d;hit=f;point.copy(intersect);}
      }
      if(!hit?.uv.length)continue;T.Triangle.getBarycoord(point,hit.a,hit.b,hit.c,bary);
      const v=new T.Vector3().addScaledVector(hit.uv[0]!,bary.x).addScaledVector(hit.uv[1]!,bary.y).addScaledVector(hit.uv[2]!,bary.z);
      if(v.x<0||v.y<0||v.x>=1||v.y>=1)continue;const i=Math.round(v.z)-1,im=ink[i]!;
      visible[i]!++;const tx=Math.floor(im.width*v.x),ty=im.height-1-Math.floor(im.height*v.y);
      if(im.data[(ty*im.width+tx)*4+3]!>127)inkPx[i]!++;
    }
    console.log('bay12 actual dressing / '+view,JSON.stringify({visible,inkPx}));
    const expected=view==='wide'?[377,24]:[1843,136];
    for(let i=0;i<2;i++)assert.ok(Math.abs(inkPx[i]!-expected[i]!)<=3,JSON.stringify({view,visible,inkPx,expected}));
  }
  trial.dispose();
});

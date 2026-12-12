import * as THREE from 'three';
import {EffectComposer} from 'three/addons/postprocessing/EffectComposer.js';
import {RenderPass} from 'three/addons/postprocessing/RenderPass.js';
import {SSAOPass} from 'three/addons/postprocessing/SSAOPass.js';
import {ShaderPass} from 'three/addons/postprocessing/ShaderPass.js';
import {OutputPass} from 'three/addons/postprocessing/OutputPass.js';
import {renderRole} from './lighting-style.js';

/** Fixed sampling, independent of the simulation/random stream and wall clock. */
export function aoKernel(count=16){
  return Array.from({length:count},(_,i)=>{
    const z=(i+.5)/count,angle=i*2.399963229728653;
    return new THREE.Vector3(Math.cos(angle)*Math.sqrt(1-z*z),Math.sin(angle)*Math.sqrt(1-z*z),z).multiplyScalar(.1+.9*((i+1)/count)**2);
  });
}

function isRenderable(o: THREE.Object3D): boolean {
  return Boolean((o as THREE.Mesh).isMesh || (o as THREE.Line).isLine || (o as THREE.Points).isPoints || (o as THREE.Sprite).isSprite);
}

function isDepthSkipMaterial(m: THREE.Material | undefined): boolean {
  return !m || m.depthWrite === false;
}

function isStandardDepthSafe(m: THREE.Material | undefined): boolean {
  return (
    m instanceof THREE.MeshStandardMaterial &&
    !m.transparent &&
    !m.alphaTest &&
    !m.alphaHash &&
    !m.displacementMap &&
    !m.clippingPlanes &&
    m.side === THREE.FrontSide &&
    m.depthWrite &&
    m.depthTest &&
    m.depthFunc === THREE.LessEqualDepth &&
    !m.polygonOffset &&
    !m.wireframe &&
    !m.stencilWrite &&
    (m.onBeforeCompile === THREE.Material.prototype.onBeforeCompile || m.userData?.standardDepthSafe === true)
  );
}

type AlphaDepthBucket = {
  key: string;
  material: THREE.MeshDepthMaterial;
  indices: number[];
};

export type LightingPostStats = {
  depthFastPath: boolean;
  pbrDepthDraws: number;
  opaqueDepthDraws: number;
  alphaDepthDraws: number;
  skippedDepthObjects: number;
  cacheRebuilds: number;
};

/** Only depth-writing world meshes occlude in SSAO; cached list avoids per-frame scene.traverse. */
class WorldAO extends SSAOPass {
  private hidden: THREE.Object3D[] = [];
  nonAoTargets: THREE.Object3D[] = [];
  _overrideVisibility(){
    for (let i = 0; i < this.nonAoTargets.length; i++) {
      const o = this.nonAoTargets[i]!;
      if (o.visible) {
        o.visible = false;
        this.hidden.push(o);
      }
    }
  }
  _restoreVisibility(){
    for (let i = 0; i < this.hidden.length; i++) this.hidden[i]!.visible = true;
    this.hidden.length = 0;
  }
}

export function createLightingPost(renderer:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.PerspectiveCamera){
  const target=new THREE.WebGLRenderTarget(1,1,{type:THREE.HalfFloatType,samples:4});
  class WorldBeauty extends RenderPass {
    override render(...args:Parameters<RenderPass['render']>){super.render(...args);args[0].shadowMap.autoUpdate=false;}
  }
  const composer=new EffectComposer(renderer,target),beauty=new WorldBeauty(scene,camera);
  const ao=new WorldAO(scene,camera,1,1,16);
  // Replace Three's random constructor samples before the first submitted frame.
  ao.kernel.splice(0,ao.kernel.length,...aoKernel());
  ao.noiseTexture.dispose();
  ao.noiseTexture=new THREE.DataTexture(new Float32Array([.13,-.71,.39,-.23,.89,.47,-.53,.07,-.37,.67,-.97,.31,.59,-.11,.79,-.43]),4,4,THREE.RedFormat,THREE.FloatType);
  ao.noiseTexture.wrapS=ao.noiseTexture.wrapT=THREE.RepeatWrapping;ao.noiseTexture.needsUpdate=true;
  ao.ssaoMaterial.uniforms['tNoise']!.value=ao.noiseTexture;
  ao.kernelRadius=1.05;ao.minDistance=.0006;ao.maxDistance=.026;
  const grade=new ShaderPass({
    uniforms:{tDiffuse:{value:null},uTexel:{value:new THREE.Vector2(1/1280,1/720)}},
    vertexShader:'varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader:`uniform sampler2D tDiffuse; uniform vec2 uTexel; varying vec2 vUv;
      vec3 hdrBloomTap(vec2 uv){
        vec3 s=texture2D(tDiffuse,uv).rgb;
        float lum=dot(s,vec3(.2126,.7152,.0722));
        return s*max(0.0,lum-1.18)/(lum+0.35);
      }
      void main(){
        vec4 source=texture2D(tDiffuse,vUv);vec3 c=source.rgb;
        vec2 r1=uTexel*2.5, r2=uTexel*6.0;
        vec3 bloom=(
          hdrBloomTap(vUv+vec2(r1.x,0.0))+hdrBloomTap(vUv-vec2(r1.x,0.0))+
          hdrBloomTap(vUv+vec2(0.0,r1.y))+hdrBloomTap(vUv-vec2(0.0,r1.y))+
          0.65*(hdrBloomTap(vUv+r2)+hdrBloomTap(vUv-r2)+hdrBloomTap(vUv+vec2(r2.x,-r2.y))+hdrBloomTap(vUv+vec2(-r2.x,r2.y)))
        )*0.075;
        c+=bloom;
        float l=dot(c,vec3(.2126,.7152,.0722));
        vec3 balance=mix(vec3(.95,1.0,1.025),vec3(1.025,1.0,.97),smoothstep(.04,.65,l));
        vec3 graded=max(c*balance,vec3(0.0));
        // Triangular Interleaved Gradient Noise dither breaks 8-bit sRGB sky/fog color banding
        float d1=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(0.06711056,0.00583715))));
        float d2=fract(52.9829189*fract(dot(gl_FragCoord.xy+vec2(19.0,37.0),vec2(0.06711056,0.00583715))));
        float tri=(d1+d2)-1.0;
        vec3 ditherAmp=max(graded*0.0045,vec3(0.0008));
        gl_FragColor=vec4(max(graded+vec3(tri)*ditherAmp,vec3(0.0)),source.a);}`
  });
  const output=new OutputPass();
  const depthOnly=new THREE.MeshDepthMaterial({colorWrite:false});
  const alphaDepthMaterials=new Map<string,THREE.MeshDepthMaterial>();
  for(const pass of [beauty,ao,grade,output])composer.addPass(pass);

  let disposed=false;
  let cacheDirty=true;
  let cachedRootCount=-1;

  const objects: THREE.Object3D[] = [];
  const savedVisible: boolean[] = [];
  const worldFlags: boolean[] = [];
  const opaqueDepthIndices: number[] = [];
  const alphaBuckets: AlphaDepthBucket[] = [];
  const fallbackDepthIndices: number[] = [];
  const fallbackMaterials: THREE.Material[] = [];
  const fallbackSavedColorWrite: boolean[] = [];
  let skippedDepthCount = 0;

  const stats: LightingPostStats = {
    depthFastPath: true,
    pbrDepthDraws: 0,
    opaqueDepthDraws: 0,
    alphaDepthDraws: 0,
    skippedDepthObjects: 0,
    cacheRebuilds: 0,
  };

  function getAlphaDepthMaterial(
    alphaMap: THREE.Texture | null,
    map: THREE.Texture | null,
    alphaTest: number,
    side: THREE.Side,
  ): { key: string; material: THREE.MeshDepthMaterial } {
    const key = `${alphaMap?.uuid ?? ''}:${map?.uuid ?? ''}:${alphaTest}:${side}`;
    let mat = alphaDepthMaterials.get(key);
    if (!mat) {
      mat = new THREE.MeshDepthMaterial({
        colorWrite: false,
        alphaMap,
        map,
        alphaTest,
        side,
      });
      alphaDepthMaterials.set(key, mat);
    }
    return { key, material: mat };
  }

  function rebuildCache() {
    cacheDirty = false;
    cachedRootCount = scene.children.length;
    stats.cacheRebuilds++;

    objects.length = 0;
    savedVisible.length = 0;
    worldFlags.length = 0;
    opaqueDepthIndices.length = 0;
    alphaBuckets.length = 0;
    fallbackDepthIndices.length = 0;
    fallbackMaterials.length = 0;
    fallbackSavedColorWrite.length = 0;
    ao.nonAoTargets.length = 0;
    skippedDepthCount = 0;

    const fallbackMatSet = new Set<THREE.Material>();

    scene.traverse(object => {
      if (!isRenderable(object)) return;
      const index = objects.length;
      const world = renderRole(object) === 'world';
      objects.push(object);
      savedVisible.push(object.visible);
      worldFlags.push(world);

      if (!world) {
        ao.nonAoTargets.push(object);
        return;
      }

      if (!(object as THREE.Mesh).isMesh) {
        ao.nonAoTargets.push(object);
        skippedDepthCount++;
        return;
      }

      const mesh = object as THREE.Mesh;
      const rawMat = mesh.material;
      const mats = Array.isArray(rawMat) ? rawMat : [rawMat];

      // Transparent decals / sky domes with depthWrite === false skip both SSAO normal buffer and depth rebuild.
      if (mats.every(isDepthSkipMaterial)) {
        ao.nonAoTargets.push(object);
        skippedDepthCount++;
        return;
      }

      // Standard opaque meshes (including fragment-only AI/groundWear shaders) share one MeshDepthMaterial pass.
      if (!mesh.customDepthMaterial && mats.every(isStandardDepthSafe)) {
        opaqueDepthIndices.push(index);
        return;
      }

      // Alpha-tested foliage meshes with customDepthMaterial (leafDepth) or single-material alpha cutout.
      const customDepth = mesh.customDepthMaterial;
      if (customDepth instanceof THREE.MeshDepthMaterial && customDepth.alphaTest > 0) {
        const entry = getAlphaDepthMaterial(customDepth.alphaMap, customDepth.map, customDepth.alphaTest, customDepth.side);
        let bucket = alphaBuckets.find(b => b.key === entry.key);
        if (!bucket) {
          bucket = { key: entry.key, material: entry.material, indices: [] };
          alphaBuckets.push(bucket);
        }
        bucket.indices.push(index);
        return;
      }

      if (
        mats.length === 1 &&
        mats[0] instanceof THREE.MeshStandardMaterial &&
        !mats[0].transparent &&
        mats[0].alphaTest > 0 &&
        mats[0].depthWrite &&
        !mats[0].displacementMap &&
        mats[0].onBeforeCompile === THREE.Material.prototype.onBeforeCompile
      ) {
        const m = mats[0];
        const entry = getAlphaDepthMaterial(m.alphaMap, m.map, m.alphaTest, m.side);
        let bucket = alphaBuckets.find(b => b.key === entry.key);
        if (!bucket) {
          bucket = { key: entry.key, material: entry.material, indices: [] };
          alphaBuckets.push(bucket);
        }
        bucket.indices.push(index);
        return;
      }

      // Exotic vertex-displaced / custom-shader depth writers only.
      fallbackDepthIndices.push(index);
      for (let i = 0; i < mats.length; i++) {
        const m = mats[i];
        if (m && !fallbackMatSet.has(m)) {
          fallbackMatSet.add(m);
          fallbackMaterials.push(m);
          fallbackSavedColorWrite.push(m.colorWrite);
        }
      }
    });
  }

  function renderLayers(){
    if (cacheDirty || scene.children.length !== cachedRootCount) rebuildCache();

    const count = objects.length;
    for (let i = 0; i < count; i++) savedVisible[i] = objects[i]!.visible;

    const background=scene.background,autoClear=renderer.autoClear,shadowUpdate=renderer.shadowMap.autoUpdate,override=scene.overrideMaterial;
    try{
      for (let i = 0; i < count; i++) objects[i]!.visible = savedVisible[i]! && worldFlags[i]!;
      composer.render(0);

      // Rebuild world depth on the default framebuffer without a second full-scene PBR pass:
      // 1) depthWrite === false decals/sky are skipped completely;
      // 2) standardDepthSafe opaque geometry uses lightweight depthOnly (MeshDepthMaterial);
      // 3) alphaTest foliage uses lightweight alpha-masked leafDepth (MeshDepthMaterial).
      scene.background=null;renderer.autoClear=false;renderer.shadowMap.autoUpdate=false;
      renderer.setRenderTarget(null);renderer.clearDepth();

      for (let i = 0; i < count; i++) objects[i]!.visible = false;

      let opaqueDraws = 0;
      for (let i = 0; i < opaqueDepthIndices.length; i++) {
        const idx = opaqueDepthIndices[i]!;
        if (savedVisible[idx]) {
          objects[idx]!.visible = true;
          opaqueDraws++;
        }
      }
      if (opaqueDraws > 0) {
        scene.overrideMaterial = depthOnly;
        renderer.render(scene, camera);
        for (let i = 0; i < opaqueDepthIndices.length; i++) objects[opaqueDepthIndices[i]!]!.visible = false;
      }

      let alphaDraws = 0;
      for (let b = 0; b < alphaBuckets.length; b++) {
        const bucket = alphaBuckets[b]!;
        let bucketDraws = 0;
        for (let i = 0; i < bucket.indices.length; i++) {
          const idx = bucket.indices[i]!;
          if (savedVisible[idx]) {
            objects[idx]!.visible = true;
            bucketDraws++;
          }
        }
        if (bucketDraws > 0) {
          alphaDraws += bucketDraws;
          scene.overrideMaterial = bucket.material;
          renderer.render(scene, camera);
          for (let i = 0; i < bucket.indices.length; i++) objects[bucket.indices[i]!]!.visible = false;
        }
      }

      let pbrDepthDraws = 0;
      if (fallbackDepthIndices.length > 0) {
        for (let i = 0; i < fallbackDepthIndices.length; i++) {
          const idx = fallbackDepthIndices[i]!;
          if (savedVisible[idx]) {
            objects[idx]!.visible = true;
            pbrDepthDraws++;
          }
        }
        if (pbrDepthDraws > 0) {
          scene.overrideMaterial = override;
          for (let i = 0; i < fallbackMaterials.length; i++) {
            const m = fallbackMaterials[i]!;
            fallbackSavedColorWrite[i] = m.colorWrite;
            m.colorWrite = false;
          }
          renderer.render(scene, camera);
          for (let i = 0; i < fallbackMaterials.length; i++) fallbackMaterials[i]!.colorWrite = fallbackSavedColorWrite[i]!;
          for (let i = 0; i < fallbackDepthIndices.length; i++) objects[fallbackDepthIndices[i]!]!.visible = false;
        }
      }

      stats.depthFastPath = pbrDepthDraws === 0;
      stats.pbrDepthDraws = pbrDepthDraws;
      stats.opaqueDepthDraws = opaqueDraws;
      stats.alphaDepthDraws = alphaDraws;
      stats.skippedDepthObjects = skippedDepthCount;

      scene.overrideMaterial = override;
      // Render cues in their original shader/toneMapped/depth semantics. Neither
      // the world AO nor the world color grade is multiplied into their pixels.
      for (let i = 0; i < count; i++) objects[i]!.visible = savedVisible[i]! && !worldFlags[i]!;
      renderer.render(scene, camera);
    }finally{
      for (let i = 0; i < fallbackMaterials.length; i++) fallbackMaterials[i]!.colorWrite = fallbackSavedColorWrite[i]!;
      for (let i = 0; i < count; i++) objects[i]!.visible = savedVisible[i]!;
      scene.overrideMaterial=override;scene.background=background;renderer.autoClear=autoClear;renderer.shadowMap.autoUpdate=shadowUpdate;
    }
  }
  return {
    stats,
    invalidate(){cacheDirty=true;},
    resize(width:number,height:number,pixelRatio:number){composer.setPixelRatio(pixelRatio);composer.setSize(width,height);const pw=Math.max(1,Math.floor(width*pixelRatio)),ph=Math.max(1,Math.floor(height*pixelRatio));(grade.uniforms['uTexel']!.value as THREE.Vector2).set(1/pw,1/ph);ao.setSize(Math.max(1,Math.floor(pw/2)),Math.max(1,Math.floor(ph/2)));},
    render(){
      ao.ssaoMaterial.uniforms['cameraProjectionMatrix']!.value.copy(camera.projectionMatrix);
      ao.ssaoMaterial.uniforms['cameraInverseProjectionMatrix']!.value.copy(camera.projectionMatrixInverse);
      renderLayers();
    },
    dispose(){
      if(disposed)return;
      disposed=true;
      depthOnly.dispose();
      for(const mat of alphaDepthMaterials.values())mat.dispose();
      alphaDepthMaterials.clear();
      ao.ssaoMaterial.dispose();
      ao.noiseTexture.dispose();
      for(const pass of [beauty,ao,grade,output])pass.dispose();
      composer.dispose();
    }
  };
}

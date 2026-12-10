import * as THREE from 'three';
import { KIT } from './environment-kit.js';

export const FULL_MATERIALS_ID = 'ai-courtyard-full-v1';
export function fullAiMaterialsEnabled(search: string) {
  const p = new URLSearchParams(search);
  return p.getAll('materials').length === 1 && p.get('materials') === FULL_MATERIALS_ID &&
    p.getAll('environment').length === 1 && p.get('environment') === KIT.id;
}
export type KitSurface = { id: string; mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> };
export type PbrWallDetailMaps = {
  normalMap: THREE.Texture;
  ormMap: THREE.Texture;
  normalScale?: number;
};

const neutralNormalTex = (() => {
  const t = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
})();
const neutralOrmTex = (() => {
  const t = new THREE.DataTexture(new Uint8Array([240, 200, 0, 255]), 1, 1);
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  return t;
})();

export function atlasBaseColor(id: string) { return id.endsWith('-cover') ? 0x9aaba8 : KIT.plaster; }

/** Separate side-band attributes: authored atlas UVs, vertex colors and triangles never change. */
export function surfaceAttributes(mesh: THREE.Mesh, vertexPalette: boolean) {
  mesh.updateWorldMatrix(true, false);
  const g = mesh.geometry, p = g.getAttribute('position'), n = g.getAttribute('normal'), c = g.getAttribute('color');
  if (!p || !n || (vertexPalette && !c)) throw Error('ai-surface-contract');
  const uv = new Float32Array(p.count * 2), mask = new Float32Array(p.count);
  const origin = new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld);
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const point = new THREE.Vector3(), normal = new THREE.Vector3(), plaster = new THREE.Color(KIT.plaster);
  for (let i = 0; i < p.count; i++) {
    point.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).sub(origin);
    normal.fromBufferAttribute(n, i).applyMatrix3(normalMatrix).normalize();
    uv[i * 2] = (Math.abs(normal.x) > Math.abs(normal.z) ? point.z : point.x) / 4;
    uv[i * 2 + 1] = point.y / 4;
    const vertical = Math.abs(normal.y) < .7;
    const isPlaster = !vertexPalette || Math.hypot(c!.getX(i) - plaster.r, c!.getY(i) - plaster.g, c!.getZ(i) - plaster.b) < .005;
    mask[i] = vertical && isPlaster ? 1 : 0;
  }
  return { uv: new THREE.BufferAttribute(uv, 2), mask: new THREE.BufferAttribute(mask, 1), eligibleVertices: mask.reduce((a, b) => a + b, 0) };
}

export function attachPbrWallDetail(material: THREE.MeshStandardMaterial, detail: PbrWallDetailMaps | null) {
  if (detail) {
    material.userData.pbrWallDetail = detail;
  } else {
    delete material.userData.pbrWallDetail;
  }
  const liveUniforms = material.userData.aiPbrUniforms as Record<string, { value: unknown }> | undefined;
  if (liveUniforms) {
    liveUniforms.aiPlasterNormal!.value = detail ? detail.normalMap : neutralNormalTex;
    liveUniforms.aiPlasterOrm!.value = detail ? detail.ormMap : neutralOrmTex;
    liveUniforms.aiPbrScale!.value = detail ? (detail.normalScale ?? 0.94) : 0.0;
  } else {
    material.needsUpdate = true;
  }
}

export function bindSurface(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>, texture: THREE.Texture, kind: 'atlas' | 'vertex', baseColor: number = KIT.plaster) {
  const { uv, mask, eligibleVertices } = surfaceAttributes(mesh, kind === 'vertex');
  if (!eligibleVertices) throw Error('ai-surface-empty');
  const geometry = mesh.geometry, material = mesh.material;
  const oldUV = geometry.getAttribute('aiSurfaceUv'), oldMask = geometry.getAttribute('aiSurfaceMask');
  const oldHook = material.onBeforeCompile, oldKey = material.customProgramCacheKey;
  const hadDepthSafe = Object.prototype.hasOwnProperty.call(material.userData, 'standardDepthSafe');
  const oldDepthSafe = material.userData.standardDepthSafe;
  geometry.setAttribute('aiSurfaceUv', uv); geometry.setAttribute('aiSurfaceMask', mask);
  // Only fragment albedo/normal/roughness/AO are modulated; vertex clip positions remain identical for depth-only fast path.
  material.userData.standardDepthSafe = true;
  material.onBeforeCompile = (shader, renderer) => {
    oldHook.call(material, shader, renderer);
    const detail = material.userData.pbrWallDetail as PbrWallDetailMaps | undefined;
    shader.uniforms.aiPlaster = { value: texture };
    shader.uniforms.aiOriginalPlaster = { value: new THREE.Color(baseColor) };
    shader.uniforms.aiPlasterNormal = { value: detail ? detail.normalMap : neutralNormalTex };
    shader.uniforms.aiPlasterOrm = { value: detail ? detail.ormMap : neutralOrmTex };
    shader.uniforms.aiPbrScale = { value: detail ? (detail.normalScale ?? 0.94) : 0.0 };
    material.userData.aiPbrUniforms = shader.uniforms;

    shader.vertexShader = 'attribute vec2 aiSurfaceUv; attribute float aiSurfaceMask; varying vec2 vAiSurfaceUv; varying float vAiSurfaceMask;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvAiSurfaceUv=aiSurfaceUv; vAiSurfaceMask=aiSurfaceMask;');

    shader.fragmentShader = [
      'uniform sampler2D aiPlaster;',
      'uniform vec3 aiOriginalPlaster;',
      'uniform sampler2D aiPlasterNormal;',
      'uniform sampler2D aiPlasterOrm;',
      'uniform float aiPbrScale;',
      'varying vec2 vAiSurfaceUv;',
      'varying float vAiSurfaceMask;',
      'float vAiPlasterWeight = 0.0;',
      'vec3 perturbAiWallNormal(vec3 surfNorm, vec3 viewPos, vec2 pbrUv, float scale) {',
      '  vec3 q0 = dFdx(viewPos);',
      '  vec3 q1 = dFdy(viewPos);',
      '  vec2 st0 = dFdx(pbrUv);',
      '  vec2 st1 = dFdy(pbrUv);',
      '  vec3 N = normalize(surfNorm);',
      '  vec3 q1perp = cross(q1, N);',
      '  vec3 q0perp = cross(N, q0);',
      '  vec3 T = q1perp * st0.x + q0perp * st1.x;',
      '  vec3 B = q1perp * st0.y + q0perp * st1.y;',
      '  float det = max(dot(T, T), dot(B, B));',
      '  if (det <= 1e-10) return N;',
      '  float invDet = inversesqrt(det);',
      '  vec3 mapMacro = texture2D(aiPlasterNormal, pbrUv).xyz * 2.0 - 1.0;',
      '  vec3 mapMicro = texture2D(aiPlasterNormal, pbrUv * 3.5 + vec2(0.17, 0.31)).xyz * 2.0 - 1.0;',
      '  vec3 mapN = normalize(vec3(mapMacro.xy + mapMicro.xy * 0.55, mapMacro.z));',
      '  mapN.xy *= scale;',
      '  return normalize(T * (mapN.x * invDet) + B * (mapN.y * invDet) + N * mapN.z);',
      '}',
      shader.fragmentShader,
    ].join('\n');

    if (kind === 'atlas') {
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
#ifdef USE_MAP
vec4 sampledDiffuseColor=texture2D(map,vMapUv);
float plasterMask=(1.0-smoothstep(0.01,0.04,distance(sampledDiffuseColor.rgb,aiOriginalPlaster)))*vAiSurfaceMask;
vec3 concreteMacro=texture2D(aiPlaster,vAiSurfaceUv).rgb;
vec3 concreteMicro=texture2D(aiPlaster,vAiSurfaceUv*3.5+vec2(0.17,0.31)).rgb;
vec3 concreteTex=clamp(concreteMacro*(0.76+concreteMicro*0.48),0.0,1.0);
if (aiPbrScale > 0.001) {
  // Dual-scale crisp board-formed architectural concrete (zero 124x124 blurry wall stickers, zero smeared olive dado)
  if (vAiSurfaceMask > 0.5) {
    float worldX = vAiSurfaceUv.x * 4.0;
    float worldY = vAiSurfaceUv.y * 4.0 + 1.7;
    float baySeam = min(fract(worldX * 0.5), 1.0 - fract(worldX * 0.5));
    float seamGroove = 1.0 - 0.34 * (1.0 - smoothstep(0.0025, 0.009, baySeam));
    float dadoGroove = 1.0 - 0.30 * (1.0 - smoothstep(0.003, 0.012, abs(worldY - 0.76)));
    float dadoLower = 1.0 - smoothstep(0.755, 0.765, worldY);
    float stripeMask = smoothstep(0.78, 0.786, worldY) * (1.0 - smoothstep(0.818, 0.824, worldY));
    vec3 archCol = concreteTex * seamGroove * dadoGroove;
    archCol = mix(archCol, archCol * vec3(0.78, 0.79, 0.80), dadoLower);
    archCol = mix(archCol, concreteTex * vec3(1.18, 0.80, 0.36), stripeMask * 0.78);
    sampledDiffuseColor.rgb = archCol;
    vAiPlasterWeight = 1.0;
  } else {
    sampledDiffuseColor.rgb = concreteTex * vec3(0.76, 0.78, 0.77);
    vAiPlasterWeight = 0.75;
  }
} else {
  vAiPlasterWeight=plasterMask;
  sampledDiffuseColor.rgb=mix(sampledDiffuseColor.rgb,concreteMacro,plasterMask);
}
diffuseColor*=sampledDiffuseColor;
#endif`);
    } else {
      shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
#if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
// Replace the plaster vertex tint, rather than multiply it by another albedo.
vec3 aiVertexColor=mix(vColor.rgb,texture2D(aiPlaster,vAiSurfaceUv).rgb,vAiSurfaceMask);
if (aiPbrScale > 0.001) {
  vec3 aiMicro=texture2D(aiPlaster,vAiSurfaceUv*3.5+vec2(0.17,0.31)).rgb;
  vAiPlasterWeight=max(vAiSurfaceMask,0.72);
  aiVertexColor=clamp(aiVertexColor*(0.76+aiMicro*0.48),0.0,1.0);
} else {
  vAiPlasterWeight=vAiSurfaceMask;
}
diffuseColor.rgb*=aiVertexColor;
#ifdef USE_COLOR_ALPHA
diffuseColor.a*=vColor.a;
#endif
#endif`);
    }

    shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
#include <roughnessmap_fragment>
if (aiPbrScale > 0.001 && vAiPlasterWeight > 0.01) {
  float aiRoughSample = clamp(texture2D(aiPlasterOrm, vAiSurfaceUv).g, 0.34, 0.97);
  roughnessFactor = mix(roughnessFactor, aiRoughSample, vAiPlasterWeight);
}`);

    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `
#include <normal_fragment_maps>
if (aiPbrScale > 0.001 && vAiPlasterWeight > 0.01) {
  normal = perturbAiWallNormal(normal, -vViewPosition, vAiSurfaceUv, aiPbrScale * vAiPlasterWeight);
}`);

    shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `
#include <aomap_fragment>
if (aiPbrScale > 0.001 && vAiPlasterWeight > 0.01) {
  float aiAoSample = mix(1.0, texture2D(aiPlasterOrm, vAiSurfaceUv).r, 0.72 * vAiPlasterWeight);
  reflectedLight.indirectDiffuse *= aiAoSample;
}`);
  };
  material.customProgramCacheKey = () => FULL_MATERIALS_ID + ':' + kind;
  material.needsUpdate = true;
  let restored = false;
  return { eligibleVertices, restore() {
    if (restored) return; restored = true;
    delete material.userData.aiPbrUniforms;
    material.onBeforeCompile = oldHook; material.customProgramCacheKey = oldKey; material.needsUpdate = true;
    if (hadDepthSafe) material.userData.standardDepthSafe = oldDepthSafe; else delete material.userData.standardDepthSafe;
    if (oldUV) geometry.setAttribute('aiSurfaceUv', oldUV); else geometry.deleteAttribute('aiSurfaceUv');
    if (oldMask) geometry.setAttribute('aiSurfaceMask', oldMask); else geometry.deleteAttribute('aiSurfaceMask');
  } };
}

import * as THREE from 'three';
import { createSculptedRevealBracketGeometry } from './courtyard-sculpted-fixtures.js';
import type { ShotEffect } from './feedback.js';
import { SECOND, type Actor, type GameState } from '../sim/types.js';

export const MAX_TRACERS = 16;
export const MAX_SPARKS = 64;
export const MAX_DECALS = 24;
export const MAX_SHELLS = 24;
export const MAX_WORLD_FLASHES = 8;

// Preallocated module-level scratch math objects: zero per-frame heap allocations in View.render().
const scratchMat4 = new THREE.Matrix4();
const scratchPos = new THREE.Vector3();
const scratchEnd = new THREE.Vector3();
const scratchDir = new THREE.Vector3();
const scratchPerpA = new THREE.Vector3();
const scratchPerpB = new THREE.Vector3();
const scratchScale = new THREE.Vector3(1, 1, 1);
const scratchQuat = new THREE.Quaternion();
const scratchEuler = new THREE.Euler();
const scratchForward = new THREE.Vector3(0, 0, 1);
const scratchUp = new THREE.Vector3(0, 1, 0);
const scratchAltUp = new THREE.Vector3(1, 0, 0);
const scratchColor = new THREE.Color();

function actorIdHash(id: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < id.length; i++) {
    h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  }
  return h;
}

/**
 * Continuous Beer-Lambert optical-depth + 3D multi-octave tri-sine volumetric tactical smoke shader.
 * Eliminates flat inner-sphere color seams and outer translucent rim rings while staying
 * 100% deterministic under `state.time` so paused / tick-0 frames remain bit-identical.
 */
export function createVolumetricSmokeMaterial(densityScale = 1.12): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.88 },
      uDensity: { value: densityScale },
      uTint: { value: new THREE.Vector3(0.84, 0.89, 0.90) },
      uShade: { value: new THREE.Vector3(0.24, 0.34, 0.40) },
    },
    vertexShader: `
      uniform float uTime;
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vViewDist;
      varying float vMacroBillow;
      void main() {
        float w1 = sin(position.x * 2.9 + uTime * 1.25) * cos(position.z * 2.7 - uTime * 0.95);
        float w2 = sin(position.y * 4.2 + position.x * 2.6 + uTime * 1.55);
        float w3 = cos(position.z * 5.6 - position.y * 3.1 + uTime * 1.10);
        float w4 = sin((position.x - position.z) * 7.2 + position.y * 5.4 - uTime * 1.4);
        float wave = 0.44 * w1 + 0.28 * w2 + 0.18 * w3 + 0.10 * w4;
        vMacroBillow = 0.5 + 0.44 * wave;
        vec3 displaced = position + normal * (wave * 0.215);
        vLocalPos = displaced;
        vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vec4 mvPos = viewMatrix * worldPos;
        vViewDist = length(mvPos.xyz);
        vViewNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform float uDensity;
      uniform vec3 uTint;
      uniform vec3 uShade;
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vViewDist;
      varying float vMacroBillow;

      float triNoise(vec3 p) {
        return dot(sin(p), cos(p.yzx));
      }

      float billowField(vec3 p, vec3 flow) {
        float n1 = triNoise(p * 2.8 + flow);
        float n2 = triNoise(p * 6.1 - flow * 1.35);
        float n3 = triNoise(p * 12.2 + flow * 1.85);
        return smoothstep(-1.55, 1.55, n1) * 0.54
             + smoothstep(-1.40, 1.45, n2) * 0.30
             + smoothstep(-1.30, 1.30, n3) * 0.16;
      }

      void main() {
        vec3 flow = vec3(uTime * 0.28, -uTime * 0.38, uTime * 0.22);
        float puff = billowField(vLocalPos, flow);
        float worldPuff = billowField(vWorldPos * 0.72, flow * 0.85);
        float fineWisp = billowField(vWorldPos * 1.95, -flow * 1.35);
        float eps = 0.085;
        vec3 grad = vec3(
          billowField(vLocalPos + vec3(eps, 0.0, 0.0), flow) - puff,
          billowField(vLocalPos + vec3(0.0, eps, 0.0), flow) - puff,
          billowField(vLocalPos + vec3(0.0, 0.0, eps), flow) - puff
        ) / eps;
        float billow = clamp(vMacroBillow * 0.28 + puff * 0.42 + worldPuff * 0.30, 0.0, 1.0);
        float creviceAO = pow(smoothstep(0.16, 0.88, billow), 1.45);

        float ndv = clamp(dot(normalize(vViewNormal), normalize(vViewDir)), 0.0, 1.0);
        // Multi-octave FBM-eroded cumulus silhouette: soft feathery outer vapor with solid sight-blocking core
        float rimZone = 1.0 - smoothstep(0.10, 0.58, ndv);
        float edgeNoise = (worldPuff - 0.5) * 0.68 + (fineWisp - 0.5) * 0.34;
        float wispMask = smoothstep(0.05, 0.52, pow(ndv, 1.12) + edgeNoise * 0.42 * rimZone);
        if (wispMask < 0.025) discard;
        float centerFill = smoothstep(0.16, 0.54, ndv);
        float density = clamp(0.76 + 0.44 * billow, 0.48, 1.34) * uDensity;
        float opticalDepth = (0.52 + 0.48 * pow(ndv, 0.92)) * density * wispMask;
        float beerLambert = 1.0 - exp(-3.25 * opticalDepth);
        float wispEdge = mix(wispMask * beerLambert, 1.0, centerFill * 0.68);
        float groundSoft = smoothstep(0.01, 0.40, vWorldPos.y);
        float nearCameraSoft = smoothstep(0.16, 0.58, vViewDist);

        // Align directional solar scattering with courtyard sun (18, 21, 16)
        vec3 sunDir = normalize(vec3(0.5633, 0.6572, 0.5007));
        vec3 billowNormal = normalize(normalize(vWorldNormal) - grad * 0.84);
        float lobeSun = clamp(dot(billowNormal, sunDir) * 0.5 + 0.5, 0.0, 1.0);
        float forwardScatter = pow(clamp(dot(-normalize(vViewDir), sunDir), 0.0, 1.0), 4.0) * rimZone * 0.28;
        float skyHemi = clamp(billowNormal.y * 0.56 + 0.46, 0.0, 1.0);
        float puffCrest = smoothstep(0.22, 0.84, billow);
        float verticalShade = smoothstep(0.10, 1.65, vWorldPos.y);
        float lightMix = clamp(
          lobeSun * 0.40 + skyHemi * 0.26 + puffCrest * 0.24 + verticalShade * 0.14 - (1.0 - creviceAO) * 0.22,
          0.0,
          1.0
        );

        vec3 deepCrevice = mix(uShade * 0.92, uTint * 0.54, 0.28);
        vec3 midBody = mix(uShade * 1.18, uTint * 0.94, smoothstep(0.14, 0.72, lightMix));
        vec3 crown = min(vec3(0.98, 0.96, 0.92), uTint * 1.08 + vec3(0.10, 0.08, 0.04));
        vec3 col = mix(deepCrevice, midBody, smoothstep(0.08, 0.52, lightMix));
        col = mix(col, crown, smoothstep(0.54, 0.88, lightMix) * smoothstep(0.34, 0.80, lobeSun));
        col += vec3(1.0, 0.90, 0.72) * forwardScatter;
        float depthHaze = smoothstep(3.5, 16.0, vViewDist);
        col = mix(col, mix(uShade * 1.15, uTint * 0.88, 0.55), depthHaze * 0.30);

        float alpha = clamp(uOpacity * wispEdge * groundSoft * nearCameraSoft, 0.0, 0.97);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Single-draw 26-puff camera-billboarded soft volumetric cumulus smoke cloud.
 * Expands view-facing vapor sprites in the vertex shader with multi-octave FBM radial erosion,
 * warm sunlit upper scattering, cool shadow base, and smooth ground/wall depth feathering
 * (zero polygonal rock-blob silhouettes and zero per-frame CPU heap allocations).
 */
export function createSoftSmokeCloudGeometry(): THREE.BufferGeometry {
  const puffs: ReadonlyArray<readonly [number, number, number, number, number]> = [
    // [x, y, z, radius, seed] in unit smoke-sphere space (scaled by s.radius * s.scale)
    [0.00, 0.06, 0.00, 0.76, 0.11],
    [-0.36, 0.02, 0.24, 0.66, 1.37],
    [0.38, 0.04, -0.22, 0.66, 2.63],
    [-0.24, 0.05, -0.36, 0.65, 3.89],
    [0.26, 0.03, 0.36, 0.65, 5.17],
    [0.00, 0.36, 0.04, 0.64, 6.41],
    [-0.48, -0.10, -0.06, 0.58, 7.73],
    [0.48, -0.08, 0.08, 0.58, 8.97],
    [0.06, -0.10, -0.48, 0.58, 10.21],
    [-0.08, -0.09, 0.48, 0.58, 11.49],
    [-0.30, 0.30, 0.22, 0.56, 12.83],
    [0.32, 0.28, 0.20, 0.56, 14.09],
    [-0.28, 0.29, -0.24, 0.56, 15.31],
    [0.28, 0.31, -0.24, 0.56, 16.67],
    [0.02, 0.52, -0.04, 0.50, 17.93],
    [-0.56, 0.10, 0.26, 0.50, 19.19],
    [0.56, 0.12, -0.24, 0.50, 20.47],
    [-0.24, 0.12, 0.56, 0.50, 21.71],
    [0.22, 0.10, -0.56, 0.50, 22.99],
    [-0.52, 0.08, -0.32, 0.48, 24.23],
    [0.50, 0.09, 0.34, 0.48, 25.51],
    [-0.18, 0.44, 0.28, 0.46, 26.77],
    [0.20, 0.42, -0.26, 0.46, 28.03],
    [0.00, -0.16, 0.00, 0.68, 29.31],
  ];
  const n = puffs.length;
  const pos = new Float32Array(n * 4 * 3);
  const uv = new Float32Array(n * 4 * 2);
  const meta = new Float32Array(n * 4 * 2);
  const idx = new Uint16Array(n * 6);
  const corners: ReadonlyArray<readonly [number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];
  for (let i = 0; i < n; i++) {
    const [cx, cy, cz, rad, seed] = puffs[i]!;
    for (let c = 0; c < 4; c++) {
      const v = i * 4 + c;
      pos[v * 3] = cx;
      pos[v * 3 + 1] = cy;
      pos[v * 3 + 2] = cz;
      uv[v * 2] = corners[c]![0];
      uv[v * 2 + 1] = corners[c]![1];
      meta[v * 2] = rad;
      meta[v * 2 + 1] = seed;
    }
    const b = i * 4;
    idx[i * 6] = b; idx[i * 6 + 1] = b + 1; idx[i * 6 + 2] = b + 2;
    idx[i * 6 + 3] = b; idx[i * 6 + 4] = b + 2; idx[i * 6 + 5] = b + 3;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('aPuffMeta', new THREE.BufferAttribute(meta, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.15, 0), 1.65);
  return geo;
}

export function createSoftSmokeCloudMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.90 },
      uTint: { value: new THREE.Vector3(0.87, 0.90, 0.91) },
      uShade: { value: new THREE.Vector3(0.36, 0.42, 0.47) },
    },
    vertexShader: `
      attribute vec2 aPuffMeta;
      uniform float uTime;
      varying vec2 vUv;
      varying float vSeed;
      varying float vWorldY;
      varying float vHeightNorm;
      varying float vViewDist;
      void main() {
        vUv = uv;
        float puffRad = aPuffMeta.x;
        vSeed = aPuffMeta.y;
        vec3 drift = vec3(
          sin(uTime * 0.55 + vSeed * 1.7) * 0.055,
          cos(uTime * 0.45 + vSeed * 2.1) * 0.045,
          sin(uTime * 0.50 - vSeed * 1.3) * 0.055
        );
        vec3 localCenter = position + drift;
        vHeightNorm = clamp(localCenter.y + 0.45, 0.0, 1.2);
        vec4 worldCenter = modelMatrix * vec4(localCenter, 1.0);
        float worldScale = length(modelMatrix[0].xyz);
        vec4 mvCenter = viewMatrix * worldCenter;
        float spin = vSeed * 2.4 + uTime * (0.10 * sin(vSeed));
        float cs = cos(spin), sn = sin(spin);
        vec2 quad = (uv - 0.5) * 2.0;
        vec2 rotQuad = vec2(quad.x * cs - quad.y * sn, quad.x * sn + quad.y * cs);
        vec2 offsetView = rotQuad * (puffRad * worldScale);
        mvCenter.xy += offsetView;
        vViewDist = length(mvCenter.xyz);
        // Approximate fragment world Y for smooth soft floor contact fade
        vWorldY = worldCenter.y + quad.y * (puffRad * worldScale * 0.72);
        gl_Position = projectionMatrix * mvCenter;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uTint;
      uniform vec3 uShade;
      varying vec2 vUv;
      varying float vSeed;
      varying float vWorldY;
      varying float vHeightNorm;
      varying float vViewDist;

      float hash21(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.23);
        return fract(p.x * p.y);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
          mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      float fbm(vec2 p) {
        float s = 0.0, a = 0.52;
        mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
        for (int i = 0; i < 4; i++) {
          s += a * vnoise(p);
          p = m * p * 2.05 + vec2(3.7, 1.9);
          a *= 0.5;
        }
        return s;
      }
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 0.99) discard;
        vec2 flow = vec2(uTime * 0.14, -uTime * 0.18) + vec2(vSeed * 3.1, vSeed * 1.7);
        float nMacro = fbm(p * 1.85 + flow);
        float nFine = fbm(p * 4.30 - flow * 1.4);
        float nDetail = nMacro * 0.68 + nFine * 0.32;

        // Soft feathery Gaussian + FBM-eroded outer wisps (zero hard polygon edges!)
        float radial = 1.0 - smoothstep(0.14, 0.96, r + (nDetail - 0.50) * 0.46);
        float gaussian = exp(-r * r * 2.35);
        float density = clamp(mix(radial, gaussian, 0.42) * (0.68 + 0.58 * nDetail), 0.0, 1.0);
        float groundSoft = smoothstep(0.02, 0.72, vWorldY);
        float camSoft = smoothstep(0.25, 1.15, vViewDist);
        float alpha = clamp(density * uOpacity * 0.38 * groundSoft * camSoft, 0.0, 0.78);
        if (alpha < 0.006) discard;

        // True 3D spherical cumulus normal + directional solar scattering (eliminates flat sprite look!)
        float nz = sqrt(max(0.0, 1.0 - min(1.0, dot(p, p))));
        vec3 puffN = normalize(vec3(p.x + (nMacro - 0.5) * 0.55, p.y + (nFine - 0.5) * 0.45, nz));
        float sunDot = dot(puffN, normalize(vec3(0.48, 0.72, 0.50)));
        float sunLit = clamp(0.46 + 0.42 * sunDot + 0.20 * vHeightNorm, 0.0, 1.0);
        vec3 warmRim = uTint * vec3(1.04, 1.01, 0.96);
        vec3 col = mix(uShade, warmRim, smoothstep(0.15, 0.88, sunLit));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * 3D expanding hemispherical Recon sonar wavefront dome material.
 * Renders unmistakable 3D geodesic latitude/meridian scanlines + ground perimeter ring,
 * with smooth near-camera distance fade so intersecting the camera near-plane never draws straight clip edges.
 */
export function createSonarDomeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.72 },
      uColor: { value: new THREE.Vector3(0.30, 0.95, 0.86) },
    },
    vertexShader: `
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vViewDist;
      void main() {
        vLocalPos = position;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vec4 mvPos = viewMatrix * worldPos;
        vViewDist = length(mvPos.xyz);
        vViewNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uColor;
      varying vec3 vLocalPos;
      varying vec3 vWorldPos;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vViewDist;
      void main() {
        if (vWorldPos.y < 0.025) discard;
        float nearCameraSoft = smoothstep(1.10, 2.85, vViewDist);
        if (nearCameraSoft <= 0.002) discard;

        float ndv = clamp(dot(normalize(vViewNormal), normalize(vViewDir)), 0.0, 1.0);
        float rim = pow(1.0 - ndv, 1.85) * smoothstep(0.02, 0.20, ndv);
        float groundBand = 1.0 - smoothstep(0.025, 0.38, vWorldPos.y);

        vec3 nPos = normalize(vLocalPos);
        float latWave = abs(sin(nPos.y * 18.84955 - uTime * 4.2));
        float latLine = smoothstep(0.92, 0.992, latWave);
        float azim = atan(nPos.x, nPos.z);
        float merLine = smoothstep(0.94, 0.995, abs(cos(azim * 10.0)));
        float sweepWave = exp(-abs(nPos.y - fract(uTime * 0.55)) * 18.0);
        float scanBands = clamp(latLine * 0.85 + merLine * 0.72 + sweepWave * 0.60, 0.0, 1.0);

        float structure = rim * 0.42 + groundBand * 0.95 + scanBands * 0.82;
        float alpha = clamp((0.03 + structure) * uOpacity * nearCameraSoft, 0.0, 0.78);
        vec3 col = mix(uColor, vec3(0.90, 1.0, 0.98), clamp(groundBand * 0.55 + scanBands * 0.42, 0.0, 0.85));
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

function createHologramPillarMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Vector3(0.96, 0.69, 0.32) },
      uPulse: { value: 1.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uPulse;
      varying vec2 vUv;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      void main() {
        float verticalFade = pow(max(0.0, 1.0 - vUv.y), 1.55);
        float scan = 0.68 + 0.32 * sin(vUv.y * 30.0 - uTime * 9.5);
        float core = 0.45 + 0.55 * abs(dot(normalize(vViewNormal), normalize(vViewDir)));
        float alpha = clamp(verticalFade * scan * core * 0.54 * uPulse, 0.0, 0.82);
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
}

function createMuzzleBurstMaterial(axialJet: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
    toneMapped: false,
    uniforms: {
      uFlash: { value: 1.0 },
      uSeed: { value: 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: axialJet
      ? `
      uniform float uFlash;
      uniform float uSeed;
      varying vec2 vUv;
      void main() {
        // Teardrop-tapered supersonic barrel plasma plume (pinches to 0 at both ends so zero rectangular slab edge!)
        float along = clamp(vUv.x, 0.0, 1.0);
        float across = (vUv.y - 0.5) * 2.0;
        float teardrop = pow(sin(along * 3.14159265), 0.75) * (1.0 - smoothstep(0.58, 0.98, along));
        float widthEnv = max(0.025, 0.52 * teardrop);
        float d = abs(across) / widthEnv;
        float jetCore = exp(-d * d * 4.6) * teardrop;
        float hot = exp(-along * 5.8) * exp(-d * d * 7.5) * smoothstep(0.0, 0.08, along);
        float intensity = (jetCore + hot) * uFlash;
        if (intensity < 0.012) discard;
        vec3 col = vec3(6.4, 5.2, 3.4) * hot + vec3(4.5, 1.85, 0.28) * jetCore;
        gl_FragColor = vec4(col * uFlash, clamp(intensity, 0.0, 1.0));
      }
    `
      : `
      uniform float uFlash;
      uniform float uSeed;
      varying vec2 vUv;
      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 0.98) discard;
        float ang = atan(p.y, p.x) + uSeed;

        // Compact turbulent 3-port compensator gas flash (organic FBM flame plumes, zero giant 2D snowflake!)
        float turb = sin(ang * 5.0 + uSeed * 2.3) * 0.35 + cos(ang * 11.0 - r * 9.0 + uSeed * 4.1) * 0.25;
        float portSide = pow(abs(cos(ang)), 4.5) * 0.85 + pow(max(0.0, sin(ang)), 5.0) * 0.65;
        float plume = (0.35 + 0.65 * portSide) * exp(-r * (2.35 - turb * 0.65)) * smoothstep(0.02, 0.14, r);
        float core = exp(-r * 11.5);
        float corona = exp(-r * 4.8) * 0.16;

        float sector = floor((ang + 3.14159) / 0.22);
        float spRand = hash12(vec2(sector, floor(uSeed * 10.0)));
        float sparkPos = 0.28 + spRand * 0.48;
        float spark = step(0.58, spRand) * exp(-abs(r - sparkPos) * 34.0) * (0.4 + portSide) * 1.35;

        float edgeFade = 1.0 - smoothstep(0.68, 0.96, r);
        float mask = (core * 2.2 + plume * 1.85 + corona + spark) * edgeFade * uFlash;
        if (mask < 0.012) discard;

        vec3 col = vec3(8.2, 6.9, 4.8) * core
                 + vec3(5.6, 2.30, 0.34) * (plume * 1.9)
                 + vec3(2.8, 1.05, 0.18) * corona
                 + vec3(6.2, 3.8, 1.2) * spark;
        gl_FragColor = vec4(col * uFlash, clamp(mask, 0.0, 1.0));
      }
    `,
  });
}

export class BallisticVfx {
  readonly muzzleStar = new THREE.Group();
  readonly worldFlashes: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  readonly tracers: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  readonly sparks: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  readonly decals: THREE.InstancedMesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  readonly shells: THREE.InstancedMesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  readonly beaconHologram = new THREE.Group();

  private readonly muzzleRadialMat: THREE.ShaderMaterial;
  private readonly muzzleJetMat: THREE.ShaderMaterial;
  private readonly worldFlashMat: THREE.ShaderMaterial;
  private readonly beaconPillar: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  private readonly beaconRing: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private readonly beaconPylon: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshStandardMaterial>;
  private readonly beaconCore: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly beaconGimbalA: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;
  private readonly beaconGimbalB: THREE.Mesh<THREE.TorusGeometry, THREE.MeshBasicMaterial>;

  private readonly seenDecalKeys = new Float64Array(64);
  private seenDecalCursor = 0;
  private decalCursor = 0;
  private decalCount = 0;
  private lastRound = 0;

  constructor(
    scene: THREE.Scene,
    trackGeometry: (g: THREE.BufferGeometry) => void,
    trackMaterial: (m: THREE.Material) => void,
  ) {
    // 1. First-person 3D volumetric multi-fin plasma/spark muzzle burst (radial starburst + crossed barrel jets)
    this.muzzleStar.userData.lightingCue = true;
    this.muzzleStar.visible = false;
    this.muzzleRadialMat = createMuzzleBurstMaterial(false);
    this.muzzleJetMat = createMuzzleBurstMaterial(true);

    const radialGeo = new THREE.PlaneGeometry(0.28, 0.24);
    const radialDisc = new THREE.Mesh(radialGeo, this.muzzleRadialMat);
    radialDisc.position.set(0.008, 0.022, -0.062);
    radialDisc.rotation.set(-0.08, 0.24, 0);
    radialDisc.renderOrder = 12;
    radialDisc.userData.noShadow = true;

    const jetGeo = new THREE.PlaneGeometry(0.42, 0.16);
    // Shift plane so U=0 starts at flash hider exit (z=0) and U=1 shoots forward along -Z
    jetGeo.rotateY(Math.PI * 0.5);
    jetGeo.translate(0.012, 0.024, -0.22);
    const jetA = new THREE.Mesh(jetGeo, this.muzzleJetMat);
    const jetB = new THREE.Mesh(jetGeo, this.muzzleJetMat);
    jetA.rotation.z = Math.PI * 0.22;
    jetB.rotation.z = -Math.PI * 0.28;
    jetA.renderOrder = 11;
    jetB.renderOrder = 11;
    jetA.userData.noShadow = true;
    jetB.userData.noShadow = true;

    const radialInnerGeo = new THREE.PlaneGeometry(0.20, 0.18);
    const radialInner = new THREE.Mesh(radialInnerGeo, this.muzzleRadialMat);
    radialInner.rotation.set(0.18, -0.32, 0.45);
    radialInner.position.set(0.010, 0.024, -0.098);
    radialInner.renderOrder = 12;
    radialInner.userData.noShadow = true;

    this.muzzleStar.add(radialDisc, radialInner, jetA, jetB);
    trackGeometry(radialGeo);
    trackGeometry(radialInnerGeo);
    trackGeometry(jetGeo);
    trackMaterial(this.muzzleRadialMat);
    trackMaterial(this.muzzleJetMat);

    // 1b. Pooled 3P world-space crossed 6-fin HDR muzzle starbursts for squad operators & observer camera
    const worldFlashGeo = new THREE.PlaneGeometry(0.68, 0.68);
    this.worldFlashMat = createMuzzleBurstMaterial(false);
    this.worldFlashes = new THREE.InstancedMesh(worldFlashGeo, this.worldFlashMat, MAX_WORLD_FLASHES * 2);
    this.worldFlashes.frustumCulled = false;
    this.worldFlashes.visible = false;
    this.worldFlashes.count = 0;
    this.worldFlashes.renderOrder = 11;
    this.worldFlashes.userData.lightingCue = true;
    this.worldFlashes.userData.noShadow = true;
    scene.add(this.worldFlashes);
    trackGeometry(worldFlashGeo);
    trackMaterial(this.worldFlashMat);

    // 2. Pooled high-velocity ballistic tracers (1 single InstancedMesh draw when active)
    const tracerGeo = new THREE.BoxGeometry(0.0045, 0.0045, 1.0);
    const tracerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.76, depthWrite: false });
    tracerMat.toneMapped = false;
    this.tracers = new THREE.InstancedMesh(tracerGeo, tracerMat, MAX_TRACERS);
    this.tracers.frustumCulled = false;
    this.tracers.visible = false;
    this.tracers.count = 0;
    this.tracers.userData.lightingCue = true;
    this.tracers.userData.noShadow = true;
    scratchColor.setRGB(1, 1, 1);
    for (let i = 0; i < MAX_TRACERS; i++) this.tracers.setColorAt(i, scratchColor);
    scene.add(this.tracers);
    trackGeometry(tracerGeo);
    trackMaterial(tracerMat);

    // 3. Pooled directional impact sparks (1 single InstancedMesh draw when active)
    const sparkGeo = new THREE.BoxGeometry(0.044, 0.044, 0.42);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.98, depthWrite: false });
    sparkMat.toneMapped = false;
    this.sparks = new THREE.InstancedMesh(sparkGeo, sparkMat, MAX_SPARKS);
    this.sparks.frustumCulled = false;
    this.sparks.visible = false;
    this.sparks.count = 0;
    this.sparks.userData.lightingCue = true;
    this.sparks.userData.noShadow = true;
    for (let i = 0; i < MAX_SPARKS; i++) this.sparks.setColorAt(i, scratchColor);
    scene.add(this.sparks);
    trackGeometry(sparkGeo);
    trackMaterial(sparkMat);

    // 4. Persistent round world bullet-chip decals (1 single InstancedMesh draw when decalCount > 0)
    const decalGeo = new THREE.CircleGeometry(0.046, 8);
    const decalMat = new THREE.MeshBasicMaterial({
      color: 0x1a262c,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    decalMat.toneMapped = false;
    this.decals = new THREE.InstancedMesh(decalGeo, decalMat, MAX_DECALS);
    this.decals.frustumCulled = false;
    this.decals.visible = false;
    this.decals.count = 0;
    this.decals.userData.lightingCue = true;
    this.decals.userData.noShadow = true;
    scene.add(this.decals);
    trackGeometry(decalGeo);
    trackMaterial(decalMat);

    // 4b. Pooled ejected spinning brass shell casings (1 single InstancedMesh draw during firefights)
    const shellGeo = new THREE.CylinderGeometry(0.0055, 0.0064, 0.029, 6);
    shellGeo.rotateX(Math.PI * 0.5);
    const shellMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    shellMat.toneMapped = false;
    this.shells = new THREE.InstancedMesh(shellGeo, shellMat, MAX_SHELLS);
    this.shells.frustumCulled = false;
    this.shells.visible = false;
    this.shells.count = 0;
    this.shells.userData.lightingCue = true;
    this.shells.userData.noShadow = true;
    scratchColor.setRGB(1.0, 0.78, 0.36);
    for (let i = 0; i < MAX_SHELLS; i++) this.shells.setColorAt(i, scratchColor);
    scene.add(this.shells);
    trackGeometry(shellGeo);
    trackMaterial(shellMat);

    // 5. Planted Relay Beacon physical pylon, hovering energy core, gimbal rings & holographic sky-pillar
    // NOTE: children[0] MUST remain `beaconPillar` and children[1] `beaconRing` for test & contract stability.
    this.beaconHologram.userData.lightingCue = true;
    this.beaconHologram.visible = false;
    const pillarGeo = new THREE.CylinderGeometry(0.14, 0.30, 3.2, 24, 1, true);
    pillarGeo.translate(0, 1.6, 0);
    const pillarMat = createHologramPillarMaterial();
    this.beaconPillar = new THREE.Mesh(pillarGeo, pillarMat);
    this.beaconPillar.userData.noShadow = true;

    const ringGeo = new THREE.CylinderGeometry(1.05, 0.90, 0.045, 36, 1, true);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xf6b455,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    ringMat.toneMapped = false;
    this.beaconRing = new THREE.Mesh(ringGeo, ringMat);
    this.beaconRing.position.y = 0.04;
    this.beaconRing.userData.noShadow = true;

    const pylonGeo = new THREE.CylinderGeometry(0.20, 0.38, 1.08, 6);
    const pylonMat = new THREE.MeshStandardMaterial({ color: 0x203b48, emissive: 0x1b3c48, emissiveIntensity: 0.72, roughness: 0.34, metalness: 0.58 });
    this.beaconPylon = new THREE.Mesh(pylonGeo, pylonMat);
    this.beaconPylon.position.y = 0.54;
    this.beaconPylon.userData.noShadow = true;

    const coreGeo = createSculptedRevealBracketGeometry();
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xffd888 });
    coreMat.toneMapped = false;
    this.beaconCore = new THREE.Mesh(coreGeo, coreMat);
    this.beaconCore.position.y = 1.38;
    this.beaconCore.userData.noShadow = true;

    const gimbalGeo = new THREE.TorusGeometry(0.52, 0.032, 10, 36);
    const gimbalMat = new THREE.MeshBasicMaterial({
      color: 0xffc464,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    gimbalMat.toneMapped = false;
    this.beaconGimbalA = new THREE.Mesh(gimbalGeo, gimbalMat);
    this.beaconGimbalB = new THREE.Mesh(gimbalGeo, gimbalMat);
    this.beaconGimbalA.position.y = 1.28;
    this.beaconGimbalB.position.y = 1.28;
    this.beaconGimbalA.userData.noShadow = true;
    this.beaconGimbalB.userData.noShadow = true;

    this.beaconHologram.add(
      this.beaconPillar,
      this.beaconRing,
      this.beaconPylon,
      this.beaconCore,
      this.beaconGimbalA,
      this.beaconGimbalB,
    );
    scene.add(this.beaconHologram);
    trackGeometry(pillarGeo);
    trackGeometry(ringGeo);
    trackGeometry(pylonGeo);
    trackGeometry(coreGeo);
    trackGeometry(gimbalGeo);
    trackMaterial(pillarMat);
    trackMaterial(ringMat);
    trackMaterial(pylonMat);
    trackMaterial(coreMat);
    trackMaterial(gimbalMat);
  }

  updateMuzzle(muzzle: readonly [number, number, number], flash: number, shotCount: number) {
    this.muzzleStar.position.set(muzzle[0], muzzle[1], muzzle[2]);
    this.muzzleStar.visible = flash > 0.01;
    if (this.muzzleStar.visible) {
      const intensity = Math.min(1.35, 0.45 + flash * 0.90);
      this.muzzleRadialMat.uniforms['uFlash']!.value = intensity;
      this.muzzleRadialMat.uniforms['uSeed']!.value = shotCount * 1.37;
      this.muzzleJetMat.uniforms['uFlash']!.value = intensity;
      this.muzzleJetMat.uniforms['uSeed']!.value = shotCount * 1.37;
      this.muzzleStar.rotation.z = shotCount * 0.91;
      this.muzzleStar.scale.setScalar(0.72 + flash * 0.52);
    }
  }

  update(
    state: GameState,
    player: Actor,
    cameraYaw: number,
    cameraPitch: number,
    effects: readonly ShotEffect[],
    observing: boolean,
  ) {
    if (state.round !== this.lastRound) {
      this.reset();
      this.lastRound = state.round;
    }

    let tracerIdx = 0;
    let sparkIdx = 0;
    let shellIdx = 0;
    let worldFlashIdx = 0;
    let maxWorldFlash = 0;
    let worldFlashSeed = 0;
    let decalsDirty = false;

    for (let i = 0; i < effects.length; i++) {
      const e = effects[i]!;
      const shot = e.shot;
      const impact = shot.impact;
      if (!impact) continue;

      // Record persistent world decal once per world shot impact
      if (impact.kind === 'world' && e.age < 200) {
        const key = shot.time * 131 + (actorIdHash(shot.actorId) & 0xffff);
        let alreadySeen = false;
        for (let k = 0; k < this.seenDecalKeys.length; k++) {
          if (this.seenDecalKeys[k] === key) { alreadySeen = true; break; }
        }
        if (!alreadySeen) {
          this.seenDecalKeys[this.seenDecalCursor] = key;
          this.seenDecalCursor = (this.seenDecalCursor + 1) % this.seenDecalKeys.length;
          this.stampDecal(impact.origin.x, impact.origin.y, impact.origin.z, impact.end.x, impact.end.y, impact.end.z, key);
          decalsDirty = true;
        }
      }

      // Parabolic spinning brass shell casing ejection from receiver port (0..540ms)
      if (e.age < 540 && shellIdx < MAX_SHELLS) {
        const t = e.age * 0.001;
        const seed = (shot.time ^ actorIdHash(shot.actorId)) >>> 0;
        let sx = impact.origin.x;
        let sy = impact.origin.y;
        let sz = -impact.origin.z;
        let vx = 0, vy = 0, vz = 0;
        if (!observing && shot.actorId === player.id) {
          const cosY = Math.cos(cameraYaw), sinY = Math.sin(cameraYaw), cosP = Math.cos(cameraPitch), sinP = Math.cos(cameraPitch) !== 0 ? Math.sin(cameraPitch) : 0;
          const rightX = cosY, rightZ = sinY;
          const fwdX = sinY * cosP, fwdY = sinP, fwdZ = -cosY * cosP;
          const upX = -sinY * sinP, upY = cosP, upZ = cosY * sinP;
          sx += rightX * 0.19 - upX * 0.10 + fwdX * 0.42;
          sy += -upY * 0.10 + fwdY * 0.42;
          sz += rightZ * 0.19 - upZ * 0.10 + fwdZ * 0.42;
          const ejectRight = 1.65 + ((seed & 15) / 15) * 0.45;
          const ejectUp = 1.28 + (((seed >> 4) & 15) / 15) * 0.36;
          const ejectBack = -0.32 - (((seed >> 8) & 7) / 7) * 0.22;
          vx = rightX * ejectRight + upX * ejectUp + fwdX * ejectBack;
          vy = upY * ejectUp + fwdY * ejectBack;
          vz = rightZ * ejectRight + upZ * ejectUp + fwdZ * ejectBack;
        } else {
          const sideAngle = ((seed % 63) / 63) * 0.65;
          sx += Math.cos(sideAngle) * 0.18;
          sy -= 0.14;
          sz += Math.sin(sideAngle) * 0.18;
          vx = Math.cos(sideAngle) * 1.45;
          vy = 1.22;
          vz = Math.sin(sideAngle) * 1.45;
        }
        let py = sy + vy * t - 4.9 * t * t;
        if (py < 0.015) py = 0.015 + Math.min(0.18, Math.abs(py - 0.015) * 0.28);
        scratchPos.set(sx + vx * t, py, sz + vz * t);
        scratchEuler.set(t * 27 + (seed & 7), t * 19 + ((seed >> 3) & 7), t * 33);
        scratchQuat.setFromEuler(scratchEuler);
        const shellScale = shot.weapon === 'pistol' ? 0.82 : 1.05;
        scratchScale.set(shellScale, shellScale, shellScale);
        scratchMat4.compose(scratchPos, scratchQuat, scratchScale);
        this.shells.setMatrixAt(shellIdx, scratchMat4);
        const glint = 0.76 + 0.24 * Math.abs(Math.sin(t * 26 + (seed & 15)));
        scratchColor.setRGB(glint, 0.79 * glint, 0.37 * glint);
        this.shells.setColorAt(shellIdx, scratchColor);
        shellIdx++;
      }

      // 3P world-space crossed muzzle starburst flash on remote operators & observer shots (0..78ms)
      if (e.age < 78 && worldFlashIdx + 1 < MAX_WORLD_FLASHES * 2 && (observing || shot.actorId !== player.id)) {
        const flashStrength = 1 - e.age / 78;
        if (flashStrength > maxWorldFlash) {
          maxWorldFlash = flashStrength;
          worldFlashSeed = ((shot.time ^ actorIdHash(shot.actorId)) % 997) * 0.17;
        }
        scratchDir.set(
          impact.end.x - impact.origin.x,
          impact.end.y - impact.origin.y,
          -(impact.end.z - impact.origin.z),
        );
        const rayLen = scratchDir.length() || 1;
        scratchDir.multiplyScalar(1 / rayLen);
        scratchPos.set(
          impact.origin.x + scratchDir.x * 0.56,
          impact.origin.y - 0.11 + scratchDir.y * 0.56,
          -impact.origin.z + scratchDir.z * 0.56,
        );
        const fScale = (shot.weapon === 'pistol' ? 0.56 : 0.78) * (0.68 + flashStrength * 0.42);
        scratchScale.set(fScale, fScale, fScale);
        scratchQuat.setFromUnitVectors(scratchForward, scratchDir);
        scratchEuler.set(0, 0, (shot.time * 0.83) % 6.28318);
        const rollQ = scratchMat4.makeRotationFromEuler(scratchEuler);
        scratchMat4.makeRotationFromQuaternion(scratchQuat).multiply(rollQ);
        scratchQuat.setFromRotationMatrix(scratchMat4);
        scratchMat4.compose(scratchPos, scratchQuat, scratchScale);
        this.worldFlashes.setMatrixAt(worldFlashIdx++, scratchMat4);

        // Crossed parallax starburst fin plane tilted 58 deg so side-on observer views read full 3D plasma burst
        scratchEuler.set(0.32, 1.02, (shot.time * 0.83 + 0.52) % 6.28318);
        const crossQ = scratchMat4.makeRotationFromEuler(scratchEuler);
        scratchMat4.makeRotationFromQuaternion(scratchQuat).multiply(crossQ);
        scratchQuat.setFromRotationMatrix(scratchMat4);
        scratchMat4.compose(scratchPos, scratchQuat, scratchScale);
        this.worldFlashes.setMatrixAt(worldFlashIdx++, scratchMat4);
      }

      // High-visibility muzzle-to-impact ballistic tracer beam (0..135ms)
      if (e.age < 135 && tracerIdx < MAX_TRACERS) {
        let ox = impact.origin.x;
        let oy = impact.origin.y;
        let oz = -impact.origin.z;
        if (!observing && shot.actorId === player.id) {
          // Start 1P tracer 2.6m downrange so close-up 1P volumetric muzzle starburst is never crossed by a yellow box slab
          const cosY = Math.cos(cameraYaw), sinY = Math.sin(cameraYaw), cosP = Math.cos(cameraPitch), sinP = Math.sin(cameraPitch);
          const rightX = cosY, rightZ = sinY;
          const fwdX = sinY * cosP, fwdY = sinP, fwdZ = -cosY * cosP;
          const upX = -sinY * sinP, upY = cosP, upZ = cosY * sinP;
          ox += rightX * 0.14 - upX * 0.10 + fwdX * 2.65;
          oy += -upY * 0.10 + fwdY * 2.65;
          oz += rightZ * 0.14 - upZ * 0.10 + fwdZ * 2.65;
        } else {
          oy -= 0.16;
        }
        const ex = impact.end.x, ey = impact.end.y, ez = -impact.end.z;
        scratchDir.set(ex - ox, ey - oy, ez - oz);
        const totalLen = scratchDir.length();
        if (totalLen > 0.55) {
          scratchDir.multiplyScalar(1 / totalLen);
          const headT = Math.min(1, 0.70 + (e.age / 36) * 0.30);
          const tailT = Math.max(0, 0.08 + (e.age - 36) / 92);
          if (headT > tailT + 0.03) {
            const segLen = Math.min(14.5, (headT - tailT) * totalLen);
            const midDist = headT * totalLen - segLen * 0.5;
            scratchPos.set(
              ox + scratchDir.x * midDist,
              oy + scratchDir.y * midDist,
              oz + scratchDir.z * midDist,
            );
            scratchQuat.setFromUnitVectors(scratchForward, scratchDir);
            const thickness = 0.72 + 0.34 * (1 - e.age / 135);
            scratchScale.set(thickness, thickness, segLen);
            scratchMat4.compose(scratchPos, scratchQuat, scratchScale);
            this.tracers.setMatrixAt(tracerIdx, scratchMat4);

            let allyShot = shot.actorId === player.id;
            if (!allyShot) {
              for (let a = 0; a < state.actors.length; a++) {
                const act = state.actors[a]!;
                if (act.id === shot.actorId) { allyShot = act.team === player.team; break; }
              }
            }
            if (shot.actorId === player.id) scratchColor.setRGB(1.0, 0.92, 0.62);
            else if (allyShot) scratchColor.setRGB(0.98, 0.85, 0.52);
            else scratchColor.setRGB(1.0, 0.48, 0.36);
            this.tracers.setColorAt(tracerIdx, scratchColor);
            tracerIdx++;
          }
        }
      }

      // Directional surface & target impact spark bursts (0..185ms, 6 radial starburst streaks)
      if (e.age < 185 && impact.kind !== 'range' && sparkIdx + 6 <= MAX_SPARKS) {
        const bx = impact.origin.x - impact.end.x;
        const by = impact.origin.y - impact.end.y;
        const bz = -(impact.origin.z - impact.end.z);
        scratchDir.set(bx, by, bz);
        const len = scratchDir.length() || 1;
        scratchDir.multiplyScalar(1 / len);

        const refUp = Math.abs(scratchDir.y) < 0.88 ? scratchUp : scratchAltUp;
        scratchPerpA.crossVectors(scratchDir, refUp).normalize();
        scratchPerpB.crossVectors(scratchDir, scratchPerpA).normalize();

        const t = e.age / 185;
        const travel = 0.32 + Math.sqrt(t) * 1.12;
        const seedBase = (shot.time ^ actorIdHash(shot.actorId)) >>> 0;

        if (shot.part === 'head') scratchColor.setRGB(1.0, 0.96, 0.56);
        else if (impact.kind === 'actor') scratchColor.setRGB(1.0, 0.72, 0.30);
        else scratchColor.setRGB(1.0, 0.90, 0.64);

        const cx = impact.end.x, cy = impact.end.y, cz = -impact.end.z;
        for (let s = 0; s < 6; s++) {
          const angle = ((seedBase % 97) * 0.0647) + s * 1.04719755;
          const spread = 0.96 + (s % 2) * 0.38;
          const vx = scratchDir.x * 0.55 + (scratchPerpA.x * Math.cos(angle) + scratchPerpB.x * Math.sin(angle)) * spread;
          const vy = scratchDir.y * 0.55 + (scratchPerpA.y * Math.cos(angle) + scratchPerpB.y * Math.sin(angle)) * spread - t * 0.28;
          const vz = scratchDir.z * 0.55 + (scratchPerpA.z * Math.cos(angle) + scratchPerpB.z * Math.sin(angle)) * spread;
          scratchEnd.set(vx, vy, vz).normalize();
          scratchPos.set(
            cx + scratchEnd.x * travel,
            cy + scratchEnd.y * travel,
            cz + scratchEnd.z * travel,
          );
          scratchQuat.setFromUnitVectors(scratchForward, scratchEnd);
          const fade = Math.max(0.28, 1 - t * 0.80);
          scratchScale.set(fade * 1.48, fade * 1.48, fade * (shot.part === 'head' ? 2.15 : 1.65));
          scratchMat4.compose(scratchPos, scratchQuat, scratchScale);
          this.sparks.setMatrixAt(sparkIdx, scratchMat4);
          this.sparks.setColorAt(sparkIdx, scratchColor);
          sparkIdx++;
        }
      }
    }

    this.tracers.count = tracerIdx;
    this.tracers.visible = tracerIdx > 0;
    if (tracerIdx > 0) {
      this.tracers.instanceMatrix.needsUpdate = true;
      if (this.tracers.instanceColor) this.tracers.instanceColor.needsUpdate = true;
    }

    this.sparks.count = sparkIdx;
    this.sparks.visible = sparkIdx > 0;
    if (sparkIdx > 0) {
      this.sparks.instanceMatrix.needsUpdate = true;
      if (this.sparks.instanceColor) this.sparks.instanceColor.needsUpdate = true;
    }

    this.shells.count = shellIdx;
    this.shells.visible = shellIdx > 0;
    if (shellIdx > 0) {
      this.shells.instanceMatrix.needsUpdate = true;
      if (this.shells.instanceColor) this.shells.instanceColor.needsUpdate = true;
    }

    this.worldFlashes.count = worldFlashIdx;
    this.worldFlashes.visible = worldFlashIdx > 0;
    if (worldFlashIdx > 0) {
      this.worldFlashMat.uniforms['uFlash']!.value = Math.min(1.28, 0.52 + maxWorldFlash * 0.76);
      this.worldFlashMat.uniforms['uSeed']!.value = worldFlashSeed;
      this.worldFlashes.instanceMatrix.needsUpdate = true;
    }

    if (decalsDirty) {
      this.decals.count = this.decalCount;
      this.decals.visible = this.decalCount > 0;
      this.decals.instanceMatrix.needsUpdate = true;
    }

    // Planted Relay Beacon Pylon, Energy Core, Counter-Rotating Gimbals & Sky Hologram
    if (state.bomb.planted && state.bomb.explodeAt !== null) {
      this.beaconHologram.visible = true;
      this.beaconHologram.position.set(state.bomb.position.x, state.bomb.position.y, -state.bomb.position.z);
      const simSeconds = state.time / SECOND;
      const remSec = Math.max(0, (state.bomb.explodeAt - state.time) / SECOND);
      const urgent = remSec <= 10;
      const critical = remSec <= 5;
      const freq = critical ? 16 : urgent ? 9.5 : 4.5;
      const pulse = 0.78 + 0.28 * Math.sin(simSeconds * freq);

      const uColor = this.beaconPillar.material.uniforms['uColor']!.value as THREE.Vector3;
      if (critical) uColor.set(1.0, 0.34, 0.26);
      else if (urgent) uColor.set(1.0, 0.56, 0.28);
      else uColor.set(0.96, 0.71, 0.33);
      this.beaconPillar.material.uniforms['uTime']!.value = simSeconds;
      this.beaconPillar.material.uniforms['uPulse']!.value = pulse;

      this.beaconRing.material.color.setRGB(uColor.x, uColor.y, uColor.z);
      this.beaconRing.material.opacity = 0.48 + 0.32 * pulse;
      const ringScale = 0.92 + 0.24 * (0.5 + 0.5 * Math.sin(simSeconds * freq));
      this.beaconRing.scale.setScalar(ringScale);

      const hoverY = 1.28 + 0.06 * Math.sin(simSeconds * 3.6);
      this.beaconCore.position.y = hoverY;
      this.beaconCore.rotation.y = simSeconds * 2.4;
      this.beaconCore.rotation.x = simSeconds * 1.1;
      this.beaconCore.material.color.setRGB(
        Math.min(1, uColor.x + 0.08),
        Math.min(1, uColor.y + 0.14),
        Math.min(1, uColor.z + 0.18),
      );
      this.beaconCore.scale.setScalar(0.92 + 0.16 * pulse);

      this.beaconGimbalA.position.y = hoverY;
      this.beaconGimbalA.rotation.set(0.75 + simSeconds * 1.8, simSeconds * 2.2, 0.35);
      this.beaconGimbalA.material.color.setRGB(uColor.x, uColor.y, uColor.z);

      this.beaconGimbalB.position.y = hoverY;
      this.beaconGimbalB.rotation.set(-0.68 - simSeconds * 1.5, -simSeconds * 1.9, -0.45);
    } else {
      this.beaconHologram.visible = false;
    }
  }

  private stampDecal(
    ox: number, oy: number, oz: number,
    ex: number, ey: number, ez: number,
    seed: number,
  ) {
    scratchDir.set(ox - ex, oy - ey, -(oz - ez));
    const len = scratchDir.length() || 1;
    scratchDir.multiplyScalar(1 / len);
    const ax = Math.abs(scratchDir.x), ay = Math.abs(scratchDir.y), az = Math.abs(scratchDir.z);
    if (ay > ax * 1.4 && ay > az * 1.4) scratchDir.set(0, Math.sign(scratchDir.y), 0);
    else if (ax > az) scratchDir.set(Math.sign(scratchDir.x), 0, 0);
    else scratchDir.set(0, 0, Math.sign(scratchDir.z));

    scratchPos.set(
      ex + scratchDir.x * 0.012,
      ey + scratchDir.y * 0.012,
      -ez + scratchDir.z * 0.012,
    );
    scratchQuat.setFromUnitVectors(scratchForward, scratchDir);
    const scale = 0.85 + ((seed % 29) / 29) * 0.35;
    scratchScale.set(scale, scale, 1);
    scratchMat4.compose(scratchPos, scratchQuat, scratchScale);

    const slot = this.decalCursor;
    this.decalCursor = (this.decalCursor + 1) % MAX_DECALS;
    if (this.decalCount < MAX_DECALS) this.decalCount++;
    this.decals.setMatrixAt(slot, scratchMat4);
  }

  reset() {
    this.muzzleStar.visible = false;
    this.worldFlashes.count = 0;
    this.worldFlashes.visible = false;
    this.tracers.count = 0;
    this.tracers.visible = false;
    this.sparks.count = 0;
    this.sparks.visible = false;
    this.shells.count = 0;
    this.shells.visible = false;
    this.decals.count = 0;
    this.decals.visible = false;
    this.decalCursor = 0;
    this.decalCount = 0;
    this.seenDecalKeys.fill(0);
    this.seenDecalCursor = 0;
    this.beaconHologram.visible = false;
  }
}

import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

export const localSkyURL = '/__fps-local-sky/sky_equirect_rgbe8.hdr';
export function wantsLocalSky(location: Pick<Location, 'hostname' | 'hash'> | undefined) {
  return location?.hostname === '127.0.0.1' && location.hash === '#local-sky-rgbe8';
}
export async function loadLocalDome(
  load: (url: string) => Promise<THREE.DataTexture>,
  isDisposed: () => boolean,
  swap: (texture: THREE.DataTexture) => void,
): Promise<'ready'|'fallback'|'disposed'> {
  let texture: THREE.DataTexture | undefined;
  try {
    texture = await load(localSkyURL);
    if (isDisposed()) { texture.dispose(); return 'disposed'; }
    if (texture.image.width !== 2048 || texture.image.height !== 1024) throw new Error('Unexpected local dome dimensions');
    texture.minFilter = THREE.LinearFilter; texture.magFilter = THREE.LinearFilter; texture.needsUpdate = true;
    swap(texture);
    return 'ready';
  } catch {
    texture?.dispose();
    return isDisposed() ? 'disposed' : 'fallback';
  }
}

const skyHdrURL = new URL('../../../../assets/environment/pbr-courtyard-v2/sky_equirect.hdr', import.meta.url).href;

/**
 * Presentation-only 3A sky for the courtyard:
 * Starts synchronously with a procedural sky dome + PMREM probe (zero blank frames,
 * Node-test deterministic), and in browser WebGL2 upgrades seamlessly to the
 * Gemini 3 Nano Banana + a1dbv hdri-prepare 32-bit Radiance RLE `.hdr` environment
 * via Three.js r180+ `HDRLoader` + `PMREMGenerator.fromEquirectangular()`.
 */
export type CourtyardSky = {
  mesh: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  environment: THREE.WebGLRenderTarget | null;
  settled: boolean;
  info: { hdrFile: string; hdrLoaded: boolean; pmremActive: boolean; resolution: readonly [number, number]; localDome?: { state: 'loading'|'ready'|'fallback'; file: string } };
  dispose(): void;
};

const vertexShader = `
varying vec3 vSkyDirection;
void main() {
  vSkyDirection = normalize(position);
  vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = clip.xyww;
}`;

const fragmentShader = `
uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uGround;
uniform vec3 uSunColor;
uniform vec3 uSunDirection;
uniform sampler2D uEquirectMap;
uniform float uHasEquirect;
varying vec3 vSkyDirection;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm(vec2 p) {
  float value = 0.0, amplitude = 0.5;
  mat2 turn = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    value += amplitude * noise(p);
    p = turn * p * 2.03 + 7.1;
    amplitude *= 0.5;
  }
  return value;
}

float skyIgnDither(vec2 fragCoord) {
  float n1 = fract(52.9829189 * fract(dot(fragCoord, vec2(0.06711056, 0.00583715))));
  float n2 = fract(52.9829189 * fract(dot(fragCoord + vec2(17.0, 31.0), vec2(0.06711056, 0.00583715))));
  return (n1 + n2) - 1.0; // Triangular [-1, 1] PDF for zero-banding 8-bit sky gradients
}

void main() {
  vec3 direction = normalize(vSkyDirection);
  float dither = skyIgnDither(gl_FragCoord.xy) * (1.25 / 255.0);
  if (uHasEquirect > 0.5) {
    float phi = atan(direction.z, direction.x);
    float theta = asin(clamp(direction.y, -1.0, 1.0));
    vec2 eqUv = vec2(phi / 6.28318530718 + 0.5, theta / 3.14159265359 + 0.5);
    vec3 hdr = texture2D(uEquirectMap, eqUv).rgb;
    // Keep linear HDR sky gradient uncompressed before OutputPass ACES (soft-shoulder only extreme sun > 3.5)
    vec3 domeCol = min(hdr, vec3(3.5)) + max(hdr - vec3(3.5), vec3(0.0)) * 0.25;
    float elev = clamp(direction.y, 0.0, 1.0);
    vec3 rayleigh = mix(vec3(0.76, 0.81, 0.86), vec3(0.18, 0.41, 0.76), pow(elev, 0.62));
    float haze = pow(1.0 - elev, 5.2);
    domeCol = mix(domeCol, rayleigh, 0.04 + haze * 0.12);
    float sunDot = max(dot(direction, normalize(uSunDirection)), 0.0);
    domeCol += uSunColor * (pow(sunDot, 14.0) * 0.12 + pow(sunDot, 220.0) * 0.68);
    domeCol += vec3(dither) * max(domeCol, vec3(0.15));
    gl_FragColor = vec4(max(domeCol, vec3(0.0)), 1.0);
    return;
  }

  float height = direction.y;
  vec3 colour = mix(uHorizon, uZenith, pow(smoothstep(-0.02, 1.0, height), 0.82));
  colour = mix(uGround, colour, smoothstep(-0.14, 0.045, height));

  vec2 plane = direction.xz / max(0.16, height + 0.20);
  vec2 broad = plane * 0.40 + vec2(0.7, -0.4);
  vec2 detail = plane * 0.88 + vec2(4.3, 2.1);
  float mass = fbm(broad);
  float breakup = fbm(detail);
  float cloud = smoothstep(0.47, 0.66, mass * 0.82 + breakup * 0.18);
  cloud *= smoothstep(0.015, 0.17, height);
  vec3 cloudTone = mix(vec3(0.27, 0.32, 0.40), vec3(1.14, 1.05, 0.90),
    smoothstep(0.30, 0.78, breakup * 0.65 + mass * 0.35));
  colour = mix(colour, cloudTone, cloud * 0.84);

  float sun = max(dot(direction, normalize(uSunDirection)), 0.0);
  colour = mix(colour, uSunColor, pow(sun, 4.0) * 0.14);
  colour += uSunColor * pow(sun, 320.0) * 1.35;
  colour += vec3(dither) * max(colour, vec3(0.15));

  gl_FragColor = vec4(max(colour, vec3(0.0)), 1.0);
}`;

export function createCourtyardSky(
  renderer: THREE.WebGLRenderer,
  sunDirection: THREE.Vector3,
  onEnvironment?: (texture: THREE.Texture) => void,
): CourtyardSky {
  const geometry = new THREE.SphereGeometry(70, 40, 24);
  const placeholderTex = new THREE.DataTexture(new Uint8Array([128, 160, 200, 255]), 1, 1);
  placeholderTex.needsUpdate = true;
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uHorizon: { value: new THREE.Color(0xbfc8c2) },
      uZenith: { value: new THREE.Color(0x4c79ad) },
      uGround: { value: new THREE.Color(0x746e62) },
      uSunColor: { value: new THREE.Color(0xfff0d0) },
      uSunDirection: { value: sunDirection.clone().normalize() },
      uEquirectMap: { value: placeholderTex },
      uHasEquirect: { value: 0 },
    },
    vertexShader,
    fragmentShader,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'courtyard-sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  mesh.userData.noShadow = true;

  let environment: THREE.WebGLRenderTarget | null = null;
  let hdrEquirect: THREE.DataTexture | null = null;
  let originalHDRReady = false;
  const localRequested = typeof window !== 'undefined' && wantsLocalSky(window.location);
  let localDomeState: 'loading'|'ready'|'fallback' = 'loading';
  let localDomeTex: THREE.DataTexture | null = null;
  let disposed = false;
  let settled = !(typeof window !== 'undefined' && typeof fetch === 'function');

  try {
    const probe = new THREE.Scene();
    const source = new THREE.Mesh(geometry, material);
    source.frustumCulled = false;
    probe.add(source);
    const pmrem = new THREE.PMREMGenerator(renderer);
    environment = pmrem.fromScene(probe, 0, 1, 200);
    pmrem.dispose();
  } catch {
    environment = null;
  }

  if (typeof window !== 'undefined' && typeof fetch === 'function') {
    const loader = new HDRLoader();
    loader.loadAsync(skyHdrURL).then(async hdrTex => {
      if (disposed) {
        hdrTex.dispose();
        return;
      }
      hdrTex.mapping = THREE.EquirectangularReflectionMapping;
      hdrTex.minFilter = THREE.LinearFilter;
      hdrTex.magFilter = THREE.LinearFilter;
      hdrTex.needsUpdate = true;
      hdrEquirect = hdrTex;
      try {
        const pmrem = new THREE.PMREMGenerator(renderer);
        pmrem.compileEquirectangularShader();
        const nextEnv = pmrem.fromEquirectangular(hdrTex);
        pmrem.dispose();
        const prevEnv = environment;
        environment = nextEnv;
        material.uniforms['uEquirectMap']!.value = hdrTex;
        material.uniforms['uHasEquirect']!.value = 1;
        onEnvironment?.(nextEnv.texture);
        prevEnv?.dispose();
        originalHDRReady = true;
        // PMREM owns its separate render target. Only the visible dome switches;
        // no environment recomputation or intensity change on the trial path.
        if (localRequested) {
          const result = await loadLocalDome(url => loader.loadAsync(url), () => disposed, texture => {
            material.uniforms['uEquirectMap']!.value = texture;
            localDomeTex = texture;
            hdrEquirect?.dispose();
            hdrEquirect = null;
          });
          if (result !== 'disposed') localDomeState = result;
        }
      } catch {
        hdrTex.dispose();
        hdrEquirect = null;
        originalHDRReady = false;
        localDomeState = 'fallback';
      } finally {
        settled = true;
      }
    }).catch(() => {
      // Retain procedural sky fallback if offline test fixture blocks HDR fetch
      localDomeState = 'fallback';
      settled = true;
    });
  }

  return {
    mesh,
    get environment() {
      return environment;
    },
    get settled() {
      return settled;
    },
    get info() {
      return {
        hdrFile: 'sky_equirect.hdr',
        hdrLoaded: originalHDRReady,
        pmremActive: environment !== null,
        resolution: [2048, 1024] as const,
        ...(localRequested ? { localDome: { state: localDomeState, file: localSkyURL } } : {}),
      };
    },
    dispose() {
      disposed = true;
      settled = true;
      environment?.dispose();
      environment = null;
      hdrEquirect?.dispose();
      hdrEquirect = null;
      originalHDRReady = false;
      localDomeTex?.dispose();
      localDomeTex = null;
      material.uniforms['uEquirectMap']!.value = placeholderTex;
      placeholderTex.dispose();
    },
  };
}

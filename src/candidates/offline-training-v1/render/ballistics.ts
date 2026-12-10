import * as THREE from 'three';
import type { ShotEffect } from './feedback.js';
import { SECOND, type Actor, type GameState } from '../sim/types.js';

export const MAX_TRACERS = 16;
export const MAX_SPARKS = 64;
export const MAX_DECALS = 24;

// Preallocated module-level scratch math objects: zero per-frame heap allocations in View.render().
const scratchMat4 = new THREE.Matrix4();
const scratchPos = new THREE.Vector3();
const scratchEnd = new THREE.Vector3();
const scratchDir = new THREE.Vector3();
const scratchPerpA = new THREE.Vector3();
const scratchPerpB = new THREE.Vector3();
const scratchScale = new THREE.Vector3(1, 1, 1);
const scratchQuat = new THREE.Quaternion();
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
        float w1 = sin(position.x * 3.2 + uTime * 1.35) * cos(position.z * 3.0 - uTime * 1.05);
        float w2 = sin(position.y * 4.5 + position.x * 2.4 + uTime * 1.65);
        float w3 = cos(position.z * 5.4 - position.y * 2.8 + uTime * 1.15);
        float wave = 0.50 * w1 + 0.32 * w2 + 0.18 * w3;
        vMacroBillow = 0.5 + 0.44 * wave;
        vec3 displaced = position + normal * (wave * 0.108);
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

      void main() {
        vec3 flow = vec3(uTime * 0.28, -uTime * 0.38, uTime * 0.22);
        float n1 = triNoise(vLocalPos * 3.4 + flow);
        float n2 = triNoise(vLocalPos * 7.2 - flow * 1.35);
        float n3 = triNoise(vLocalPos * 12.5 + flow * 1.9);
        float puff = smoothstep(-1.75, 1.85, n1) * 0.56 + smoothstep(-1.55, 1.65, n2) * 0.28 + smoothstep(-1.4, 1.4, n3) * 0.16;
        float billow = clamp(vMacroBillow * 0.45 + puff * 0.72, 0.0, 1.0);
        float creviceAO = smoothstep(0.14, 0.82, billow);

        float ndv = clamp(dot(normalize(vViewNormal), normalize(vViewDir)), 0.0, 1.0);
        float density = clamp(0.68 + 0.44 * billow, 0.28, 1.28) * uDensity;
        float opticalDepth = pow(ndv, 1.78) * density;
        float beerLambert = 1.0 - exp(-3.1 * opticalDepth);
        float edgeSoft = smoothstep(0.04, 0.84, ndv) * beerLambert;
        float groundSoft = smoothstep(-0.02, 0.30, vWorldPos.y);
        float nearCameraSoft = smoothstep(0.55, 1.65, vViewDist);

        vec3 sunDir = normalize(vec3(0.46, 0.82, 0.32));
        float sunScatter = clamp(dot(normalize(vWorldNormal), sunDir) * 0.5 + 0.5, 0.0, 1.0);
        float skyHemi = clamp(vWorldNormal.y * 0.48 + 0.52, 0.0, 1.0);
        float lightMix = clamp(sunScatter * 0.38 + skyHemi * 0.22 + creviceAO * 0.48, 0.0, 1.0);
        vec3 deepCrevice = uShade * (0.72 + 0.28 * creviceAO);
        vec3 crown = min(vec3(0.96, 0.94, 0.90), uTint * 1.14);
        vec3 litMid = mix(uTint * 0.88, crown, smoothstep(0.46, 0.94, lightMix));
        vec3 col = mix(deepCrevice, litMid, smoothstep(0.12, 0.88, lightMix));

        float alpha = clamp(uOpacity * edgeSoft * groundSoft * nearCameraSoft, 0.0, 0.96);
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
        float rim = pow(1.0 - ndv, 2.15) * smoothstep(0.02, 0.22, ndv);
        float groundBand = 1.0 - smoothstep(0.025, 0.26, vWorldPos.y);

        vec3 nPos = normalize(vLocalPos);
        float latWave = abs(sin(nPos.y * 18.84955 - uTime * 4.2));
        float latLine = smoothstep(0.92, 0.995, latWave);
        float azim = atan(nPos.x, nPos.z);
        float merLine = smoothstep(0.94, 0.996, abs(cos(azim * 8.0)));
        float scanBands = clamp(latLine * 0.65 + merLine * 0.45, 0.0, 1.0);

        float structure = rim * 0.52 + groundBand * 0.78 + scanBands * 0.46;
        float alpha = clamp(structure * uOpacity * nearCameraSoft, 0.0, 0.64);
        vec3 col = mix(uColor, vec3(0.86, 1.0, 0.97), clamp(groundBand * 0.45 + scanBands * 0.35, 0.0, 0.75));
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

export class BallisticVfx {
  readonly muzzleStar = new THREE.Group();
  readonly tracers: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  readonly sparks: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  readonly decals: THREE.InstancedMesh<THREE.CircleGeometry, THREE.MeshBasicMaterial>;
  readonly beaconHologram = new THREE.Group();

  private readonly muzzleFinA: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly muzzleFinB: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly beaconPillar: THREE.Mesh<THREE.CylinderGeometry, THREE.ShaderMaterial>;
  private readonly beaconRing: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  private readonly beaconPylon: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshStandardMaterial>;
  private readonly beaconCore: THREE.Mesh<THREE.OctahedronGeometry, THREE.MeshBasicMaterial>;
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
    // 1. First-person multi-lobe star muzzle flash (attached by View to weapon group)
    this.muzzleStar.userData.lightingCue = true;
    this.muzzleStar.visible = false;
    const finMat = new THREE.MeshBasicMaterial({ color: 0xffc068, side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true, opacity: 0.88 });
    finMat.toneMapped = false;
    const diamond = (rx: number, ry: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([-rx,0,0, 0,-ry,0, rx,0,0, -rx,0,0, rx,0,0, 0,ry,0], 3));
      g.computeVertexNormals();
      return g;
    };
    this.muzzleFinA = new THREE.Mesh(diamond(0.072, 0.013), finMat);
    this.muzzleFinB = new THREE.Mesh(diamond(0.013, 0.072), finMat);
    this.muzzleFinA.rotation.z = Math.PI * 0.25;
    this.muzzleFinB.rotation.z = Math.PI * 0.25;
    this.muzzleFinA.userData.noShadow = true;
    this.muzzleFinB.userData.noShadow = true;
    this.muzzleStar.add(this.muzzleFinA, this.muzzleFinB);
    trackGeometry(this.muzzleFinA.geometry);
    trackGeometry(this.muzzleFinB.geometry);
    trackMaterial(finMat);

    // 2. Pooled high-velocity ballistic tracers (1 single InstancedMesh draw when active)
    const tracerGeo = new THREE.BoxGeometry(0.015, 0.015, 1.0);
    const tracerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.88, depthWrite: false });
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
    const sparkGeo = new THREE.BoxGeometry(0.036, 0.036, 0.25);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false });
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

    const pylonGeo = new THREE.CylinderGeometry(0.16, 0.34, 0.98, 6);
    const pylonMat = new THREE.MeshStandardMaterial({ color: 0x172b35, roughness: 0.38, metalness: 0.62 });
    this.beaconPylon = new THREE.Mesh(pylonGeo, pylonMat);
    this.beaconPylon.position.y = 0.49;
    this.beaconPylon.userData.noShadow = true;

    const coreGeo = new THREE.OctahedronGeometry(0.24, 0);
    const coreMat = new THREE.MeshBasicMaterial({ color: 0xffd27a });
    coreMat.toneMapped = false;
    this.beaconCore = new THREE.Mesh(coreGeo, coreMat);
    this.beaconCore.position.y = 1.28;
    this.beaconCore.userData.noShadow = true;

    const gimbalGeo = new THREE.TorusGeometry(0.48, 0.024, 10, 36);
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
      this.muzzleStar.rotation.z = shotCount * 1.13;
      this.muzzleStar.scale.setScalar(0.48 + flash * 0.54);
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

      // High-visibility muzzle-to-impact ballistic tracer beam (0..135ms)
      if (e.age < 135 && tracerIdx < MAX_TRACERS) {
        let ox = impact.origin.x;
        let oy = impact.origin.y;
        let oz = -impact.origin.z;
        if (!observing && shot.actorId === player.id) {
          // Visual-only barrel exit bridge from 1P weapon muzzle to authoritative impact.end
          const cosY = Math.cos(cameraYaw), sinY = Math.sin(cameraYaw), cosP = Math.cos(cameraPitch), sinP = Math.sin(cameraPitch);
          const rightX = cosY, rightZ = sinY;
          const fwdX = sinY * cosP, fwdY = sinP, fwdZ = -cosY * cosP;
          const upX = -sinY * sinP, upY = cosP, upZ = cosY * sinP;
          ox += rightX * 0.17 - upX * 0.14 + fwdX * 1.05;
          oy += -upY * 0.14 + fwdY * 1.05;
          oz += rightZ * 0.17 - upZ * 0.14 + fwdZ * 1.05;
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
        const travel = 0.24 + Math.sqrt(t) * 0.78;
        const seedBase = (shot.time ^ actorIdHash(shot.actorId)) >>> 0;

        if (shot.part === 'head') scratchColor.setRGB(1.0, 0.94, 0.52);
        else if (impact.kind === 'actor') scratchColor.setRGB(1.0, 0.68, 0.32);
        else scratchColor.setRGB(0.99, 0.88, 0.64);

        const cx = impact.end.x, cy = impact.end.y, cz = -impact.end.z;
        for (let s = 0; s < 6; s++) {
          const angle = ((seedBase % 97) * 0.0647) + s * 1.04719755;
          const spread = 0.88 + (s % 2) * 0.34;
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
          const fade = Math.max(0.24, 1 - t * 0.85);
          scratchScale.set(fade * 1.32, fade * 1.32, fade * (shot.part === 'head' ? 1.85 : 1.45));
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
    this.tracers.count = 0;
    this.tracers.visible = false;
    this.sparks.count = 0;
    this.sparks.visible = false;
    this.decals.count = 0;
    this.decals.visible = false;
    this.decalCursor = 0;
    this.decalCount = 0;
    this.seenDecalKeys.fill(0);
    this.seenDecalCursor = 0;
    this.beaconHologram.visible = false;
  }
}

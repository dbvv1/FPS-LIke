import * as THREE from 'three';
import type { ShotEffect } from './feedback.js';
import { SECOND, type Actor, type GameState } from '../sim/types.js';

export const MAX_TRACERS = 16;
export const MAX_SPARKS = 48;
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
 * Procedural Fresnel + 3-octave tri-sine volumetric tactical smoke material.
 * Driven strictly by deterministic `state.time` so paused / tick-0 frames stay bit-identical.
 */
export function createVolumetricSmokeMaterial(): THREE.ShaderMaterial {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    toneMapped: false,
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0.84 },
      uTint: { value: new THREE.Vector3(0.78, 0.87, 0.88) },
      uShade: { value: new THREE.Vector3(0.50, 0.62, 0.65) },
    },
    vertexShader: `
      uniform float uTime;
      varying vec3 vLocalPos;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vMacroBillow;
      void main() {
        float wave = sin(position.x * 3.8 + uTime * 1.6) * cos(position.z * 3.5 - uTime * 1.2)
                   + 0.5 * sin(position.y * 4.7 + uTime * 1.9);
        vMacroBillow = 0.5 + 0.34 * wave;
        vec3 displaced = position + normal * (wave * 0.036);
        vLocalPos = displaced;
        vec4 mvPos = modelViewMatrix * vec4(displaced, 1.0);
        vViewNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uOpacity;
      uniform vec3 uTint;
      uniform vec3 uShade;
      varying vec3 vLocalPos;
      varying vec3 vViewNormal;
      varying vec3 vViewDir;
      varying float vMacroBillow;

      float triNoise(vec3 p) {
        return dot(sin(p), cos(p.yzx));
      }

      void main() {
        vec3 flow = vec3(uTime * 0.32, -uTime * 0.44, uTime * 0.25);
        float micro = triNoise(vLocalPos * 5.2 + flow);
        float billow = clamp(vMacroBillow + micro * 0.14, 0.0, 1.0);

        float ndv = abs(dot(normalize(vViewNormal), normalize(vViewDir)));
        float edgeSoft = smoothstep(0.04, 0.64, ndv);
        float topLight = clamp(vLocalPos.y * 0.52 + 0.56, 0.0, 1.0);
        vec3 col = mix(uShade, uTint, clamp(topLight * 0.68 + billow * 0.42, 0.0, 1.0));
        float alpha = clamp(uOpacity * edgeSoft * (0.76 + 0.30 * billow), 0.0, 0.96);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
  return mat;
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
        float verticalFade = pow(max(0.0, 1.0 - vUv.y), 1.75);
        float scan = 0.72 + 0.28 * sin(vUv.y * 26.0 - uTime * 8.5);
        float rim = 1.0 - 0.55 * abs(dot(normalize(vViewNormal), normalize(vViewDir)));
        float alpha = clamp(verticalFade * scan * rim * 0.42 * uPulse, 0.0, 0.72);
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
    const finMat = new THREE.MeshBasicMaterial({ color: 0xffb85c, side: THREE.DoubleSide, depthTest: false, depthWrite: false, transparent: true, opacity: 0.85 });
    finMat.toneMapped = false;
    const diamond = (rx: number, ry: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([-rx,0,0, 0,-ry,0, rx,0,0, -rx,0,0, rx,0,0, 0,ry,0], 3));
      g.computeVertexNormals();
      return g;
    };
    this.muzzleFinA = new THREE.Mesh(diamond(0.115, 0.019), finMat);
    this.muzzleFinB = new THREE.Mesh(diamond(0.019, 0.115), finMat);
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
    const tracerMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false });
    tracerMat.toneMapped = false;
    this.tracers = new THREE.InstancedMesh(tracerGeo, tracerMat, MAX_TRACERS);
    this.tracers.frustumCulled = false;
    this.tracers.visible = false;
    this.tracers.count = 0;
    this.tracers.userData.lightingCue = true;
    this.tracers.userData.noShadow = true;
    // Pre-allocate instanceColor buffer once during construction
    scratchColor.setRGB(1, 1, 1);
    for (let i = 0; i < MAX_TRACERS; i++) this.tracers.setColorAt(i, scratchColor);
    scene.add(this.tracers);
    trackGeometry(tracerGeo);
    trackMaterial(tracerMat);

    // 3. Pooled directional impact sparks (1 single InstancedMesh draw when active)
    const sparkGeo = new THREE.BoxGeometry(0.018, 0.018, 0.075);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.92, depthWrite: false });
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
    const decalGeo = new THREE.CircleGeometry(0.044, 8);
    const decalMat = new THREE.MeshBasicMaterial({
      color: 0x1a262c,
      transparent: true,
      opacity: 0.76,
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

    // 5. Planted Relay Beacon holographic column & escalating countdown ring
    this.beaconHologram.userData.lightingCue = true;
    this.beaconHologram.visible = false;
    const pillarGeo = new THREE.CylinderGeometry(0.16, 0.28, 2.4, 16, 1, true);
    pillarGeo.translate(0, 1.2, 0);
    const pillarMat = createHologramPillarMaterial();
    this.beaconPillar = new THREE.Mesh(pillarGeo, pillarMat);
    this.beaconPillar.userData.noShadow = true;
    const ringGeo = new THREE.CylinderGeometry(0.65, 0.56, 0.024, 32, 1, true);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xf6b455,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    ringMat.toneMapped = false;
    this.beaconRing = new THREE.Mesh(ringGeo, ringMat);
    this.beaconRing.position.y = 0.035;
    this.beaconRing.userData.noShadow = true;
    this.beaconHologram.add(this.beaconPillar, this.beaconRing);
    scene.add(this.beaconHologram);
    trackGeometry(pillarGeo);
    trackGeometry(ringGeo);
    trackMaterial(pillarMat);
    trackMaterial(ringMat);
  }

  updateMuzzle(muzzle: readonly [number, number, number], flash: number, shotCount: number) {
    this.muzzleStar.position.set(muzzle[0], muzzle[1], muzzle[2]);
    this.muzzleStar.visible = flash > 0.01;
    if (this.muzzleStar.visible) {
      this.muzzleStar.rotation.z = shotCount * 1.13;
      this.muzzleStar.scale.setScalar(0.65 + flash * 0.78);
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

      // High-velocity traveling tracer streak (0..95ms)
      if (e.age < 95 && tracerIdx < MAX_TRACERS) {
        let ox = impact.origin.x;
        let oy = impact.origin.y;
        let oz = -impact.origin.z;
        if (!observing && shot.actorId === player.id) {
          // Offset slightly right & down from 1P eye to match visual barrel exit without shifting impact.end
          const cosY = Math.cos(cameraYaw), sinY = Math.sin(cameraYaw), cosP = Math.cos(cameraPitch), sinP = Math.sin(cameraPitch);
          const rightX = cosY, rightZ = sinY;
          const fwdX = sinY * cosP, fwdY = sinP, fwdZ = -cosY * cosP;
          ox += rightX * 0.22 + fwdX * 0.52;
          oy += -0.17 + fwdY * 0.52;
          oz += rightZ * 0.22 + fwdZ * 0.52;
        } else {
          oy -= 0.16;
        }
        const ex = impact.end.x, ey = impact.end.y, ez = -impact.end.z;
        scratchDir.set(ex - ox, ey - oy, ez - oz);
        const totalLen = scratchDir.length();
        if (totalLen > 0.65) {
          scratchDir.multiplyScalar(1 / totalLen);
          const headT = Math.min(1, 0.18 + (e.age / 72) * 0.82);
          const tailT = Math.max(0, (e.age - 22) / 76);
          if (headT > tailT + 0.03) {
            const segLen = Math.min(4.8, (headT - tailT) * totalLen);
            const midDist = headT * totalLen - segLen * 0.5;
            scratchPos.set(
              ox + scratchDir.x * midDist,
              oy + scratchDir.y * midDist,
              oz + scratchDir.z * midDist,
            );
            scratchQuat.setFromUnitVectors(scratchForward, scratchDir);
            const thickness = 0.85 + 0.35 * (1 - e.age / 95);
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
            if (allyShot) scratchColor.setRGB(1.0, 0.87, 0.54);
            else scratchColor.setRGB(1.0, 0.46, 0.35);
            this.tracers.setColorAt(tracerIdx, scratchColor);
            tracerIdx++;
          }
        }
      }

      // Directional surface & target impact spark bursts (0..170ms)
      if (e.age < 170 && impact.kind !== 'range' && sparkIdx + 3 <= MAX_SPARKS) {
        const bx = impact.origin.x - impact.end.x;
        const by = impact.origin.y - impact.end.y;
        const bz = -(impact.origin.z - impact.end.z);
        scratchDir.set(bx, by, bz);
        const len = scratchDir.length() || 1;
        scratchDir.multiplyScalar(1 / len);

        const refUp = Math.abs(scratchDir.y) < 0.88 ? scratchUp : scratchAltUp;
        scratchPerpA.crossVectors(scratchDir, refUp).normalize();
        scratchPerpB.crossVectors(scratchDir, scratchPerpA).normalize();

        const t = e.age / 170;
        const travel = 0.05 + t * 0.42;
        const seedBase = (shot.time ^ actorIdHash(shot.actorId)) >>> 0;

        if (shot.part === 'head') scratchColor.setRGB(1.0, 0.86, 0.40);
        else if (impact.kind === 'actor') scratchColor.setRGB(1.0, 0.42, 0.33);
        else scratchColor.setRGB(0.96, 0.80, 0.58);

        const cx = impact.end.x, cy = impact.end.y, cz = -impact.end.z;
        for (let s = 0; s < 3; s++) {
          const angle = ((seedBase % 97) * 0.0647) + s * 2.0943951;
          const spread = 0.42 + (s * 0.14);
          const vx = scratchDir.x + (scratchPerpA.x * Math.cos(angle) + scratchPerpB.x * Math.sin(angle)) * spread;
          const vy = scratchDir.y + (scratchPerpA.y * Math.cos(angle) + scratchPerpB.y * Math.sin(angle)) * spread - t * 0.32;
          const vz = scratchDir.z + (scratchPerpA.z * Math.cos(angle) + scratchPerpB.z * Math.sin(angle)) * spread;
          scratchEnd.set(vx, vy, vz).normalize();
          scratchPos.set(
            cx + scratchEnd.x * travel,
            cy + scratchEnd.y * travel,
            cz + scratchEnd.z * travel,
          );
          scratchQuat.setFromUnitVectors(scratchForward, scratchEnd);
          const fade = Math.max(0.12, 1 - t);
          scratchScale.set(fade, fade, fade * (shot.part === 'head' ? 1.45 : 1.0));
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

    // Planted Relay Beacon Hologram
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
      this.beaconRing.material.opacity = 0.42 + 0.32 * pulse;
      const ringScale = 0.92 + 0.22 * (0.5 + 0.5 * Math.sin(simSeconds * freq));
      this.beaconRing.scale.setScalar(ringScale);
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
    // Snap predominantly horizontal or vertical ray reflections closer to crisp box surface normals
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

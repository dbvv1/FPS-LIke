import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

function ensureUv1(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const uv = geo.getAttribute('uv');
  if (uv && !geo.getAttribute('uv1')) {
    geo.setAttribute('uv1', uv);
  }
  return geo;
}

function addPart(
  list: THREE.BufferGeometry[],
  raw: THREE.BufferGeometry,
  matrix: THREE.Matrix4,
): void {
  const g = raw.index ? raw.toNonIndexed() : raw.clone();
  raw.dispose();
  g.applyMatrix4(matrix);
  if (!g.getAttribute('uv')) {
    const count = g.getAttribute('position').count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  list.push(g);
}

/**
 * Builds sculpted industrial gooseneck courtyard luminaires (tapered octagonal plinth,
 * fluted galvanized stanchion, junction collar, arched gooseneck arm, finned die-cast cowl,
 * and recessed HDR LED lens), replacing legacy BoxGeometry lamp poles & heads in 2 merged draws.
 */
export function buildSculptedCourtyardLuminaires(
  worldBases: ReadonlyArray<readonly [number, number, number]>,
): { housingGeometry: THREE.BufferGeometry; lensGeometry: THREE.BufferGeometry } {
  const housingParts: THREE.BufferGeometry[] = [];
  const lensParts: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3(1, 1, 1);

  for (const [bx, by, bz] of worldBases) {
    // Point luminaire arm inward toward courtyard centerline (x = 0)
    const inwardYaw = bx >= 0 ? Math.PI : 0;

    const place = (
      target: THREE.BufferGeometry[],
      geo: THREE.BufferGeometry,
      lx: number,
      ly: number,
      lz: number,
      rx = 0,
      ry = 0,
      rz = 0,
    ) => {
      const cosY = Math.cos(inwardYaw);
      const sinY = Math.sin(inwardYaw);
      const wx = bx + lx * cosY - lz * sinY;
      const wy = by + ly;
      const wz = bz + lx * sinY + lz * cosY;
      e.set(rx, inwardYaw + ry, rz, 'YXZ');
      q.setFromEuler(e);
      p.set(wx, wy, wz);
      m.compose(p, q, s);
      addPart(target, geo, m);
    };

    // 1. Chamfered octagonal cast-iron anchor plinth + tapered lower boot + 2 mounting collars
    place(housingParts, new THREE.CylinderGeometry(0.145, 0.175, 0.12, 8, 1), 0, 0.06, 0);
    place(housingParts, new THREE.CylinderGeometry(0.088, 0.142, 0.34, 8, 1), 0, 0.29, 0);
    place(housingParts, new THREE.CylinderGeometry(0.098, 0.098, 0.06, 10, 1), 0, 0.48, 0);

    // 2. Tapered 12-sided galvanized steel mast + mid service electrical box + upper collar
    place(housingParts, new THREE.CylinderGeometry(0.052, 0.076, 4.12, 12, 1), 0, 2.54, 0);
    place(housingParts, new THREE.CylinderGeometry(0.072, 0.072, 0.26, 8, 1), -0.03, 1.38, 0);
    place(housingParts, new THREE.CylinderGeometry(0.068, 0.068, 0.08, 10, 1), 0, 4.56, 0);

    // 3. Arched 4-segment gooseneck cantilever arm curving inward (+X in local frame -> toward x=0)
    const armNodes: ReadonlyArray<readonly [number, number, number]> = [
      [0.05, 4.62, -0.35],
      [0.19, 4.77, -0.78],
      [0.39, 4.86, -1.24],
      [0.58, 4.85, -1.55],
    ];
    for (let i = 0; i < armNodes.length; i++) {
      const [ax, ay, rotZ] = armNodes[i]!;
      place(housingParts, new THREE.CylinderGeometry(0.034, 0.040, 0.24, 8, 1), ax, ay, 0, 0, 0, rotZ);
    }

    // 4. Die-cast beveled luminaire hood + dorsal cooling fins
    const cowl = new THREE.CylinderGeometry(0.19, 0.34, 0.11, 8, 1);
    cowl.scale(1.25, 1.0, 0.68);
    place(housingParts, cowl, 0.72, 4.81, 0, 0, Math.PI * 0.125, -0.10);
    for (const fz of [-0.10, -0.035, 0.035, 0.10]) {
      const fin = new THREE.CylinderGeometry(0.012, 0.016, 0.36, 6, 1);
      place(housingParts, fin, 0.71, 4.88, fz, 0, 0, Math.PI * 0.47);
    }

    // 5. Recessed warm HDR LED optical diffuser plate
    const lens = new THREE.CylinderGeometry(0.26, 0.28, 0.028, 8, 1);
    lens.scale(1.18, 1.0, 0.60);
    place(lensParts, lens, 0.73, 4.745, 0, 0, Math.PI * 0.125, -0.10);
  }

  const housingGeometry = ensureUv1(mergeGeometries(housingParts, false)!);
  const lensGeometry = ensureUv1(mergeGeometries(lensParts, false)!);
  for (const g of housingParts) g.dispose();
  for (const g of lensParts) g.dispose();
  return { housingGeometry, lensGeometry };
}

/**
 * Sculpted 3D tactical tri-pod recon sonar transponder puck (replaces primitive OctahedronGeometry).
 */
export function createSculptedReconPuckGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3(1, 1, 1);

  const push = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    e.set(rx, ry, rz, 'YXZ');
    q.setFromEuler(e);
    p.set(x, y, z);
    m.compose(p, q, s);
    addPart(parts, geo, m);
  };

  // Beveled 12-sided tactical sensor core + upper emitter turret + whip antenna
  push(new THREE.CylinderGeometry(0.15, 0.185, 0.075, 12, 1), 0, 0.06, 0);
  push(new THREE.CylinderGeometry(0.095, 0.145, 0.055, 12, 1), 0, 0.125, 0);
  push(new THREE.TorusGeometry(0.145, 0.018, 6, 16), 0, 0.095, 0, Math.PI * 0.5, 0, 0);
  push(new THREE.CylinderGeometry(0.012, 0.020, 0.18, 8, 1), 0.045, 0.22, 0);
  // 3 deployed stabilizer outrigger legs
  for (let k = 0; k < 3; k++) {
    const ang = (k * Math.PI * 2) / 3 + 0.26;
    const leg = new THREE.CylinderGeometry(0.016, 0.024, 0.17, 6, 1);
    push(leg, Math.cos(ang) * 0.16, 0.042, Math.sin(ang) * 0.16, Math.sin(ang) * 0.95, 0, -Math.cos(ang) * 0.95);
  }

  const merged = ensureUv1(mergeGeometries(parts, false)!);
  for (const g of parts) g.dispose();
  return merged;
}

/**
 * Sculpted 3D tactical split-chevron reveal lock marker (replaces primitive OctahedronGeometry).
 */
export function createSculptedRevealBracketGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3(1, 1, 1);

  const push = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rz: number) => {
    e.set(0, 0, rz);
    q.setFromEuler(e);
    p.set(x, y, z);
    m.compose(p, q, s);
    addPart(parts, geo, m);
  };

  // Downward-pointing tactical twin-wing chevron + precision lock ring
  push(new THREE.CylinderGeometry(0.018, 0.022, 0.16, 6, 1), -0.052, 0.04, 0, -0.64);
  push(new THREE.CylinderGeometry(0.018, 0.022, 0.16, 6, 1), 0.052, 0.04, 0, 0.64);
  push(new THREE.CylinderGeometry(0.012, 0.028, 0.07, 6, 1), 0, -0.045, 0, Math.PI);
  const ring = new THREE.TorusGeometry(0.115, 0.012, 6, 16);
  e.set(Math.PI * 0.5, 0, 0);
  q.setFromEuler(e);
  p.set(0, 0.06, 0);
  m.compose(p, q, s);
  addPart(parts, ring, m);

  const merged = ensureUv1(mergeGeometries(parts, false)!);
  for (const g of parts) g.dispose();
  return merged;
}

/**
 * 3D crossed star-burst spall & ember flash mesh for bullet impacts (replaces SphereGeometry(.032) yellow ball).
 */
export function createSculptedImpactSpallGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const uvs: number[] = [];
  // 4 crossed asymmetric tapered diamond spikes radiating along +Z surface normal & tangent plane
  const fins: ReadonlyArray<readonly [number, number, number, number, number]> = [
    [1, 0, 0, 0.052, 0.014],
    [0, 1, 0, 0.052, 0.014],
    [0.7071, 0.7071, 0, 0.042, 0.011],
    [-0.7071, 0.7071, 0, 0.042, 0.011],
  ];
  for (const [ax, ay, , span, halfW] of fins) {
    const px = -ay * halfW;
    const py = ax * halfW;
    // Tip along +axis + forward normal lift, tail along -axis
    const tip = [ax * span, ay * span, 0.018] as const;
    const tail = [-ax * span, -ay * span, 0.018] as const;
    const left = [px, py, 0.004] as const;
    const right = [-px, -py, 0.004] as const;
    const apex = [0, 0, 0.046] as const;
    const tris: ReadonlyArray<readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]]> = [
      [left, tip, apex],
      [tip, right, apex],
      [right, tail, apex],
      [tail, left, apex],
    ];
    for (const [a, b, c] of tris) {
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      nrm.push(0, 0, 1, 0, 0, 1, 0, 0, 1);
      uvs.push(0, 0, 1, 0, 0.5, 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return ensureUv1(geo);
}

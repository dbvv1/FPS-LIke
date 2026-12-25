import type { WeaponId } from '../sim/types.js';

export type Cue =
  | 'shot'
  | 'step'
  | 'reload-out'
  | 'reload-in'
  | 'reload-bolt'
  | 'bolt'
  | 'reload-ready'
  | 'hit'
  | 'head'
  | 'kill'
  | 'hurt'
  | 'plant'
  | 'defuse'
  | 'beacon-tick'
  | 'round-end'
  | 'smoke-bloom'
  | 'smoke-fade'
  | 'recon-pulse'
  | 'relay-start'
  | 'relay-cancel'
  | 'relay-confirm';

export type FootstepSurface = 'stone-paver' | 'iron-grate' | 'metal-plinth';

const CUE_DURATION: Readonly<Record<Cue, number>> = Object.freeze({
  shot: 0.24,
  step: 0.10,
  'reload-out': 0.10,
  'reload-in': 0.10,
  'reload-bolt': 0.12,
  bolt: 0.12,
  'reload-ready': 0.085,
  hit: 0.10,
  head: 0.10,
  kill: 0.25,
  hurt: 0.14,
  plant: 0.20,
  defuse: 0.22,
  'beacon-tick': 0.065,
  'round-end': 0.28,
  'smoke-bloom': 0.32,
  'smoke-fade': 0.26,
  'recon-pulse': 0.24,
  'relay-start': .108,
  'relay-cancel': .13,
  'relay-confirm': .19,
});

// Layered physical foley synthesis: multi-band transient + resonant body + mechanical/courtyard tail.
export function synthesize(cue: Cue, weapon: WeaponId, rate: number, surface: FootstepSurface = 'stone-paver') {
  const duration = CUE_DURATION[cue];
  const samples = new Float32Array(Math.ceil(rate * duration));
  let seed = 0x51f15e, low = 0, band = 0, air = 0, peak = 0;
  const pistol = weapon === 'pistol';
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    const noise = (seed >>> 0) / 0x80000000 - 1;
    low += 0.09 * (noise - low);
    band += 0.32 * (noise - band);
    air += 0.68 * (noise - air);
    const grit = air - band;
    let value = 0;
    if (cue === 'shot') {
      const pitch = pistol ? 178 : 124;
      const snap = grit * Math.exp(-t / 0.0032) * 0.95;
      const crack = (noise - band) * Math.exp(-t / (pistol ? 0.010 : 0.014));
      const body = (
        Math.sin(2 * Math.PI * (pitch * t - 82 * t * t))
        + 0.22 * Math.sin(2 * Math.PI * (pitch * 2.35 * t))
      ) * Math.exp(-t / 0.048);
      const tail = (band - low) * Math.exp(-t / 0.068);
      const boltClack = t > 0.033
        ? (
          (noise - low) * Math.exp(-(t - 0.033) / 0.007) * 0.22
          + Math.sin(2 * Math.PI * 1940 * (t - 0.033)) * Math.exp(-(t - 0.033) / 0.009) * 0.11
        )
        : 0;
      const yardSlap = t > 0.058 ? (band - low) * Math.exp(-(t - 0.058) / 0.052) * 0.18 : 0;
      value = snap + 0.68 * crack + 0.50 * body + 0.30 * tail + boltClack + yardSlap;
    } else if (cue === 'step') {
      if (surface === 'iron-grate') {
        // Cast-iron perimeter drainage grate: crisp high-Q bar clink + hollow trench resonance + boot sole
        const grateClink = (
          0.52 * Math.sin(2 * Math.PI * 1380 * t) * Math.exp(-t / 0.015)
          + 0.34 * Math.sin(2 * Math.PI * 2210 * t) * Math.exp(-t / 0.010)
          + grit * Math.exp(-t / 0.0042) * 0.76
        );
        const trenchBody = low * Math.exp(-t / 0.019) * 1.35 + Math.sin(2 * Math.PI * 165 * t) * Math.exp(-t / 0.024) * 0.32;
        const kitRustle = t > 0.013 ? (band - low) * Math.exp(-(t - 0.013) / 0.022) * 0.22 : 0;
        value = grateClink + trenchBody + kitRustle;
      } else if (surface === 'metal-plinth') {
        // Relay beacon armored steel plinth: damped thick-plate thump + metallic midharmonic ring
        const plateImpact = (band - low) * Math.exp(-t / 0.005) * 0.72;
        const steelModes = (
          0.58 * Math.sin(2 * Math.PI * (240 * t - 110 * t * t)) * Math.exp(-t / 0.028)
          + 0.36 * Math.sin(2 * Math.PI * 690 * t) * Math.exp(-t / 0.019)
          + 0.22 * Math.sin(2 * Math.PI * 1140 * t) * Math.exp(-t / 0.013)
        );
        const subThump = low * Math.exp(-t / 0.024) * 1.55;
        value = plateImpact + steelModes + subThump;
      } else {
        // Boot heel stone-paver grit + weighted sole thud + tactical Cordura gear rustle
        const heelGrit = grit * Math.exp(-t / 0.0055) * 0.68;
        const soleThud = low * Math.exp(-t / 0.022) * 1.85 + Math.sin(2 * Math.PI * (92 * t - 180 * t * t)) * Math.exp(-t / 0.016) * 0.34;
        const kitRustle = t > 0.014 ? (band - low) * Math.exp(-(t - 0.014) / 0.024) * 0.26 : 0;
        value = heelGrit + soleThud + kitRustle;
      }
    } else if (cue === 'hit' || cue === 'head' || cue === 'kill') {
      const pitch = cue === 'hit' ? 980 : cue === 'head' ? 1640 : 760;
      const armorImpact = (cue === 'head' ? grit : (band - low)) * Math.exp(-t / 0.006) * (cue === 'head' ? 0.52 : 0.38);
      const bell = (
        Math.sin(2 * Math.PI * pitch * t)
        + 0.28 * Math.sin(2 * Math.PI * pitch * 1.52 * t)
      ) * Math.exp(-t / (cue === 'kill' ? 0.065 : 0.025)) * 0.52;
      const confirm = cue === 'kill' && t > 0.062
        ? (
          0.42 * Math.sin(2 * Math.PI * 1140 * (t - 0.062)) * Math.exp(-(t - 0.062) / 0.058)
          + 0.20 * Math.sin(2 * Math.PI * 185 * (t - 0.062)) * Math.exp(-(t - 0.062) / 0.042)
        )
        : 0;
      value = armorImpact + bell + confirm;
    } else if (cue === 'hurt') {
      const drop = 152 * t - 270 * t * t;
      value = Math.sin(2 * Math.PI * drop) * Math.exp(-t / 0.046) * 0.68 + (band - low) * Math.exp(-t / 0.018) * 0.48;
    } else if (cue === 'relay-start' || cue === 'relay-cancel' || cue === 'relay-confirm') {
      // Original electronic fixture sounds (short non-musical transients).
      // Touch: rising contact pulse; abort: soft downward double click;
      // confirm: bright resonant latch with a single longer tail.
      if (cue === 'relay-start') {
        value = .38 * grit * Math.exp(-t/.0035)
          + .68 * Math.sin(2*Math.PI*(460*t + 990*t*t)) * Math.exp(-t/.029);
      } else if (cue === 'relay-cancel') {
        value = .28 * grit * Math.exp(-t/.004)
          + .61 * Math.sin(2*Math.PI*(710*t - 1740*t*t)) * Math.exp(-t/.022);
        if(t>.052) { const d=t-.052; value += .24*grit*Math.exp(-d/.005)
          + .34*Math.sin(2*Math.PI*340*d)*Math.exp(-d/.024); }
      } else {
        value = .38*grit*Math.exp(-t/.004) + .42*Math.sin(2*Math.PI*390*t)*Math.exp(-t/.025);
        if(t>.037) { const d=t-.037; value += (.56*Math.sin(2*Math.PI*1080*d)
          + .17*Math.sin(2*Math.PI*2230*d))*Math.exp(-d/.044); }
      }
    } else if (cue === 'plant') {
      // Pelican latch mechanical clamp + transponder arming harmonic
      const latch = (grit * 0.55 + (band - low) * 0.45) * Math.exp(-t / 0.009) * 0.62;
      const servo = Math.sin(2 * Math.PI * (640 * t + 280 * t * t)) * Math.exp(-t / 0.072) * 0.48;
      const lock = t > 0.085 ? Math.sin(2 * Math.PI * 1280 * (t - 0.085)) * Math.exp(-(t - 0.085) / 0.038) * 0.34 : 0;
      value = latch + servo + lock;
    } else if (cue === 'defuse') {
      const clamp = grit * Math.exp(-t / 0.008) * 0.44;
      const first = Math.sin(2 * Math.PI * 880 * t) * Math.exp(-t / 0.055) * 0.45;
      const second = t > 0.075
        ? (
          Math.sin(2 * Math.PI * 1320 * (t - 0.075))
          + 0.24 * Math.sin(2 * Math.PI * 1980 * (t - 0.075))
        ) * Math.exp(-(t - 0.075) / 0.062) * 0.48
        : 0;
      value = clamp + first + second;
    } else if (cue === 'beacon-tick') {
      const click = grit * Math.exp(-t / 0.003) * 0.24;
      value = click + (Math.sin(2 * Math.PI * 1480 * t) + 0.32 * Math.sin(2 * Math.PI * 2960 * t)) * Math.exp(-t / 0.018) * 0.55;
    } else if (cue === 'round-end') {
      const lead = Math.sin(2 * Math.PI * 520 * t) * Math.exp(-t / 0.085) * 0.42;
      const fifth = t > 0.08 ? (Math.sin(2 * Math.PI * 780 * (t - 0.08)) + 0.22 * Math.sin(2 * Math.PI * 1040 * (t - 0.08))) * Math.exp(-(t - 0.08) / 0.085) * 0.45 : 0;
      value = lead + fifth;
    } else if (cue === 'smoke-bloom') {
      const canister = (noise - band) * Math.exp(-t / 0.012) * 0.55;
      const swell = Math.sin(Math.min(1, t / duration) * Math.PI);
      const whoosh = (band - low * 0.65) * (0.35 + 0.65 * swell) * Math.exp(-t / 0.18) * 0.9;
      value = canister + whoosh;
    } else if (cue === 'smoke-fade') {
      const envelope = Math.sin(Math.min(1, t / duration) * Math.PI);
      value = ((air - band) * 0.55 + (band - low) * 0.45) * envelope * Math.exp(-t / 0.16);
    } else if (cue === 'recon-pulse') {
      const sweep = 920 * t + 960 * t * t;
      const ping = Math.sin(2 * Math.PI * sweep) * Math.exp(-t / 0.075) * 0.52;
      const echo = t > 0.06 ? Math.sin(2 * Math.PI * 1380 * (t - 0.06)) * Math.exp(-(t - 0.06) / 0.07) * 0.22 : 0;
      value = ping + echo;
    } else if (cue === 'reload-out') {
      const pitch = pistol ? 370 : 325;
      const catchDetent = (grit * 0.65 + Math.sin(2 * Math.PI * 2380 * t) * 0.35) * Math.exp(-t / 0.0055) * 0.62;
      const slideOut = (band - low) * Math.exp(-t / 0.030) * 0.38 + Math.sin(2 * Math.PI * (pitch * t - 98 * t * t)) * Math.exp(-t / 0.025) * 0.34;
      value = catchDetent + slideOut;
    } else if (cue === 'reload-in') {
      const pitch = pistol ? 515 : 465;
      const seatSlap = (noise - low) * Math.exp(-t / 0.0085) * 0.58 + Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t / 0.022) * 0.36;
      const latchLock = t > 0.028
        ? (
          grit * Math.exp(-(t - 0.028) / 0.0045) * 0.50
          + Math.sin(2 * Math.PI * (pitch * 1.52) * (t - 0.028)) * Math.exp(-(t - 0.028) / 0.013) * 0.28
        )
        : 0;
      value = seatSlap + latchLock;
    } else if (cue === 'reload-bolt' || cue === 'bolt') {
      const pitch = (pistol ? 745 : 685) + (cue === 'reload-bolt' ? 22 : 0);
      const springDraw = (noise - low) * Math.exp(-t / 0.009) * 0.56 + Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t / 0.020) * 0.28;
      const lugSlam = t > 0.038
        ? (
          (noise - low) * Math.exp(-(t - 0.038) / 0.0085) * 0.54
          + Math.sin(2 * Math.PI * 1840 * (t - 0.038)) * Math.exp(-(t - 0.038) / 0.015) * 0.26
        )
        : 0;
      value = springDraw + lugSlam;
    } else {
      const pitch = pistol ? 585 : 525;
      value = low * Math.exp(-t / 0.018) * 0.95 + (band - low) * Math.exp(-t / 0.011) * 0.38 + Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t / 0.016) * 0.24;
    }
    // Short attack avoids a DC edge; tail reaches silence rather than hard truncation.
    value *= Math.min(1, t / 0.0008) * Math.min(1, Math.max(0, duration - t) / 0.008);
    samples[i] = value;
    peak = Math.max(peak, Math.abs(value));
  }
  if (peak > 0) for (let i = 0; i < samples.length; i++) samples[i] = samples[i]! / peak * 0.75;
  return samples;
}

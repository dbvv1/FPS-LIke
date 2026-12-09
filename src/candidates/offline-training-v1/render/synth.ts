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
  | 'recon-pulse';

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
});

// Original synthesis recipe: filtered transient + body + mechanical/tactical tail. No recordings/assets.
export function synthesize(cue: Cue, weapon: WeaponId, rate: number) {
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
    air += 0.62 * (noise - air);
    let value = 0;
    if (cue === 'shot') {
      const pitch = pistol ? 175 : 125;
      const crack = (noise - band) * Math.exp(-t / (pistol ? 0.010 : 0.014));
      const body = Math.sin(2 * Math.PI * (pitch * t - 80 * t * t)) * Math.exp(-t / 0.048);
      const tail = (band - low) * Math.exp(-t / 0.065);
      const mechanism = t > 0.033 ? (noise - low) * Math.exp(-(t - 0.033) / 0.008) * 0.18 : 0;
      value = 0.7 * crack + 0.48 * body + 0.32 * tail + mechanism;
    } else if (cue === 'step') {
      value = low * Math.exp(-t / 0.022) * 2 + Math.sin(2 * Math.PI * 80 * t) * Math.exp(-t / 0.015) * 0.2;
    } else if (cue === 'hit' || cue === 'head' || cue === 'kill') {
      const pitch = cue === 'hit' ? 1000 : cue === 'head' ? 1600 : 750;
      value = (Math.sin(2 * Math.PI * pitch * t) + 0.25 * Math.sin(2 * Math.PI * pitch * 1.5 * t)) * Math.exp(-t / (cue === 'kill' ? 0.065 : 0.023)) * 0.5;
      if (cue === 'kill' && t > 0.065) value += 0.4 * Math.sin(2 * Math.PI * 1125 * (t - 0.065)) * Math.exp(-(t - 0.065) / 0.055);
    } else if (cue === 'hurt') {
      const drop = 148 * t - 260 * t * t;
      value = Math.sin(2 * Math.PI * drop) * Math.exp(-t / 0.045) * 0.65 + (band - low) * Math.exp(-t / 0.018) * 0.45;
    } else if (cue === 'plant') {
      value = Math.sin(2 * Math.PI * 660 * t) * Math.exp(-t / 0.07) * 0.5;
    } else if (cue === 'defuse') {
      const first = Math.sin(2 * Math.PI * 880 * t) * Math.exp(-t / 0.055) * 0.45;
      const second = t > 0.075 ? Math.sin(2 * Math.PI * 1320 * (t - 0.075)) * Math.exp(-(t - 0.075) / 0.06) * 0.48 : 0;
      value = first + second;
    } else if (cue === 'beacon-tick') {
      value = (Math.sin(2 * Math.PI * 1480 * t) + 0.3 * Math.sin(2 * Math.PI * 2960 * t)) * Math.exp(-t / 0.018) * 0.55;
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
      const pitch = pistol ? 360 : 320;
      const catchClick = (noise - band) * Math.exp(-t / 0.006) * 0.58;
      const slideOut = (band - low) * Math.exp(-t / 0.028) * 0.35 + Math.sin(2 * Math.PI * (pitch * t - 95 * t * t)) * Math.exp(-t / 0.024) * 0.32;
      value = catchClick + slideOut;
    } else if (cue === 'reload-in') {
      const pitch = pistol ? 510 : 470;
      const seatThud = (noise - low) * Math.exp(-t / 0.008) * 0.55 + Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t / 0.022) * 0.34;
      const latchLock = t > 0.028 ? ((noise - band) * Math.exp(-(t - 0.028) / 0.005) * 0.45 + Math.sin(2 * Math.PI * (pitch * 1.45) * (t - 0.028)) * Math.exp(-(t - 0.028) / 0.012) * 0.24) : 0;
      value = seatThud + latchLock;
    } else if (cue === 'reload-bolt' || cue === 'bolt') {
      const pitch = (pistol ? 740 : 680) + (cue === 'reload-bolt' ? 20 : 0);
      const draw = (noise - low) * Math.exp(-t / 0.009) * 0.56 + Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t / 0.020) * 0.28;
      const slam = t > 0.038 ? ((noise - low) * Math.exp(-(t - 0.038) / 0.009) * 0.52 + Math.sin(2 * Math.PI * (pitch * 1.18) * (t - 0.038)) * Math.exp(-(t - 0.038) / 0.016) * 0.26) : 0;
      value = draw + slam;
    } else {
      const pitch = pistol ? 585 : 525;
      value = low * Math.exp(-t / 0.018) * 0.95 + (band - low) * Math.exp(-t / 0.010) * 0.35 + Math.sin(2 * Math.PI * pitch * t) * Math.exp(-t / 0.016) * 0.22;
    }
    // Short attack avoids a DC edge; tail reaches silence rather than hard truncation.
    value *= Math.min(1, t / 0.0008) * Math.min(1, Math.max(0, duration - t) / 0.008);
    samples[i] = value;
    peak = Math.max(peak, Math.abs(value));
  }
  if (peak > 0) for (let i = 0; i < samples.length; i++) samples[i] = samples[i]! / peak * 0.75;
  return samples;
}

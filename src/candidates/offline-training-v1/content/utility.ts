import { freeze } from './freeze.js';
import type { UtilityCharges, UtilityKind } from '../sim/types.js';

export type UtilitySpec = {
  radius: number;
  centerOffsetY: number;
  deployTicks: number;
  durationTicks: number;
  cooldownTicks: number;
  equipTicks: number;
  launchSpeed: number;
  gravity: number;
};

export const UTILITY = freeze({
  smoke: {
    radius: 2.8,
    centerOffsetY: 1.2,
    deployTicks: 21, // 0.35s deploy delay at 60 Hz
    durationTicks: 540, // 9.0s active volumetric occlusion at 60 Hz
    cooldownTicks: 24,
    equipTicks: 10,
    launchSpeed: 16.5,
    gravity: 18,
  },
  recon: {
    radius: 9.5,
    centerOffsetY: 0.55,
    deployTicks: 15, // 0.25s deploy delay at 60 Hz
    durationTicks: 240, // 4.0s active scan window at 60 Hz
    cooldownTicks: 24,
    equipTicks: 8,
    launchSpeed: 16.5,
    gravity: 18,
  },
} satisfies Record<UtilityKind, UtilitySpec>);

export const SQUAD_UTILITY_LOADOUTS = freeze([
  { smoke: 1, recon: 1 }, // slot 0: flex / player
  { smoke: 2, recon: 1 }, // slot 1: controller
  { smoke: 1, recon: 2 }, // slot 2: initiator
  { smoke: 1, recon: 1 }, // slot 3: sentinel
  { smoke: 1, recon: 1 }, // slot 4: vanguard / anchor
] satisfies readonly UtilityCharges[]);

export function roundUtilityCharges(teamSlot: number, squadMode: boolean, isBot: boolean): UtilityCharges {
  if (!squadMode || !isBot) return { smoke: 1, recon: 1 };
  const preset = SQUAD_UTILITY_LOADOUTS[teamSlot % SQUAD_UTILITY_LOADOUTS.length]!;
  return { smoke: preset.smoke, recon: preset.recon };
}

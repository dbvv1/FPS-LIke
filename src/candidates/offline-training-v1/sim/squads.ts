import { MAP } from '../content/map.js';
import { flatDistance } from './math.js';
import type { Observation } from './game.js';
import { SECOND, type Side, type UtilityKind, type Vec3 } from './types.js';
/** Versioned, opt-in formation. Kept outside MAP so old baked navigation/hash is unchanged. */
export function squadSpawn(side: Side, slot: number): Vec3 {
  return { x: -10.5 + (slot % 3) * 1.1, y: 0, z: (side === 'attack' ? -1 : 1) * (14 + Math.floor(slot / 3) * 1.2) };
}
export type SquadUtilityIntent = {
  kind: UtilityKind;
  target: Vec3;
  tag: 'cross-smoke' | 'entry-smoke' | 'plant-smoke' | 'entry-recon' | 'choke-smoke' | 'lane-recon' | 'postplant-recon' | 'retake-recon' | 'defuse-smoke';
};
export type SquadPlan = {
  role: 'carry' | 'recover' | 'advance' | 'hold' | 'defuse' | 'cover';
  goal: Vec3;
  interact: boolean;
  routeIndex: number;
  utility?: SquadUtilityIntent;
  lookAt?: Vec3;
};
/** No GameState or hidden enemies accepted. Friendly positions and legal utility observations only. */
export function squadPlan(o: Observation, slot: number, progress = 0, roundElapsed = 0): SquadPlan {
  const self = o.self;
  const fullSquad = (o.allies?.length ?? 0) >= 5;
  const alive = (o.allies ?? [{ id: self.id, position: self.position, hp: self.hp, bot: self.bot }]).filter(a => a.hp > 0);
  const bots = alive.filter(a => a.bot !== null).sort((a, b) => a.id.localeCompare(b.id));
  const nearest = (position: Vec3) => [...bots].sort((a, b) => flatDistance(a.position, position) - flatDistance(b.position, position) || a.id.localeCompare(b.id))[0]?.id;
  let routeIndex = progress;
  const cover = [{ x: -7, y: 0, z: 9 }, { x: -2, y: 0, z: 9 }, { x: 2, y: 0, z: 9 }, { x: 7, y: 0, z: 9 }, { x: 0, y: 0, z: 14 }][slot % 5]!;
  const revealed = o.revealedEnemies?.length
    ? [...o.revealedEnemies].sort((a, b) => flatDistance(self.position, a.position) - flatDistance(self.position, b.position))[0]
    : undefined;
  const canThrow = (kind: UtilityKind) =>
    (self.utility?.[kind] ?? 0) > 0 && !self.reload && o.time >= (self.nextUtility ?? 0) && o.enemies.length === 0;
  const friendlyUtilityNear = (kind: UtilityKind, target: Vec3, within = 3.8) =>
    (o.utilities ?? []).some(u => u.team === self.team && u.kind === kind && flatDistance(u.position, target) <= within);
  const enemySmokeNear = (target: Vec3, within = 3.2) =>
    (o.utilities ?? []).some(u => u.team !== self.team && u.kind === 'smoke' && u.active && flatDistance(u.position, target) <= within);

  if (o.bomb.planted) {
    // A closer covering teammate must not reset a defuse already accepted by
    // Game. Once that interaction ends, normal nearest-bot selection resumes.
    const active = o.alliedInteraction?.kind === 'defuse' ? alive.find(a => a.id === o.alliedInteraction!.actorId)?.id : undefined;
    const defuser = self.side === 'defend' ? active ?? nearest(o.bomb.position) : undefined;
    if (self.id === defuser) {
      const dist = flatDistance(self.position, o.bomb.position);
      const defuseSmokeTarget = { x: o.bomb.position.x, y: 0, z: Math.max(-2, o.bomb.position.z - 1.4) };
      if (fullSquad && active !== self.id && dist < 2.2 && canThrow('smoke') && !revealed && !friendlyUtilityNear('smoke', defuseSmokeTarget, 3.2)) {
        return { role: 'defuse', goal: { ...o.bomb.position }, interact: false, routeIndex, utility: { kind: 'smoke', target: defuseSmokeTarget, tag: 'defuse-smoke' } };
      }
      return { role: 'defuse', goal: { ...o.bomb.position }, interact: dist < 1.4, routeIndex, ...(revealed ? { lookAt: { ...revealed.position } } : {}) };
    }
    let utility: SquadUtilityIntent | undefined;
    if (self.side === 'defend') {
      const reconTarget = { x: o.bomb.position.x + (slot % 2 ? 1.8 : -1.8), y: 0, z: Math.min(13.8, o.bomb.position.z + 2.2) };
      const chokeSmokeTarget = { x: o.bomb.position.x, y: 0, z: Math.max(-1, o.bomb.position.z - 3.6) };
      const defuserNear = defuser !== undefined && alive.some(a => a.id === defuser && flatDistance(a.position, o.bomb.position) < 4.5);
      if (canThrow('recon') && flatDistance(self.position, reconTarget) < 15.5 && !friendlyUtilityNear('recon', o.bomb.position, 5.5)) {
        utility = { kind: 'recon', target: reconTarget, tag: 'retake-recon' };
      } else if (defuserNear && canThrow('smoke') && flatDistance(self.position, chokeSmokeTarget) < 15.5 && !friendlyUtilityNear('smoke', chokeSmokeTarget, 3.6)) {
        utility = { kind: 'smoke', target: chokeSmokeTarget, tag: 'defuse-smoke' };
      }
      const retakeCover = [
        { x: o.bomb.position.x - 2.6, y: 0, z: o.bomb.position.z + 0.8 },
        { x: o.bomb.position.x - 1.4, y: 0, z: o.bomb.position.z + 1.8 },
        { x: o.bomb.position.x + 1.4, y: 0, z: o.bomb.position.z + 1.8 },
        { x: o.bomb.position.x + 2.6, y: 0, z: o.bomb.position.z + 0.8 },
        { x: o.bomb.position.x, y: 0, z: o.bomb.position.z + 2.8 },
      ][slot % 5]!;
      const retakeGoal = revealed && flatDistance(self.position, revealed.position) < 13
        ? { x: retakeCover.x * 0.4 + revealed.position.x * 0.6, y: 0, z: retakeCover.z * 0.4 + revealed.position.z * 0.6 }
        : retakeCover;
      return { role: 'cover', goal: fullSquad ? { ...retakeGoal } : { ...cover }, interact: false, routeIndex, ...(utility ? { utility } : {}), ...(revealed ? { lookAt: { ...revealed.position } } : {}) };
    }
    const postPlantRecon = { x: slot % 2 ? 3.4 : -3.4, y: 0, z: 12.6 };
    if (canThrow('recon') && flatDistance(self.position, postPlantRecon) < 15 && !friendlyUtilityNear('recon', postPlantRecon, 6.0)) {
      utility = { kind: 'recon', target: postPlantRecon, tag: 'postplant-recon' };
    }
    const postPlantHold = [{ x: -6.5, y: 0, z: 8.2 }, { x: -2.2, y: 0, z: 7.4 }, { x: 2.2, y: 0, z: 7.4 }, { x: 6.5, y: 0, z: 8.2 }, { x: 0, y: 0, z: 6.2 }][slot % 5]!;
    const watchBomb = revealed ? { ...revealed.position } : { ...o.bomb.position };
    return { role: 'cover', goal: fullSquad ? { ...postPlantHold } : { ...cover }, interact: false, routeIndex, ...(utility ? { utility } : {}), ...(fullSquad || revealed ? { lookAt: watchBomb } : {}) };
  }

  if (self.side === 'defend') {
    let utility: SquadUtilityIntent | undefined;
    const earlyMidMouth = { x: -1.3, y: 0, z: 7.6 };
    if (slot === 1 && alive.length >= 3 && self.position.z > 12.0 && canThrow('smoke') && !friendlyUtilityNear('smoke', earlyMidMouth, 3.6)) {
      utility = { kind: 'smoke', target: earlyMidMouth, tag: 'choke-smoke' };
    } else if (self.position.z <= 11.2) {
      if (self.position.x < -3.5 && canThrow('recon')) {
        const westScout = { x: -8.0, y: 0, z: 4.2 };
        if (flatDistance(self.position, westScout) < 14 && !friendlyUtilityNear('recon', westScout, 4.8)) utility = { kind: 'recon', target: westScout, tag: 'lane-recon' };
      } else if (self.position.x > 3.5 && canThrow('recon')) {
        const eastScout = { x: 8.0, y: 0, z: 4.2 };
        if (flatDistance(self.position, eastScout) < 14 && !friendlyUtilityNear('recon', eastScout, 4.8)) utility = { kind: 'recon', target: eastScout, tag: 'lane-recon' };
      } else if (Math.abs(self.position.x) <= 3.5 && self.position.z <= 9.6 && canThrow('recon')) {
        const midScout = { x: 0, y: 0, z: 3.4 };
        if (flatDistance(self.position, midScout) < 14.5 && !friendlyUtilityNear('recon', midScout, 4.8)) utility = { kind: 'recon', target: midScout, tag: 'lane-recon' };
      }
    }
    const rank = bots.findIndex(b => b.id === self.id);
    // Once initial smokes clear without a plant, lead defenders sweep the lanes to clear remaining lurkers.
    if (fullSquad && roundElapsed >= 11.5 * SECOND && rank >= 0 && rank < 2) {
      const sweepGoal = rank === 0 ? { x: -8.8, y: 0, z: -12.5 } : { x: -5.8, y: 0, z: -10.5 };
      return { role: 'hold', goal: sweepGoal, interact: false, routeIndex, ...(utility ? { utility } : {}), ...(revealed ? { lookAt: { ...revealed.position } } : {}) };
    }
    const activeHold = fullSquad && bots.length < 5 && rank >= 0
      ? [{ x: -2, y: 0, z: 9 }, { x: 2, y: 0, z: 9 }, { x: -7, y: 0, z: 9 }, { x: 7, y: 0, z: 9 }][rank % 4]!
      : cover;
    const holdGoal = revealed && flatDistance(activeHold, revealed.position) < 9.5
      ? { x: activeHold.x * 0.7 + revealed.position.x * 0.3, y: 0, z: Math.max(7.6, activeHold.z - 0.8) }
      : { ...activeHold };
    return { role: 'hold', goal: holdGoal, interact: false, routeIndex, ...(utility ? { utility } : {}), ...(revealed ? { lookAt: { ...revealed.position } } : {}) };
  }

  if (!o.bomb.carrier && self.id === nearest(o.bomb.position)) {
    return { role: 'recover', goal: { ...o.bomb.position }, interact: false, routeIndex, ...(revealed ? { lookAt: { ...revealed.position } } : {}) };
  }
  const carrier = o.bomb.carrier === self.id;
  let laneIndex = slot % 3;
  // Reroute around an active defender mid-choke smoke before committing into the center divider.
  if (laneIndex === 1 && !carrier && routeIndex < 2 && self.position.z < -4.2 && enemySmokeNear({ x: -1.3, y: 0, z: 7.6 }, 3.8)) {
    laneIndex = slot % 2 === 0 ? 0 : 2;
  }
  const route = MAP.routes[laneIndex]!;
  // Stage through the approach and lane before converging on the bomb point.
  while (routeIndex < 2 && flatDistance(self.position, route[routeIndex]!) < 0.65) routeIndex++;

  let utility: SquadUtilityIntent | undefined;
  const distToSite = flatDistance(self.position, MAP.site);
  const westCrossSmoke = { x: -6.05, y: 0, z: -3.0 };
  const centerCrossSmoke = { x: 1.5, y: 0, z: -7.8 };
  const plantSmokeTarget = { x: 0, y: 0, z: 13.0 };
  // Seal the west-cover and center-dogleg crossing sightlines out of deployment in every round.
  if (slot === 1 && alive.length >= 3 && self.position.z < -12.0 && canThrow('smoke') && !friendlyUtilityNear('smoke', westCrossSmoke, 3.4)) {
    utility = { kind: 'smoke', target: westCrossSmoke, tag: 'cross-smoke' };
  } else if (slot === 2 && alive.length >= 3 && self.position.z < -12.0 && canThrow('smoke') && !friendlyUtilityNear('smoke', centerCrossSmoke, 3.4)) {
    utility = { kind: 'smoke', target: centerCrossSmoke, tag: 'cross-smoke' };
  } else if (fullSquad && carrier && distToSite <= 3.6 && canThrow('smoke') && !friendlyUtilityNear('smoke', plantSmokeTarget, 2.8)) {
    utility = { kind: 'smoke', target: plantSmokeTarget, tag: 'plant-smoke' };
  } else if (distToSite > 4.0) {
    if (Math.abs(self.position.x) < 3.3 && self.position.z > -4.2 && self.position.z < 5.8) {
      const rightCrossSmoke = { x: 2.2, y: 0, z: 9.6 };
      const backSiteSmoke = { x: -0.2, y: 0, z: 12.6 };
      const siteRecon = { x: -2.6, y: 0, z: 10.4 };
      if (!carrier && canThrow('smoke') && !friendlyUtilityNear('smoke', rightCrossSmoke, 3.5)) {
        utility = { kind: 'smoke', target: rightCrossSmoke, tag: 'entry-smoke' };
      } else if (canThrow('recon') && !friendlyUtilityNear('recon', siteRecon, 4.8)) {
        utility = { kind: 'recon', target: siteRecon, tag: 'entry-recon' };
      } else if (!carrier && canThrow('smoke') && self.position.z > -1.0 && !friendlyUtilityNear('smoke', backSiteSmoke, 3.5)) {
        utility = { kind: 'smoke', target: backSiteSmoke, tag: 'entry-smoke' };
      }
    } else if (self.position.x < -4.8 && self.position.z > -0.8 && self.position.z < 6.8) {
      const westRecon = { x: -5.4, y: 0, z: 10.6 };
      const leftCrossSmoke = { x: -2.2, y: 0, z: 9.6 };
      if (canThrow('recon') && !friendlyUtilityNear('recon', westRecon, 4.8)) {
        utility = { kind: 'recon', target: westRecon, tag: 'entry-recon' };
      } else if (!carrier && canThrow('smoke') && self.position.z > 3.2 && !friendlyUtilityNear('smoke', leftCrossSmoke, 3.5)) {
        utility = { kind: 'smoke', target: leftCrossSmoke, tag: 'entry-smoke' };
      }
    } else if (self.position.x > 4.8 && self.position.z > 2.0 && self.position.z < 6.8) {
      const eastRecon = { x: 5.4, y: 0, z: 10.6 };
      const rightSiteSmoke = { x: 2.2, y: 0, z: 9.6 };
      if (canThrow('recon') && !friendlyUtilityNear('recon', eastRecon, 4.8)) {
        utility = { kind: 'recon', target: eastRecon, tag: 'entry-recon' };
      } else if (!carrier && canThrow('smoke') && self.position.z > 3.6 && !friendlyUtilityNear('smoke', rightSiteSmoke, 3.5)) {
        utility = { kind: 'smoke', target: rightSiteSmoke, tag: 'entry-smoke' };
      }
    }
  }

  const entrySmokeUp = friendlyUtilityNear('smoke', { x: 2.2, y: 0, z: 9.6 }, 4.2) || friendlyUtilityNear('smoke', { x: -0.2, y: 0, z: 12.6 }, 4.2) || friendlyUtilityNear('smoke', plantSmokeTarget, 3.2);
  let goal: Vec3 = routeIndex < 2
    ? route[routeIndex]!
    : carrier
      ? MAP.site
      : revealed && !entrySmokeUp && flatDistance(self.position, revealed.position) < 12
        ? revealed.position
        : entrySmokeUp && slot % 2 === 1
          ? { x: -1.1, y: 0, z: 9.8 }
          : cover;
  if (carrier && distToSite < 1.7) goal = MAP.site;
  return {
    role: carrier ? 'carry' : 'advance',
    goal: { ...goal },
    interact: carrier && distToSite < 1.7 && !utility,
    routeIndex,
    ...(utility ? { utility } : {}),
    ...(revealed ? { lookAt: { ...revealed.position } } : {}),
  };
}

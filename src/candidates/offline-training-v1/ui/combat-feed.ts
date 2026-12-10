import { SECOND, type Actor, type GameState, type Team } from '../sim/types.js';
import { classifyCourtyardZone } from './tactical-radar.js';

export type ThreatArc = {
  angle: number; // 0 = front (screen UP), +pi/2 = right, pi = behind, -pi/2 = left
  alpha: number;
  kind: 'hit' | 'near';
};

export type KillfeedEntry = {
  key: string;
  attacker: string;
  attackerTeam: 'self' | 'ally' | 'enemy';
  victim: string;
  victimTeam: 'self' | 'ally' | 'enemy';
  weapon: 'RX-24' | 'PX-10';
  headshot: boolean;
};

export type RadioCallout = {
  key: string;
  speaker: string;
  text: string;
  tone: 'info' | 'warn' | 'alert';
};

export function formatCallsign(actorId: string, actorTeam: Team | undefined, playerTeam: Team): string {
  if (actorId === 'player') return 'YOU';
  const suffix = actorId.includes('-') ? actorId.split('-')[1] : '';
  if (actorTeam === playerTeam) return suffix ? `ALLY-${suffix}` : 'ALLY';
  return suffix ? `GUARD-${suffix}` : 'GUARD';
}

function pointToSegmentDistSq(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
): { distSq: number; t: number } {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const lenSq = abx * abx + aby * aby + abz * abz;
  if (lenSq < 1e-8) {
    const dx = px - ax, dy = py - ay, dz = pz - az;
    return { distSq: dx * dx + dy * dy + dz * dz, t: 0 };
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / lenSq));
  const cx = ax + abx * t - px;
  const cy = ay + aby * t - py;
  const cz = az + abz * t - pz;
  return { distSq: cx * cx + cy * cy + cz * cz, t };
}

/**
 * Computes directional incoming damage & near-miss suppression arcs relative to `viewYaw`.
 * Center reticle remains completely clear (inner radius >= 40px).
 */
export function computeThreatArcs(state: GameState, player: Actor, viewYaw: number): ThreatArc[] {
  if (player.hp <= 0 && state.phase === 'over') return [];
  const arcs: ThreatArc[] = [];
  const cosY = Math.cos(viewYaw);
  const sinY = Math.sin(viewYaw);
  const px = player.position.x;
  const py = player.position.y + (player.input.crouch ? 0.92 : 1.35);
  const pz = player.position.z;

  for (let i = state.shots.length - 1; i >= 0; i--) {
    const shot = state.shots[i]!;
    const age = (state.time - shot.time) / SECOND;
    if (age > 0.78) break;
    if (age < 0 || shot.actorId === player.id) continue;
    const shooter = state.actors.find(a => a.id === shot.actorId);
    if (shooter && shooter.team === player.team) continue;

    const origin = shot.impact?.origin ?? shooter?.position;
    if (!origin) continue;

    if (shot.hit === player.id) {
      const dx = origin.x - px;
      const dz = origin.z - pz;
      const lr = dx * cosY - dz * sinY;
      const lf = dx * sinY + dz * cosY;
      arcs.push({
        angle: Math.atan2(lr, lf),
        alpha: Math.max(0, 1 - age / 0.78),
        kind: 'hit',
      });
    } else if (age <= 0.36 && shot.impact && player.hp > 0) {
      const { distSq, t } = pointToSegmentDistSq(
        px, py, pz,
        shot.impact.origin.x, shot.impact.origin.y, shot.impact.origin.z,
        shot.impact.end.x, shot.impact.end.y, shot.impact.end.z,
      );
      if (t > 0.08 && distSq <= 1.85 * 1.85) {
        const dx = origin.x - px;
        const dz = origin.z - pz;
        const lr = dx * cosY - dz * sinY;
        const lf = dx * sinY + dz * cosY;
        arcs.push({
          angle: Math.atan2(lr, lf),
          alpha: Math.max(0, (1 - age / 0.36) * (1 - Math.sqrt(distSq) / 2.1) * 0.72),
          kind: 'near',
        });
      }
    }
    if (arcs.length >= 5) break;
  }
  return arcs;
}

export function computeKillfeed(state: GameState, player: Actor): KillfeedEntry[] {
  const entries: KillfeedEntry[] = [];
  for (let i = Math.max(0, state.shots.length - 48); i < state.shots.length; i++) {
    const shot = state.shots[i]!;
    if (!shot.hit || !shot.impact?.killed) continue;
    if ((state.time - shot.time) / SECOND > 5.2) continue;
    const attacker = state.actors.find(a => a.id === shot.actorId);
    const victim = state.actors.find(a => a.id === shot.hit);
    const relation = (a: Actor | undefined, id: string): 'self' | 'ally' | 'enemy' =>
      id === player.id ? 'self' : a?.team === player.team ? 'ally' : 'enemy';
    entries.push({
      key: `${state.round}:${shot.time}:${shot.actorId}:${shot.hit}`,
      attacker: formatCallsign(shot.actorId, attacker?.team, player.team),
      attackerTeam: relation(attacker, shot.actorId),
      victim: formatCallsign(shot.hit, victim?.team, player.team),
      victimTeam: relation(victim, shot.hit),
      weapon: shot.weapon === 'rifle' ? 'RX-24' : 'PX-10',
      headshot: shot.part === 'head',
    });
  }
  return entries.slice(-4);
}

export function computeRadioCallouts(state: GameState, player: Actor): RadioCallout[] {
  const items: Array<RadioCallout & { sortTime: number }> = [];
  const utilities = state.utilities ?? [];
  for (let i = 0; i < utilities.length; i++) {
    const u = utilities[i]!;
    if (u.team !== player.team) continue;
    const active = u.activeAt <= state.time;
    const eventTime = active ? u.activeAt : u.thrownAt;
    const age = (state.time - eventTime) / SECOND;
    if (age < 0 || age > 3.8 || state.time >= u.expiresAt) continue;
    const speaker = formatCallsign(u.actorId, u.team, player.team);
    const zone = classifyCourtyardZone(u.position);
    if (u.kind === 'smoke' && active) {
      items.push({
        key: `u-smoke-${u.id}`,
        speaker,
        text: `${zone}封烟已展开`,
        tone: 'info',
        sortTime: eventTime,
      });
    } else if (u.kind === 'recon' && active) {
      const count = u.revealedIds.length;
      items.push({
        key: `u-recon-${u.id}-${count}`,
        speaker,
        text: count > 0 ? `${zone}侦察锁定 ${count} 名目标` : `${zone}侦察未见敌踪`,
        tone: count > 0 ? 'alert' : 'info',
        sortTime: eventTime,
      });
    }
  }

  if (state.interaction) {
    const actor = state.actors.find(a => a.id === state.interaction!.actorId);
    if (actor && actor.team === player.team && actor.hp > 0) {
      const speaker = formatCallsign(actor.id, actor.team, player.team);
      items.push({
        key: `act-${state.interaction.kind}-${actor.id}`,
        speaker,
        text: state.interaction.kind === 'plant' ? '正在安放信标 · 请求掩护' : '正在拆除信标 · 封锁枪线',
        tone: 'warn',
        sortTime: state.interaction.since,
      });
    }
  }

  if (state.bomb.planted && state.bomb.explodeAt !== null) {
    const remSec = Math.max(0, Math.ceil((state.bomb.explodeAt - state.time) / SECOND));
    const plantedAt = state.bomb.explodeAt - 25 * SECOND;
    if ((state.time - plantedAt) / SECOND <= 4.5 || remSec <= 10) {
      items.push({
        key: `bomb-planted-${remSec <= 10 ? 'urgent' : 'init'}`,
        speaker: 'RELAY',
        text: remSec <= 10 ? `信标即将引爆 · 剩余 ${remSec}s` : '目标点信标已激活 · 25s 倒计时',
        tone: 'alert',
        sortTime: state.time,
      });
    }
  } else if (player.side === 'attack' && !state.bomb.carrier && state.phase === 'live') {
    items.push({
      key: 'bomb-dropped',
      speaker: 'RELAY',
      text: `${classifyCourtyardZone(state.bomb.position)}信标掉落 · 迅速拾取`,
      tone: 'warn',
      sortTime: state.time - 1,
    });
  }

  items.sort((a, b) => a.sortTime - b.sortTime);
  return items.slice(-3).map(({ sortTime: _sortTime, ...rest }) => rest);
}

const THREAT_SIZE = 156;

export class CombatFeedHud {
  private threatCtx: CanvasRenderingContext2D | null = null;
  private killSignature = '';
  private radioSignature = '';

  constructor(
    private threatCanvas: HTMLCanvasElement | null,
    private killNode: HTMLElement | null,
    private radioNode: HTMLElement | null,
  ) {
    if (this.threatCanvas && typeof this.threatCanvas.getContext === 'function') {
      this.threatCanvas.width = THREAT_SIZE;
      this.threatCanvas.height = THREAT_SIZE;
      this.threatCtx = this.threatCanvas.getContext('2d');
    }
  }

  renderThreat(state: GameState, player: Actor, viewYaw: number) {
    const ctx = this.threatCtx;
    if (!ctx) return;
    ctx.clearRect(0, 0, THREAT_SIZE, THREAT_SIZE);
    const arcs = computeThreatArcs(state, player, viewYaw);
    if (!arcs.length) return;
    const c = THREAT_SIZE * 0.5;
    for (let i = 0; i < arcs.length; i++) {
      const arc = arcs[i]!;
      const centerAngle = -Math.PI * 0.5 + arc.angle;
      const spread = arc.kind === 'hit' ? 0.42 : 0.24;
      const radius = arc.kind === 'hit' ? 54 : 48;
      ctx.save();
      ctx.beginPath();
      ctx.arc(c, c, radius, centerAngle - spread, centerAngle + spread);
      ctx.strokeStyle = arc.kind === 'hit'
        ? `rgba(255, 86, 68, ${(0.88 * arc.alpha).toFixed(3)})`
        : `rgba(246, 188, 102, ${(0.66 * arc.alpha).toFixed(3)})`;
      ctx.lineWidth = arc.kind === 'hit' ? 4.2 : 2.2;
      ctx.lineCap = 'round';
      ctx.stroke();

      if (arc.kind === 'hit') {
        const tipX = c + Math.cos(centerAngle) * (radius + 6);
        const tipY = c + Math.sin(centerAngle) * (radius + 6);
        ctx.translate(tipX, tipY);
        ctx.rotate(centerAngle + Math.PI * 0.5);
        ctx.beginPath();
        ctx.moveTo(0, -4);
        ctx.lineTo(3.5, 2.5);
        ctx.lineTo(-3.5, 2.5);
        ctx.closePath();
        ctx.fillStyle = `rgba(255, 112, 92, ${(0.92 * arc.alpha).toFixed(3)})`;
        ctx.fill();
      }
      ctx.restore();
    }
  }

  updateFeeds(state: GameState, player: Actor) {
    if (this.killNode) {
      const kills = computeKillfeed(state, player);
      const sig = kills.map(k => k.key).join('|');
      if (sig !== this.killSignature) {
        this.killSignature = sig;
        this.killNode.innerHTML = kills.map(k =>
          `<div class="kill-row" data-self="${k.attackerTeam === 'self' || k.victimTeam === 'self'}">` +
          `<b class="kf-${k.attackerTeam}">${k.attacker}</b>` +
          `<span class="kf-weapon">${k.weapon}${k.headshot ? ' <i>⌖</i>' : ''}</span>` +
          `<b class="kf-${k.victimTeam}">${k.victim}</b></div>`,
        ).join('');
      }
    }
    if (this.radioNode) {
      const callouts = state.phase === 'live' ? computeRadioCallouts(state, player) : [];
      const sig = callouts.map(c => `${c.key}:${c.text}`).join('|');
      if (sig !== this.radioSignature) {
        this.radioSignature = sig;
        this.radioNode.innerHTML = callouts.map(c =>
          `<div class="radio-row" data-tone="${c.tone}"><b>[${c.speaker}]</b><span>${c.text}</span></div>`,
        ).join('');
      }
    }
  }

  reset() {
    this.killSignature = '';
    this.radioSignature = '';
    if (this.killNode) this.killNode.innerHTML = '';
    if (this.radioNode) this.radioNode.innerHTML = '';
    this.threatCtx?.clearRect(0, 0, THREAT_SIZE, THREAT_SIZE);
  }
}

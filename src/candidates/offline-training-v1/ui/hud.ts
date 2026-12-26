import { relayPilotEnabled } from '../relay-pilot-route.js';
import { relayAttackBrief } from './relay-deployment.js';
import { MouseSensitivity } from '../input/sensitivity.js';
import { SensitivityMenu } from './sensitivity-menu.js';
import { WEAPONS } from '../content/weapons.js';
import { localShotResult, weaponPose } from '../render/weapon.js';
import { MAP } from '../content/map.js';
import type { Observation } from '../sim/game.js';
import { objectiveMotion } from '../sim/movement.js';
import { getReloadSnapshot } from '../sim/reload.js';
import { SECOND, type Actor, type GameState } from '../sim/types.js';
import { TacticalRadar } from './tactical-radar.js';
import { CombatFeedHud } from './combat-feed.js';
import { crosshairSpreadPx, teamRosterStatus } from './combat-hud.js';
import { ScoreboardTracker, roundBannerCopy } from './scoreboard.js';
import { mountRelayRecording, relayRecordingEnabled, type RelayRecordAudio } from '../capture/local-relay-recording.js';
import { RelayFeedbackTracker, relayFeedbackEnabled } from '../render/relay-feedback.js';
import { buildSpatialHudMarkers } from './spatial-markers.js';
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
function setTacticalProgress(id: string, progress: number) {
  const el = element<HTMLElement & { value?: number }>(id);
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  el.value = progress;
  el.style.setProperty('--tac-fill', `${(clamped * 100).toFixed(2)}%`);
  el.setAttribute?.('aria-valuenow', clamped.toFixed(3));
}
export class Hud {
  private readonly relayPilot = relayPilotEnabled(globalThis.location?.search ?? '');
  private localRecording?: ReturnType<typeof mountRelayRecording>;
  mountLocalRecording(audio: RelayRecordAudio) {
    if (!relayRecordingEnabled(globalThis.location?.search ?? '') || this.localRecording) return;
    try { this.localRecording=mountRelayRecording(audio,element('menu'),element('hud')); }
    catch { this.message('本地录制入口不可用；普通游戏可继续。'); }
  }
  leaveLocalRecording() { this.localRecording?.leave(); }
  disposeLocalRecording() { this.localRecording?.dispose();this.localRecording=undefined; }
  private relayFeedback = relayFeedbackEnabled(globalThis.location?.search ?? '') ? new RelayFeedbackTracker() : null;
  pauseRelayFeedback() { this.relayFeedback?.reset(); }
  resumeRelayFeedback(state: GameState, player: Actor) { this.relayFeedback?.seed(state, player); }
  private lastHp = 100;
  private round = 0;
  private radar: TacticalRadar;
  private combatFeed: CombatFeedHud;
  private scoreboard = new ScoreboardTracker();
  private scoreboardVisible = false;
  private scoreboardSig = '';
  private lastState: GameState | null = null;
  private lastPlayer: Actor | null = null;
  private lastObserved: Observation | null = null;
  private lastYaw = 0;
  private lastPitch = 0;
  private spatialSig = '';
  private rosterSig = '';
  constructor(private onStart: () => void, private onNext: () => void, private onRestart: () => void, private onMute: (on: boolean) => void, sensitivity: MouseSensitivity) {
    element('hud').innerHTML = `<header class="topbar"><div class="brand">RELAY <b>YARD</b><span>单点攻防 / ORIGINAL FPS</span></div><div class="score"><div id="roster-amber" class="roster amber" aria-label="琥珀队存活"></div><b id="score-a">0</b><span id="round">回合 01</span><b id="score-d">0</b><div id="roster-blue" class="roster blue" aria-label="青蓝队存活"></div></div><button id="pause-button" title="暂停 (Esc)">Ⅱ</button></header><aside class="radar-panel" id="radar-panel" aria-hidden="true"><canvas id="tactical-radar" width="168" height="168"></canvas><div class="radar-caption"><span id="radar-zone">南侧部署区</span><em id="radar-intel">TAC-MAP</em></div></aside><div id="radio-feed" class="radio-feed" aria-hidden="true"></div><div id="killfeed" class="killfeed" aria-hidden="true"></div><div class="objective"><span id="side">进攻</span><b id="timer">01:10</b><p id="goal">推进至信标区域 · 按住 E 安放</p>${this.relayFeedback ? '<span id="relay-state" role="status">07 检修站 ═ 待机</span>' : ''}</div><div id="round-banner" hidden aria-live="polite"><b id="round-banner-title"></b><span id="round-banner-detail"></span></div><section id="scoreboard" hidden aria-label="对局记分板"></section><div id="spatial-markers" class="spatial-markers" aria-hidden="true"></div><canvas id="threat-canvas" width="156" height="156" aria-hidden="true"></canvas><div id="crosshair"><i></i><i></i><i></i><i></i><span></span></div><div id="hitmarker" aria-hidden="true"><i></i><i></i><i></i><i></i></div><div id="shot-result" aria-live="off"></div><div id="hurt"></div><div id="low-hp-vignette" aria-hidden="true"></div><div id="interaction" hidden><span id="interaction-label"></span><div id="progress" class="tac-progress" role="progressbar" aria-valuemin="0" aria-valuemax="1" aria-valuenow="0"><i class="tac-progress-fill"></i></div></div><footer class="bottom"><div class="health"><span>生命</span><b id="hp">100</b><div class="hp-track"><i id="hp-ghost"></i><i id="hp-bar"></i></div></div><div class="center-hud"><div class="utility-bar" id="utility-bar"><div class="utility-slot" id="utility-smoke"><kbd>Q</kbd><span>烟雾</span><b id="utility-smoke-count">1</b><em id="utility-smoke-state">就绪</em></div><div class="utility-slot" id="utility-recon"><kbd>C</kbd><span>侦察</span><b id="utility-recon-count">1</b><em id="utility-recon-state">就绪</em></div></div><div class="hint" id="hint">WASD 移动 · V 冲刺 · Shift 静步 · Ctrl 蹲伏 · Q 烟雾 · C 侦察<br>鼠标射击 · R 换弹 · 1 / 2 切枪 · E 安放/拆除 · Tab 记分板 · Esc 暂停</div></div><div class="ammo"><div id="weapon-slots"><span id="slot-rifle"><b>1</b> RX-24</span><span id="slot-pistol"><b>2</b> PX-10</span></div><span id="weapon">RX-24 / 步枪</span><b id="ammo">24 <small>/ 72</small></b><em id="reload"></em><div id="reload-progress" class="tac-progress tac-reload-bar" role="progressbar" aria-valuemin="0" aria-valuemax="1" aria-valuenow="0" hidden><i class="tac-progress-fill"></i></div></div></footer>`;
    element('menu').innerHTML = `<div class="intro"><p class="eyebrow">FPS-LIKE · LOCAL PROTOTYPE</p><h1>RELAY<br><span>YARD.</span></h1><p class="subtitle">三条路线。一个目标。<br>在中继场的掩体之间，拿下这一回合。</p><div class="features"><span>01 <b>抵近信标</b></span><span>02 <b>安放 / 拆除</b></span><span>03 <b>交替攻防</b></span></div></div><div class="menu-card"><p id="menu-kicker">训练部署</p><h2 id="menu-title">准备进入中继场</h2><p id="menu-description">你与一名机器人对抗。先清理对手，或潜入目标点安放信标。每三回合换边。</p><label class="field">机器人难度<select id="difficulty"><option value="easy">入门 · 迟缓反应</option><option value="normal">标准 · 均衡瞄准</option><option value="hard">精锐 · 快速压枪</option></select></label><p class="field-note">修改难度后点击“重新开始”生效。</p><button class="primary" id="start" aria-describedby="play-lock-hint">进入靶场 <span>→</span></button><button class="primary" id="next" aria-describedby="play-lock-hint" hidden>下一回合 <span>→</span></button><p class="action-hint" id="play-lock-hint">对局中鼠标锁定。按 <kbd>Esc</kbd> 暂停并释放鼠标。</p><p class="action-hint" id="redeploy-hint">先返回部署菜单，不会立即锁定鼠标。</p><div class="secondary"><button id="restart">重新开始</button><label><input id="audio" type="checkbox" checked>合成音效</label></div><div id="aim-settings-host"></div><p id="lock-error" role="status"></p><p class="footnote">桌面键盘与鼠标 · 原创程序化场景<br><a class="asset-credits" href="./credits.html" target="_blank" rel="noopener noreferrer">素材署名 / Credits</a></p></div><div id="diagnostics" aria-hidden="true"><pre id="debug-state" hidden></pre></div>`;
    this.radar = new TacticalRadar(element<HTMLCanvasElement>('tactical-radar'), element('radar-zone'));
    this.combatFeed = new CombatFeedHud(element<HTMLCanvasElement>('threat-canvas'), element('killfeed'), element('radio-feed'));
    const settings = new SensitivityMenu(sensitivity, element('aim-settings-host'));
    const back = () => { if (!settings.back()) this.focusMenuAction(); };
    // Handle the keyboard action directly: repeated native close requests need not
    // remain cancelable. Escape must never silently dismiss pause or resume play.
    element('menu').addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); back(); }
    });
    element<HTMLDialogElement>('menu').addEventListener('cancel', event => { event.preventDefault(); back(); });
    element('start').onclick = () => { if (settings.canPlay()) onStart(); }; element('next').onclick = () => { if (settings.canPlay()) onNext(); }; element('restart').onclick = () => { if (settings.canPlay()) onRestart(); };
    element<HTMLInputElement>('audio').onchange = () => onMute(element<HTMLInputElement>('audio').checked);
  }
  get difficulty() { return element<HTMLSelectElement>('difficulty').value as 'easy' | 'normal' | 'hard'; }
  setBusy(busy: boolean) {
    for (const id of ['start', 'next', 'restart']) element<HTMLButtonElement>(id).disabled = busy;
    if (!busy && element<HTMLDialogElement>('menu').open) this.restoreMenuFocus();
  }
  message(text: string) { element('lock-error').textContent = text; }
  menu(visible: boolean, state?: GameState, player?: Actor) {
    visible = visible && element('fatal').hidden !== false; // A late unlock must not cover a fatal error.
    const menu = element<HTMLDialogElement>('menu');
    if (visible) this.setScoreboardVisible(false);
    element('hud').classList.toggle('dimmed', visible);
    if (!visible) {
      if (menu.open) { menu.close(); element('stage').focus({preventScroll:true}); }
      return;
    }
    if (state && player) {
      const result = state.result;
      element('start').hidden = !!result; element('next').hidden = !result;
      element('menu-kicker').textContent = result ? `回合 ${state.round} 结束` : state.tick ? '已暂停' : '训练部署';
      element('menu-title').textContent = result ? result.team === player.team ? '这一回合，拿下了。' : '调整路线，再来一局。' : player.hp <= 0 ? '已被击倒 · 回合仍在进行' : state.tick ? '战场正在等你' : '准备进入中继场';
      element('menu-description').textContent = result ? ({ elimination: result.team === player.team ? '对手被全部击倒。' : '你方成员全部倒下。下一回合可尝试更隐蔽的路线。', timeout: '回合时间结束，防守方守住了中继场。', explosion: '信标已引爆，进攻方完成目标。', defuse: '信标已拆除，防守方完成目标。' }[result.reason]) : player.hp <= 0 ? '你已被击倒。本回合仍在进行；点击继续等待结算，或重新开始训练。' : relayAttackBrief(this.relayPilot, state, player) ?? '先清理对手，或推进目标点。按住 E 安放 / 拆除；移动、开枪、换弹会中断进度。';
      element('start').firstChild!.textContent = state.tick ? '继续回合 ' : '进入靶场 ';
    }
    if (!menu.open) { menu.showModal(); this.focusMenuAction(); }
    else this.restoreMenuFocus();
  }
  private restoreMenuFocus() {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || !element('menu').contains(active) || !active.getClientRects().length || active.matches(':disabled')) this.focusMenuAction();
  }
  private focusMenuAction() {
    const action = element<HTMLButtonElement>(element('next').hidden ? 'start' : 'next');
    if (!action.disabled) action.focus({preventScroll:true});
  }
  syncOrientation(viewYaw: number, viewPitch?: number) {
    const nextPitch = viewPitch ?? this.lastPitch;
    if (!this.lastState || !this.lastPlayer || (Math.abs(viewYaw - this.lastYaw) <= 0.0015 && Math.abs(nextPitch - this.lastPitch) <= 0.0015)) return;
    this.lastYaw = viewYaw;
    this.lastPitch = nextPitch;
    this.radar.render(this.lastState, this.lastPlayer, viewYaw, this.lastObserved);
    this.combatFeed.renderThreat(this.lastState, this.lastPlayer, viewYaw);
    this.renderSpatialMarkers(this.lastState, this.lastPlayer, viewYaw, nextPitch, this.lastObserved);
  }
  update(state: GameState, player: Actor, _now: number, viewYaw?: number, observed?: Observation | null, viewPitch?: number) {
    if (state.round !== this.round) { this.round = state.round; this.lastHp = player.hp; this.combatFeed.reset(); }
    const alive = player.hp > 0;
    const effectiveYaw = viewYaw ?? player.yaw;
    const effectivePitch = viewPitch ?? player.pitch;
    this.lastState = state;
    this.lastPlayer = player;
    this.lastObserved = observed ?? null;
    this.lastYaw = effectiveYaw;
    this.lastPitch = effectivePitch;
    // A settled round or defeated player keeps its last snapshot; it must not promise a reload or action can finish.
    const canAct = state.phase === 'live' && alive;
    const reload = canAct ? getReloadSnapshot(player.reload, state.time) : null;
    const sprinting = canAct && !!player.sprint;
    const sprintRecovering = canAct && !player.sprint && player.sprintRecoverUntil !== undefined && player.sprintRecoverUntil > state.time;
    const result = localShotResult(state, player), pose = weaponPose(state, player);
    const resultVisible = !!result && result.kind !== 'miss' && result.age < (result.kind === 'kill' ? .8 : .32);
    element('hitmarker').classList.toggle('show', resultVisible);
    element('hitmarker').dataset.kind = result?.kind ?? '';
    element('shot-result').textContent = resultVisible ? result!.kind === 'kill' ? '击倒确认' : result!.kind === 'head' ? '要害命中' : result!.kind === 'friendly' ? '友军命中' : '' : '';
    element('shot-result').dataset.kind = result?.kind ?? '';
    element('crosshair').hidden = !alive; element('hint').hidden = !alive;
    element('crosshair').style.setProperty('--spread', `${crosshairSpreadPx(player, pose.kick) + (sprinting ? 5 : 0)}px`);
    element('crosshair').classList.toggle('reloading', !!reload || sprinting);
    if (player.hp < this.lastHp) { element('hurt').classList.remove('flash'); void element('hurt').offsetWidth; element('hurt').classList.add('flash'); }
    this.lastHp = player.hp;
    const roster = teamRosterStatus(state, player);
    const rosterSig = [...roster.amber, ...roster.blue].map(p => `${p.id}:${p.alive ? 1 : 0}${p.isPlayer ? 'p' : ''}${p.hasBomb ? 'b' : ''}`).join(',');
    if (rosterSig !== this.rosterSig) {
      this.rosterSig = rosterSig;
      const renderPips = (pips: typeof roster.amber) => pips.map(p => `<i class="${p.alive ? 'alive' : ''}${p.isPlayer ? ' self' : ''}${p.hasBomb ? ' carrier' : ''}"></i>`).join('');
      element('roster-amber').innerHTML = renderPips(roster.amber);
      element('roster-blue').innerHTML = renderPips(roster.blue);
    }
    element('score-a').textContent = String(state.score.amber); element('score-d').textContent = String(state.score.blue);
    element('round').textContent = `回合 ${String(state.round).padStart(2, '0')}${state.actors.length === 10 ? ' · 离线 5v5' : ''}`;
    const remaining = Math.max(0, Math.ceil(((state.bomb.planted ? state.bomb.explodeAt! : state.roundEndsAt) - state.time) / SECOND));
    element('timer').textContent = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
    element('timer').classList.toggle('urgent', state.phase === 'live' && state.bomb.planted);
    element('side').textContent = player.side === 'attack' ? '进攻 / ATTACK' : '防守 / DEFEND';
    const d = Math.hypot(player.position.x - MAP.site.x, player.position.z - MAP.site.z);
    let goalText = state.bomb.planted ? player.side === 'defend' ? '信标已安放 · 靠近并按住 E 拆除' : '守住信标，直到引爆' : player.side === 'attack' ? d <= MAP.siteRadius ? '已抵达信标点 · 按住 E 安放' : '推进至信标区域 · 按住 E 安放' : '阻止安放，或守住回合时间';
    // The same ally-scoped observation used by squad coordination tells us who
    // owns this interaction; the global snapshot must not reveal enemy actions.
    if (canAct && player.side === 'defend' && state.bomb.planted &&
        observed?.self.id === player.id && observed.alliedInteraction?.kind === 'defuse') {
      goalText = observed.alliedInteraction.actorId === player.id
        ? '保持 E，直至拆除完成' : '队友正在拆除信标 · 掩护队友';
    }
    if (canAct && !state.bomb.planted && state.bomb.carrier === player.id && d <= MAP.siteRadius) {
      const motion = objectiveMotion(player);
      if (motion !== 'still') {
        const stop = motion === 'moving' ? '松开移动键并停稳' : '等待滑行停止';
        goalText = player.input.interact ? `保持 E · ${stop}后开始安放` : `${stop}，再按住 E 安放`;
      }
    }
    if (state.actors.length === 10 && canAct && !state.bomb.planted && player.side === 'attack' && state.bomb.carrier !== player.id) {
      goalText = state.bomb.carrier ? '掩护携带信标的队友推进' : '信标掉落 · 靠近拾取后推进安放';
    }
    if (state.phase === 'over' && state.result) {
      const outcome = { elimination: '一方已全部击倒', timeout: '回合时间已结束', explosion: '信标已引爆', defuse: '信标已拆除' }[state.result.reason];
      goalText = `${outcome} · 本回合已结束`;
    }
    if (!alive) goalText = state.phase === 'over' ? '你已被击倒 · 本回合已结束' : '你已被击倒 · 等待本回合结束';
    if (state.actors.length === 10) {
      const allies = state.actors.filter(a => a.team === player.team && a.hp > 0).length;
      const enemies = state.actors.filter(a => a.team !== player.team && a.hp > 0).length;
      const carrier = canAct ? (state.bomb.carrier === player.id ? '你携带信标' : player.side === 'attack' && state.bomb.carrier ? '队友携带信标' : '') : '';
      goalText += ` · 存活 ${allies}:${enemies}${carrier ? ' · ' + carrier : ''}`;
    }
    const relay = this.relayFeedback?.advance(state, player);
    element('goal').textContent = goalText;
    if (relay) {
      const station = element('relay-state');
      if (station.textContent !== relay.label) station.textContent = relay.label;
    }
    element('hp').textContent = String(player.hp); element('hp-bar').style.width = `${player.hp}%`; element('hp-ghost').style.width = `${player.hp}%`;
    element('hud').dataset.lowHp = alive && player.hp <= 30 ? 'true' : 'false';
    const banner = roundBannerCopy(state, player);
    const bannerEl = element('round-banner');
    bannerEl.hidden = !banner;
    if (banner) {
      bannerEl.dataset.tone = banner.tone;
      element('round-banner-title').textContent = banner.headline;
      element('round-banner-detail').textContent = banner.detail;
    }
    this.scoreboard.observe(state);
    if (this.scoreboardVisible) this.renderScoreboard(state, player);

    const charges = player.utility ?? { smoke: 1, recon: 1 };
    const utilities = state.utilities ?? [];
    const teamSmokes = utilities.filter(u => u.kind === 'smoke' && u.team === player.team && state.time < u.expiresAt);
    const activeSmoke = teamSmokes.filter(u => u.activeAt <= state.time).sort((a, b) => b.expiresAt - a.expiresAt)[0];
    const deployingSmoke = teamSmokes.find(u => state.time < u.activeAt);
    element('utility-smoke-count').textContent = String(charges.smoke);
    element('utility-smoke-state').textContent = activeSmoke
      ? `封烟 ${Math.max(0, (activeSmoke.expiresAt - state.time) / SECOND).toFixed(1)}s`
      : deployingSmoke
        ? '展开中'
        : charges.smoke > 0 ? '就绪' : '耗尽';
    element('utility-smoke').dataset.state = activeSmoke ? 'active' : deployingSmoke ? 'deploying' : charges.smoke > 0 ? 'ready' : 'empty';

    const teamRecons = utilities.filter(u => u.kind === 'recon' && u.team === player.team && state.time < u.expiresAt);
    const activeRecon = teamRecons.filter(u => u.activeAt <= state.time).sort((a, b) => b.expiresAt - a.expiresAt)[0];
    const deployingRecon = teamRecons.find(u => state.time < u.activeAt);
    const revealedSet = new Set<string>();
    for (const r of teamRecons) if (r.activeAt <= state.time) for (const id of r.revealedIds) revealedSet.add(id);
    element('utility-recon-count').textContent = String(charges.recon);
    element('utility-recon-state').textContent = activeRecon
      ? `脉冲 ${Math.max(0, (activeRecon.expiresAt - state.time) / SECOND).toFixed(1)}s${revealedSet.size ? ` · 暴露 ${revealedSet.size}` : ''}`
      : deployingRecon
        ? '部署中'
        : charges.recon > 0 ? '就绪' : '耗尽';
    element('utility-recon').dataset.state = activeRecon ? 'active' : deployingRecon ? 'deploying' : charges.recon > 0 ? 'ready' : 'empty';

    const radarSnap = this.radar.render(state, player, effectiveYaw, observed ?? null);
    const enemyContacts = radarSnap.contacts.filter(c => c.kind !== 'ally').length;
    element('radar-intel').textContent = state.phase === 'over'
      ? (state.result?.reason === 'defuse' ? '信标已拆除' : state.result?.reason === 'explosion' ? '信标已引爆' : '回合结束')
      : radarSnap.site.planted
      ? '信标激活'
      : enemyContacts > 0
        ? `接触 ${enemyContacts}`
        : activeSmoke
          ? '烟雾掩护'
          : state.actors.length === 10 ? '5V5 雷达' : '战术雷达';
    this.combatFeed.renderThreat(state, player, effectiveYaw);
    this.combatFeed.updateFeeds(state, player);
    this.renderSpatialMarkers(state, player, effectiveYaw, effectivePitch, observed ?? null);

    const mag = player.weapons[player.weapon];
    element('slot-rifle').classList.toggle('active', player.weapon === 'rifle');
    element('slot-pistol').classList.toggle('active', player.weapon === 'pistol');
    element('weapon').textContent = player.weapon === 'rifle' ? 'RX-24 / 步枪' : 'PX-10 / 手枪';
    element('ammo').innerHTML = `${mag.ammo} <small>/ ${mag.reserve}</small>`;
    const remainingReload = reload ? reload.remainingSubticks / SECOND : 0;
    const lowAmmo = mag.ammo <= WEAPONS[player.weapon].magazine * .2;
    let ammoHint = lowAmmo ? mag.reserve > 0 ? mag.ammo === 0 ? '弹匣已空 · R 换弹' : '弹药偏低 · R 换弹' : '备用弹药耗尽' : '';
    if (mag.ammo === 0 && mag.reserve === 0) {
      const alternative = player.weapon === 'rifle' ? 'pistol' : 'rifle', backup = player.weapons[alternative];
      const switchHint = alternative === 'rifle' ? '1 切换步枪' : '2 切换手枪';
      ammoHint = backup.ammo > 0 ? `弹药耗尽 · ${switchHint}` : backup.reserve > 0 ? `弹药耗尽 · ${switchHint}后 R 换弹` : '双武器弹药耗尽';
    }
    element('reload').textContent = !canAct
      ? ''
      : reload
        ? `${reload.hudLabel} · ${reload.percent}% · ${remainingReload.toFixed(1)}s`
        : sprinting
          ? '战术冲刺 · 松开 V 举枪'
          : sprintRecovering
            ? '举枪归位中'
            : ammoHint;
    element('ammo').classList.toggle('low', lowAmmo);
    element('reload-progress').hidden = !reload;
    setTacticalProgress('reload-progress', reload?.progress ?? 0);
    const interaction = canAct && state.interaction?.actorId === player.id ? state.interaction : null;
    element('interaction').hidden = !interaction;
    if (interaction) {
      element('interaction-label').textContent = interaction.kind === 'plant' ? '正在安放 · 保持 E' : '正在拆除 · 保持 E';
      setTacticalProgress('progress', (state.time - interaction.since) / (SECOND * (interaction.kind === 'plant' ? 3 : 5)));
    }
  }
  setScoreboardVisible(visible: boolean) {
    if (this.scoreboardVisible === visible) return;
    this.scoreboardVisible = visible;
    const panel = element('scoreboard');
    panel.hidden = !visible;
    if (visible && this.lastState && this.lastPlayer) this.renderScoreboard(this.lastState, this.lastPlayer);
  }
  private renderScoreboard(state: GameState, player: Actor) {
    const snap = this.scoreboard.snapshot(state, player);
    const sig = JSON.stringify(snap);
    if (sig === this.scoreboardSig) return;
    this.scoreboardSig = sig;
    const renderRows = (rows: typeof snap.amber) => rows.map(r => `<tr class="${r.isPlayer ? 'self' : ''}${r.alive ? '' : ' dead'}"><td>${r.name}${r.hasBomb ? '<span class="sb-tag">信标</span>' : ''}</td><td>${r.kills}</td><td>${r.deaths}</td><td>${r.headshots}</td><td>${r.hp !== null ? (r.alive ? `${r.hp}` : '0') : (r.alive ? '存活' : '阵亡')}</td></tr>`).join('');
    element('scoreboard').innerHTML = `<div class="sb-head"><span>中继场 · 战术记分板</span><b>${snap.score.amber} : ${snap.score.blue}</b><span>第 ${snap.round} 回合</span></div><div class="sb-grid"><div class="sb-team amber"><h4><span>琥珀方</span><span>${snap.score.amber}</span></h4><table class="sb-table"><thead><tr><th>队员</th><th>击杀</th><th>阵亡</th><th>爆头</th><th>状态</th></tr></thead><tbody>${renderRows(snap.amber)}</tbody></table></div><div class="sb-team blue"><h4><span>青蓝方</span><span>${snap.score.blue}</span></h4><table class="sb-table"><thead><tr><th>队员</th><th>击杀</th><th>阵亡</th><th>爆头</th><th>状态</th></tr></thead><tbody>${renderRows(snap.blue)}</tbody></table></div></div>`;
  }
  resetMatch() {
    this.scoreboard.resetMatch();
    this.scoreboardSig = '';
    this.setScoreboardVisible(false);
  }
  private renderSpatialMarkers(state: GameState, player: Actor, yaw: number, pitch: number, observed: Observation | null) {
    const host = document.getElementById('spatial-markers');
    if (!host) return;
    const vw = globalThis.innerWidth || 1365;
    const vh = globalThis.innerHeight || 900;
    const snap = buildSpatialHudMarkers(state, player, yaw, pitch, vw, vh, observed);
    let html = '';
    for (let i = 0; i < snap.reconBrackets.length; i++) {
      const b = snap.reconBrackets[i]!;
      html += `<div class="recon-bracket" style="left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${b.height}px"><span>侦察 · ${b.distanceMeters}m</span><i></i></div>`;
    }
    if (snap.plantedBeacon) {
      const p = snap.plantedBeacon;
      html += `<div class="beacon-tag${p.urgent ? ' urgent' : ''}${p.clamped ? ' clamped' : ''}" style="left:${p.x}px;top:${p.y}px"><b>◆</b><span>信标 · ${p.distanceMeters}m</span></div>`;
    }
    if (html !== this.spatialSig) {
      this.spatialSig = html;
      host.innerHTML = html;
    }
  }
  reset() {
    this.relayFeedback?.reset();
    this.round = 0; this.lastHp = 100;
    this.lastState = null; this.lastPlayer = null; this.lastObserved = null;
    this.rosterSig = '';
    this.spatialSig = '';
    const spatialHost = document.getElementById('spatial-markers');
    if (spatialHost) spatialHost.innerHTML = '';
    this.setScoreboardVisible(false);
    element('hud').dataset.lowHp = 'false';
    element('round-banner').hidden = true;
    this.combatFeed.reset();
    this.message('');
  }
}

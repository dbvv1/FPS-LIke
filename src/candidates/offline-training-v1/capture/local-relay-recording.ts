import { relayFeedbackEnabled } from '../render/relay-feedback.js';

export const RELAY_RECORD_ID = 'current-tab-v1';
export function relayRecordingEnabled(search: string) {
  const p = new URLSearchParams(search);
  return relayFeedbackEnabled(search) && p.getAll('relayRecord').length === 1
    && p.get('relayRecord') === RELAY_RECORD_ID && !p.has('qualityCapture') && !p.has('smoke');
}

const MAX_MS = 120_000, MAX_BYTES = 64 * 1024 * 1024;
type CaptureHandle = { handle: string; origin?: string };
type HandleTrack = MediaStreamTrack & { getCaptureHandle?(): CaptureHandle | null };
type HandleDevices = MediaDevices & { setCaptureHandleConfig?(config: { handle: string; exposeOrigin: boolean; permittedOrigins: string[] }): void };
export type RelayRecordAudio = { enabled: boolean; unlock(): Promise<void>; readonly relayMixedAudioStream: MediaStream | null; };
type RecordPhase = 'idle' | 'choosing' | 'recording' | 'stopping' | 'ready' | 'error';
type RecordView = { phase: RecordPhase; message: string; url?: string; };
type RecordEnv = {
  supported: boolean;
  origin: string;
  visible(): boolean;
  randomHandle(): string;
  setHandle(config: { handle: string; exposeOrigin: boolean; permittedOrigins: string[] }): void;
  pick(): Promise<MediaStream>;
  combine(tracks: MediaStreamTrack[]): MediaStream;
  mime(): string | undefined;
  recorder(stream: MediaStream, mime: string): MediaRecorder;
  url(blob: Blob): string;
  revoke(url: string): void;
};

function browserEnv(): RecordEnv {
  const media = navigator.mediaDevices as HandleDevices | undefined;
  const supported = window.isSecureContext && window.top === window.self && location.origin !== 'null'
    && !!media?.getDisplayMedia && typeof media?.setCaptureHandleConfig === 'function'
    && typeof MediaRecorder !== 'undefined' && typeof MediaStreamTrack !== 'undefined'
    && typeof (MediaStreamTrack.prototype as HandleTrack).getCaptureHandle === 'function'
    && typeof crypto.randomUUID === 'function';
  return {
    supported,
    origin: location.origin,
    visible: () => !document.hidden,
    randomHandle: () => crypto.randomUUID(),
    setHandle: config => media!.setCaptureHandleConfig!(config),
    // Hints are not security enforcement. The returned handle and displaySurface
    // are verified before a recorder is constructed. No source/system/mic audio.
    pick: () => media!.getDisplayMedia({
      video: { displaySurface: 'browser', frameRate: { ideal: 30, max: 30 } },
      audio: false,
      preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude',
      monitorTypeSurfaces: 'exclude', systemAudio: 'exclude',
    } as DisplayMediaStreamOptions),
    combine: tracks => new MediaStream(tracks),
    mime: () => ['video/webm;codecs=vp8,opus', 'video/webm'].find(x => MediaRecorder.isTypeSupported(x)),
    recorder: (stream,mime) => new MediaRecorder(stream,{ mimeType:mime, videoBitsPerSecond:3_500_000, audioBitsPerSecond:128_000 }),
    url: blob => URL.createObjectURL(blob), revoke: url => URL.revokeObjectURL(url),
  };
}

type Session = {
  handle: string; display?: MediaStream; video?: HandleTrack; audio?: MediaStreamTrack; recorder?: MediaRecorder;
  chunks: Blob[]; bytes: number; stopping: boolean; abandoned?: boolean; scheduled?: ReturnType<typeof setTimeout>;
  finishing?: ReturnType<typeof setTimeout>; onEnded?: () => void; onHandle?: () => void; onAudioEnded?: () => void;
};

const stopTracks = (stream?: MediaStream) => { for (const t of stream?.getTracks() ?? []) { try { t.stop(); } catch { /* independently release the other tracks */ } } };

/** Manual local A/V acceptance, not an automatic capture harness.
 * The selected tab must prove that it is exactly this top-level game document.
 * If that proof changes, discard all chunks, rather than save possible unrelated content.
 */
export class RelayTabRecorder {
  private active: Session | null = null;
  private url: string | null = null;
  private pending = false;
  private disposed = false;
  constructor(private readonly audio: RelayRecordAudio, private readonly show: (view: RecordView) => void, private readonly env: RecordEnv = browserEnv()) {}
  get supported() { return this.env.supported; }
  get recording() { return !!this.active?.recorder; }
  private matches(session: Session) {
    const t = session.video;
    try {
      const handle = t?.getCaptureHandle?.();
      return t?.readyState === 'live' && t.getSettings().displaySurface === 'browser'
        && handle?.handle === session.handle && handle.origin === this.env.origin;
    } catch { return false; }
  }
  private revoke() { if (this.url) { this.env.revoke(this.url); this.url = null; } }
  private release(session: Session, abort: boolean) {
    if (this.active !== session) return;
    this.active = null;
    clearTimeout(session.scheduled); clearTimeout(session.finishing);
    if (session.onEnded) session.video?.removeEventListener('ended',session.onEnded);
    if (session.onHandle) session.video?.removeEventListener('capturehandlechange',session.onHandle);
    if (session.onAudioEnded) session.audio?.removeEventListener('ended',session.onAudioEnded);
    const r=session.recorder;
    if (r) {
      r.ondataavailable=null;r.onstop=null;r.onerror=null;
      if (abort && r.state!=='inactive') { try { r.stop(); } catch { /* already stopped */ } }
    }
    stopTracks(session.display);
    try { session.audio?.stop(); } catch { /* clone only, not the game mix */ }
    try { this.env.setHandle({handle:'',exposeOrigin:false,permittedOrigins:[]}); } catch { /* no remaining recording */ }
    session.chunks.length=0;
  }
  private discard(session: Session, message: string) {
    if (this.active !== session) return;
    this.release(session,true);
    if (!this.disposed) this.show({phase:'error',message});
  }
  async start() {
    if (this.disposed || this.active || this.pending) return;
    if (!this.supported) { this.show({phase:'error',message:'当前浏览器或嵌入页面不能验证本游戏标签。请使用支持 Capture Handle 的独立安全页面；未录制。'}); return; }
    if (!this.env.visible()) { this.show({phase:'error',message:'请返回可见的游戏页再开始录制。'}); return; }
    if (!this.audio.enabled) { this.show({phase:'error',message:'请先启用游戏音效，再开始声画录制。'}); return; }
    let mime: string | undefined;
    try {mime=this.env.mime();} catch {mime=undefined;}
    if (!mime) { this.show({phase:'error',message:'此浏览器不支持 WebM 声画录制；未录制。'}); return; }
    this.revoke();
    let handle: string;
    try {handle=this.env.randomHandle();} catch {this.show({phase:'error',message:'无法建立本页捕获标识；未录制。'});return;}
    const session: Session={handle,chunks:[],bytes:0,stopping:false};
    this.active=session;this.pending=true;
    this.show({phase:'choosing',message:'在浏览器选择器中选择“此游戏标签页”。不要选择屏幕、窗口或其他标签。'});
    try {
      this.env.setHandle({handle:session.handle,exposeOrigin:true,permittedOrigins:[this.env.origin]});
      // Both calls begin on the explicit click. Do not await audio before the
      // permission picker; it requires transient user activation.
      const audioReady=this.audio.unlock().then(()=>true,()=>false);
      const display=await this.env.pick();
      if (this.active!==session || this.disposed) { stopTracks(display); return; }
      session.display=display;
      const videos=display.getVideoTracks();
      if (videos.length!==1 || display.getAudioTracks().length!==0) {
        this.discard(session,'选择源不是单一游戏画面；已释放，未录制。');return;
      }
      session.video=videos[0] as HandleTrack;
      if (!this.matches(session)) { this.discard(session,'未能确认当前游戏标签；其他标签、屏幕与窗口均不录制。');return; }
      session.onHandle=()=>{if (!this.matches(session)) this.discard(session,'捕获身份已改变；录制已丢弃。');};
      session.onEnded=()=>this.discard(session,'浏览器分享已停止；请用游戏内“停止并保存”结束一次完整录制。');
      session.video.addEventListener('capturehandlechange',session.onHandle);
      session.video.addEventListener('ended',session.onEnded);
      // A stalled audio unlock must not hold a capture track indefinitely.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const ok=await Promise.race([audioReady,new Promise<false>(resolve=>{timer=setTimeout(()=>resolve(false),5000);})]);
        if (this.active!==session) return;
        const originals=this.audio.relayMixedAudioStream?.getAudioTracks() ?? [];
        if (!ok || !this.env.visible() || !this.matches(session) || originals.length!==1 || originals[0]!.readyState!=='live') {
          this.discard(session,'实际游戏混音轨不可用或捕获失效；未录制。');return;
        }
        session.audio=originals[0]!.clone(); // owned clone; leave original bus alone
      } finally { clearTimeout(timer); }
      session.onAudioEnded=()=>this.discard(session,'游戏混音轨中断；录制已丢弃。');
      session.audio.addEventListener('ended',session.onAudioEnded);
      const recorder=this.env.recorder(this.env.combine([session.video,session.audio]),mime);
      session.recorder=recorder;
      recorder.ondataavailable=event=>{
        if(this.active!==session) return;
        if(!this.matches(session)) {this.discard(session,'捕获身份失效；录制已丢弃。');return;}
        if(event.data.size===0)return;
        session.bytes+=event.data.size;
        if(session.bytes>MAX_BYTES){this.discard(session,'超出本地 64MB 上限；录制已丢弃，请缩短片段。');return;}
        session.chunks.push(event.data);
      };
      recorder.onerror=()=>this.discard(session,'浏览器编码失败；录制已释放。');
      recorder.onstop=()=>{
        if(this.active!==session)return;
        if(!session.stopping || !this.matches(session) || session.bytes===0) {this.discard(session,'录制未完整结束或身份失效；没有可下载文件。');return;}
        const blob=new Blob(session.chunks,{type:'video/webm'});
        this.release(session,false);
        try {
          this.url=this.env.url(blob);
          this.show({phase:'ready',message:'本地 WebM 已生成。请下载后检查实际时间轴和唯一音轨；尚未验证录制内容。',url:this.url});
        } catch { this.show({phase:'error',message:'无法创建本地下载链接；请重试。'}); }
      };
      if(!this.env.visible() || !this.matches(session) || session.audio.readyState!=='live'){this.discard(session,'录制源失效；未录制。');return;}
      recorder.start(1000);
      session.scheduled=setTimeout(()=>this.stop(),MAX_MS);
      this.show({phase:'recording',message:'正在本地录制当前游戏及其单一混音轨。返回游戏，Esc 暂停后点击停止并保存。'});
    } catch {
      this.discard(session,'录制未获授权或浏览器能力不可用；已释放，游戏可继续。');
    } finally {
      this.pending=false;
      if(session.abandoned && !this.disposed) this.show({phase:'idle',message:'已离开游戏页；录制资源已释放。'});
    }
  }
  stop() {
    const s=this.active;
    if(!s?.recorder || s.stopping)return;
    if(!this.matches(s)){this.discard(s,'捕获身份失效；录制已丢弃。');return;}
    s.stopping=true;clearTimeout(s.scheduled);
    this.show({phase:'stopping',message:'正在结束本地录制。'});
    s.finishing=setTimeout(()=>this.discard(s,'编码结束超时；已释放。'),3000);
    try {s.recorder.stop();}catch{this.discard(s,'停止录制失败；已释放。');}
  }
  leave() {
    if(this.active){this.active.abandoned=true;this.release(this.active,true);}
    this.revoke();
    if(!this.disposed)this.show(this.pending
      ? {phase:'choosing',message:'录制已取消；等待浏览器选择器退出。'}
      : {phase:'idle',message:'已离开游戏页；录制资源已释放。'});
  }
  dispose() { if(this.disposed)return;this.disposed=true;this.leave(); }
}

/** Small adapter to the ordinary pause menu; it never invokes capture on mount. */
export function mountRelayRecording(audio: RelayRecordAudio, menu: HTMLElement, hud: HTMLElement) {
  const card=menu.querySelector('.menu-card');
  if(!card)throw Error('Pause menu unavailable');
  const host=document.createElement('section');host.id='relay-recording-controls';
  host.innerHTML='<p>本地声画验收 · 仅当前游戏标签</p><button type="button" id="relay-record-start">开始录制（浏览器授权）</button><button type="button" id="relay-record-stop" disabled>停止并保存</button><a id="relay-record-download" hidden download="relay-yard-local.webm">下载 WebM</a><p role="status" id="relay-record-message">最长 120 秒 / 64MB；不录麦克风、系统声或其他页面，不上传。</p>';
  card.append(host);
  const indicator=document.createElement('span');indicator.id='relay-record-indicator';indicator.hidden=true;indicator.textContent='● 本地录制 · Esc 暂停后停止';hud.append(indicator);
  const start=host.querySelector<HTMLButtonElement>('#relay-record-start')!;
  const stop=host.querySelector<HTMLButtonElement>('#relay-record-stop')!;
  const link=host.querySelector<HTMLAnchorElement>('#relay-record-download')!;
  const message=host.querySelector<HTMLElement>('#relay-record-message')!;
  const controller=new RelayTabRecorder(audio,view=>{
    message.textContent=view.message;
    start.disabled=view.phase==='choosing'||view.phase==='recording'||view.phase==='stopping'||!controller.supported;
    stop.disabled=view.phase!=='recording';
    indicator.hidden=view.phase!=='recording'&&view.phase!=='stopping';
    link.hidden=!view.url;
    if(view.url)link.href=view.url;else link.removeAttribute('href');
  });
  if(!controller.supported){start.disabled=true;message.textContent='需要支持 Capture Handle 与 WebM 的桌面浏览器、独立安全游戏页面；普通游戏可继续。';}
  // A synthetic DOM click is not a user's screen-sharing authorization.
  start.onclick=event=>{if(event.isTrusted)void controller.start();};
  stop.onclick=event=>{if(event.isTrusted)controller.stop();};
  const events=new AbortController();
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden && controller.recording)controller.leave();
  },{signal:events.signal});
  return {
    leave(){controller.leave();},
    dispose(){events.abort();controller.dispose();host.remove();indicator.remove();},
  };
}

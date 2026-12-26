# 中继检修站（独立呈现候选）

目标：把庭院原有信标区变成能辨认的维护节点，保留原场景空间和玩法。
由原有 `site-cover` 的两侧贴面、暗色通风格栅、识别铭牌、分段浅色目标边界和低矮导向组成。灯窗分别显示待机三条横线和激活三角形，同时改变区域引导灯色；仅在回合进行中且信标已安放时显示激活，回合结束立即恢复待机，不等下一回合清除安放状态。不是新增规则或碰撞；信标及 HUD 仍读原模拟状态。

## 运行入口

`npm ci` 后 `npm run dev`，本地地址附加查询串：

```text
?gameplay=offline-training-v1&match=complete-v1&squads=offline-v1&environment=courtyard-v1&art=standards-v1&lighting=courtyard-light-v1&materials=ai-courtyard-full-v1&dressing=courtyard-dressing-v1&relayPilot=relay-service-v1
```

对照只移除最后一个参数，其他配置不变。无参数首页保持原默认。单独启用 `relayPilot` 无效。WebGL2 预备呈现失败时保留原有目标圈；Canvas2D 沿用原入口。

源资产：原创程序化几何和 Canvas 标识，位于 `src/candidates/offline-training-v1/render/relay-service.ts`，金属表面复用现有 PBR courtyard pack 的 shutter 通道。没有新增第三方模型、贴图、字体或音频。节点在 `scene.ts` 的目标圈构建处显式启用；`fpsClient.state().relayPilot` 在有效请求时报告状态和相应 mesh 数，不能替代看图。

## 验收边界

- 类型、单测以及构建检查通过后才能交付候选；同一输入独立验证模拟不变。边界单测确认几何不构成新的掩体、状态可双向切换以及查询串唯一。
- 两份同构建固定机位 screenshot、自然操作时的前后可读性和实际状态切换仍需要 WebGL2 浏览器。原有 `qualityCapture=courtyard-gap` 只用于同机位静态补充，不能替代正常入口实玩。须等实际 WebGL2 场景的新 pack/arch/sky/models 加载就绪且没有资源回退，再看站点近距离、两侧和正常对局视角；确认未遮人、未给出虚假交互边界。需独立盲评才能讨论换默认。
- 此批仅集成一个原创场景视觉节点；不宣称新模型、整局、音效或最终画面已通过品质验收。纹理加载失败时保留已制作的常量材质，不阻塞既有对局。

## 状态与声效候选（额外开关）

在上面的完整查询串追加 `&relayAV=relay-feedback-v1`；仅视觉开关、默认首页及其他入口仍走原 HUD/声音。保持操作、模拟和目标圈界限不变，HUD 原目标文本下面出现小型铭牌：待机／激活／回合结束待机，并提示本人操作进行中或短暂中断，不披露对方的隐藏交互。几何灯窗不靠单色区分，屏幕也用字和形状。

三段原创非音乐电子短音在 `render/synth.ts`：触摸确认 108ms、中断 130ms、有效安放确认 190ms。本人成功安放用现有权威事件替换旧确认声，而不是多叠一声；远端声音与原有结算机制不改。新的本地音沿用原 mixer 的优先级、取消、静音、暂停、终局及重开。所有本 AudioContext 的结果与空间/本地声音在候选内改接同一 mute gain；其第二目的地是局内音频流，可供未来录制，不是麦克风，也不自动录制。无 AV 开关仍直接连原 destination。设计参照 a1dbv `982b1dd/experiments/game-audio-av`，没有另造捕获系统。

验证边界：PCM 峰值、RMS、尾部及真实 Game 事件接入可由 Node 测试；模拟的音频节点连线不证明真实 Web Audio 硬件听感。正常入口交互→取消→再交互→安放确认→暂停/静音/终局和重开需实际录下同构建画面与单一混音轨，并独立听辨；不能仅看一次成功回执、音轨数量或代理自评。

恢复锁定时以当前权威快照为 seed，再观察第一新 tick；延续中的本人／远端交互不重播开始提示。拆除开始与安放确认的候选音保留旧 cue 的 tier1 和实际增益，只有新音获得声音槽且成功启动才取代旧音；否则尝试原 cue。注意客户端一帧多 tick 时 HUD/声音仅消费最终快照，不能宣称每段极短交互都被观察。该版混音流仅提供内部 getter；下面的后续第三开关将其接到明确授权的普通游戏录制入口，仍待真实录制。

## 实际游戏入口的本地声画录制（第三个可选开关）

前面完整的 AV 查询串再追加 `&relayRecord=current-tab-v1`，即：

```text
?gameplay=offline-training-v1&match=complete-v1&squads=offline-v1&environment=courtyard-v1&art=standards-v1&lighting=courtyard-light-v1&materials=ai-courtyard-full-v1&dressing=courtyard-dressing-v1&relayPilot=relay-service-v1&relayAV=relay-feedback-v1&relayRecord=current-tab-v1
```

在支持 Capture Handle、WebM 的桌面浏览器，用独立顶层安全游戏页打开（不是嵌入 iframe）。实际部署/暂停菜单出现「本地声画验收」；未点击不会请求捕获。先用普通入口确认场景加载完成、WebGL2 与新 pack/arch/sky/models 就绪且非回退，打开游戏音效；再按以下实际操作，而不是调用 qualityCapture 或脚本改变模拟状态。

1. 点击「开始录制（浏览器授权）」，明确选择**当前游戏标签页**。不要选择其他标签、窗口或屏幕；不要求系统分享音频。返回游戏后显示本地录制标记。
2. 按普通玩家入口推进目标区、触发/松开、重新操作、确认和终局（可分短片），可比较游戏菜单静音/恢复。最长 120 秒，64MB 内存上限；不改变真实按键和帧逻辑。
3. Esc 进入原暂停菜单，点击「停止并保存」，再点击「下载 WebM」。此方式录整游戏标签（含 DOM HUD 与实际第一人称画面），只使用游戏原 mute gain 输出的一条克隆音轨，不录系统声或麦克风。未完成停止、离场、源身份改变或浏览器外部停止分享均丢弃片段；合法结束仅保留内存 Blob URL，下一次录制或页面离场撤销，不自动下载或上传任何内容。需要保留前段必须先停止并下载。游戏音频原轨仍由游戏 Soundscape 管理。

浏览器选择器的提示不是授权边界：只有返回单一浏览器视频轨，且该轨的 Capture Handle 与本游戏当前页面生成的随机标识和 origin 匹配，才会构造 MediaRecorder；不可信来源及时停止所有新轨，不写入录制。运行中身份失效也丢弃全部片段。旧浏览器忽略这些约束、身份无法确认或单一游戏混音轨不可用时，拒绝录制，不影响游戏。依据：[Chrome Capture Handle](https://developer.chrome.com/docs/web-platform/capture-handle)、[屏幕共享控制](https://developer.chrome.com/docs/web-platform/screen-sharing-controls/)、a1dbv `982b1dd/experiments/game-audio-av` 的原有 WebM 与混音方法。

`ffprobe -v error -show_entries stream=index,codec_type,codec_name -of compact relay-yard-local.webm` 检查编码文件是一视频一音频；真正的内容验收仍须在同一个片段中看实际 HUD、输入响应、动作和连续姿态，按普通播放速度独立听辨提示声及竞争声，另跑无录屏帧耗。**当前提交只做代码与浏览器接口替身的权限、来源、单轨克隆、停止、失败/离场验证；尚无真实浏览器授权录制的文件和人耳验收，也未证明实际编码音轨内容。** qualityCapture/旧自动 A/B recorder 仍原用途；此入口不替代同机位重复和独立质量判断。

## 3 件原创维护面板 V3（独立表现层 B，未过游戏画质门槛）

将 `&relayPanels=relay-panels-v3` 追加到本页既有完整 `relayPilot=relay-service-v1` 入口。可单独与原 `relayAV` / `relayRecord` 开关组合；没有 `relayPilot` 或重复/未知 `relayPanels` 值均不启用。只移除 `relayPanels` 参数就是同 build 的 A（上一轮程序化面板）；无参数首页仍保持既有默认。不要把 `pbrPresented=settled` 当成模型已呈现。

V3 用真实自包含 GLB 替换**静态三件贴面**，不改变墙、模拟、碰撞、地面导向、动态状态灯及音频/HUD；两面绕 Y 轴正反安装，宽 1.93m、高 .59m、外伸 ≤.047m（旧程序化面板包络内），与现有动态灯位置独立。资产通过真实 GLTFLoader 解码、一次性检查 3 个挂点/材质/UV/三角形/包络，成功后才隐藏 A 静态面板。保留 A 直至返回 `ready`，失败、超时（12s）、离场、迟到回调均有回退或资源释放。`fpsClient.state().relayPilot.panels` 仅在明确 V3 入口报告 `loading` / `ready` / `fallback` / `disposed`；`ready` 只证明已解码、校验、两面挂进 scene，**不证明用户看得到或 WebGL 已成功绘制**。等待 `ready` 且 pbr pack/arch/sky/models 均非 fallback 再进行真实画面验收。保留 GLB 自带粗糙度/金属度/铭牌贴图，不让 courtyard shutter 通道覆盖；语义只来自原 live 状态，不将棚拍灯烘焙到模型。

源/运行：[资产说明、再生脚本、许可、GLB、像素和几何证据](../../assets/environment/relay-panels-v3/README.md)。独立 Blender CPU 同机位 3D 产品图对比接受 V3（实物构造改善，非游戏实景），运行中不加载评审图。此提交仅验证固定 GLB 二进制解码（Node 图像接口替身 + 实际 PNG 解码）、View 接线/终局/reset/资源释放及生产构建；没有真实浏览器/GPU/录音/连续画面与帧耗结果，**不得据此换默认**。

### 固定首帧 A/B 收集（现有质量 runner，仅采集模式）

在具备合法 Chromium/WebGL2 的**已授权**验收环境，对准确提交和干净 checkout 使用原 runner 的独立 relay 模式。以下不要求使用本机、不自动部署：

```sh
node --import tsx tools/capture-quality-pair.mjs --commit <40位实际HEAD> --pair relay-panels --renderer gpu --out relay-panels-ab
```

`--renderer software` 仅为软件 WebGL2 诊断模式，不能冒充 GPU HDR/IBL 或最终美术验收。原命令不带 `--pair` 仍保留原材料 A/B。relay 模式自动固定同一 `courtyard-gap` 机位、种子/120 tick、1280×720 DPR1、同一次生产 build；A/B 仅相差 `relayPanels=relay-panels-v3`，每边重复一次用于稳定性。传入 `--query`/`--candidate-query` 时严格验证完整参数，不接受其他场景、视角或混合改动。

只在该固定采集入口额外等待：原 art/全材质、14 张 PBR pack 贴图、建筑批次、HDR/PMREM、全部目标模型及 B 的实际双面 GLB 资源均 non-fallback。先画一张不发布的准备帧以建立实际可见场景和后处理程序，再等待显式编译完成；检查真实 WebGL program LINK_STATUS、shader error、context loss、GL error 和正 draw calls，12 个固定预热绘制完成后才允许 `window.__shot.ready`/PNG。runner 拒绝均匀色的 PNG，核同镜头/状态/渲染环境和重复结果。不是用 `pbrPresented=settled` 或普通入口提前置位的 compile flag 当成功。

`relayCapture.environmentBound` 记录实际天空 PMREM 是否绑定场景，GPU 模式必须为 true 且 renderer 识别到 GPU；软件路径按现有游戏有意省略 IBL，即使 HDR 资源成功加载，必须为 false。软件 A/B 只能作布局/渲染功能诊断。未测试真实 Chromium/GPU、未看游戏实景：当前云端 Chromium CDN 明确拒绝且预览本机连接不可用，不绕过。此 runner 的接口替身负例和生产构建不等同真实跑通，不能据此改默认或评判画质。

### 私有地坪 V2b 对照（与面板、天空、法线强度试验分开）

仅供单因素材质诊断，不随网站发布。从已校验的 V2b 素材包的 `maps/` 中取出三张图 `ground.webp`、`ground_normal.webp`、`ground_orm.webp` 放入忽略目录 `.local-only/ground-v2b/`，运行 `npm ci && npm run build:sites && node tools/serve-local-ground.mjs`。使用终端输出的 A、B 地址分别**全新导航**；两者仅 fragment 不同：A 为 `#local-ground-reference`，B 为 `#local-ground-v2b`；空 fragment 仍是原程序化面板入口，不作为这组对照。A/B 在同一构建、同一固定机位保留程序化检修站，均不使用其他试验开关。三个文件均以长度和 SHA-256 验证，不对外提供预览服务。

保留原 4 m UV、地坪法线 2.75、粗糙度和光照。A 的完整材质就绪后，B 才把三图一起绑定到实际地坪：基础色和宏观第二采样共用一个 map，ORM 同时供 AO 与粗糙度读取。原全材质与 PBR 并行加载，地面底色采样可能因完成顺序落在 1 或硬件采样档。两个私有臂都按实际 PBR 法线的采样档固定地面底色，不改变其他物件或公开默认。两次导航须核对 `__shot.renderInfo.pbrPipeline.pack.floorAnisotropy` 的三项实际值相同。两臂捕获须等 `__shot.renderInfo.localGround` 的 arm 匹配，且 `state: ready, bound: true, samplerMatched: true`；缺图或指纹不符保留原地面且不会出具 B。诊断叠加会同时保留 A 纹理，不能据此估算只发 B 的显存或加载成本。尚未做真实 GPU 画面对照，不替换默认。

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

恢复锁定时以当前权威快照为 seed，再观察第一新 tick；延续中的本人／远端交互不重播开始提示。拆除开始与安放确认的候选音保留旧 cue 的 tier1 和实际增益，只有新音获得声音槽且成功启动才取代旧音；否则尝试原 cue。注意客户端一帧多 tick 时 HUD/声音仅消费最终快照，不能宣称每段极短交互都被观察。混音流目前仅内部 getter、没有生产录制入口或真实采集消费者；下一轮实录前仍需把实际游戏画面与单一混音轨接入。

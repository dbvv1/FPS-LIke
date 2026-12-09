# 远端分支全面审计与提纯清理台账（2026-12-08）

## 一、审计基线与总体统计

- **审计仓库**：`https://github.com/dbvv1/FPS-LIke.git`
- **默认分支与基线提交**：`origin/main` @ `3f8acbabf4ad0b0fba5a42c9dc585d95e59b3bde`（`3f8acbab`）
- **审计命令**：`git for-each-ref refs/remotes/origin`、`git branch -r --no-merged origin/main`、`git branch -r --merged origin/main`、`git cherry -v origin/main <branch>`
- **架构红线校验**：
  - 冻结模块守卫：`tests/candidate-route.test.ts` 与 `tests/offline-training-route.test.ts`（`tests/fixtures/offline-training-v13-base-hashes.json`）锁死 `src/{sim,render,input,ui,capture,content}/*`、`src/client.ts`、`src/startup.ts`、`index.html`、`package-lock.json`、`assets/**` 既有条目及 `src/candidates/movement-v2/**` 的精确 SHA-256。
  - 模拟回放与冒烟契约：`tests/offline-training-v1/feedback.test.ts` 与 `squads.test.ts` 默认 `options = {}` 回放哈希（1v1 `0b74d234`、3v3 `f8f5175e`）保持不变；`tools/smoke-offline-support.mjs` 依赖的 `#goal`（含 `存活 X:Y`）与第 6 回合 `#match-description`（含 `最终比分`）保持兼容。

### 统计摘要

| 审计分类 | 分支数量 | 处置结论 | 说明 |
|---|---:|---|---|
| 未合入 `main`：本次提纯采纳（含深度加固） | 4 | **提纯合入** | 剥离冻结文件改动与二进制混入，仅提纯有效逻辑与单测至 `offline-training-v1` |
| 未合入 `main`：已被 `main` 等价合入或演进替代 | 11 | **拒绝直接合并（可归档删除）** | 核心补丁已通过 cherry-pick / rebase 进入 `main`，原分支保留旧基线或冻结修改 |
| 未合入 `main`：穿模失配 / 二进制膨胀 / 破坏契约 | 13 | **明确拒绝剔除** | 含 `kaykit-skinned-*`、`fps-view-consumer` 几何穿模与 `.glb`/`.blend`/巨型 JSON 膨胀 |
| 已合入 `main` 祖先（`git branch -r --merged`） | 21 | **基线已含（可安全清理远端引用）** | 含 `dot-b/accept-match-cues-20261104` 等，提交历史已完整包含在 `3f8acbab` 中 |
| 默认分支与符号引用（`origin/main`, `origin/HEAD`） | 2 | **保留** | 当前生产主干基线 `3f8acbab` |
| **合计（`refs/remotes/origin/*`）** | **51** | — | 非 `main`/`HEAD` 远端分支共 **49** 条（**28** 条未合入 + **21** 条已合入祖先） |

## 二、重点专项说明：为何剔除 `kaykit-skinned-*` 与 `fps-view-consumer` 系列分支

针对 `dot-b/kaykit-skinned-consumer-20261110`、`dot-b/kaykit-skinned-bounds-20261110`、`dot-b/kaykit-skinned-actions-20261110`、`dot-b/fps-view-consumer-20261111` 及其上游资产分支（`relay/b-fps-reload-source-20261104`、`relay/b-fps-rx24-weapon-only-20261110`、`relay/b-fps-rx24-anchor-contract-20261110`），经逐提交几何数据与二进制体积核查，予以**全部剔除**，技术原因如下：

1. **双手握点尺度严重失配与刚体挂接穿模（实测几何拒绝）**：
   - 在 `aea7666` 与 `0e12d63`（`Knight / RX24` 原尺度握持实测）中，对 `KayKitSkinnedCharacter` 在 `native-aim-two-hand` 末帧 4,276 个蒙皮顶点与 `RX-24` 5,874 个源顶点做原尺度装配测量：角色双手套最近表面间距为 **`0.562282 m`**，而 `RX-24` 主握柄与前护木双锚点间距仅为 **`0.270780 m`**，刚体对齐右手后左掌支撑候选仍存在 **`0.291502 m`** 悬空/错位残差。
   - 正交制作视图实测表明：**侧视方向枪托直接穿模插入右前臂，顶视方向左拳越过前护木穿到枪口位置**，主手掌腔与枪柄未形成闭合握持（`0e12d63` 提交说明已明确判定 `reject rigid mount`，禁止接入 `View`）。
2. **原生远程动作缺失枪械几何与奔跑足底穿地/滑步**：
   - `2e6559f` 核查确认固定原生远程动作源缺失可识别的枪械几何；
   - `aeb4870` 对 `Knight` + `Med_MovementAdvanced` 步枪奔跑组合采样 201 个周期相位（31 个鞋底顶点 / 13 个三角面），在相位 `0.36` 与 `0.84` 处归一化足底极小值达 **`-0.0837452 m`** 与 **`-0.0851771 m`**，未做地面高度自适应与步幅速度标定前直接接入会产生地面下穿与滑步。
3. **多 MB 二进制资产膨胀**：
   - `relay/b-fps-reload-source-20261104` 引入 `Knight.glb`（3,659,532 B）、`Med_CombatRanged.glb`（637,760 B）、`Med_General.glb`（460,024 B）、`Med_MovementAdvanced.glb`（331,200 B），仅原始样本即膨胀 **5.09 MB**；
   - `dot-b/kaykit-skinned-actions-20261110` 及 `rx24-*` 引入 `weapon-only.glb`（121,224 B）与数千行锚点接触 JSON；
   - `dot-b/fps-view-consumer-20261111` 进一步引入 `knight-rx24-study.blend`（1,038,232 B）及 4 张渲染 JPEG（合计 ~560 KB），总二进制膨胀逾 **1.72 MB**。
4. **破坏冻结模块字节哈希红线**：
   - 上述分支新增 `src/render/kaykit-*.ts`、`src/render/shot-action.ts`，修改了冻结的 `package.json`、`src/render/weapon.ts`、`src/sim/game.ts`、`src/sim/types.ts`，并在 `fps-view-consumer` 中直接篡改了 `tests/candidate-route.test.ts` 与 `tests/offline-training-route.test.ts` 哈希守卫，违反仓库隔离原则。

## 三、未合入远端分支逐条审计台账（28 条 `--no-merged origin/main`）

### 3.1 提纯采纳与加固分支（4 条）

| # | 远端分支名 | Tip SHA | 分类 | 结论 | 技术审计原因与提纯边界 |
|---:|---|---|---|---|---|
| 1 | `origin/b/fps-terminal-reload-20261119` | `9f01f0a6f6` (`9f01f0a`) | HUD 状态清理 | **提纯采纳** | 修复回合超时/歼灭结算或阵亡后冻结快照残留换弹文案、进度条与准星 `reloading` 样式的缺陷。完整合入 `src/candidates/offline-training-v1/ui/hud.ts` 与 `tests/offline-training-v1/hud-reload.test.ts`。 |
| 2 | `origin/dot-b/pointer-lock-reentry-20261109` | `3e8c86a9c9` (`3e8c86a`) | 输入与指针锁 | **提纯采纳并加固** | 采纳 `promisePending`/`requestPending` 幂等防重入与 raw-input fallback `pointerlockerror` 隔离机制；并在此基础上彻底加固 `window.blur`/`visibilitychange`/`pointerlockchange` 失焦即刻清键、`pointerDownWhileUnlocked` 防点击恢复走火锁存、以及重入锁定首帧屏蔽残余 `movementX/movementY` 防视角瞬移。 |
| 3 | `origin/dot-b/round-audio-consumer-20261106` | `f3ddecdd26` (`f3ddecd`) | 音频 / HUD / 5v5 AI 协同 | **选择性提纯采纳** | 提纯合入：① `render/result-audio.ts` 与 `render/audio.ts`（`matchAudio=result-cues-v1` 权威胜负音效消费 + 同 subtick 取消换弹音效抑制）；② `ui/hud.ts`（备弹耗尽切枪提示、阵亡等待与结算目标清理，同时保留 `#goal` 的 `存活 X:Y` 契约且不注入 `version-links`）；③ `ui/match-panel.ts`（半场攻守双向提示修正与 `nextMatchPractice` 练习建议，同时保留第 6 回合 `#match-description` 的 `最终比分` 契约）；④ `sim/firing-lane.ts` + `sim/physics.ts`（5v5 友军射界保护，覆盖漏靶后方队友与蹲/立双起点扩散包络，多局友伤归零）；⑤ `sim/squads.ts` + `sim/game.ts`（`alliedInteraction` 锁定活跃拆包员防覆盖打断，默认 `options={}` 回放哈希不变）；⑥ `sim/bot.ts`（主武器耗尽切副武器、无备弹禁无效换弹、到达目标优先于可选换弹/切枪、双枪耗尽继续目标交互）。**剔除部分**：拒绝其对冻结文件 `assets/content-set/README.md`、`src/render/content-set-assets.ts`、`tests/offline-training-route.test.ts` 的侵入及 `hit-feedback.glb` 二进制文件。 |
| 4 | `origin/relay/b-fps-squad-match-census-20261106` | `856f707d1c` (`856f707`) | 模拟诊断钩子 | **选择性提纯采纳** | 仅提纯 `tools/offline-training-v1/squads-sim.ts` 中深拷贝只读 `SquadMatchObserver` 可选回调参数，供 `firing-lane.test.ts` 做 8 种子逐帧命令回放与零友伤验证；剔除冗长静态报告。 |

### 3.2 已被 `main` 等价合入或演进替代分支（11 条）

| # | 远端分支名 | Tip SHA | 分类 | 结论 | 技术审计原因 |
|---:|---|---|---|---|---|
| 5 | `origin/b/player-menu-clean-20261112` | `aef9d4d059` (`aef9d4d`) | UI 菜单清理 | **拒绝（已合入 main）** | 隐藏实验导航与诊断折叠框的改动及 `tests/player-menu.test.ts` 已由 `main` 提交 `79bcf1d` 完整吸收。 |
| 6 | `origin/claude/look-guide-20261114` | `bf9e43faa2` (`bf9e43f`) | 场景美术陈设 | **拒绝（已演进替代）** | 庭院陈设初版试用分支；后续经 `claude/look-guide-gated-20261115`（`f88fd98` 按材质合并静态网格 + `445b93b` 晋升首页默认）替代并合入 `main`。 |
| 7 | `origin/codex/fixed-capture-20261103` | `08c67239b5` (`08c6723`) | 离屏截图管线 | **拒绝（已合入 main）** | 1280×720 离屏 WebGL2 透明通道与上下文修复已通过 `8ac82f2` / `f325748` 合入 `main` 并钉死在 `fixedCaptureRevision` 哈希守卫中。 |
| 8 | `origin/dot-b/client-lifecycle-20261106` | `bb8827c4a7` (`bb8827c`) | 客户端生命周期 | **拒绝（已合入 main）** | 启动失败释放所有权与重开失败保留旧局修复已由 `main` 提交 `be6ccb0` 合入。 |
| 9 | `origin/dot-b/complete-training-match-20261028` | `101b85b703` (`101b85b`) | 历史原型分支 | **拒绝（触碰冻结区且已迁移）** | 早期直接在冻结命名空间 `src/sim/*`、`src/ui/*` 上开发 6 回合与小队功能的原型；已于 `19f718e` 完整迁移至 `src/candidates/offline-training-v1/`。 |
| 10 | `origin/dot-b/fps-art-observer-replay-20261029` | `723d910e29` (`723d910`) | 早期美术截图 | **拒绝（已演进替代）** | 早期串行观察相机回放脚本，已被 `main` 上的 `quality-client.ts`（`9aa2ee6`）与 `tools/capture-quality-pair.mjs`（`658b2e5`）取代。 |
| 11 | `origin/dot-b/fps-quality-capture-20261029` | `abc139f6e2` (`abc139f`) | 早期品质截图 | **拒绝（已演进替代）** | 已被 `dot-b/fps-quality-current-20261029`（`9aa2ee6`）修正三机位路由后合入 `main`。 |
| 12 | `origin/dot-b/fps-feel-frame-evidence-20261029` | `7c9550621d` (`7c95506`) | 移动帧采样实验 | **拒绝（已演进替代）** | 基于已废弃 `art-observer` 分支派生的临时帧采样路由；正式移动与摩擦测量工具 `tools/measure-feel.ts` 及 `docs/quality/feel/*.json` 已合入 `main`。 |
| 13 | `origin/dot-b/fps-material-full-20261030` | `8c29cec8e1` (`8c29cec`) | 庭院材质候选 | **拒绝（已合入 main）** | AI 庭院全量地面/墙体材质与整场冒烟支持已由 `97f28f2` 与 `79bcf1d` 合入 `main` 并成为默认配置。 |
| 14 | `origin/relay/b-fps-artifact-provenance-20261105` | `2a789cca28` (`2a789cc`) | 资产溯源校验 | **拒绝（已合入 main）** | 标准件只读清单校验器及便携解码测试已由 `main` 提交 `b895bcb` 合入。 |
| 15 | `origin/relay/b-fps-feedback-timeline-20261106` | `94d3bffcc3` (`94d3bff`) | 跨回合反馈测试 | **拒绝（已合入 main）** | 跨回合交战反馈时间轴回归测试与验证文档已由 `main` 提交 `6157235` 合入（`tests/offline-training-v1/feedback-timeline.test.ts`）。 |

### 3.3 明确拒绝剔除分支：穿模失配、二进制膨胀与契约冲突（13 条）

| # | 远端分支名 | Tip SHA | 分类 | 结论 | 技术审计原因 |
|---:|---|---|---|---|---|
| 16 | `origin/dot-b/kaykit-skinned-consumer-20261110` | `17a7b53e19` (`17a7b53`) | 蒙皮角色实验 | **拒绝剔除** | 在冻结旧命名空间新增 `src/render/kaykit-skinned-character.ts` 并修改 `package.json`，仅为孤立 CPU 蒙皮读取器且下游握枪实测穿模。 |
| 17 | `origin/dot-b/kaykit-skinned-bounds-20261110` | `770f60464e` (`770f604`) | 蒙皮角色实验 | **拒绝剔除** | 同属 `kaykit-skinned` 实验链，侵入 `src/render/` 与 `package.json`，角色持枪与足底接地未达标。 |
| 18 | `origin/dot-b/kaykit-skinned-actions-20261110` | `aeb48708f4` (`aeb4870`) | 蒙皮动作与穿模 | **拒绝剔除** | 双手套间距 `0.5623 m` 与 `RX-24` 双握点 `0.2708 m` 严重失配（`aea7666`），奔跑周期足底基准下穿 `-0.0852 m`（`aeb4870`），附带 `weapon-only.glb`（121 KB）二进制膨胀并侵入 `src/render/` 与 `package.json`。 |
| 19 | `origin/dot-b/fps-view-consumer-20261111` | `0e12d63104` (`0e12d63`) | 视图挂载穿模与冻结破坏 | **拒绝剔除** | 实测刚体挂载导致枪托穿入右前臂、左拳越过护木穿至枪口（残差 `0.2915 m`），提交自身明确拒绝接入 `View`；且附带 `knight-rx24-study.blend`（1.04 MB）等 ~1.72 MB 二进制膨胀，并直接篡改 `src/render/weapon.ts`、`src/sim/game.ts` 及两处冻结哈希守卫测试。 |
| 20 | `origin/relay/b-fps-reload-source-20261104` | `78a892c6cf` (`78a892c`) | 原始二进制膨胀 | **拒绝剔除** | 向仓库塞入 `Knight.glb`（3.66 MB）及 3 个动作 `.glb` 合计 **5.09 MB** 二进制样本，无任何有效运行时消费。 |
| 21 | `origin/relay/b-fps-rx24-weapon-only-20261110` | `eefdfe39c6` (`eefdfe3`) | 蒙皮配套二进制 | **拒绝剔除** | 基于 `kaykit-skinned` 分支派生，引入 `weapon-only.glb`（121 KB）及 `src/render/kaykit-*` 旧命名空间文件，下游装配因穿模被否决。 |
| 22 | `origin/relay/b-fps-rx24-anchor-contract-20261110` | `f5e99a5a05` (`f5e99a5`) | 蒙皮配套锚点 | **拒绝剔除** | 基于 `kaykit-skinned` 分支派生，引入 `weapon-only.glb`（121 KB）与 2,103 行接触 JSON，下游最近手槽三角面配对在 `aea7666` 中被实测否决。 |
| 23 | `origin/relay/b-fps-default-full-pair-20261112` | `8afe767e1a` (`8afe767`) | 巨型日志产物膨胀 | **拒绝剔除** | 提交 69 个运行证据文件、高达 **422,758 行** JSON 日志（单文件 `manifest.json` 近 8 万行），严重膨胀仓库体积；有效 `maxBuffer` 工具修复已由 `b880775` 合入 `main`。 |
| 24 | `origin/relay/b-fps-fixed-capture-20261104` | `d75b12ec2a` (`d75b12e`) | 截图二进制与 JSON 膨胀 | **拒绝剔除** | 提交 6 张软件渲染基线 PNG（~1.6 MB）及 **115,472 行**逐镜头 JSON 元数据膨胀。 |
| 25 | `origin/relay/b-fps-content-set-001` | `b198df62a5` (`b198df6`) | 重复 GLB 产物膨胀 | **拒绝剔除** | 在 `asset-pipeline/content-set/dist/` 重复提交 4 个 `.glb`（~296 KB）及独立子目录 `package-lock.json`；正式冻结资产已在 `assets/content-set/` 受哈希守卫保护。 |
| 26 | `origin/relay/b-fps-team-status-hud-20261106` | `7a28c032f1` (`7a28c03`) | 破坏冒烟契约 | **拒绝剔除** | 从 `#goal` 删除 `存活 X:Y` 文本并直接修改 `tools/smoke-offline-support.mjs`，违反“保持 `tools/smoke-offline-support.mjs` 依赖的 `#goal` 含 `存活 X:Y` 不断裂”红线。 |
| 27 | `origin/relay/b-fps-weapon-generation-20261105` | `79281f8d5c` (`79281f8`) | 未启用适配器扩展 | **拒绝剔除** | 仅为未接入默认场景的 `training-character-adapter` 增加 `weaponPresentation` 选项；若默认开启会破坏 `client-squads.test.ts` 对 `game.options` 的精确结构断言。 |
| 28 | `origin/relay/b-fps-guard-continuous-20261030` | `fc64c2b568` (`fc64c2b`) | 未采纳视觉实验 | **拒绝剔除** | 早期 `continuous-v2` 守卫材质实验分支，未通过盲评晋升，与当前 `courtyard-dressing-v1` 默认视觉管线不兼容。 |

## 四、已合入 `main` 的远端祖先分支清单（21 条 `--merged origin/main`）

以下 21 条远端分支的 Tip 提交均已是 `origin/main`（`3f8acbab`）的直接祖先（`git merge-base --is-ancestor` 为真），无需再次合并，可安全清理远端陈旧引用：

| # | 远端分支名 | Tip SHA | 角色与状态说明 |
|---:|---|---|---|
| 1 | `origin/b/fps-content-characters-20261027` | `02d5328cc8` | 角色动画片段生命周期对齐，已合入 `main`。 |
| 2 | `origin/candidate/fps-default-light-20261030` | `1183340502` | 旧版菜单慢帧可玩性修复，已合入 `main`。 |
| 3 | `origin/claude/look-guide-gated-20261115` | `445b93b119` | 庭院陈设晋升默认首页，已合入 `main`。 |
| 4 | `origin/dot-b/accept-match-cues-20261104` | `ecb53c7464` | **本次结果音频上游基线**：硬化对局提示音合成配方并在 `asset-pipeline/match-cues/` 发布确定性 CC0 `round-win.wav` / `round-loss.wav`，已在 `main` 中就绪并由本次 `render/result-audio.ts` 直接复用。 |
| 5 | `origin/dot-b/fps-ai-courtyard-materials-20261030` | `2b7ac87288` | AI 庭院地面与墙体材质首版，已合入 `main`。 |
| 6 | `origin/dot-b/fps-art-standards-20261029` | `9a5c02fc6b` | `art=standards-v1` 三件套美术标准件，已合入 `main`。 |
| 7 | `origin/dot-b/fps-backlog-release-20261028` | `4b99b59a6b` | 候选参数显式入口发布，已合入 `main`。 |
| 8 | `origin/dot-b/fps-capture-mode-20261027` | `febed02656` | 截图运行隔离与构建分发修复，已合入 `main`。 |
| 9 | `origin/dot-b/fps-crouch-friction-20261030` | `dfdcc47f96` | `ground-v1` 低速蹲伏摩擦下限修复，已合入 `main`。 |
| 10 | `origin/dot-b/fps-ground-contact-20261030` | `bd47655676` | 接地运动水平位移保持修复，已合入 `main`。 |
| 11 | `origin/dot-b/fps-ground-feel-20261029` | `b6ecc44915` | 显式 smoke 磁带独立推进修复，已合入 `main`。 |
| 12 | `origin/dot-b/fps-lighting-layer-20261029` | `72356e28d7` | `courtyard-light-v1` 灯光候选层，已合入 `main`。 |
| 13 | `origin/dot-b/fps-movement-shot-loop-20261027` | `fca31b0f54` | 急停与持续后坐确定性射击循环，已合入 `main`。 |
| 14 | `origin/dot-b/fps-quality-current-20261029` | `9aa2ee6e80` | 离线训练赛固定三机位品质截图路由，已合入 `main`。 |
| 15 | `origin/dot-b/offline-training-v13-integration-20261028` | `19f718ebd5` | `offline-training-v1` 独立命名空间与冻结守卫基线，已合入 `main`。 |
| 16 | `origin/relay/b-fps-art-standards-smoke-20261029` | `4207752705` | 美术标准件 smoke 证据整理，已合入 `main`。 |
| 17 | `origin/relay/b-fps-backlog-smoke-20261028` | `777e8306b5` | 候选预览进程归属与证据刷新，已合入 `main`。 |
| 18 | `origin/relay/b-fps-match-cues-20261104` | `ecb53c7464` | 与 `dot-b/accept-match-cues-20261104` 同 SHA（`ecb53c7`），已合入 `main`。 |
| 19 | `origin/relay/b-fps-offline-smoke-20261028` | `1125fc428d` | 离线训练赛 GPU smoke 证据，已合入 `main`。 |
| 20 | `origin/relay/b-fps-training-character-adapter-20261104` | `411f155cf0` | 角色适配器文档与 CPU 切枪/换弹测试，已合入 `main`。 |
| 21 | `origin/supply/fps-material-family-r2-20261105` | `fa8740de3b` | 离线训练角色适配器文档边界收敛，已合入 `main`。 |

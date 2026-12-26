# 地坪法线强度单变量对照

先用 `npm ci && npm run build:sites && npm run preview` 启动既有 loopback 预览。以实际输出的 `http://127.0.0.1:端口/` 为共同根地址，分别在两个新页面中打开以下地址后缀。直接在同一已打开页面修改 fragment 不会重新加载材质。

- A：`?gameplay=offline-training-v1&match=complete-v1&squads=offline-v1&environment=courtyard-v1&art=standards-v1&lighting=courtyard-light-v1&materials=ai-courtyard-full-v1&dressing=courtyard-dressing-v1&relayPilot=relay-service-v1&qualityCapture=courtyard-gap`
- B：同一后缀仅追加 `#local-ground-normal1`。不叠加天空或面板实验，不需要额外贴图。

两张都应为同一冻结回放时刻、同一非回退渲染路径。在页面就绪后查看 `window.__shot.renderInfo.pbrPipeline.pack`：两边都须 `state === 'ready'`、`mapsLoaded === 14`，实际绑定材质的 `floorNormalScale` 在 A 是 `[2.75,2.75]`，B 是 `[1,1]`。地面 4 m UV、底色、法线图、粗糙度、光照、阴影、玩法与墙材质都不变。后缀不生效或回退不能作为 B 的证据。

重点看近处石料颗粒是否还压过砖缝，也看走动时是否丢失表面变化；单张的高频减少不代表画面更好。无参首页、公共主机和原面板对照入口不启用本试验。

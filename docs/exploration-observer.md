# 只读探索截图观察台

观察台消费已经写到磁盘的 PNG/JPEG，不连接游戏、不发送键鼠、不读取隐藏状态、不做 OCR 定位或自动移动。世界裁剪与放大小地图来自**同一张原图**；前帧保留独立文件及 metadata。它帮助主控核对短移动前后的可见变化，不能自行证明位移、朝向或领取结果。

需要 Python + Pillow 和 Node.js；不新增 npm 依赖。以下命令在项目根目录执行。该工具不是游戏控制器，不需要为安装或测试而开启游戏。

## 历史截图演示

`artifacts/exploration-observer/index.html` 使用 `artifacts/chest-planarcadia/` 下三张真实历史截图。原图都是 547×590，上下有黑边；采集时间不明，界面人工判断为世界。演示状态始终标注“历史截图 · 非现场”，不以文件时间、处理时间补造采集时间。

```powershell
python scripts/exploration-observer.py calibrate --output artifacts/exploration-observer --size 547,590 --world 0,141,547,312 --minimap 13,150,62,68
python scripts/exploration-observer.py update --input artifacts/chest-planarcadia/control-start.png --output artifacts/exploration-observer --scene-mode world --tracker-url file:///D:/path/to/Honkai/artifacts/chest-planarcadia/tracker.html
python scripts/exploration-observer.py update --input artifacts/chest-planarcadia/control-s400-released.png --output artifacts/exploration-observer --scene-mode world
python scripts/exploration-observer.py update --input artifacts/chest-planarcadia/control-combo-released.png --output artifacts/exploration-observer --scene-mode world
node scripts/exploration-viewer.cjs --output artifacts/exploration-observer --port 8766
```

打开 `http://127.0.0.1:8766/`。主页每秒请求 `state.json`，新的不可变图片先保存、状态最后原子发布，避免“新 metadata 配旧图”。原图、世界图和小地图不缩小再放大；HTML 仅按视口显示。文件本身保留像素精度。

该演示 ROI 只适用于这组三张截图，**不是通用游戏校准**。现有 tracker 链接保存在 `state.json`；loopback server 不提供输出目录外的 tracker 文件。本地 `file:` 链接可能被浏览器拦截，可在 Codex 直接打开对应 tracker，或用 `--tracker-url` 指向已经授权的现有 HTTP 页面。

原图保留输入文件的完整字节；metadata 保存原文件 SHA256、真实 `input_format` 和解码 RGB 像素 SHA256。当前与前帧像素完全相同时，页面提示“未观察到画面变化”，不能据此判断人物撞墙、位移或视频延迟原因。新采集时间不能保证云端视频内容已经更新。

现场已发现 CUA 返回 JPEG 字节，历史 `.png` 文件和最初的 capture feed 也实际为 JPEG。处理器按字节解码，兼容扩展名错配，并将保留的原图命名为真实 `.jpg`；裁剪结果为 PNG。不能根据输入 `.png` 扩展名声称无损源截图。

## 当前 CUA 会话的截图桥

该截图桥接收已绑定并核对账号/标签的 CUA `tab`。其他执行器可使用对应的截图适配器；接入前核对目标账号和会话。同一游戏会话保持一个输入控制方。

在 CUA JavaScript runtime 中，先按 CUA 文档取得并核验 `tab`，然后：

```javascript
var observerCapture = await import('file:///D:/path/to/Honkai/scripts/exploration-cua-capture.mjs');
var frame = await observerCapture.captureFrame(tab, {
  feedDir: 'D:/path/to/Honkai/artifacts/exploration-observer/live-feed',
  sessionLabel: '已核验的当前账号与 CUA 标签说明',
  sceneMode: 'world', // 必须观察后填写；默认 unknown 不裁剪
});
nodeRepl.write(frame);
```

`captureFrame` 调用 `tab.getScreenshot({emit:false})`，截图原子写盘后，最后发布 JSON sidecar 作为 ready 信号。`capture_time` 是 CUA 截图**返回时间**，`capture_started_at` 为调用开始时间；云端视频真实帧时间未知，保存在 `capture_time_basis`，观察台展示该依据。它不能保证视频无延迟，也不能验证用户填入的 session label。

一次截图可直接更新：

```powershell
python scripts/exploration-observer.py update --input "<frame.imagePath>" --sidecar "<frame.sidecarPath>" --output artifacts/exploration-observer
```

先对当前原图实际尺寸和布局重新校准，再启动 file-fed watch：

```powershell
python scripts/exploration-observer.py calibrate --output artifacts/exploration-observer --size W,H --world X,Y,WIDTH,HEIGHT --minimap X,Y,WIDTH,HEIGHT
python scripts/exploration-observer.py watch --feed artifacts/exploration-observer/live-feed --output artifacts/exploration-observer --poll-ms 500
```

`captureBurst(tab, options, count)` 支持有界 1..20 次顺序截图；它不发送输入，不承诺固定帧率。watch 自身不截图；没有新文件时保持旧画面并显示过期。此方案是**文件 feed 自动刷新**，尚不等于真实持续帧流或已验证移动中实时观察。

## sidecar 与校准格式

Feed 文件名为 `<frame_id>.png/.jpg/.jpeg` 和 `<frame_id>.json`。frame ID 只含字母、数字、`_`、`-`，最长 100 字符；生产者应使用单调时间前缀，按顺序发布图片，再原子发布 JSON。watch 每轮按 JSON 文件名排序，保留处理 journal；重启不重复消费已处理文件。每张帧文件不可变，只采用一个 feed 生产者。修改已处理帧不能冒充新帧，应使用新 ID。

```json
{
  "schema_version": 1,
  "frame_id": "20261011T050522966Z-unique-id",
  "image": "20261011T050522966Z-unique-id.jpg",
  "source_mode": "observed",
  "capture_time": "2026-10-11T05:05:22.966Z",
  "capture_started_at": "2026-10-11T05:05:22.907Z",
  "capture_time_basis": "CUA screenshot returned; exact cloud video frame time unknown",
  "session_label": "当前已核验会话说明",
  "scene_mode": "world",
  "tab_id": "2"
}
```

`source_mode` 为 `history` 或 `observed`，默认 `history`。现场声明必须有含时区 ISO8601 `capture_time` 和非空 `session_label`；不能使用当前处理时间替代未知历史时间。历史 `capture_time` 可以为 null。`scene_mode` 可为 `world/map/menu/dialogue/battle/puzzle/unknown`，默认 unknown，只有人工声明 world 才应用裁剪。其他界面保留原图，暂停世界/小地图裁剪；不会把地图页和战斗页同一位置的 UI 当作小地图。

```json
{
  "schema_version": 1,
  "image_size": [547, 590],
  "world": [0, 141, 547, 312],
  "minimap": [13, 150, 62, 68]
}
```

ROI 为原图像素 `[x,y,width,height]`，严格校验整数、正宽高及边界。每张输入原图也校验尺寸；分辨率变化将校准锁定为失效，连返回旧分辨率也不自动恢复，需要显式重校准。输出仅保留原图，避免旧 ROI 静默裁错。

**同尺寸布局变化无法自动检测。** 黑边、缩放、界面元素、窗口内容或小地图位置改变时，主控需暂停判断并人工重新校准；scene_mode 是调用方的观察结论，不是视觉识别结果。主页可输入两组 ROI，预览框与裁剪，导出 `calibration.json` 后显式应用：

```powershell
python scripts/exploration-observer.py calibrate --config "<下载的 calibration.json>" --output artifacts/exploration-observer
```

页面修改只影响浏览器预览，不能写服务端配置。应用后处理一张新帧才会更新画面。为不同会话或布局使用独立输出目录更易保留证据。

## 校验与限制

```powershell
python tests/exploration-observer.py
```

离线测试覆盖逐像素裁剪、前帧完整保留、非法 ROI 不改配置、尺寸改变失效锁、非世界界面暂停、现场声明必需元数据、ready 信号/排序/重启，以及 GET/HEAD 只读 server 的路径穿越和输出白名单。server 只绑定 `127.0.0.1`；只提供 `index.html/state.json/calibration.json` 和 `frames/` 中的指定图像/metadata，拒绝外部文件、其他写方法和逃出输出目录的符号链接。

输入图片/JSON 不可变；若生产者发布损坏帧，watch 把错误写入 `feed-journal.json`，不重试同一 sidecar 的相同内容。改正后使用新 ID，或修正 sidecar 内容令其重新验证。缺少图片的 ready JSON 会等待下一轮。输出保留全部帧，未实现自动清理或空间配额；需要留意长时间采集的磁盘容量。

当前只做可见图像比较，不证明小地图方向、距离比例、真实位移、高分辨率视频能力或无人值守探索成功。游戏资产禁令仍由主控操作闭环执行，本工具没有任何游戏输入或资产接口。

## 两张已保存小地图的有界平移估计

`scripts/exploration-minimap-motion.py` 只读取两个已有裁剪图，依赖 Pillow，不启动游戏或采集截图。两张图需来自同一布局、尺寸、楼层及相同缩放与朝向。它抽取亮度至少 140、色差不超过 42、局部对比至少 25 的浅色边缘；这些只是墙线候选，并非语义识别。以裁剪中心为圆心，排除半径小于短边 19% 的玩家/视锥区，以及半径超过短边 43% 的 HUD 外圈。玩家标记偏离裁剪中心、视锥过大或布局改变时，必须重新校准；此固定掩膜不能保证排除所有图标。

```powershell
python scripts/exploration-minimap-motion.py --previous "<前帧目录>/minimap.png" --current "<后帧目录>/minimap.png" --max-shift 16 --output artifacts/exploration-observer/motion.json
python tests/exploration-minimap-motion.py
```

输出 `terrain_shift_pixels` 表示地图墙线从前图到后图的像素平移：`dx` 向右为正，`dy` 向下为正。默认 `player_shift_pixels` 为 null；只有调用方已独立核对固定北向小地图，才能显式加 `--north-up-confirmed`，此时返回地形平移的反向量。该声明不由工具验证，结果仍是小地图像素，不是绝对坐标、世界距离、楼层或碰撞判断。

搜索默认每轴 ±16 像素，可设 1..64，但必须小于短边 25%。匹配结合精确重合与一像素容差；共享覆盖低于 55%、边缘不足、弱匹配、相隔至少三像素的候选得分接近、零平移或峰值落在搜索边界都会拒绝。拒绝时正式向量为 null，`evidence.best_candidate_pixels` 仅供诊断，不能用于导航。`confidence` 是启发式质量分数，不是角色实际移动的概率。输入路径及字节 SHA256 保存在结果中，输出不能覆盖输入图。

八项离线测试覆盖正负平移、反向量授权开关、空白/完全相同图、中心玩家变化及外圈干扰、14°旋转/15%缩放/不匹配图、搜索边界与超范围、重复墙线歧义、非法输入、CLI JSON 及输入文件保护。它不能识别所有细小旋转或缩放；高分也需要主控核验世界地标与镜头状态。

2026-10-11 在已退出游戏后，用保存的 149×150 PNG 做只读复核：`054945865Z→054946514Z`（重入安全起点→d400 校准）、`055535112Z→055535764Z`（Q12 起点→s400 校准）、`060747938Z→060800479Z`（Q12 门中央→内侧东墙南行）。三对都返回 `weak_translation_match`，得分分别约 0.587、0.510、0.315，未输出位移。动作标签是调用方的记录，不证明画面已含动作结果；前两对截图仅相隔约 0.65 秒，云视频延迟亦未知。本轮有实现与合成数据离线通过证据，有真实裁剪保守拒绝证据，尚无现场成功测量验收；不能将其记为已验证的游戏寻路或连续移动观测能力。

后续补测：`062741898Z→062801406Z` 的真实小地图帧对通过浅色墙线平移检查，地形 `(-4,-4)` 像素，声明已核对固定北向后反向角色向量为 `(+4,+4)`；匹配约 0.851、质量分数约 0.850，结果保存在 `artifacts/exploration-observer/live-20261011/q23-reentry-motion.json`。与世界画面从墙边向东南退开一致，但没有独立标定世界距离。这只补充一对真实图像的有界成功结果，不能升级为连续定位或自动寻路已通过。

## 连续跳跃的调用时序日志

`scripts/exploration-cua-action-trace.mjs` 在已绑定且由主控核对的 CUA 游戏标签上组合公开 `pressKey` 接口，不建立浏览器连接，也不引入其他输入后端。只允许左右移动与跳跃，限制 1–8 步、每步 20–1000ms、请求总时长不超过 4000ms；任一步失败立即停止。途中不截图，调用方在整串结束后读取 AX 与新画面。先核对安全站位、余量、碰撞与资源边界；不能自动重放旧站位的动作。

在 CUA 运行时导入模块后调用 `traceJumpSequence(tab, steps, {label, outputPath})`。步骤使用 `{key:'space',durationMs:...}` 等格式，实际接口发送本会话验证过的 `Space` 拼写并记录 `input_key`。日志含请求时长、每步开始/返回和整串耗时；它测的是 CUA 调用，不测云端送达或视频帧时间。键名规范化后的现场效果有效；此前小写链失败的根因并未单独隔离，不能宣称必然由大小写导致。

离线 mock 已检查顺序提交、非法键在输入前拒绝、错误停止。2026-10-11 两次不中途截图的三跳实测分别请求 1510/1030ms，实际整串调用耗时 1579/1145ms，截图均见跳跃余量耗尽和角色仍在空中。日志为 `artifacts/chest-planarcadia/jump-vertical-trace.json`、`jump-vertical-short-trace.json`。这证明该安全地面能触发三跳，不证明高处桥头稳定着陆；峰值高度、视频时间与平台碰撞仍需另行验收。

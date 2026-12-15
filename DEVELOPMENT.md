# 日常开发与真实测试

可见 Chrome 的窗口安排遵循 [AGENTS.md 的副屏运行要求](AGENTS.md#浏览器窗口与副屏运行)：非星轨日课活动使用虚拟副屏，游戏专用窗口从创建起就在副屏，保留主屏多标签页工作窗口，不允许先在主屏出现再移动。下文“复用 browser host”仅指已核对的游戏执行器，不授权接管用户工作窗口；星轨日课继续沿用独立运行安排，已有无窗口日课模式无需为此创建虚拟屏或打开可见窗口。副屏启动不代表后台输入或鼠标隔离已经实现。

## 非日课活动的虚拟副屏

找宝箱、收集物、场景解谜、主支线、小游戏及活动剧情等活动，先按 [虚拟副屏使用说明](docs/virtual-secondary-display.md) 检查或准备虚拟屏，再复用已核对的独立游戏 host，或按下节创建新窗口。当前使用本机已有 Parsec VDD 的本地保活方式，不依赖远程 Parsec 会话，也没有设置开机自启动。

2026-10-13 已现场确认实体内屏完全不亮，主屏工作窗口位置和状态未变，虚拟屏截图和 1920×1080 云视频正常；只进入云标题画面，用户随后要求停止，移动、左右转向、回看及停止尚未验收。已通过云菜单退出计时。该记录不能代替下次执行前的控制验收，也不代表重启、休眠或长期稳定性通过。

2026-10-14 后续已完成虚拟屏新建空白窗口布局和有限移动、左右转向、回看与停止验收，证据见 `artifacts/exploration-20261014-session8/layout-accepted.json` 及各批次记录。此前 10-13 的未验收原因保留为历史。新窗口启动仍必须查询实时布局、进程与缩放，不能把保存配置或历史通过当作本轮验收。

探索执行与记录入口见 [探索闭环](docs/exploration-session.md)：`scripts/exploration-session.cjs` 复用已确认的副屏 host，维护动作后帧审阅、路线与单点预算；`scripts/exploration-ledger-sync.cjs` 从带证据的事件更新各图账本与展示。普通箱实测以实际领取反馈验收，不以接口成功或离线测试代替。

## 可见云游戏的副屏启动

入口为 [`scripts/open-cloud-secondary.cjs`](scripts/open-cloud-secondary.cjs)，由 Codex 自行执行，无需用户手动建窗或拖动。它使用项目根目录的 `.browser-workflow` 专用配置创建新的 Chrome 进程，打开 `https://sr.mihoyo.com/cloud/`，不执行登录或“开始游戏”。这是项目 browser host 控制链，与用户工作 Chrome 的 CUA 扩展标签页不同；两者的登录状态和游戏控制验收不能互相套用。

### 预检与打开

以下 PowerShell 命令均在项目根目录执行。先固定后续 `workflow-cli` 命令的数据目录，避免读到开发版 `.dev-data` 或其他 host：

```powershell
# 在仓库根目录执行
$env:HONKAI_HOME = (Get-Location).Path
node scripts/workflow-cli.cjs status
```

`status` 只读取当前 host，不会创建浏览器。若已有 host，核对其 `secondaryLaunchId`、对应 `artifacts/secondary-window/<id>.json` 中的窗口 ID 与当前窗口布局，再观察页面、确认账号和操作方；只有同一已确认的副屏专用会话才可继续使用。不要仅凭页面标题、URL 或“当前活动 Chrome”认领窗口。状态中的 `active` 非空时，不启动第二个操作方。若没有可达 host，继续以下预检；即使状态请求失败，启动器仍会拒绝已占用的游戏配置。

```powershell
node scripts/open-cloud-secondary.cjs --plan
node scripts/open-cloud-secondary.cjs --launch
```

无参数等同于 `--plan`，只枚举窗口、显示器和游戏进程并显示计划；它也会因既有 host 或游戏配置已占用而拒绝。确认计划符合当前虚拟副屏后再执行 `--launch`。多个副屏可用 `--monitor` 明确选择本轮已核验的虚拟显示设备，但所选设备必须已有匹配校准；该参数不会自动校准新显示器，也不保证选中的设备是虚拟屏。

启动器在独立进程的启动参数中设置初始位置和尺寸。Chrome 返回后先要求唯一页面为 `about:blank`，确认唯一新窗口属于本次游戏配置、完全位于副屏，且原有 Chrome 窗口身份、矩形和最小化/最大化状态未变。随后仅在副屏内放大该窗口，再导航云游戏官网。不会将初始位于主屏的窗口移到副屏来补救失败，也不会恢复一个位置未知的最大化窗口。

普通 `node scripts/workflow-cli.cjs start`、`run`、`npm run game` 等入口没有独立的副屏创建保证，不能用于绕过上述预检或启动失败。需要进入游戏时，先完成副屏启动和会话核验，再使用同一个已确认 host；不要另起浏览器接管该会话。

### 打开后的核验与收尾

成功输出应为 `status: secondary-homepage-ready`，并带有 `hostPid`、`initialLayout`、`layout` 和 `evidencePath`。JSON 保存启动前、空白窗口阶段及首页阶段的显示器和窗口快照。需要重新读取窗口几何时，可使用只读命令：

```powershell
powershell -NoProfile -File scripts/secondary-window-native.ps1 -Action snapshot
node scripts/workflow-cli.cjs status
node scripts/workflow-cli.cjs observe
```

将当前窗口 ID、进程、矩形和显示器与本次证据对应，再查看新页面截图。`observe` 只在没有运行中的 workflow 时使用，输出截图路径、页面识别和视频信息；首页 URL 本身不能证明已登录、已进入游戏或已停止计时。窗口 JSON 不含用户工作标签清单，需用原 Chrome 的只读标签清单补充前后核验，不能声称窗口矩形检查也覆盖了标签内容。

进入计时前重新核对账号、视口和唯一操作方；进入世界后，以短动作核验移动、左右转向及停止。项目独立配置可能需要重新登录。本入口的打开成功不能代替该控制链的镜头、画质或后台运行验收。

结束游戏时，先通过云游戏菜单退出计时并用新画面确认回首页、记录剩余时长。确认无计时会话且窗口仍属本次启动后，如需关闭浏览器，使用从已核对状态或证据中取得的启动 ID：

```powershell
node scripts/workflow-cli.cjs close --secondary-launch-id '<本次 secondaryLaunchId>'
```

关闭请求在目标 host 内再次校验启动 ID，不匹配则拒绝。此命令只关闭 browser host，不代替云游戏菜单退出；不得在未确认计时状态时直接执行，也不结束其他 Chrome 进程。

### 校准、失败处理与验收范围

校准文件 `config/secondary-display.json` 仅在本机保存，Git 会忽略该文件。首次使用须按[示例格式](config/secondary-display.example.json)填写现场核验的参数，不能直接套用示例值。缺少配置时副屏启动会被拒绝。文件包含本机副屏设备、工作区、缩放、初始窗口位置和最终尺寸。初始位置与尺寸是 Chrome 启动用的 DIP 坐标，窗口快照及最终调整使用 Win32 物理像素，不能直接混用。配置已在 2026-10-14 更新为虚拟屏，具体值和校准证据从文件读取；环境改变后重新采集，不能沿用历史显示器编号。窗口尺寸不是云视频清晰度。`calibratedChromeVersion` 是校准时版本记录，当前代码未以它阻止 Chrome 版本变化。

| 拒绝或失败 | 后续处理 |
| --- | --- |
| `SECONDARY_PROFILE_ALREADY_RUNNING` / `EXISTING_BROWSER_HOST_REFUSED` | 检查已有 host 与窗口，符合规则才复用；启动器自身不会自动复用。不要删除配置锁、重复新建窗口或关闭全部 Chrome。 |
| `DISPLAY_LAYOUT_NEEDS_CALIBRATION` / `DISPLAY_LAYOUT_CHANGED` | 重新读取显示器布局和缩放，完成安全的初始位置校准并保存证据后更新配置；不猜坐标、不退回主屏启动。 |
| 窗口不唯一、原窗口变化、初始窗口不在副屏、窗口在核验后被移动 | 停止本次启动，查阅输出及 `artifacts/secondary-window/` 证据，不继续导航或输入。 |
| `HOST_START_TIMEOUT` | 检查 `artifacts/host/host.log` 和实际进程/窗口状态，不盲目重复启动；超时本身不证明浏览器已经退出。 |
| 自动清理未执行或失败 | 清理仅针对启动 ID 匹配且状态符合条件的本次 host；状态不明时保留现场。重新观察并确认是否仍在计时，再按云菜单退出规则处理，不把命令报错当作浏览器已关闭。 |

离线回归命令：

```powershell
node --test tests/secondary-window-policy.test.cjs tests/secondary-browser-launch.test.cjs
```

2026-10-13 上轮验收：21 项离线测试通过；独立 Chrome 的初始空白窗口首次采样已在副屏，副屏内放大、云首页/登录页观察及错误启动 ID 的关闭拒绝均通过，原主屏窗口位置和状态未变。窗口证据保存在本机 `artifacts/secondary-window/`，页面截图为 [`homepage-verified.png`](artifacts/secondary-window/homepage-verified.png)。首次采样不是逐帧录像；该轮停在登录页，未进入计时，未验证独立控制链的游戏镜头、画质优化或长期稳定性。这些本地产物可能不纳入 Git，缺失时不得将旧结论当作本轮现场验收。

## 日课开发与实测

双击项目根目录的 `开发启动.vbs`，或执行 `npm run dev`，即可打开源码版 UI。点击“立即执行”会启动真实云星铁，执行当前配置的日常任务；无需编译或安装。

前端立即执行、恢复未完成任务、再次执行与定时补跑统一通过 `HONKAI_BACKGROUND=1` 启动无窗口 Chrome，使用原登录数据目录和固定 1440×900 视口，不弹出浏览器窗口。手动 CLI 默认保留可见浏览器。已有 browser host 会复用，不因模式变化重启正在运行的游戏；无窗口模式在下一次新建 host 时生效。2026-10-10 已实机验证 headless 续跑至活跃目标达成、奖励领取及会话退出；委托沿用当日既有完成凭据。新一天从头完整日课和长期稳定性尚未验证。

无窗口模式下，恢复 agent 通过 `CodexAgent` 接收冻结 PNG（`codex exec -i`）、识别结果和动作约束，不依赖桌面窗口或浏览器标签枚举。host `/status` 和每次观察记录 `browserMode`，用于区分实际复用的浏览器模式。2026-10-10 的失败原图已确认存在视频花屏；另一轮是速度模板不确定阻断了自动战斗，并非没有传递截图。花屏伴随丢包，尚不能仅凭这些日志归因为 headless。

恢复规则：有视频流证据且连续 30 秒无法识别时，agent 可依据原图选择一次 `reconnect_stream`，执行器重新观察后只刷新同一云游戏页面；页面恢复为已知界面、存在未确认的开战/短信动作、会话变化或超出次数限制时不执行。刷新不代表恢复成功，仍由原流程重新确认登录、画面、体力和结算。自动战斗明确关闭时，即使速度未知也允许重新核验后开启自动；倍速点击超过 5 秒仍不明确时，优先恢复自动并冷却 10 秒；随后明确识别倍速关闭时重新复核并尝试开启，每场最多启动三轮倍速调整，不继续盲切或等待通用 90 秒超时。倍速未确认与自动已开启分别记录。

两轮故障回归：`node tests/recovery-incidents.cjs` 使用脱敏后的真实观察记录验证恢复与拒绝条件，已加入 `npm run test:relic-recovery`。`node tests/recovery-agent-replay.cjs <花屏PNG> <战斗PNG>` 调用真实模型检查截图决策，不执行游戏动作；此次回放分别选择重连和开启自动。原图及验证记录在 `artifacts/verification/recovery-20261010/`，不应将回放通过视为实网花屏恢复已经完成。

Windows 计时记录使用独立临时文件替换目标文件；对短暂的 `EPERM`、`EACCES`、`EBUSY` 最多重试 7 次，保留旧文件且不先删除目标。`node tests/atomic-json.cjs` 验证临时占用恢复、持续失败上限及临时文件不冲突，已加入 `npm run test:daily-plan`。这修复了 2026-10-10 实机续跑中一次计时写入导致的中断，不代表所有磁盘故障都能恢复。

2026-10-13 日课恢复：未知登录画面连续 15 秒无阶段变化、局部等待/无进展超时、以及空安全动作集均会请求 agent；OCR 文字、坐标及网络提示漂移不重置登录升级计时。agent 选择安全动作后由原执行器执行，再回原观察循环；`wait` 冷却后继续观察，`stop` 退出并记录调用次数和原因。清晰未知游戏 HUD 可提供单次 Escape 查看菜单，不能自动确认、结束挑战或消耗资源。仍保留三次恢复尝试、三分钟恢复预算、原总运行期限和已领取凭据。旧 `RECOVERY_NO_SAFE_ACTION` 锁定可迁移，真实 agent stop 不迁移。恢复 CLI 单独指定 `gpt-6-sol`（可用 `HONKAI_RECOVERY_MODEL` 或构造器 `model` 覆盖），避免继承本机 CLI 拒绝的全局 `gpt-6.1-sol`，不改全局设置。已通过离线恢复回归和今天保存截图的真实模型回放；该回放选择 stop，未启动游戏，不表示特殊玩法现场返回或完整日课已经完成。

同日后续验收：`prompts/daily-recovery.md` 明确恢复优先级为资源/进度保护 → 查看菜单 → 暂离/保存退出 → 新画面核验 → 返回原流程；`login` 阶段的目标是普通世界，不要求重登。新增 `preserve-progress.cjs` 的受限导航合同；确认弹窗必须明确保存进度，执行器按最终新帧完整复核，通用确认及破坏/消费操作不会开放。真实现场 agent 两次分别选择 Escape 和“暂离”，从差分宇宙周期演算第一位面（4/6）返回普通世界，账号一致；未选择“结束并结算”、未执行事件或副本，未重进挑战检查存档内容。之后经云菜单退出并核验首页。保存提示确认路径只通过离线回归，本轮未出现该弹窗。证据见 `artifacts/verification/daily-20261013/preserve-progress-live.json`；观察与一次暂离成功不代表完整日课或长期稳定性验收。

2026-10-13 最终监督验收：普通副本配队被误判为未知特殊玩法的问题已修，登录恢复使用完整界面识别，普通配队/支援/战斗暂停菜单可安全返回原流程。日课按用户明确的耗体力例外继续完成委托、密伶之径7次挑战、活跃500/500和五档奖励领取。日课结算后发现原有低星掉落自动转化设置，本轮已产生遗失碎金；随后无新战斗地将“结算遗器时自动分解”改为“关闭”，保存并重开复查。最后经云菜单退出，已核验干净首页，执行器关闭。云退出 helper 要求明确云退出弹窗、首页且无播放器，再记录完成；弹窗淡出等待补强只离线验证，本轮干净首页另有现场观察。外部监督CLI完成后，开发版调度自动清理同日旧失败等待和补跑唤醒；已核对 Windows 任务的下次执行时间，今天重试已移除。证据和验收范围见 `artifacts/verification/daily-20261013/final-report.md`；今天实际完成不证明长期无人值守稳定，未更新安装包。

- 开发版界面底部标注“开发模式”，默认关闭定时和 Windows 自启动；可在“每日安排”中分别开启或关闭，设置自动保存。开启定时后使用上海时间，到点或错过时间时会执行真实任务。
- “登录 Windows 后启动到托盘”会注册源码版 Electron、项目路径和当前数据目录，登录后隐藏到托盘并读取已保存的定时设置；与安装版自启动项分开管理。取消勾选会移除源码版自启动项，项目目录和 Electron 依赖需保留。
- 数据保存在项目 `.dev-data`，包含登录会话、每日进度、日志和截图。与正式安装版完全隔离，但下次开发启动会继续使用，首次使用可能需要短信登录。
- 已提供构建好的识别引擎时，启动器自动使用 `build/vision/vision-worker/vision-worker.exe`；否则使用本机 Python 环境。
- UI 的 HTML/CSS/JS 保存后自动刷新，无需关闭游戏；刷新前等待设置保存，登录输入框有内容时暂缓刷新。**Ctrl+R** 和 **F12** 仍可使用。
- 开发模式的 src 规则及其依赖在两次任务操作之间重新加载，保留游戏连接和任务进度。主进程、preload 和 scripts 改动等待当前任务结束后自动重启应用；空闲时自动重启。首次安装此机制需要重开一次应用。
- 关闭窗口仍是隐藏到托盘，再次运行入口会唤回现有开发窗口。正式版和开发版可同时显示，但测试时不要同时启动两边的游戏任务。

只检查界面时使用 `npm run app:preview`，该模式禁止启动游戏。发布给其他人时才需要 `npm run dist`。日常修改不用打安装包。

开关回归：`node tests/schedule-settings.cjs` 使用隔离文件及模拟 Windows/游戏接口验证主进程保存、定时启动和自启动参数；`node tests/schedule-ui.cjs` 在隔离的 Electron 开发预览中验证勾选/取消、刷新/重开及托盘启动。两者均不执行游戏、不改真实 Windows 自启动。

休眠与锁屏：启用“每日安排”会注册当前用户的 Windows 唤醒任务，按上海时间触发；关闭定时会删除该数据目录对应的任务。登录自启动与定时唤醒独立，开发版与安装版按数据目录隔离。失败的一小时补跑另设一次性唤醒。任务使用已登录用户会话，不保存密码或解锁 Windows；浏览器任务不再因系统锁屏被预检拒绝。启动时自动清除旧版“电脑已锁定”的等待状态，保留失败重试和暂停今日。运行中阻止自动休眠，任务结束或停止后释放。

Windows 电源方案及硬件需要允许唤醒定时器；关机或用户已注销不在此机制范围内。注册失败会在每日安排下方及日志中显示。`node tests/wake-schedule.cjs` 覆盖锁屏启动、旧等待迁移、暂停/失败保护、唤醒注册脚本及防休眠生命周期；实际休眠唤醒和锁屏游戏完整运行需现场验证，离线通过不代表这两项已完成。

S0 新型待机机器：任务使用 `prevent-display-sleep` 同时保持系统和显示器，可能让锁屏画面保持点亮；仅使用 `prevent-app-suspension` 仍允许熄屏，不能作为此类机器完整任务的运行保障。不会自动解锁或修改全局电源方案。运行日志记录锁定、解锁、挂起、恢复时是否持有显示器保持请求。`electron scripts/diagnose-lock.cjs` 是手动现场诊断：独立浏览器配置、本地动画页面和正式 OCR，引导人工锁屏约两分钟后解锁，在 `artifacts/verification/locked-session/` 保存逐次截图、点击核验、帧进展与电源事件；最多运行五分钟，不进入游戏。它只能验证锁屏基础执行链路，不能替代云游戏网络和完整日课验收。

副本信息按上海日期每天自动联网检查一次；应用未运行时在下次打开补查，失败后一小时重试。面板每分钟同步列表，保留当前选择。

每日安排回归：`npm run test:daily-plan`（离线与主进程模拟）；`node tests/daily-improvements-ui.cjs`（真实 Electron、临时数据目录、定时关闭、不执行游戏）。游戏日统一按上海时间 04:00 重置；日志与副本更新仍用自然日。

导航性能：`npm run test:navigation` 使用离线浏览器验证图像复核与回退，不操作游戏。普通导航仅在识别刚完成、截图不超过 15 秒且全局画面和目标区域基本未变时复用 OCR；领奖、开战与战斗开关继续完整复核。旧版打包识别器不支持图像比较时自动回退，更新安装包需重新构建识别器。

倍速与战前回放：`node tests/relic-offline-replay.cjs [保存截图与JSON的目录]` 默认读取本地 2026-10-11 事故证据，不连接浏览器；缺失证据直接失败。重新识别保存 PNG，验证未知速度后明确关闭的恢复决策，并用显式模拟的动作结果检查恢复链。输出在 `artifacts/verification/battle-controls-20261012/replay.json`。`npm run test:relic` 包含三态日志与有界重试回归。日志 `auto` 为 `on/off/unknown`；无清晰战斗证据时为 `unknown`，旧日志 `false` 同样表示未确认。支援名单已经显示目标好友时直接选择该行，仍须验证角色详情和确认按钮。普通指南及支援导航允许图像复核复用，支援确认、挑战和开战仍完整 OCR。离线通过不代表现场倍速已开启或整轮耗时已改善，不为验证消耗体力。

导航延迟回归：`npm run test:navigation` 还覆盖慢 OCR 后的旧世界帧、F4 按前世界复核、动作完成后的确认等待及导航循环止损。导航连续 3 分钟没有新状态时进入既有恢复流程；战斗保留原有预算，离开战斗重新开始导航等待。该阈值用于日课菜单导航，不是探索移动或所有场景的通用等待值。

每日进度保存和失败收尾复用 `src/atomic-json.cjs`，对 Windows 短暂共享占用做有界重试，使用唯一临时文件并保留旧目标。`node tests/daily-cli-offline.cjs` 注入正常保存及失败记录的 `EPERM`，核验重试及原始错误保留。CLI 失败后先请求 `cloud_exit`、确认退出，再关闭 browser host；退出未确认时记录 `cleanup-error.json` 并提示可能仍在计时，保留 host 供恢复。

恢复尝试边界：每日 CLI 将本次计时记录 ID 传给 `daily_begin`。同一个 browser host 接受新 ID 时重建登录等待预算、清除待复用观察，并按 ID 隔离恢复预算；已完成任务、资源回执及短信发送锁保留。重复同一 ID 不延长超时或清除停止状态。`node tests/daily-attempt.cjs` 通过真实任务入口验证同 host 的跨尝试恢复与同尝试拒绝；`daily_attempt_status` 只读返回本次 ID 和登录计时状态。云退出也识别没有视频流的“开始游戏”游客首页，时长缺失保持未知。

排队等待回归：`npm run test:queue` 验证排队弹窗优先于遮罩和加载识别、长时间排队不超时、离开排队后重新计算加载等待，以及进入世界后才启动每日运行计时。

启动与协议回归：`npm run test:cloud-entry`（同时纳入 `test:daily-plan`）覆盖云网页协议的 DOM 识别与执行前复核、未知遮罩阻断、无视频错误弹窗、品牌动画回放，以及关闭后再启动的生命周期。观察 JSON 新增不含账号内容的 `domEvidence`，可区分文字未识别和分类优先级错误。2026-11-27 完整日课实测及证据范围见 `artifacts/verification/daily-startup-20261127/report.md`；安装包未重建。

观察 JSON 的 `timing` 记录 `domMs`、`screenshotMs`、`normalizeAndOcrMs`、`videoMetricsMs`、`iconsMs`、`observationMs`（最后一项不含观察 JSON 落盘）。`artifacts/relic/performance.jsonl` 记录成功动作的前置检查、输入及等待、动作后观察、总耗时，以及 `navigationReused` 是否命中复用；失败动作仍查看原有任务日志。这些计时项有包含关系，不能全部相加。

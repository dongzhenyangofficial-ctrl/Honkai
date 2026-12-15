# 副屏探索闭环

本入口把已有副屏控制器、路线守卫、帧证据和人工判断串起来。它不新建浏览器、不自动识别地图、不读取隐藏游戏状态，也不把输入成功转换成领取。窗口准备仍按 [虚拟副屏说明](virtual-secondary-display.md)，资产边界仍以 `AGENTS.md` 为准。

## 执行入口

```powershell
node scripts/exploration-session.cjs --state artifacts/<本轮>/session.json --request request.json
# --request - 从标准输入读取一个 JSON 请求；每次只发一个有限动作。
```

新会话先用 `init` 绑定已核对账号、虚拟屏布局及当前 host。`layoutEvidence` 必须是存在的绝对文件路径，`confirmed:true` 是主控已核对的声明，不是工具自动证明。入口读取本轮 `secondaryLaunchId`、`epoch`、视口和 DPI；不复制历史 `control.cjs` 的固定值。

```json
{"op":"init","accountLabel":"本轮已核对账号","confirmed":true,"layoutEvidence":["D:/path/to/Honkai/artifacts/<本轮>/layout-accepted.json"]}
```

操作顺序：`capture` → 看返回的原图 → `review` → 选择 `point` → 必要时 `calibrate` 和 `route` → `step` → 看动作后的新原图 → `review`。后续每个 `step` 引用最新已审阅 `frameId`。不要把上一帧结论复制到新帧。

| 请求 | 作用 |
| --- | --- |
| `capture` | 从同一 host 保存独立原图、哈希和本地采集时间，返回 `frameId`；云端帧时间仍未知 |
| `review` | 提交 `frameId,scene,stable,progress,notes`，世界定位还需 `anchor,floor,space`；`progress` 为 `observed/no_progress/unknown` |
| `point` | 选择稳定 `pointId`，首次给 `budget:{maxAttempts,maxElapsedMs,maxFrameAgeMs}`；重选不清空预算或历史 |
| `budgetReview` | 在新的可见目标/地标证据下，对已有移动进展的当前点显式重审一次剩余时间；保留原预算和尝试，不发送游戏输入 |
| `calibrate` | 给当前世界帧 `frameId,notes`，记录可解释的移动方向依据 |
| `route` | 给 `segment`，结构见 [路线守卫](exploration-route-guard.md)，证据使用存在的绝对路径 |
| `step` | 给 `frameId,purpose,expectedChange,action`；一次有限动作，返回动作记录和待审阅新帧 |
| `invalidate` | 主控发现换层、朝向、布局等额外变化时给 `reason`，立即废弃旧路线和方向依据 |
| `rebind` | 窗口、host、视口或 DPI 改变后，重新核对并给账号与布局证据；清旧帧/方向，保留点位尝试 |
| `release` / `exit` | 释放本入口控制，或调用既有云退出流程；不受待审阅和点位预算阻断，退出仍需新首页证据 |
| `status` | 只读持久化状态；不证明游戏当前在线 |

退出请求为 `{"op":"exit"}`，无需 `frameId`。成功响应含 `ok:true`、`exit.verified:true`、`exit.screenshot` 和 `exit.freeMinutes/coinMinutes`；底层 helper 只有在进入游戏按钮可见、播放器和退出弹窗均消失后才保存首页截图。主控仍须查看返回的截图；余时字段为 `null` 时保留未知。此响应不生成探索 `frameId`，不能审阅退出前的旧帧来证明已回首页。

`review` 的 `observed` 表示主控已看图确认当前状态或预期变化；仅文件变新、动画变化或接口返回不能充当位移证据。`no_progress` 保留失败；`unknown` 保留未解决动作，不能继续依赖它的输入。需要跳过时使用显式 `abandon`，提供当前 `frameId` 和 `reason`，保留未知/失败历史，不改成成功。

`purpose` 是 `navigation`、`menu_navigation`、`login`、`chest_interaction` 或 `control_calibration`。支持有限 `key`、`turn`、`click`，地图/菜单允许 `wheel`、`drag`；WASD 仍必须通过路线检查。F 只开放给已核对选中项的宝箱交互。菜单点击同样要先看清资源与用途，不因工具允许而扩大资产权限。

示例动作（方向与时长只为说明格式，不可直接作为当前路线）：

```json
{"op":"step","frameId":"本次返回的帧ID","purpose":"navigation","expectedChange":"从已确认入口前进到可见转角","action":{"type":"key","key":"w","holdMs":300}}
```

入场使用 `loginAction`，白名单为 `enter_cloud/enter_world/switch_compatibility/exit_disconnected`，仍需 `frameId` 和 `expectedChange`。它调用原 host 的登录动作，不重登、不创建第二个输入方。加载后看新帧再继续，不将首段无效的输入与第二段移动连发。

## 路线、恢复和预算

每点预算包含该点开始后的观察、思考、调用和重试。`maxAttempts` 限制失败/未知尝试，正常有进展路段保留记录而不消耗失败次数。值由本轮目标与延迟决定，不设跨地图固定次数。达到预算后换独立目标或退出研究；仅满足下述条件时可显式重审时间，不通过新建同义编号重置预算。

`budgetReview` 每点仅可成功使用一次，重启、重选点或换代理不恢复次数。请求字段为 `frameId,remainingMs,evidenceBasis,notes,delayCost`，可附当前 `pointId`；`remainingMs` 必须是 1–600000 的整数，`evidenceBasis` 只能为 `visible_target` 或 `new_landmark`，`notes` 说明新可见证据，`delayCost` 解释实际时间消耗。例如：

```json
{"op":"budgetReview","frameId":"最新已审阅世界帧ID","remainingMs":180000,"evidenceBasis":"visible_target","notes":"新帧已对齐目标平台并看见箱体，最后一段移动有进展","delayCost":"菜单恢复和逐帧审阅消耗了原时间预算"}
```

门控要求：最新且未过期的已审阅帧为稳定 `world`、`progress:"observed"`，`anchor/floor/space` 均有值；没有待审阅动作；最后一次尝试为 `progress`，本点历史至少一次 WASD 移动被审阅为 `progress`；新帧不得是该动作前帧，且采集时间不得早于其开始。当前 host、视口、DPI、焦点与输入条件仍须通过检查。失败/未知次数已经耗尽、最后动作失败或未知、旧帧、菜单帧、改变绑定时均拒绝；不能用预算重审放行不确定动作。

新截止时间为“本次重审时刻 + `remainingMs`”，必须晚于此前截止时间；可在原时间已到而仍满足上述条件时重审。原 `budget`、`startedAt` 和 `attempts` 不变，仅追加 `budgetReviews` 审计，保留证据帧及哈希、原预算、原/新截止时间、墙钟耗时、超出旧截止时间的消耗、原因与尝试计数。失败次数与帧新鲜度上限不延长。成功返回 `inputSent:false` 和 `effectiveBudget`，后续 CLI 自动读取，无需重启 host；再次到期仍停止，不能继续续期。

导航路段必须有入口地标、预期出口、返回锚点和楼层/空间；候选只放行短探路。失败后重试要改变有依据的条件，不能只改假设名称或延长按键。地图轮廓、楼层与锚点不匹配时先重新定位；例如旧黎明云崖圆环广场不能套用南入口双侧房间路线。

单步 WASD 的 `holdMs` 范围为 50–3000 毫秒（默认 120）；1001–3000 毫秒只有当前 `route.status:"verified"` 且路线守卫返回 `ready_for_segment` 才允许。`candidate` 路段及其他按键至多 1000 毫秒；候选长移动报 `LONG_MOVEMENT_REQUIRES_VERIFIED_ROUTE`，错误锚点等问题仍先要求重新定位。一次 `step` 只发一个有限 host 请求，之后强制新帧审阅。未知入口、障碍或目标附近保持候选短步，不因前一段已走通就将接近箱体的后一段也标为已验证。

菜单、地图、传送、转镜头或视口变化后，旧方向校准失效。恢复顺序：释放持有输入 → 核对专用窗口/账号/视口 → 显式重新绑定（必要时）→ 看新帧 → 短动作验收 → 重新建立方向与路线。不得自动接受任意尺寸或放宽窗口保护。

镜头使用单次 `step.action={type:"turn",dx,dy,steps}`，默认映射既有 host 的 `secondary_control/turnScoped`：同一请求内准备原点并申请锁 → 有限转向 → `finally` 尝试释放本 controller 取得或可信接管的锁并断开本次 CDP → 取新帧，之后才交给主控审阅。成功必须确认已释放；`finally` 不保证能解除进入调用前已有的未知锁。不要先单独 `prepare` 再持锁等待下一次模型判断。`dx/dy` 为整数 CSS 像素总位移，合位移大于 0 且不超过 300；`dy` 默认 0，`steps` 默认 4，允许 1–16。它们不是游戏转角。

页面未锁定时，每次调用从当前事件层建立新的可信原点，不复用上次 `position/availableDisplacement`。若游戏已自行重锁且缺少可信原点，准备仍须拒绝；controller 未取得该锁时不会强行解除它，清理可能返回 `Pointer lock release not confirmed` 且 `hasLock:true`。此时先通过游戏正常菜单解除未知锁并核验，再通过同一入口 `step.action={type:"control",operation:"arm"}` → 当前视口内的 `anchor` → 正常关闭菜单 → 单次 `turn` 恢复；不增加单独 `prepare` 等待段。原点依然不可信或被抢锁时停止恢复，不猜坐标。

有限持锁不等于后台鼠标隔离。准备、转向 guard、释放失败时仍尝试 `finally` 清理，返回失败而不自动重试；完整结果和清理证据在 `resultFile`。外部鼠标输入、事件历史丢失和锁变化仍受 guard 拒绝。主控先核对清理结果，再看新帧判断转向与停止；若释放未确认，先按锁的归属处理本控制器释放或正常菜单解锁，并核对云计时。工具成功或截图变化不能替代计划动作的现场归因。

精简响应保留 `result.scopedStatus`、`result.scopedCleanup` 与 `result.diagnostics`。`input_returned_unreviewed` 仅表示有限输入返回；成功清理后 `diagnostics.hasLock` 为 `false`，camera 已销毁。完整 `resultFile` 中 `cameraBeforeRelease` 是释放前的历史状态，不能用于下一次转向校准；失败阶段记录在 `scoped.failurePhase`。

瞬时 `released:true` 不足以证明已稳定解锁。当前实现随后只读观察锁状态：默认每 100 毫秒采样，最多 1500 毫秒，至少观察 650 毫秒且连续无锁至少 300 毫秒才接受；截图后发现重锁仍拒绝。这些是本轮实现的有界观测参数，不是跨场景稳定阈值。精简 `result.releaseObservation` 保留 `status/elapsedMs/stableUnlockedMs/samples`（`samples` 为数量），完整采样轨迹在 `resultFile`。失败不自动关菜单、重转或反复释放，仍须人工看新帧判断游戏界面与转向效果。

研究代理可准备下一段、对照来源、整理证据，只有一个操作方提交游戏输入。下一段尚未备好或需要修工具时先退出计时；不要用无意义移动保活掩盖研究空档。

## 账本同步

动作日志保存在会话目录，点位结论由证据事件同步：

```powershell
node scripts/exploration-ledger-sync.cjs --events artifacts/<本轮>/ledger-events.json --dry-run --render
node scripts/exploration-ledger-sync.cjs --events artifacts/<本轮>/ledger-events.json --apply --render --expect-plan <预览返回的planHash>
```

两次使用同一事件文件及相同 `--render` 选项；应用时传入刚才预览返回的 `planHash`。事件、账本或生成选项改变后须重新预览，不能复用旧指纹。

事件包使用 `schemaVersion:1,sessionId,events`；事件有稳定唯一 `id`、带时区 `at`、`mapId` 和 `type`。类型包括 `current/point/claim/count/exit`。工具预览影响地图、备份旧文件、检查同 ID 内容不变，重复导入不重复计数。

`claim` 要求点位、人工核验说明及真实图像凭据，依据为可归因奖励或地图计数变化；输入成功、走到箱旁、文件名不能成为领取证据。计数用独立 `count` 记录，不从奖励自动推算未经现场读取的地图总计。各地图只接受所属事件，普通箱、特殊目标和阅读物分开。

每批退出后同步所有本批涉及地图：最后现场计数、实际领取、待核/受阻、下一项假设和退出凭据；生成 tracker 后检查与 JSON 一致。旧摘要保存为审计历史，不覆盖先前失败。新会话计数不要混用 session6、session7 等历史批次范围。

## 验证与边界

```powershell
node --test tests/exploration-session.test.cjs tests/exploration-ledger-sync.test.cjs
npm run test:exploration-offline
```

离线检查覆盖无进展阻止续段、失败预算跨重启保存、host/视口变化阻断、无领取证据拒绝及幂等同步。现场验收另外记录账号/窗口、新帧与奖励、实际新增、失败和退出。历史有限控制通过不证明本次游戏通过，也不证明长期无人值守；本轮结果保存在 `artifacts/exploration-20261015/`。

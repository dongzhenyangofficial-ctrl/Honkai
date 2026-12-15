# 下一段路线与机关模型检查

`scripts/exploration-route-guard.mjs` 是离线决策辅助：接收主控已经看图判断的状态，检查下一段是否仍有有效依据。它不连接浏览器、不发送输入、不做图像识别，也不会把候选路线标成已经通过。

本轮对应缺陷：C12 混淆楼层；C23 同一中央坡道反复无位移；JUMP 漏掉中间移动环；ROTATE 尚不清楚墙面连接就继续旋转。

## 调用

```powershell
node scripts/exploration-route-guard.mjs route artifacts/exploration-retrospective-20261013/replays/c23.json
node scripts/exploration-route-guard.mjs puzzle plan.json decision.json
node --test tests/exploration-route-guard.mjs
```

也可导入 `assessRouteStep(plan)`、`assessPuzzlePlan(plan)`。CLI 检查所有 `evidence`/`phaseEvidence` 文件存在（相对输入 JSON 所在目录）；API 调用方负责文件检查。两者都不验证图片含义或文件时间是否就是云视频时间。

## 路线输入

每个计划只描述下一条路段，字段示例见上述 `c23.json`。不要每个按键都重写一整张地图。

| 字段 | 含义 |
| --- | --- |
| `sessionId`, `pointId` | 当前控制会话和稳定点位编号 |
| `now`, `startedAt` | 带时区时间；回放使用历史逻辑时间，不冒充现场 |
| `budget` | 本点 `maxElapsedMs`, 整数 `maxAttempts`, `maxFrameAgeMs`；主控根据任务与延迟指定，不内置跨场景固定时长 |
| `observation` | `sessionId`, `reviewed:true`, `stable:true`, `scene:world/puzzle`, `capturedAt`, `evidence`, `feedback:observed`, `anchor`, `floor`, `space`, `orientationEpoch` |
| `calibration` | 同一 `sessionId`、`orientationEpoch`，`confirmed:true` 及 `evidence` |
| `segment` | `id`, `hypothesisId`, `from`, `to`, `floor`, `space`, `kind`, `entryLandmarks`, `evidence`, `expectedExit`, `returnAnchor`, `status:candidate/verified` |
| 高度/平面转换 | `kind:stairs/plane_transition/puzzle` 必须有 `endFloor`, `endSpace`；普通步行为 `walk` |
| `attempts` | 本点累积尝试：每条含 `segmentId`, `hypothesisId`, `outcome:progress/no_progress/unknown/reset`, `evidence` |
| 新假设 | 失败后换假设需 `segment.changedCondition` 与新证据；只改名字或按键时长不能通过检查 |
| `collected:true` | 已有领取依据时直接跳过，不能用守卫决定领取事实 |

传送、转镜头、换层/平面、视口变化后，调用方必须更新 `orientationEpoch`；纯函数无法自己知道变化发生。可见窗口 [探索会话入口](exploration-session.md) 持久化这些状态，对已声明的转换和镜头动作使旧方向依据失效；视觉上发现额外变化仍须主控主动标记。保持同一 `pointId` 的原始 `startedAt` 与尝试历史，不能重新建计划重置预算。

决策顺序：已收/超预算 → 当前会话稳定新帧 → 楼层/空间/起点 → 方向依据 → 失败历史 → 路段完整性。返回 `observe`, `relocalize`, `calibrate`, `change_hypothesis`, `inspect_route`, `short_probe_only`, `ready_for_segment`, `skip_for_now` 或 `skip_collected`。只有许可类结果 `short_probe_only` / `ready_for_segment` 支持有限动作。纯函数本身不发送输入；可见窗口会话入口在放行导航动作前调用它，动作后仍须主控看新画面。

## 机关输入

共同字段：`kind:rotate/dynamic`, `initialStateReviewed:true`, `evidence`, `exitMethod`, `rewardLocation`, `actions`。

- ROTATE：列出 `faces`, `currentFace`, `goalFace`, `remainingRotations`；`transitions` 每条含 `id`, `from`, `to`, `action:rotate/walk/jump`, `evidence`，跳跃还需 `landingConfirmed:true`。每个动作指定 `transitionId`。检查连接连续、旋转预算和终点面，不模拟透视、重力或碰撞。
- JUMP 等动态机关：`checkpoints` 列唯一 `id` 和 `stable`，`start` 指定起点；每个动作列 `from`, `to`, `control` 以及布尔值 `movingTarget`，静态目标也须明确为 `false`。`bindings[control]` 须有 `verified:true` 与 `evidence`。移动目标动作标 `movingTarget:true` 并提供 `phaseEvidence`、非空文字 `triggerCue`；整段止于稳定检查点。

`candidate_ready` 只代表声明模型自洽。若人为把不存在的通路标为通过、遗漏整个节点后又把错误终点连接补齐，守卫无法发现；完整路线仍要由画面对照判断。模型偏离现场后重新建模，领取另记。

## 已验范围

本轮只有离线测试与保存证据的人工标注回放，没有进入游戏。此工具没有部署为后台自动导航，不能宣称已经减少多少云时，也不能代替主控的视觉判断。

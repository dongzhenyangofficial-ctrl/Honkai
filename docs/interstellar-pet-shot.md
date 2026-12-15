# 星际碰碰好搭档：一次弹射的有界执行器

`scripts/interstellar-pet-shot.mjs` 将一次已经决定好的弹射收进一次 CUA 调用：移到角色 → 按下 → 持鼠拖到拉弓点 → 显式短暂保持 → 释放 → AX → 可选截图。这样不必让鼠标保持按下等待模型的下一轮，也不再把截图花费的时间当作持鼠时长。

这是输入与计时工具，不是战斗策略、视觉识别或无人值守系统。它不创建浏览器/CDP 连接、不自动重试、不循环、不安排下一回合，也不读取游戏内部状态。必须由当前唯一操作方先从新画面确认账号、场景、己方可行动角色、坐标及倒计时；资源操作边界仍以 `AGENTS.md` 为准。

## 在现有 CUA 会话中使用

先按当前 CUA 文档选择用户的既有标签，并取得该标签**文档支持的** CDP 句柄。下面的 `gameTab`、`gameCdp` 必须已经核对为同一授权会话；不要为使用此工具重新建立浏览器连接。

```js
var petShotModule = await import('file:///D:/path/to/Honkai/scripts/interstellar-pet-shot.mjs');

// 在最新截图实际返回时保存 Date.now()，然后检查该画面。
// observedReturnedAt 不是导入模块时间，也不能在发射前重新刷新成“现在”。
// 以下 observation / choice / calibration 均由这次现场观察与校准填充。
var shotTrace = await petShotModule.submitPetShot({
  tab: gameTab,
  cdp: gameCdp,
  viewport: observation.viewportCss,          // [width, height]
  gameRect: observation.gameRectCss,          // {x, y, width, height}
  from: choice.petCenterCss,                  // 角色可拖动部位，不是属性文字
  to: choice.pullPointCss,                    // 拉弓点，发射方向与之相反
  observedReturnedAt: observation.returnedAtEpochMs,
  maxObservationAgeMs: calibration.allowedObservationAgeMs,
  holdMs: calibration.holdMs,
  holdCalibration: calibration.evidenceLabel,
  // 有可见倒计时时才提供以下三个字段，必须使用同一主机时钟基准。
  deadlineAt: observation.conservativeDeadlineAtEpochMs,
  reserveMs: calibration.deadlineReserveMs,
  estimatedDispatchMs: calibration.dispatchBudgetMs,
  // 可选。仅释放及 AX 成功后执行一次；截图保存/显示由调用方负责。
  capture: async () => captureOneCurrentFrame(),
});
nodeRepl.write(shotTrace);
```

AI 模式没有已确认的行动倒计时时，整个省略 `deadlineAt`、`reserveMs`、`estimatedDispatchMs` 三项。`capture` 也可以省略，然后通过现有 CUA 截图方式取得新画面。异常会抛出且附 `error.trace`；在调用方 `catch` 中打印/落盘它，不可自动重放原动作。

坐标全部是当前视口的 CSS 像素。放大截图坐标要先换算，不能直接使用图像像素。函数验证矩形嵌入视口、起点终点均在游戏矩形内、图龄、必要参数和期限预算；它**不主动查询或校验真实视口是否刚被改变**。切换视口、缩放、标签或场景后必须重新观察。原图可能已受网络延迟影响，`observedReturnedAt` 仅表示截图返回时间，不能证明云端帧的真实采集时间。

## 校准与拒绝条件

- `holdMs` 必填，整数范围 1–1500 ms。这是初始软件限额，不是现场已证明可通用的动作范围；不要把 mock 的 1 ms 当作游戏建议值。先在已授权的无严格时限场景短测稳定输入，再保存该会话的校准依据。
- `holdCalibration` 必填，是校准记录的标识或路径；函数不能替调用方证明这份依据有效。
- `maxObservationAgeMs` 必填，由当前画面稳定性与已观察延迟决定；不能放宽它来绕过已经变化的场面。
- 倒计时预算为 `holdMs + estimatedDispatchMs + reserveMs`。`estimatedDispatchMs` 覆盖到释放返回的调用延迟，取实测保守值；`reserveMs` 用于云端时钟、帧龄、倒计时取整及安全余量。不能把界面“剩余 N 秒”不加修正地视为精确截止时间。
- 调用开始与按下前各检查一次图龄和预算。初检失败不发送任何输入；初次移鼠耗时后预算失效，则不按下并补 AX。输入开始后不再要求模型中途裁决。
- 持鼠移动返回后再检查期限：如果剩余时间不足以覆盖 `holdMs + estimatedDispatchMs + reserveMs`，不再安排 hold，立即进入 `finally` 尝试释放，标记失败并补 AX。这里复用整个 `estimatedDispatchMs` 作为保守的释放余量；不等待模型、不重放弹射，也不宣称能够取消尚未返回的 CDP 调用。

## 失败与计时边界

按下只要尝试过，即使该调用报错，`finally` 也会**尝试一次**释放，因为远端可能已经收到按下。持鼠移动失败、后续 AX 或截图失败均不会跳过释放。释放失败也记录原因，不进行第二次自动释放或整次重试；操作方须重新核验现场再决定恢复措施。只移动指针、从未尝试按下时不额外发送释放。

JavaScript 计时器可能晚醒，正在等待的 CDP 调用不能被此函数硬实时取消；连接丢失、运行进程中断或调用永不返回时，`finally` 也不能保证成功释放。这个工具减少模型往返与意外长持鼠，不保证一定赶上真人倒计时。倒计时不足就拒绝，不能用不明状态下盲射代替重新观察。

返回 `trace` 包含：

- 截图返回、提交时间及两者差值，用于评估观察之后的判断和调度成本。
- 每条 CDP、AX、可选 capture 的开始、返回/失败、持续时间。
- 计划 hold、实际等待跨度、从按下开始/返回到释放发起，以及释放返回的时刻。
- 持鼠移动返回后的剩余预算、是否因期限跳过 hold，以及释放发起/成功返回时是否已超过 `deadlineAt`。释放未返回则无成功返回时间，不能据发起时间推断它赶上了截止。
- 释放是否尝试、是否返回，和所有失败阶段；首次错误仍抛出，后续清理错误不覆盖它。

这些计时都是本地主机的调用边界。它们既不证明云端已收到输入，也不证明角色碰撞、额外行动、战斗胜利或奖励领取；下一张新画面仍要核验游戏结果。

## 离线验证与现场验收

```powershell
node --test tests/interstellar-pet-shot.mjs
```

测试使用 mock，覆盖正常顺序、参数/图龄/边界/时限拒绝、首个调用拖延后取消按下、慢按下或慢持鼠移动后跳过 hold 并记录释放超时、按下/拖动/释放/AX/截图报错后的单次清理，以及不重试。测试不操作任何游戏或浏览器。

当前状态：已实现，上述25项mock离线验证通过。2026-10-12续玩中，原“按下后立即拖动、再保持700ms”未触发动作；一次调用内加按下后识别间隔的现场方案成功，具体参数与证据见[续玩完成记录](../artifacts/interstellar-pet-20261012/remaining-rewards-run/completion-report.md)。原模块尚未加入这个间隔，不能将临时封装的现场成功当作原模块通过。跨函数显式传递真实观察返回时间，核对所用绑定确实更新；不能用旧闭包变量或在发射前改成当前时间伪造图龄。真人限时与完整端到端提速仍未验证。不要用mock成绩或工具调用次数减少宣称真人模式已稳定。

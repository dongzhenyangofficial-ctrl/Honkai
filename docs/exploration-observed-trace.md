# 有界动作与观察检查点

`observeActionSequence` 组合调用方已绑定的 CUA `tab.pressKey`、`tab.click` 和 `tab.getScreenshot`，不创建浏览器连接或其他输入后端。它不识别游戏界面、位移、落点、入口或奖励；检查点记录调用方的明确审阅，并检查声明链、帧对象、年龄和顺序。完全漏掉的中间环或错误路线仍须由操作者对照现场与攻略发现。

默认 `mode: 'checkpointed'` 适用于世界移动和解谜：先审阅起点，每段有限动作返回后保存两张结束帧；未确认稳定界面和该段进展，后段不提交。菜单/传送后第一段可能被吞时，不能因为输入方法返回就继续同批移动。没有自动重试。输入键仅允许 WASD、Space、Shift 及明确组合；不开放 F、Enter、购买、兑换或资产操作。

## 保留真实初帧，一段执行后返回待审阅

先采集并展示原图，由当前操作方审阅；在同一个 CUA runtime 保留 `prior` 原对象。

```js
const prior = await captureFrame(tab, {
  feedDir, sessionLabel, sceneMode: 'world', intentLabel: 'route-probe-before',
});
```

下一次调用将实际审阅填入 `reviewed`，不能写一个固定返回 ready 的假核验。其字段为 `sceneMode`、`ready`、`stable`、`progress`、`notes`：未知界面或稳定性未确认用 false/unknown；notes 写观察依据。初始独立截图的 progress 可为空；若复用上次动作后的帧，必须确认上次进展为 `observed`。

```js
const run = await observeActionSequence(tab, [
  {type: 'key', key: 'w', durationMs: shortDurationMs},
], {
  outputDir, label: 'route-probe', sessionLabel, sceneMode: 'world',
  initialFrame: prior,
  initialReview: {frameId: prior.frameId, ...reviewed},
  maxFrameAgeMs: requestAgeBudgetMs,
});
// 审阅 run.reviewFrame 原图后，下一调用可将它作为 initialFrame。
```

没有内联 `checkFrame` 时，只执行第一段有限动作，然后返回 `review_required` 与 `reviewFrame`，不执行剩余步骤。结束帧字节完全未变则返回 `stopped`，不能据静态图确认进展。下一调用可复用新审阅的结束帧，省掉一次起点截图；复用不改变采集时间。旧 JSON、复制/重建的 frame 对象、其他 tab/session/声明场景的帧不能授权输入。receipt 只证明本工具在该 runtime 曾采集，并不独立验证账号、焦点或视频实时性。

`maxFrameAgeMs` 是调用方按场景选择的正整数毫秒预算，谨慎默认5000；没有跨场景15秒硬上限。年龄从**本地截图请求开始**计，包含采集、落盘与审阅耗时，不是云视频帧年龄。世界/菜单未知、镜头、视口或入口条件改变时，应重新观察；不能仅增大预算来维持失效坐标。

## 内联检查点和连续诊断

若有实际的调用方审阅函数，可传 `checkFrame(info)`。它接收 phase、frame、结束 frames、step/entry 和预期场景；返回 `{frameId, sceneMode, ready, stable, progress, notes}`。每次须针对当前 frame，结束阶段须明确 `progress: 'observed'`。无进展、未知、场景不符、帧不符、年龄超预算或截图失败均阻止后段。字节变化只是必要的辅助信号，不能代替进展审阅。成功接纳的审阅也是调用方声明，工具不会将它包装成自己的图像识别结论。

时间敏感的 JUMP 可显式选择 `mode: 'continuous-diagnostic'`、`continuousDiagnosticConfirmed: true`，仅用于已核对的 puzzle 场景。先准备当前控制配置、安全起点、稳定落点和完整环/平台序列；连续短动作不逐个等待人工审阅。输入过程中有界顺序采样，结束后等待输入和截图两路全部完成；采样失败只能在当前有限动作返回后拦截下一段，不能中途撤销已提交的长输入。没有检查点的诊断结果始终 `input_effect_status: 'unverified'`。

`observeJumpSequence` 保留历史 Space 键方案，仍须显式确认连续诊断；它不会把 Space 全局改成鼠标。`traceJumpSequence`/`traceActionSequence` 是底层输入与计时诊断，不替代菜单/传送后的观察检查点，返回仅表示方法返回。

## 鼠标跳跃/冲刺必须显式绑定

通用动作支持 `{type:'click', binding:'jump'|'dash', key?, durationMs}`；只使用公开 `tab.click({x,y,mouseButton,key?,durationMs})`。需要 `inputProfile`，没有绑定拒绝猜测。声明必须包含 id、当前 tabId/sessionLabel/sceneMode、已观察 viewport、`declaredLiveConfirmed` 和 confirmationSource；对应 jump/dash binding 写 x/y、left/right，以及现场确认允许伴随的 allowedCompanionKeys。坐标超视口、会话不符或未绑定的伴随键直接拒绝。

```js
const inputProfile = {
  id: bindingReview.id, tabId: tab.id, sessionLabel, sceneMode: 'puzzle',
  viewport: observedViewport,
  declaredLiveConfirmed: bindingReview.confirmed,
  confirmationSource: bindingReview.evidence,
  bindings: {
    jump: {...observedJumpClick, allowedCompanionKeys: ['s']},
    dash: {...observedDashClick, allowedCompanionKeys: ['w']},
  },
};
const steps = [
  {type:'click', binding:'jump', key:'s', durationMs: jumpDurationMs},
  {type:'click', binding:'dash', key:'w', durationMs: dashDurationMs},
];
```

profile 是调用方对本场景的声明，不是工具再次完成现场验收。本轮 M15 左键跳/右键冲只通过局部首环；M11 的 S+左键及右键伴随 W 到首平台有记录，完整关卡未通。这些值不成为全局动作时长。通用每段20–2000ms、最多8段、合计不超过4秒；旧 Space JUMP 每段上限1000ms。`release` 不发键，只是20–250ms中性段，不用于加载等待。

## 产物与返回状态

- `review_required`：第一段已返回并保存结束帧，等待调用方审阅；没有执行后段。
- `returned`：输入链返回；检查点模式仅说明调用方审阅被接纳，诊断模式的游戏效果仍未核验。
- `stopped`：帧、场景、稳定性、进展、停止信号或年龄门控未通过，剩余输入未提交。
- `failed`：输入/观察失败；写日志并等待所有已发起分支结束后抛错，可读 error.observation。

每段调用使用独立 `outputDir`，保存 `input.json`、`observation.json` 和原图/sidecar；当前同目录再调用会覆盖这两个JSON，不能用它保存多段历史。日志拆分每段输入调用、审阅/采集耗时及实际 input/screenshot/AX roundtrip；AX默认不读，可显式 `readAX:true`，不把AX返回当稳定证明。复用初帧另有 reused_initial_frame_id/reused_file_count；不能把已有文件计成新截图请求或声称现场耗时已改善。

sidecar 继续 schema_version 1、source_mode/scene_mode 原路由，另记 source/session/scene 声明来源、neutral phase、intent_label、`observation_result:'unreviewed'`、`verified_result:null`。文件名与 phase 不写到达/F-ready等成功结论；即使 intent_label 写了它，也只是待核意图。content_sha256、previous_frame_id、same_content_as_previous 只比较编码字节；新UUID、新文件或不同hash均不能证明新云视频帧、位移、落地或领取。capture_started_at/capture_time/capture_elapsed_ms 是本地调用时间，cloud_frame_freshness 始终 unknown；结束帧另关联实际有限动作返回时间与动作前hash。

离线回归：`node tests/exploration-cua-observed-trace.mjs`。当前31项mock覆盖首段无进展止损、审阅/场景/年龄/receipt失效、鼠标配置与旧Space兼容、采样失败边界、单输入链、元数据分层、手动逐段续接及可配置年龄预算。mock通过不等于现场控制、实时采样或通用寻路验收。需要原图几何时另用 [人工着陆观察器](exploration-landing-observer.md)。

# 云星铁工作流

普通窗口版。日课、定时补跑和手动操作都使用独立可见的 Chrome，单屏即可使用。运行 `npm run dev` 打开日课界面，或用 `node scripts/workflow-cli.cjs start` 只打开云游戏页面。详见[启动与会话说明](DEVELOPMENT.md#普通可见窗口)。

## 安装

```powershell
npm ci
python -m pip install -r requirements.txt
```

需要 Node.js、Python 和系统 Chrome。本地 OCR 使用 RapidOCR；启用备用 agent 时还需要已认证的 Codex CLI，可用 CODEX_BIN 指定可执行文件。

## 正常运行

```powershell
# 复用已有 host；只有没有 host 时才启动 Chrome。开启备用 agent 并等待结果。
npm run game -- --allow-agent --wait

# 未登录时：显式提供手机号，脚本发送一次验证码并在原任务中等待
$env:HONKAI_PHONE = '你的手机号'
npm run game -- --allow-agent --wait

# 收到验证码后：交回同一个 host / run，自动继续登录到角色场景
$env:HONKAI_CODE = '本次六位验证码'
npm run game:code -- --wait

# 查询任务状态，不读取页面、不进行操作
npm run game:status

# 当前循环结束后，观察同一个窗口
npm run game:observe

# 显式关闭；调试期间通常无需执行
npm run game:close
```

不带 --allow-agent 时绝不调用 agent，规则无法处理会明确 blocked。验收要求备用 agent 可用但整个正常路径的 agentCalls 为 0。

不带 --wait 时只提交任务并返回 runId，**不代表任务已经成功**。可用 npm run game:wait 等待。完成状态为 status=completed、phase=done，截图在对应运行目录的 character-scene.png。

未登录时，有显式手机号就执行 `request_sms`；观察到倒计时才进入 `needs_input / verification_code`。此时 host 和原 workflow 继续运行，`--wait` 返回以便 agent 向用户询问验证码。`game:code` 通过本机认证接口传入验证码，不创建新任务、不重开窗口；观察登录成功后继续进入角色场景。短信请求不会自动重试，验证码错误会再次等待输入，不会自动重发短信。等待输入最长 10 分钟，不计入正常执行时限。若需要手机号，可设置 HONKAI_PHONE 后运行 `node scripts/workflow-cli.cjs phone`。

`npm run game:session -- --wait` 只使用已有会话；未登录时返回 `needs_input / session_required`，不会发送短信。旧实现保留为 npm run game:legacy，不能与新的 host 同时运行。

CLI 退出不关闭 Chrome。重复 run 不重新导航网页；在角色场景再次运行只会确认场景。规则、识别器和兼容的驱动方法可以在 run 之间重新加载，保留页面、epoch、输入状态和动作账本，无需重开浏览器。host 接口本身的修改在下一次正常启动生效。

## 测试

```powershell
npm test             # 虚拟时钟、虚拟游戏；不打开游戏、不调用模型
npm run test:replay   # 历史截图 -> 真实 OCR -> 正式识别器 -> 模拟执行器
npm run test:agent    # 故意缺规则，真实调用 Codex；动作只在模拟器中执行
npm run test:browser  # 离线网页里的真实 DOM/Canvas/OCR/鼠标操作，含窗口变化与 DPI
npm run test:login    # 离线真实 iframe：短信、异步验证码、错误后重试、超时与仅会话模式
npm run test:summary # 汇总结果，明确区分模拟与真实验收
```

截图回放和 agent 视觉测试需要本机已保存的 artifacts/current.png（标题页）、artifacts/character-scene.png（角色场景）。这些含账号画面的文件不纳入版本控制。模拟测试不依赖截图。

test:agent 有四个场景：缺少标题页识别和规则、相同角色场景但任务阶段为体力检查、已扣资源但缺少结算规则、缺少兼容模式恢复规则。每个对比完整规则基线与 agent 接管路径的最终状态、资源账本和动作序列。后两种弹窗截图回放需要 artifacts/verification/compatibility.png、disconnected.png，均为本轮保存的私有现场截图。

## 文件与结果

- [架构、幂等和恢复边界](docs/workflow-design.md)
- prompts/recovery.md：备用 agent 提示词
- prompts/decision.schema.json：决策输出合同
- artifacts/verification/simulation.json：模拟测试逐项结果
- artifacts/verification/replay.json：截图回放结果
- artifacts/verification/real-agent/report.json：真实 Codex 接管对比
- artifacts/verification/login/report.json：登录链条回归测试
- artifacts/verification/live-login.json：真实短信登录到角色场景的完整验收记录
- artifacts/host/runs/<runId>/：上下文、事件日志、实际验收截图

状态、截图、验证码及浏览器配置均在 .gitignore 范围内。本机控制接口只监听 loopback 并要求随机令牌。

正常 OCR 每轮至少间隔 5 秒，不并发。网络过渡期先等待，持续未知才升级。未知状态不自动改变账本，agent 也不能直接把任务标成完成。

当前清体力模型使用虚拟轮次标识和资源证据。下一轮接入真实玩法时，要先实现真实画面的相应证据，不可把模拟字段当作游戏接口。

## 本轮修复与验收

修复原框架看到登录页立即结束、没有发送验证码和继续输入接口的问题。2026-09-26 实际从未登录开始，在一个 Chrome 会话、一个 run 中完成 `request_sms -> submit_code -> enter_cloud -> enter_world`，到达派对车厢；备用 agent 已开启，调用数为 0。该登录只发送一次短信。后续验证复用原窗口；实际体力操作为 0。

长时间等待离线测试期间，真实串流出现兼容模式提示，缺少合同的 agent 停止；随后发生空闲断线。已将兼容模式提示和连接中断置于后台角色 HUD 之前识别，补充受限恢复动作，并在真实 DOM 点击前再次验证目标可见性。每个 run 最多切换一次兼容模式或恢复一次断线。兼容切换使用模拟和现场截图验证；空闲断线在原 Chrome、原账号中恢复串流，不重新认证。

验证码及手机号仅通过运行时输入交给执行器，不写入上下文、事件日志或备用 agent 的决策请求。登录截图可能显示手机号，因此 artifacts 仍应作为私有运行资料保管。

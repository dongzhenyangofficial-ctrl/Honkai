# 云端开发与本地同步

本仓库保存源码、测试、公开副本数据和必要图标模板。账号会话、手机号设置、验证码、游戏截图日志、运行状态、安装包、依赖目录和本地备份不进入 Git。云端不需要也不应复制本机 GitHub 凭证或游戏登录态。

## Linux 云端环境

使用 Node.js 24 与 npm，版本依赖由 `package-lock.json` 固定。仓库克隆权限由云端平台已有 GitHub 连接提供；若平台尚无本私人仓库权限，应由用户处理授权，不能通过上传本机 token 绕过。

在仓库根目录执行：

```sh
ELECTRON_SKIP_BINARY_DOWNLOAD=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --ignore-scripts
npm run test:cloud
```

`test:cloud` 是明确列出的 29 个离线测试入口：工作流模拟、计时、暂停/调度、通知模拟、设置持久化、CLI 离线恢复、遗器策略和公开副本数据。它不启动浏览器或游戏、不调用模型、不发送短信、不执行真实账号操作。测试会生成被 Git 忽略的 `artifacts/`，以及自动清理的临时目录。没有上传的历史截图回放会被跳过，不能把模拟通过说成真实游戏验收。

这些测试只用 Node.js 内置模块；纯测试时可直接运行 `node scripts/test-cloud.cjs`。安装锁定依赖是为后续开发准备。默认不要运行 `npm run dev`、`npm run daily`、`npm run game`、`npm run relic`、`test:agent` 或桌面/截图测试。

GitHub Actions 的 Linux 离线检查执行相同命令，仅有仓库读取权限，不接触游戏、凭证或本机配置。

## Windows 本机边界

- `npm run dev` 使用本机 Electron、Chrome、Windows 托盘及登录自启动，保留当前 `.dev-data`。它可以执行真实游戏操作。
- `npm run app:preview` 禁止执行游戏；桌面 UI 回归仍需要可用的 Windows 桌面和 Electron。
- `npm ci`（不加 `--ignore-scripts`）准备本机 Electron。OCR 基础依赖见 `requirements.txt`；打包识别引擎还需要 `pyinstaller pillow opencv-python`，由 `scripts/build-vision.ps1` 构建。构建产物不随 Git 同步。
- 云端的 Linux 单元/模拟测试通过，不代表本机截图、DPI、Windows 通知、睡眠恢复和真实游戏流程已经通过。

## 手动同步工作进度

两端都通过同一个私人仓库和提交 SHA 同步。一次改动只在一个工作环境完成，另一端更新前先确认 `git status`，不要覆盖未提交改动。

```sh
# 开始工作前（工作区干净时）
git pull --ff-only

# 完成改动并核对待提交文件后
npm run test:cloud
git status --short
git diff
git add <明确要提交的源码文件>
git diff --cached --stat
git commit -m "说明本次修改"
git push
```

另一端再执行 `git pull --ff-only`，并比较 `git rev-parse HEAD`。遇到分叉或本地未提交改动先处理冲突，不强推、不自动清理本地文件。本项目未设置自动双向同步、后台提交或后台推送。

如后续任务需要环境变量，只在对应环境中配置名称，例如 `HONKAI_HOME`（测试数据目录）、`HONKAI_APP_HOME`（桌面应用数据目录）、`OCR_EXE` 或 `PYTHON`（本机识别器路径）；离线云端测试无需这些变量。`HONKAI_PHONE`、`HONKAI_CODE` 等账号输入仅用于用户明确授权的本机操作，不写入仓库或云端环境模板。

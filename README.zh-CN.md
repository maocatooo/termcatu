<p align="center">
  <img src="public/icon-light.svg" width="88" alt="termcatu" />
</p>

<h1 align="center">TERMCATU</h1>

<p align="center">
  基于 Cloudflare 免费套餐的 Web 终端：电脑上运行一个 agent，就能在浏览器里操作本机终端。
</p>

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/maocatooo/termcatu">
    <img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" />
  </a>
</p>

<p align="center">
  <a href="README.md">English</a> | 简体中文
</p>


- **免费**：只用 Cloudflare Worker、静态资源和 Durable Object 免费额度，不需要服务器、域名、数据库。
- **无需账号密码**：电脑端 agent 启动时生成 12 位连接码，在网页端输入连接码，双方就连通了。
- **真实终端**：agent 通过 PTY 启动 PowerShell / bash / zsh 等本机 shell，支持全屏程序、窗口自适应、断线重连。
- **回放缓冲在本机**：最近 256 KB 终端输出保存在 agent 端，新打开或重连的网页由 agent 推送回放，云端不保存终端内容。
- **可后台常驻**：支持 `-d` 后台运行，附带 systemd、launchd、Windows 任务计划安装脚本。

架构很简单：

```text
浏览器（termcatu 网页 / xterm.js）
        │  WebSocket
        ▼
Cloudflare Worker + Durable Object（按连接码配对与转发）
        │  WebSocket
        ▼
电脑上的 agent（启动本机 shell，管理终端会话与回放缓冲）
```

> Durable Object 只负责把网页端和 agent 的 WebSocket 连接配对并互相转发，以及保存很小的终端信息（名称、系统、shell、初始目录）；终端输出缓冲不放在云端。

## 直接使用在线服务

已经部署了一个免费可用的在线实例：**<https://term.catu.cc/>**，打开浏览器就能用，不需要注册 Cloudflare、也不需要自己部署。

agent 默认连接的就是这个服务，所以直接启动 agent 并输入连接码即可：

```bash
# 从源码运行
git clone https://github.com/maocatooo/termcatu.git
cd termcatu
npm install
node agent/agent.js
```

或者通过 npx：

```bash
npx termcatu
```

启动后终端会打印一个连接码，形如 `PZNC-YSMW-JYYT`。**连接码每次启动都会重新生成**，也可以用 `--code` 固定。然后在浏览器打开 <https://term.catu.cc/> 输入连接码即可。

## 一键部署到 Cloudflare

想部署自己的实例？点击顶部的 **Deploy to Cloudflare** 按钮，登录 Cloudflare 账号并按提示确认即可。部署完成后 Cloudflare 会给出一个地址，例如：

```text
https://termcatu.<你的子域>.workers.dev
```

也可以之后在 Cloudflare 控制台的 Worker 设置里绑定自己的自定义域名。本项目不需要配置任何密钥、数据库或环境变量。

### 手动部署（可选）

需要 Node.js 18+：

```bash
npm install
npx wrangler login
npm run deploy
```

部署成功后终端会输出 Worker 地址，例如 `https://termcatu.xxx.workers.dev`。

## 使用

### 1. 在电脑上启动 agent

agent 默认连接在线服务 `https://term.catu.cc`；如果你部署了自己的 Worker，用 `--server` 指向它即可。

从源码运行：

```bash
node agent/agent.js
# 或连接你自己的 Worker：
node agent/agent.js --server https://termcatu.<你的子域>.workers.dev
```

或者通过 npx：

```bash
npx termcatu
# 或连接你自己的 Worker：
npx termcatu --server https://termcatu.<你的子域>.workers.dev
```

### 2. 在网页端输入连接码

打开 <https://term.catu.cc/>（或你自己的 Worker 地址），输入电脑上显示（或码文件里）的连接码，即可进入终端。

- 连接码不放在 URL 里，只保存在浏览器本地；最近连过的连接码会记录在浏览器中。
- 同一连接码只保留最新启动的 agent，旧进程会被顶下线。
- 网页刷新或重连后，会由 agent 推送最近输出，并由前端自动重绘画面。

## 常用参数

```bash
node agent/agent.js [选项]
```

| 参数 | 说明 |
| --- | --- |
| `--server <url>` | Worker 地址，默认 `https://term.catu.cc`；本地调试用 `http://127.0.0.1:8787` |
| `--code <code>` | 固定连接码（12 位，字母数字，不含 `I O 0 1`）；不传则每次启动随机生成 |
| `--name <name>` | 网页上显示的名称，默认取主机名 |
| `--proxy <url>` | 通过 HTTP 代理连接 Worker，如 `http://127.0.0.1:7890` |
| `--shell <path>` | 要启动的 shell；Windows 默认 `powershell.exe`，Linux/macOS 默认 `$SHELL` |
| `--cwd <dir>` | 初始工作目录，默认当前目录 |
| `--cols <n> --rows <n>` | 初始终端尺寸，默认 `120x30` |
| `--code-file <path>` | 把当前连接码写入指定文件（权限 0600） |
| `-d`, `--daemon` | 转入后台运行，打印 PID / 连接码 / 日志路径后返回 |

环境变量：`TERMCATU_SERVER`、`TERMCATU_CODE`、`TERMCATU_CODE_FILE`、`TERMCATU_NAME`、`TERMCATU_SHELL`、`TERMCATU_CWD`、`TERMCATU_PROXY`，以及 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`。

## 后台运行与开机自启

### 临时后台运行

```bash
node agent/agent.js --server https://termcatu.<你的子域>.workers.dev -d
```

文件统一放在用户主目录的 `~/.termcatu/`（Windows 为 `%USERPROFILE%\.termcatu\`）：

- 连接码：Unix 为 `code`，Windows 为 `code.txt`
- 日志：`agent.log`
- PID：`agent.pid`

后台模式不会把连接码明文写进日志，请查看上面的码文件。

### 注册为系统服务

Linux（systemd）：

```bash
cd agent
sudo sh deploy/install-linux.sh https://termcatu.<你的子域>.workers.dev 我的服务器
cat /run/agent/code          # 查看连接码
journalctl -u agent -f       # 查看日志
```

macOS（launchd）：

```bash
cd agent
sh deploy/install-macos.sh https://termcatu.<你的子域>.workers.dev 我的Mac
cat ~/.termcatu/code
tail -f ~/Library/Logs/agent.log
```

Windows（任务计划）：

```powershell
cd agent
powershell -ExecutionPolicy Bypass -File deploy\install-windows.ps1 -ServerUrl "https://termcatu.<你的子域>.workers.dev" -Name "我的电脑"
notepad "$env:USERPROFILE\.termcatu\code.txt"
```

脚本还支持传入固定连接码、隐藏控制台窗口等参数，详情见 `agent/deploy/` 内脚本头部注释。卸载命令同样在脚本注释中。

## 本地开发

需要两个终端：

```bash
# 终端 1：启动本地 Worker（默认 http://127.0.0.1:8787）
npm install
npm run dev

# 终端 2：让 agent 连接本地 Worker
node agent/agent.js --server http://127.0.0.1:8787
```

浏览器打开 `http://127.0.0.1:8787`，输入 agent 打印的连接码即可调试。

端到端冒烟测试（需要本地 Worker 正在运行）：

```bash
npm run smoke
```

## 常见问题

**agent 连不上服务，提示 `Opening handshake has timed out`？**

通常是本机到 Cloudflare 的网络问题，可以给 agent 加代理：

```bash
node agent/agent.js --server https://termcatu.<你的子域>.workers.dev --proxy http://127.0.0.1:7890
```

或让代理软件开启 TUN / 全局模式后重试。本地调试地址会自动跳过代理。

**网页提示连接码无效？**

确认 agent 正在运行，并且连接码是最新的——agent 每次重启都会生成新的连接码。如果用了 systemd / 任务计划，请查看对应的码文件。

**刷新页面后黑屏？**

请把 agent 和 Worker 都更新到最新版本。新版由 agent 在接入时推送回放并触发终端重绘，不需要按回车才出现提示符。

**能从局域网/本机用 http 调试吗？**

可以，`http://` 只允许本机或局域网地址；公网地址强制使用 `https://`，避免连接码和终端内容明文传输。

## 安全提示

- 连接码等同于这台电脑的 shell 权限，请勿泄露；使用 `--code` 固定连接码时，请当作长期密码保管。
- agent 以当前用户身份运行 shell，**不建议用 root / 管理员身份运行**。
- agent 会把内部环境变量（连接码、码文件路径、代理）从 shell 子进程环境中剔除；码文件和日志按仅当前用户可读的权限创建。
- 终端输出回放只保存在本机 agent 内存中，不会写入 Cloudflare 存储。
- agent 在刚启动后 1 小时内没有任何网页端连接过，或连续 3 天没有网页端连接时，会自动退出；通过部署脚本安装的服务管理器在正常退出后不会自动拉起它。

## 目录结构

```text
public/        网页前端（HTML / CSS / xterm.js 与本地 vendor）
src/           Cloudflare Worker 入口与 Durable Object 转发
agent/         本机 agent，以及 systemd / launchd / Windows 任务计划部署脚本
scripts/       前端依赖复制与端到端冒烟测试
wrangler.jsonc Cloudflare Worker 配置
```

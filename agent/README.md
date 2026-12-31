# termcatu

把本机终端（Windows PowerShell / Linux、macOS 的 shell）通过 Cloudflare Worker 暴露出去的 agent 端。
启动后生成 12 位连接码，在 TERMCATU 网页端输入连接码即可操作这台电脑。

在线服务已部署在 **<https://term.catu.cc/>**，打开浏览器即可使用；agent 默认连接这个地址，无需额外配置。

## 使用

```bash
# 直接运行（默认连接 https://term.catu.cc）
npx termcatu

# 指定显示名称
npx termcatu --name 办公室电脑

# 通过 HTTP 代理连接（Clash / V2Ray 的 HTTP 或混合端口）
npx termcatu --proxy http://127.0.0.1:7890

# 后台运行：打印 PID、连接码、日志路径后返回
npx termcatu -d

# 全局安装后常驻使用
npm install -g termcatu
termcatu -d
```

启动后屏幕上会打印连接码（形如 `PZNC-YSMW-JYYT`），在网页端输入即可。连接码每次启动随机生成，可用 `--code` 固定。

## 常用参数

| 参数 | 说明 |
| --- | --- |
| `--server <url>` | Worker 地址，默认 `https://term.catu.cc`；本地调试用 `http://127.0.0.1:8787` |
| `--code <code>` | 固定连接码（12 位，字母数字，不含 `I O 0 1`） |
| `--name <name>` | 网页上显示的名称，默认主机名 |
| `--proxy <url>` | 经 HTTP 代理连接 Worker，如 `http://127.0.0.1:7890` |
| `--shell <path>` | 要启动的 shell；Windows 默认 `powershell.exe`，Linux/macOS 默认 `$SHELL` |
| `--cwd <dir>` | 初始工作目录 |
| `--cols <n> --rows <n>` | 初始终端尺寸，默认 120×30 |
| `--code-file <path>` | 把当前连接码写入指定文件（0600 权限） |
| `-d`, `--daemon` | 后台运行；日志与连接码写到 `~/.termcatu/`（Windows：`%USERPROFILE%\.termcatu\`） |

环境变量：`TERMCATU_SERVER`、`TERMCATU_CODE`、`TERMCATU_CODE_FILE`、`TERMCATU_NAME`、`TERMCATU_SHELL`、`TERMCATU_CWD`、`TERMCATU_PROXY`，以及 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`。

完整文档与部署脚本见 `deploy/`（systemd、launchd、Windows 任务计划）。

## 安全提示

- 连接码等同于这台电脑的 shell 权限，不要外泄；固定连接码请当作长期密码保管。
- 公网地址强制使用 `https://`，明文 `http://` 只允许本机或局域网调试地址。
- agent 以当前用户身份运行 shell，请不要用 root / 管理员身份运行。

<p align="center">
  <img src="public/icon-light.svg" width="88" alt="termcatu" />
</p>

<h1 align="center">TERMCATU</h1>

<p align="center">
  A web terminal built on Cloudflare's free tier: run one agent on your computer and control its terminal from a browser.
</p>

<p align="center">
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/maocatooo/termcatu">
    <img src="https://deploy.workers.cloudflare.com/button" alt="Deploy to Cloudflare" />
  </a>
</p>

<p align="center">
  English | <a href="README.zh-CN.md">简体中文</a>
</p>

- **Free**: uses only Cloudflare Workers, static assets and Durable Objects free tier. No server, domain or database required.
- **No accounts or passwords**: the agent on your computer generates a 12-character connection code on startup. Enter that code in the browser and the two sides are connected.
- **Real terminal**: the agent launches a local shell (PowerShell / bash / zsh, etc.) through a PTY, with full-screen apps, resize and reconnect support.
- **Replay buffer stays local**: the last 256 KB of terminal output is kept by the agent on your computer. Newly opened or reconnected pages receive the replay from the agent; no terminal content is stored in the cloud.
- **Runs in the background**: supports `-d` daemon mode, with installer scripts for systemd, launchd and Windows Task Scheduler.

Architecture:

```text
Browser (termcatu web page / xterm.js)
        │  WebSocket
        ▼
Cloudflare Worker + Durable Object (pair and relay by connection code)
        │  WebSocket
        ▼
Agent on your computer (launches local shell, manages session and replay buffer)
```

> The Durable Object only pairs and relays the browser and agent WebSockets, and keeps a tiny amount of terminal info (name, OS, shell, initial cwd). Terminal output is not stored in the cloud.

## Use the hosted service directly

A free public instance is already deployed at **<https://term.catu.cc/>** — just open it in a browser, no Cloudflare account or deployment needed.

The agent connects to this server by default, so start it and enter the connection code:

```bash
# from source
git clone https://github.com/maocatooo/termcatu.git
cd termcatu
npm install
node agent/agent.js
```

Or with npx:

```bash
npx termcatu
```

The agent prints a connection code like `PZNC-YSMW-JYYT`. **A new code is generated on every start**; use `--code` to keep it fixed. Then open <https://term.catu.cc/> and enter the code.

## One-click deploy to Cloudflare

Want your own instance? Click the **Deploy to Cloudflare** button above, sign in to your Cloudflare account and confirm. Cloudflare will give you an address like:

```text
https://termcatu.<your-subdomain>.workers.dev
```

You can bind a custom domain later in the Worker settings in the Cloudflare dashboard. No secrets, databases or environment variables are required.

### Manual deploy (optional)

Requires Node.js 18+:

```bash
npm install
npx wrangler login
npm run deploy
```

The Worker URL is printed after a successful deploy, for example `https://termcatu.xxx.workers.dev`.

## Usage

### 1. Start the agent on your computer

The agent uses the hosted service `https://term.catu.cc` by default. If you deployed your own instance, pass its URL with `--server`.

From source:

```bash
node agent/agent.js
# or with your own Worker:
node agent/agent.js --server https://termcatu.<your-subdomain>.workers.dev
```

Or with npx:

```bash
npx termcatu
# or with your own Worker:
npx termcatu --server https://termcatu.<your-subdomain>.workers.dev
```

### 2. Enter the code in the browser

Open <https://term.catu.cc/> (or your own Worker URL) and enter the connection code shown on your computer (or in the code file) to open the terminal.

- The code is never put in the URL; it is kept in browser local storage, and recently used codes are remembered in the browser.
- Only the latest agent with a given code stays connected; older processes are kicked out.
- After a page refresh or reconnect, the agent pushes recent output and the page redraws automatically.

## Common options

```bash
node agent/agent.js [options]
```

| Option                  | Description                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| `--server <url>`        | Worker URL, default `https://term.catu.cc`; use `http://127.0.0.1:8787` for local dev               |
| `--code <code>`         | Fixed connection code (12 chars, letters/digits without `I O 0 1`); random on each start if omitted |
| `--name <name>`         | Display name on the web page, defaults to hostname                                                  |
| `--proxy <url>`         | Connect to the Worker through an HTTP proxy, e.g. `http://127.0.0.1:7890`                           |
| `--shell <path>`        | Shell to launch; `powershell.exe` on Windows, `$SHELL` on Linux/macOS by default                    |
| `--cwd <dir>`           | Initial working directory, defaults to the current directory                                        |
| `--cols <n> --rows <n>` | Initial terminal size, default `120x30`                                                             |
| `--code-file <path>`    | Write the current connection code to this file (permissions 0600)                                   |
| `-d`, `--daemon`        | Run in the background, print PID / code / log path and return                                       |

Environment variables: `TERMCATU_SERVER`, `TERMCATU_CODE`, `TERMCATU_CODE_FILE`, `TERMCATU_NAME`, `TERMCATU_SHELL`, `TERMCATU_CWD`, `TERMCATU_PROXY`, and `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`.

## Background and auto-start

### Temporary background run

```bash
node agent/agent.js --server https://termcatu.<your-subdomain>.workers.dev -d
```

Files live under `~/.termcatu/` in your home directory (`%USERPROFILE%\.termcatu\` on Windows):

- Connection code: `code` on Unix, `code.txt` on Windows
- Log: `agent.log`
- PID: `agent.pid`

Daemon mode does not write the connection code in plain text to the log; read the code file above.

### Install as a system service

Linux (systemd):

```bash
cd agent
sudo sh deploy/install-linux.sh https://termcatu.<your-subdomain>.workers.dev "My Server"
cat /run/agent/code          # view the connection code
journalctl -u agent -f       # view logs
```

macOS (launchd):

```bash
cd agent
sh deploy/install-macos.sh https://termcatu.<your-subdomain>.workers.dev "My Mac"
cat ~/.termcatu/code
tail -f ~/Library/Logs/agent.log
```

Windows (Task Scheduler):

```powershell
cd agent
powershell -ExecutionPolicy Bypass -File deploy\install-windows.ps1 -ServerUrl "https://termcatu.<your-subdomain>.workers.dev" -Name "My PC"
notepad "$env:USERPROFILE\.termcatu\code.txt"
```

The scripts also support a fixed connection code, hidden console window and other options; see the header comments in `agent/deploy/`. Uninstall instructions are there as well.

## Local development

Use two terminals:

```bash
# Terminal 1: start the local Worker (http://127.0.0.1:8787)
npm install
npm run dev

# Terminal 2: connect the agent to the local Worker
node agent/agent.js --server http://127.0.0.1:8787
```

Open `http://127.0.0.1:8787` in a browser and enter the connection code printed by the agent.

End-to-end smoke test (requires the local Worker to be running):

```bash
npm run smoke
```

## FAQ

**The agent cannot connect and reports `Opening handshake has timed out`?**

This is usually a network issue between your machine and Cloudflare. Run the agent through a proxy:

```bash
node agent/agent.js --server https://termcatu.<your-subdomain>.workers.dev --proxy http://127.0.0.1:7890
```

Or enable TUN / global mode in your proxy client and retry. Local debug addresses bypass the proxy automatically.

**The web page says the connection code is invalid?**

Make sure the agent is running and the code is the latest one — every agent restart generates a new code. If you installed it with systemd or Task Scheduler, check the code file.

**The page is blank after refresh?**

Update both the agent and the Worker to the latest version. The agent now pushes the replay buffer on connect and triggers a terminal redraw, so you do not need to press Enter to see the prompt.

**Can I use plain HTTP for local/LAN debugging?**

Yes. `http://` is allowed only for local or LAN addresses; public addresses require `https://` so codes and terminal data are not sent in plain text.

## Security notes

- The connection code grants shell access to your computer. Keep it secret; if you use a fixed `--code`, treat it as a long-term password.
- The agent runs the shell as the current user. **Do not run it as root / Administrator.**
- The agent strips its internal environment variables (connection code, code file path, proxy) from the shell child process; the code and log files are created owner-readable only.
- Terminal output replay stays in the agent's memory on your computer and is never written to Cloudflare storage.
- The agent exits automatically if no web client connects within 1 hour of startup, or if no web client has been connected for 3 consecutive days. Service managers installed by the deploy scripts will not restart it after a normal exit.

## Project layout

```text
public/        Web frontend (HTML / CSS / xterm.js and local vendor files)
src/           Cloudflare Worker entry and Durable Object relay
agent/         Local agent and systemd / launchd / Windows Task Scheduler scripts
scripts/       Frontend vendor copy and end-to-end smoke test
wrangler.jsonc Cloudflare Worker configuration
```

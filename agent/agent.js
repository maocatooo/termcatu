#!/usr/bin/env node
/**
 * TERMCATU Agent —— 把本机终端通过 Cloudflare 暴露出去。
 *
 *   node agent.js
 *   node agent.js --server http://127.0.0.1:8787   # 本地调试
 *
 * 启动后会生成一个 12 位连接码（XXXX-XXXX-XXXX），在网页端输入该连接码即可连接本机终端。
 * 每次启动都会生成新的连接码；想让连接码固定，可传 --code。
 *
 * 也支持环境变量：TERMCATU_SERVER / TERMCATU_CODE / TERMCATU_NAME / TERMCATU_SHELL / TERMCATU_CWD
 */
import { spawn as spawnChild } from 'node:child_process';
import { randomInt } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import WebSocket from 'ws';

const DEFAULT_SERVER = 'https://term.catu.cc';

const HELP = `TERMCATU Agent

Usage:
  termcatu [options]          (via npx termcatu or after a global install)
  node agent.js [options]     (run from source in the agent directory)

Options:
  --server <url>       Worker URL, default ${DEFAULT_SERVER} (use http://127.0.0.1:8787 for local development)
  --code <code>        Fixed connection code (12 chars, letters and digits, no I O 0 1); random on every start if omitted
  --code-file <path>   Write the current connection code to this file (mode 0600) for systemd / Task Scheduler services
  --name <name>        Name shown on the web page, defaults to the hostname
  --proxy <url>        Connect to the Worker through an HTTP proxy, e.g. http://127.0.0.1:7890 (HTTPS_PROXY etc. are also honored)
  --shell <path>       Shell to launch; defaults to powershell.exe on Windows and $SHELL elsewhere
  --cwd <dir>          Initial working directory, defaults to the current directory
  --cols <n> --rows <n> Initial terminal size, defaults to 120x30
  -d, --daemon         Run in the background and return after printing PID / code / log path
                       Log and code file are written to ~/.termcatu/ (Windows: %USERPROFILE%\\.termcatu\\)

Environment: TERMCATU_SERVER, TERMCATU_CODE, TERMCATU_CODE_FILE, TERMCATU_NAME, TERMCATU_SHELL, TERMCATU_CWD,
             TERMCATU_PROXY, HTTPS_PROXY, HTTP_PROXY, ALL_PROXY

The connection code is printed on startup; enter it on the web page to connect.
`;

// ---------- 参数 ----------

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      out.help = true;
      continue;
    }
    if (a === '-d' || a === '--daemon' || a === '-daemon') {
      out.d = true;
      continue;
    }
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
      continue;
    }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = true;
    } else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

function clampInt(v, min, max, fallback) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// 与 Worker 保持一致：去掉容易混淆的 I / O / 0 / 1
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LEN = 12;

function normalizeCode(input) {
  if (typeof input !== 'string') return null;
  const s = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.length !== CODE_LEN) return null;
  for (const ch of s) if (!CODE_ALPHABET.includes(ch)) return null;
  return s;
}

function generateCode() {
  let s = '';
  for (let i = 0; i < CODE_LEN; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}

function formatCode(code) {
  return code.replace(/(.{4})(?=.)/g, '$1-');
}

function log(...parts) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`[${ts}]`, ...parts);
}

function prettyOs() {
  switch (process.platform) {
    case 'win32':
      return 'Windows';
    case 'darwin':
      return 'macOS';
    case 'linux':
      return 'Linux';
    default:
      return os.type();
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(HELP);
  process.exit(0);
}

const isWin = process.platform === 'win32';

/** 后台运行时的默认目录：~/.termcatu（Windows 为 %USERPROFILE%\.termcatu） */
function daemonPaths() {
  const base = join(os.homedir(), '.termcatu');
  return {
    dir: base,
    logFile: join(base, 'agent.log'),
    pidFile: join(base, 'agent.pid'),
    codeFile: join(base, isWin ? 'code.txt' : 'code'),
  };
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/** 本机 / 局域网地址：这些地址用明文 http/ws 调试不会把数据发到公网 */
function isLocalOrPrivateHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '[::1]') return true;
  if (h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.internal')) return true;
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 127 || a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  if (h.startsWith('[') && h.endsWith(']')) {
    const v6 = h.slice(1, -1);
    if (v6 === '::1') return true;
    if (/^f[cd]/.test(v6) || /^fe80:/.test(v6)) return true;
  }
  // 单标签主机名（如局域网里的 PC 名）
  if (!h.includes('.')) return true;
  return false;
}

/** 给 shell 的环境变量：去掉属于 agent 自身的内部变量，避免连接码 / 码文件路径进入远程终端环境 */
function shellEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^termcatu_(code|code_file|proxy|idle_timeout_ms|first_connect_timeout_ms)$/i.test(k)) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

function stopHint(pid) {
  return isWin ? `taskkill /PID ${pid} /F` : `kill ${pid}`;
}

// -d：把自身以脱离终端的方式重新拉起，自身打印信息后退出
if (args.d && !args['daemon-child']) {
  const paths = daemonPaths();
  const explicitCodeFile = args['code-file'] || process.env.TERMCATU_CODE_FILE || '';
  const codeFilePath = explicitCodeFile ? resolve(String(explicitCodeFile)) : paths.codeFile;
  const serverShown = String(args.server || process.env.TERMCATU_SERVER || DEFAULT_SERVER)
    .trim()
    .replace(/\/+$/, '');

  // 已有后台实例在跑就不要再起一个
  try {
    if (existsSync(paths.pidFile)) {
      const oldPid = Number.parseInt(readFileSync(paths.pidFile, 'utf8').trim(), 10);
      if (oldPid > 0 && pidAlive(oldPid)) {
        console.error(`A background agent is already running (PID ${oldPid}). Stop it first: ${stopHint(oldPid)}`);
        process.exit(1);
      }
      try {
        unlinkSync(paths.pidFile);
      } catch {}
    }
  } catch {}

  try {
    mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(paths.dir, 0o700);
    } catch {}
  } catch (err) {
    console.error(`Failed to create background directory ${paths.dir}: ${err.message}`);
    process.exit(1);
  }

  // 清掉上一轮遗留的连接码，避免父进程读到旧码
  try {
    unlinkSync(codeFilePath);
  } catch {}

  const childArgs = process.argv.slice(2).filter((a) => a !== '-d' && a !== '--daemon' && a !== '-daemon');
  childArgs.push('--daemon-child', '--code-file', codeFilePath);

  let logFd;
  try {
    // 日志可能含连接码输出，仅本人可读
    logFd = openSync(paths.logFile, 'a', 0o600);
    try {
      chmodSync(paths.logFile, 0o600);
    } catch {}
  } catch (err) {
    console.error(`Failed to open log file ${paths.logFile}: ${err.message}`);
    process.exit(1);
  }

  const child = spawnChild(process.execPath, [resolve(process.argv[1]), ...childArgs], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: true,
    cwd: process.cwd(),
  });
  let exited = false;
  child.once('exit', () => {
    exited = true;
  });
  child.unref();
  try {
    closeSync(logFd);
  } catch {}

  // 等子进程写出连接码（最多 4 秒）
  const deadline = Date.now() + 4000;
  let codeText = '';
  while (Date.now() < deadline) {
    if (existsSync(codeFilePath)) {
      try {
        codeText = readFileSync(codeFilePath, 'utf8').trim();
      } catch {}
      if (codeText) break;
    }
    if (exited) break;
    await new Promise((r) => setTimeout(r, 120));
  }

  if (!child.pid || (exited && !codeText)) {
    console.error(`Failed to start in the background. Check the log: ${paths.logFile}`);
    process.exit(1);
  }

  console.log('TERMCATU Agent is now running in the background');
  console.log(`  PID      : ${child.pid}`);
  console.log(`  Worker   : ${serverShown}`);
  if (codeText) console.log(`  Code     : ${codeText}`);
  console.log(`  Code file: ${codeFilePath}`);
  console.log(`  Log      : ${paths.logFile}`);
  console.log(`  Stop     : ${stopHint(child.pid)}`);
  process.exit(0);
}

const daemonChild = Boolean(args['daemon-child']);

const server = String(args.server || process.env.TERMCATU_SERVER || DEFAULT_SERVER)
  .trim()
  .replace(/\/+$/, '');
const displayName = String(args.name || process.env.TERMCATU_NAME || os.hostname());
const cwd = String(args.cwd || process.env.TERMCATU_CWD || process.cwd());
const shell = String(
  args.shell || process.env.TERMCATU_SHELL || (isWin ? 'powershell.exe' : process.env.SHELL || '/bin/bash'),
);

let code;
const rawCode = args.code || process.env.TERMCATU_CODE;
if (rawCode) {
  code = normalizeCode(String(rawCode));
  if (!code) {
    console.error('Invalid connection code: must be 12 characters containing only A-Z and 2-9 (no I O 0 1)');
    process.exit(1);
  }
} else {
  code = generateCode();
}

if (!server) {
  console.error('--server cannot be empty\n');
  console.error(HELP);
  process.exit(1);
}
if (!/^https?:\/\//i.test(server)) {
  console.error('--server must start with http:// or https://');
  process.exit(1);
}
let serverUrl;
try {
  serverUrl = new URL(server);
} catch {
  console.error(`Invalid --server URL: ${server}`);
  process.exit(1);
}
if (serverUrl.protocol === 'http:' && !isLocalOrPrivateHost(serverUrl.hostname)) {
  console.error('For security, public hosts must use https://; otherwise the connection code and terminal data are sent in plaintext');
  console.error(`For local/LAN debugging use http://127.0.0.1 or a private IP; got: ${server}`);
  process.exit(1);
}

const rawCodeFile = args['code-file'] || process.env.TERMCATU_CODE_FILE || '';
const codeFile = rawCodeFile ? resolve(String(rawCodeFile)) : '';
if (codeFile) {
  try {
    mkdirSync(dirname(codeFile), { recursive: true, mode: 0o700 });
    const tmp = `${codeFile}.${process.pid}.tmp`;
    writeFileSync(tmp, `${formatCode(code)}\n`, { mode: 0o600 });
    renameSync(tmp, codeFile);
    try {
      chmodSync(codeFile, 0o600);
    } catch {}
  } catch (err) {
    console.error(`[agent] Failed to write code file ${codeFile}: ${err.message}`);
  }
}

// 后台模式：记录 PID，退出时清理（只删自己写的那个）
if (daemonChild) {
  const pidFile = daemonPaths().pidFile;
  try {
    mkdirSync(dirname(pidFile), { recursive: true });
    writeFileSync(pidFile, `${process.pid}\n`, { mode: 0o600 });
  } catch (err) {
    console.error(`[agent] Failed to write PID file ${pidFile}: ${err.message}`);
  }
  process.on('exit', () => {
    try {
      if (readFileSync(pidFile, 'utf8').trim() === String(process.pid)) unlinkSync(pidFile);
    } catch {}
  });
}

function isLocalHost(hostname) {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]' ||
    hostname.endsWith('.localhost')
  );
}

function maskProxy(u) {
  try {
    const p = new URL(u);
    if (p.username) p.username = '***';
    if (p.password) p.password = '***';
    return p.toString();
  } catch {
    return u;
  }
}

/** 解析要用的代理：--proxy / TERMCATU_PROXY 优先，其次环境变量（本地调试地址不自动走代理）。 */
function resolveProxy() {
  const explicit = String(args.proxy || process.env.TERMCATU_PROXY || '').trim();
  if (explicit) return explicit;
  const target = new URL(server);
  if (isLocalHost(target.hostname)) return '';
  const env = process.env;
  const names =
    target.protocol === 'https:'
      ? ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy', 'HTTP_PROXY', 'http_proxy']
      : ['HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
  for (const name of names) {
    const v = env[name];
    if (v && String(v).trim()) return String(v).trim();
  }
  return '';
}

let proxyUrl = '';
const rawProxy = resolveProxy();
if (rawProxy) {
  let parsed;
  try {
    parsed = new URL(rawProxy);
  } catch {
    console.error(`Invalid proxy URL: ${rawProxy}`);
    process.exit(1);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    console.error(`Unsupported proxy protocol ${parsed.protocol}. Please use an HTTP proxy such as http://127.0.0.1:7890`);
    process.exit(1);
  }
  proxyUrl = parsed.toString();
}

let cols = clampInt(args.cols, 20, 500, 120);
let rows = clampInt(args.rows, 5, 200, 30);

function shellArgs() {
  const base = shell.toLowerCase();
  if (isWin) return base.endsWith('powershell.exe') || base.endsWith('pwsh.exe') ? ['-NoLogo'] : [];
  return ['-l'];
}

// ---------- PTY 后端：优先 node-pty 预编译包，失败时降级为管道模式 ----------

async function loadPty() {
  for (const name of ['@lydell/node-pty', 'node-pty']) {
    try {
      const mod = await import(name);
      const lib = mod.default ?? mod;
      if (lib && typeof lib.spawn === 'function') return lib;
    } catch {
      // 没装或二进制不兼容，继续尝试下一个
    }
  }
  return null;
}

const ptyLib = await loadPty();

class Session {
  constructor() {
    this.proc = null;
    this.gen = 0;
    this.cols = cols;
    this.rows = rows;
    this.onData = () => {};
    this.onExit = () => {};
  }

  start() {
    this.stop();
    this.cols = cols;
    this.rows = rows;
    const gen = ++this.gen;
    if (ptyLib) {
      const proc = ptyLib.spawn(shell, shellArgs(), {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env: shellEnv({ TERM: 'xterm-256color', COLORTERM: 'truecolor' }),
      });
      this.proc = proc;
      proc.onData((d) => {
        if (this.gen === gen) this.onData(Buffer.from(d, 'utf8'));
      });
      proc.onExit(({ exitCode, signal }) => {
        if (this.gen !== gen) return;
        this.proc = null;
        this.onExit(exitCode ?? null, signal);
      });
      return;
    }
    // 降级：无 PTY，仅管道（无行编辑/回声，但能跑命令）
    const proc = spawnChild(shell, shellArgs(), {
      cwd,
      env: shellEnv({ TERM: 'dumb' }),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = proc;
    proc.stdout.on('data', (d) => this.gen === gen && this.onData(d));
    proc.stderr.on('data', (d) => this.gen === gen && this.onData(d));
    proc.on('error', (err) => {
      if (this.gen === gen) this.onData(Buffer.from(`\r\n[agent] Failed to start shell: ${err.message}\r\n`));
    });
    proc.on('exit', (exitCode) => {
      if (this.gen !== gen) return;
      this.proc = null;
      this.onExit(exitCode ?? null, null);
    });
  }

  write(buf) {
    if (!this.proc) return;
    try {
      if (ptyLib) this.proc.write(buf.toString('utf8'));
      else this.proc.stdin.write(buf);
    } catch (err) {
      log('Write failed:', err.message);
    }
  }

  resize(c, r) {
    if (!this.proc) return;
    this.cols = c;
    this.rows = r;
    if (ptyLib) {
      try {
        this.proc.resize(c, r);
      } catch {}
    }
  }

  /**
   * 通知终端里的 shell / 前台程序重绘当前画面。
   * 例如刚接入的网页端没有可回放的历史输出时，只是同一尺寸的 resize 不会触发 SIGWINCH，
   * 这里先把 PTY 尺寸改小 1 再恢复，确保内核向前台进程组发送 SIGWINCH，
   * 让 zsh/bash/全屏 TUI 重新输出当前画面。
   */
  redraw() {
    if (!this.proc || !ptyLib) return;
    const c = this.cols;
    const r = this.rows;
    try {
      this.proc.resize(c > 2 ? c - 1 : c + 1, r);
      this.proc.resize(c, r);
    } catch {}
  }

  stop() {
    this.gen++;
    const proc = this.proc;
    this.proc = null;
    if (!proc) return;
    try {
      proc.kill();
    } catch {}
  }
}

const session = new Session();
session.start();

// ---------- 连接管理 ----------

const wsUrl = `${server.replace(/^http/i, 'ws')}/ws/agent?code=${encodeURIComponent(code)}`;
let wsAgent;
if (proxyUrl) {
  wsAgent = new URL(wsUrl).protocol === 'wss:' ? new HttpsProxyAgent(proxyUrl) : new HttpProxyAgent(proxyUrl);
}
// ---------- 终端回放缓冲（保存在 agent 端，由新接入的网页端触发推送） ----------

const HISTORY_MAX = 256 * 1024;
const REPLAY_CHUNK = 32 * 1024;
const historyChunks = [];
let historyBytes = 0;

/** 记录终端输出（即使当前没有网页端连接），最多保留最近 HISTORY_MAX 字节 */
function appendHistory(buf) {
  if (!buf || !buf.length) return;
  historyChunks.push(buf);
  historyBytes += buf.length;
  while (historyBytes > HISTORY_MAX && historyChunks.length > 1) {
    const dropped = historyChunks.shift();
    historyBytes -= dropped.length;
  }
  if (historyChunks.length === 1 && historyChunks[0].length > HISTORY_MAX) {
    const tail = historyChunks[0].subarray(historyChunks[0].length - HISTORY_MAX);
    historyChunks[0] = Buffer.from(tail);
    historyBytes = historyChunks[0].length;
  }
}

function getHistory() {
  if (!historyChunks.length) return Buffer.alloc(0);
  if (historyChunks.length === 1) return historyChunks[0];
  return Buffer.concat(historyChunks, historyBytes);
}

/** 把回放数据分块发给服务端，由服务端只转发给对应的那个网页端 */
function sendReplay(webId) {
  const data = getHistory();
  // 先发一条（可能为空的）replay 帧：服务端据此先让目标网页端清屏，再接收回放/实时输出
  sendJson({ type: 'replay', to: webId, data: '' });
  if (data.length) {
    for (let off = 0; off < data.length; off += REPLAY_CHUNK) {
      sendJson({
        type: 'replay',
        to: webId,
        data: data.subarray(off, off + REPLAY_CHUNK).toString('base64'),
      });
    }
    sendJson({ type: 'replay_done', to: webId });
    return;
  }
  // 没有历史输出（例如 shell 刚启动）：先放行实时输出，再触发一次重绘
  sendJson({ type: 'replay_done', to: webId });
  session.redraw();
}

let ws = null;
let attempt = 0;
let reconnectTimer = null;
let pingTimer = null;
let lastAlive = Date.now();
let shuttingDown = false;
let hintedTimeout = false;

// ---------- 无人访问自动退出（安全措施） ----------
// 1) 刚启动后 1 小时内没有任何网页端连接过，直接退出；
// 2) 连续 3 天没有任何网页端连接时自动退出，避免长期无人使用时 agent 一直挂着。
// 均可通过环境变量覆盖（测试用）。
const FIRST_CONNECT_TIMEOUT_MS = (() => {
  const n = Number(process.env.TERMCATU_FIRST_CONNECT_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 60 * 60 * 1000;
})();
const IDLE_TIMEOUT_MS = (() => {
  const n = Number(process.env.TERMCATU_IDLE_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : 3 * 24 * 60 * 60 * 1000;
})();
const IDLE_CHECK_INTERVAL_MS = Math.min(
  60 * 1000,
  Math.max(200, Math.floor(Math.min(IDLE_TIMEOUT_MS, FIRST_CONNECT_TIMEOUT_MS) / 10)),
);
const startedAt = Date.now();
let everConnected = false;
const activeWebIds = new Set();
let lastWebActivityAt = Date.now();

function noteWebActivity() {
  lastWebActivityAt = Date.now();
}

function checkIdleExit() {
  if (shuttingDown) return;
  // 有网页端连着时持续刷新活跃时间（即使一直没人操作也不算无人访问）
  if (activeWebIds.size > 0 && ws && ws.readyState === WebSocket.OPEN) {
    noteWebActivity();
    return;
  }
  if (!everConnected && Date.now() - startedAt >= FIRST_CONNECT_TIMEOUT_MS) {
    log('No web client connected within 1 hour of startup, exiting');
    shutdown('first-connect-timeout');
    return;
  }
  if (Date.now() - lastWebActivityAt < IDLE_TIMEOUT_MS) return;
  log('No web client connected for 3 days, exiting');
  shutdown('idle-timeout');
}

setInterval(checkIdleExit, IDLE_CHECK_INTERVAL_MS);

function sendJson(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {}
  }
}

session.onData = (buf) => {
  appendHistory(buf);
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(buf);
    } catch {}
  }
};

session.onExit = (exitCode, signal) => {
  log(`Shell exited (code=${exitCode}${signal ? `, signal=${signal}` : ''})`);
  sendJson({ type: 'exit', code: exitCode });
};

function hello() {
  sendJson({
    type: 'hello',
    proto: 2,
    name: displayName,
    host: os.hostname(),
    os: `${prettyOs()} ${os.release()}`,
    shell,
    cwd,
    cols,
    rows,
  });
}

function stopPing() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

function connect() {
  if (shuttingDown) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;

  const sock = new WebSocket(wsUrl, {
    handshakeTimeout: 15000,
    maxPayload: 1024 * 1024,
    ...(wsAgent ? { agent: wsAgent } : {}),
  });
  ws = sock;

  sock.on('open', () => {
    if (ws !== sock) return;
    attempt = 0;
    lastAlive = Date.now();
    log('Connected to server, waiting for a web client to enter the connection code…');
    hello();
    stopPing();
    pingTimer = setInterval(() => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastAlive > 45000) {
        log('Heartbeat timed out, reconnecting');
        try {
          ws.terminate();
        } catch {}
        return;
      }
      try {
        ws.ping();
      } catch {}
    }, 20000);
  });

  sock.on('message', (data, isBinary) => {
    lastAlive = Date.now();
    if (isBinary) {
      session.write(Buffer.isBuffer(data) ? data : Buffer.from(data));
      return;
    }
    let msg;
    try {
      msg = JSON.parse(data.toString('utf8'));
    } catch {
      return;
    }
    handleControl(msg);
  });

  sock.on('pong', () => {
    lastAlive = Date.now();
  });

  sock.on('close', (closeCode, reason) => {
    if (ws !== sock) return;
    ws = null;
    activeWebIds.clear();
    noteWebActivity();
    stopPing();
    if (shuttingDown) return;
    if (closeCode === 4001) {
      console.error(`✖ Connection code ****-****-${code.slice(-4)} is already in use by another agent, exiting.`);
      shutdown('replaced');
      return;
    }
    const why = reason?.length ? ` ${reason.toString()}` : '';
    log(`Connection closed (${closeCode}${why})`);
    scheduleReconnect();
  });

  sock.on('error', (err) => {
    if (ws !== sock) return;
    if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND' || err.code === 'ETIMEDOUT') {
      log(`Connection failed: ${err.message}`);
    } else {
      log(`Connection error: ${err.message}`);
    }
    if (!hintedTimeout && /handshake has timed out/i.test(err.message || '')) {
      hintedTimeout = true;
      log('Hint: if the browser can open the site but the handshake times out here, it is usually a network issue between Node.js on this machine and the Worker, not a server issue.');
      log('  Try: 1) run the agent through a proxy: --proxy http://127.0.0.1:7890 (use your proxy HTTP port)');
      log('       2) or enable TUN/global mode in your proxy app and retry');
    }
  });
}

function handleControl(msg) {
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'welcome':
      break;
    case 'resize': {
      const c = clampInt(msg.cols, 2, 500, cols);
      const r = clampInt(msg.rows, 1, 200, rows);
      if (c !== cols || r !== rows) {
        cols = c;
        rows = r;
        session.resize(cols, rows);
      }
      break;
    }
    case 'restart':
      log('Received restart shell request');
      session.start();
      break;
    case 'redraw':
      session.redraw();
      break;
    case 'web_join': {
      // 新网页端接入（或 agent 重连后需要重新同步）：把最近输出推给该网页端
      if (typeof msg.id === 'string' && msg.id) {
        activeWebIds.add(msg.id);
        everConnected = true;
        noteWebActivity();
        sendReplay(msg.id);
      }
      break;
    }
    case 'web_leave': {
      // 网页端断开：记录活跃时间；全部断开后开始计算 3 天无人访问时间
      if (typeof msg.id === 'string' && msg.id) {
        activeWebIds.delete(msg.id);
        noteWebActivity();
      }
      break;
    }
    case 'ping':
      sendJson({ type: 'pong', t: msg.t ?? null });
      break;
    default:
      break;
  }
}

function scheduleReconnect() {
  if (shuttingDown) return;
  const delay = Math.min(1000 * 2 ** attempt, 30000) + Math.floor(Math.random() * 1000);
  attempt = Math.min(attempt + 1, 6);
  log(`Reconnecting in ${Math.round(delay / 1000)}s…`);
  reconnectTimer = setTimeout(connect, delay);
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearTimeout(reconnectTimer);
  stopPing();
  session.stop();
  try {
    ws?.close(1000, 'agent shutdown');
  } catch {}
  setTimeout(() => process.exit(signal === 'replaced' ? 1 : 0), 200);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGHUP', () => shutdown('SIGHUP'));

const pretty = formatCode(code);
const line = '═'.repeat(pretty.length + 16);

log('TERMCATU Agent started');
log(`  OS       : ${prettyOs()} ${os.release()}`);
log(`  Shell    : ${shell}${ptyLib ? '' : '  [fallback mode: no PTY]'}`);
log(`  Cwd      : ${cwd}`);
log(`  Worker   : ${server}`);
if (proxyUrl) log(`  Proxy    : ${maskProxy(proxyUrl)}`);
if (codeFile) log(`  Code file: ${codeFile}`);
if (daemonChild) {
  // 后台进程的 stdout 会写入日志文件，不把连接码明文写进日志
  log('  Code     : written to the code file (not shown in logs; see the code file above)');
} else {
  console.log('');
  console.log(`  ╔${line}╗`);
  console.log(`  ║   Code:  ${pretty}      ║`);
  console.log(`  ╚${line}╝`);
  console.log('');
  log('Enter the code above on the web page to connect to this computer (a new code is generated on every start)');
}

connect();

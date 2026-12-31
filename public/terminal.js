import { Terminal } from './vendor/xterm.mjs';
import { FitAddon } from './vendor/addon-fit.mjs';
import { fmtCode, normalizeCode, addRecent, setRecentName, getCurrentCode } from './recent.js';
import { applyI18n, t } from './i18n.js';

applyI18n();

const code = normalizeCode(getCurrentCode());
if (!code) {
  location.replace('/');
  throw new Error('invalid code');
}

const $ = (sel) => document.querySelector(sel);
const elTerm = $('#terminal');
const elOverlay = $('#overlay');
const elOverlayText = $('#overlay-text');
const elStatusPill = $('#status-pill');
const elStatusText = $('#status-text');
const elName = $('#term-name');
const elHost = $('#term-host');
const elConnInfo = $('#conn-info');
const elFatal = $('#fatal');
const elFatalTitle = $('#fatal-title');
const elFatalDesc = $('#fatal-desc');

const encoder = new TextEncoder();

const term = new Terminal({
  cursorBlink: true,
  fontSize: 14,
  fontFamily: "'Cascadia Mono', 'JetBrains Mono', Consolas, 'Courier New', ui-monospace, monospace",
  scrollback: 5000,
  theme: {
    background: '#0b0f14',
    foreground: '#e6edf3',
    cursor: '#3b82f6',
    cursorAccent: '#0b0f14',
    selectionBackground: 'rgba(59, 130, 246, 0.35)',
    black: '#0b0f14',
    red: '#f87171',
    green: '#4ade80',
    yellow: '#fbbf24',
    blue: '#60a5fa',
    magenta: '#c084fc',
    cyan: '#22d3ee',
    white: '#e6edf3',
    brightBlack: '#64748b',
    brightRed: '#fca5a5',
    brightGreen: '#86efac',
    brightYellow: '#fde68a',
    brightBlue: '#93c5fd',
    brightMagenta: '#d8b4fe',
    brightCyan: '#67e8f9',
    brightWhite: '#ffffff',
  },
});

const fit = new FitAddon();
term.loadAddon(fit);
term.open(elTerm);

let ws = null;
let reconnectTimer = null;
let attempt = 0;
let openedOnce = false;
let lastActivity = Date.now();
let lastSize = { cols: 0, rows: 0 };
let agentOnline = false;
let shellExited = false;
let fatal = false;
let offlineTimer = null;

// ---------- UI 状态 ----------

function setPill(state, text) {
  elStatusPill.className = `pill ${state === 'online' ? 'is-online' : state === 'offline' ? 'is-offline' : ''}`;
  elStatusText.textContent = text;
}

function showOverlay(text) {
  elOverlay.classList.remove('hidden');
  elOverlayText.textContent = text;
}

function hideOverlay() {
  elOverlay.classList.add('hidden');
}

function showFatal(title, desc) {
  if (fatal) return;
  fatal = true;
  clearTimeout(reconnectTimer);
  clearTimeout(offlineTimer);
  offlineTimer = null;
  hideOverlay();
  elFatalTitle.textContent = title;
  elFatalDesc.textContent = desc;
  elFatal.classList.remove('hidden');
  setPill('offline', t('status.failed'));
  elConnInfo.textContent = fmtCode(code);
  try {
    ws?.close();
  } catch {}
}

function refreshUi() {
  if (fatal) return;
  const wsOpen = ws && ws.readyState === WebSocket.OPEN;
  if (!wsOpen) {
    setPill('offline', t('status.disconnected'));
    elConnInfo.textContent = t('conn.disconnectedReconnecting');
    showOverlay(t('overlay.disconnectedReconnecting'));
    return;
  }
  if (shellExited) {
    setPill('offline', t('status.shellExited'));
    elConnInfo.textContent = t('conn.restartHint');
    showOverlay(t('overlay.shellExited'));
    return;
  }
  if (!agentOnline) {
    setPill('offline', t('status.waiting'));
    elConnInfo.textContent = t('conn.waitingAgent');
    showOverlay(t('overlay.agentOffline'));
    return;
  }
  setPill('online', t('status.online'));
  elConnInfo.textContent = `${lastSize.cols}×${lastSize.rows}`;
  hideOverlay();
}

// ---------- 终端尺寸 ----------

function sendResize() {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const { cols, rows } = term;
  if (!cols || !rows) return;
  if (cols === lastSize.cols && rows === lastSize.rows) return;
  lastSize = { cols, rows };
  ws.send(JSON.stringify({ type: 'resize', cols, rows }));
  if (agentOnline && !shellExited) elConnInfo.textContent = `${cols}×${rows}`;
}

function refit() {
  try {
    fit.fit();
  } catch {}
  sendResize();
}

let fitRaf = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(fitRaf);
  fitRaf = requestAnimationFrame(refit);
}).observe(elTerm);
window.addEventListener('resize', refit);

term.onResize(() => sendResize());

// ---------- 输入 / 复制粘贴 ----------

function sendInput(text) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(encoder.encode(text));
}

term.onData((data) => sendInput(data));

term.attachCustomKeyEventHandler((e) => {
  if (e.type !== 'keydown') return true;
  // Ctrl+Shift+C：复制选中内容
  if (e.ctrlKey && e.shiftKey && e.code === 'KeyC') {
    const sel = term.getSelection();
    if (sel) navigator.clipboard?.writeText(sel).catch(() => {});
    return false;
  }
  return true;
});

// ---------- WebSocket ----------

let connectSeq = 0;

async function connect() {
  const seq = ++connectSeq;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  attempt = 0;
  shellExited = false;
  fatal = false;
  elFatal.classList.add('hidden');
  clearTimeout(offlineTimer);
  offlineTimer = null;

  if (ws) {
    try {
      ws.onclose = null;
      ws.close();
    } catch {}
    ws = null;
  }

  setPill('offline', t('status.connecting'));
  elConnInfo.textContent = t('conn.code', { code: fmtCode(code) });
  showOverlay(t('overlay.connecting'));

  // 预检：连接码不存在/从未有过 agent 时直接提示，不必等 WebSocket
  try {
    const res = await fetch(`/api/room?code=${encodeURIComponent(code)}`, { cache: 'no-store' });
    if (seq !== connectSeq) return;
    if (res.status === 404) {
      showFatal(t('fatal.invalidTitle'), t('fatal.invalidDesc'));
      return;
    }
  } catch {
    if (seq !== connectSeq) return;
    // 网络异常：继续尝试 WebSocket，交给重连逻辑处理
  }

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/ws/web?code=${encodeURIComponent(code)}`;
  const sock = new WebSocket(url);
  sock.binaryType = 'arraybuffer';
  ws = sock;

  sock.onopen = () => {
    attempt = 0;
    openedOnce = true;
    lastActivity = Date.now();
    refreshUi();
    refit();
  };

  sock.onmessage = (ev) => {
    lastActivity = Date.now();
    if (typeof ev.data === 'string') {
      if (ev.data === 'pong') return; // 自动心跳应答
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      handleControl(msg);
      return;
    }
    term.write(new Uint8Array(ev.data));
  };

  sock.onerror = () => {};

  sock.onclose = (ev) => {
    if (ws !== sock) return;
    ws = null;
    if (fatal) return;
    if (ev.code === 4004) {
      showFatal(t('fatal.invalidTitle'), t('fatal.invalidDesc'));
      return;
    }
    if (!openedOnce && attempt >= 4) {
      showFatal(t('fatal.serverTitle'), t('fatal.serverDesc'));
      return;
    }
    refreshUi();
    scheduleReconnect();
  };
}

function handleControl(msg) {
  switch (msg.type) {
    case 'error': {
      if (msg.reason === 'no_agent') {
        showFatal(t('fatal.invalidTitle'), t('fatal.invalidDesc'));
      }
      break;
    }
    case 'status': {
      agentOnline = Boolean(msg.agent);
      const meta = msg.meta;
      if (meta) {
        const name = meta.name || t('term.defaultName');
        elName.textContent = name;
        const parts = [meta.os, meta.host, meta.shell].filter(Boolean);
        elHost.textContent = parts.join(' · ');
        document.title = `${name} · TERMCATU`;
        addRecent(code, name);
        setRecentName(code, name);
      }
      if (agentOnline) {
        shellExited = false;
        clearTimeout(offlineTimer);
        offlineTimer = null;
        // agent 刚上线：把当前浏览器窗口尺寸同步过去
        lastSize = { cols: 0, rows: 0 };
        sendResize();
      } else {
        // 电脑端掉线后给它 90 秒重连时间；超时说明 agent 重启换了连接码
        clearTimeout(offlineTimer);
        offlineTimer = setTimeout(() => {
          showFatal(t('fatal.offlineTitle'), t('fatal.offlineDesc'));
        }, 90000);
      }
      refreshUi();
      break;
    }
    case 'exit': {
      shellExited = true;
      const exitCode = msg.code == null ? t('exit.unknown') : msg.code;
      term.write(`\r\n\x1b[33m${t('exit.message', { code: exitCode })}\x1b[0m\r\n`);
      refreshUi();
      break;
    }
    case 'title': {
      if (msg.title) document.title = `${msg.title} · TERMCATU`;
      break;
    }
    case 'reset': {
      // 新连接 / 重连时 agent 会推送回放缓冲，先清空旧画面避免内容重复叠加
      try {
        term.reset();
      } catch {}
      break;
    }
    default:
      break;
  }
}

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  const delay = Math.min(1000 * 2 ** attempt, 15000) + Math.floor(Math.random() * 500);
  attempt = Math.min(attempt + 1, 10);
  elConnInfo.textContent = t('conn.reconnectIn', { sec: Math.ceil(delay / 1000) });
  reconnectTimer = setTimeout(connect, delay);
}

// 心跳：利用 DO 的自动应答 "ping" -> "pong"，不会唤醒休眠中的 DO
setInterval(() => {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  if (Date.now() - lastActivity > 45000) {
    try {
      ws.close();
    } catch {}
    return;
  }
  try {
    ws.send('ping');
  } catch {}
}, 20000);

// ---------- 按钮 ----------

$('#btn-reconnect').addEventListener('click', () => connect());
$('#btn-restart').addEventListener('click', () => {
  if (fatal) return;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    connect();
    return;
  }
  if (!confirm(t('confirm.restart'))) return;
  shellExited = false;
  ws.send(JSON.stringify({ type: 'restart' }));
  refreshUi();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    lastActivity = Date.now();
    refit();
  }
});

// 启动（成功连上后才会记入“最近连接”，见 handleControl）
fit.fit();
lastSize = { cols: 0, rows: 0 };
sendResize();
connect();
term.focus();

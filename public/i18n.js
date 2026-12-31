// 网页端多语言：自动跟随浏览器语言（中文 / 英文）
//
// 语言判定顺序：
//   1. URL 上的 ?lang=zh|en（临时覆盖，便于分享或排查）
//   2. localStorage 里手动设置过的语言（termcatu:lang）
//   3. navigator.languages / navigator.language：以 zh 开头用中文，其余用英文

const STORAGE_KEY = 'termcatu:lang';
const FALLBACK = 'en';

const DICT = {
  'zh-CN': {
    // 首页
    'app.title': 'TERMCATU · 连接电脑',
    'app.brandSub': '输入电脑上的连接码，打开它的终端',
    'app.h1': '连接电脑',
    'app.sub': '在电脑上启动 agent，把它屏幕上显示的 12 位连接码填到下面。',
    'app.codeLabel': '连接码',
    'app.connect': '连接',
    'app.recent': '最近连接',
    'app.clear': '清空',
    'app.hint': '还没有启动 agent？在要访问的电脑上运行：<br /><code>npx -y maocatooo/termcatu -d</code>',
    'app.invalidCode': '连接码应为 12 位字母数字（如 XXXX-XXXX-XXXX），不含 I、O、0、1',

    // 终端页静态文案
    'term.title': '终端 · TERMCATU',
    'term.back': '← 返回',
    'term.backTitle': '返回，输入新的连接码',
    'term.defaultName': '终端',
    'term.reconnect': '重连',
    'term.reconnectTitle': '重新建立 WebSocket 连接（不会重启 shell）',
    'term.restart': '重启 Shell',
    'term.restartTitle': '重启远端 shell',
    'term.failed': '连接失败',
    'term.backToCode': '返回重新输入连接码',
    'term.disconnected': '未连接',

    // 状态
    'status.online': '在线',
    'status.disconnected': '已断开',
    'status.connecting': '连接中',
    'status.waiting': '等待电脑端',
    'status.failed': '连接失败',
    'status.shellExited': 'Shell 已退出',

    // 状态栏与遮罩
    'conn.disconnectedReconnecting': '连接已断开，正在重连…',
    'conn.waitingAgent': '已连到服务器，等待电脑端 agent 上线…',
    'conn.restartHint': '点击右上角「重启 Shell」重新打开',
    'conn.code': '连接码 {code}',
    'conn.reconnectIn': '连接已断开，{sec} 秒后重连…',
    'overlay.connecting': '正在连接…',
    'overlay.disconnectedReconnecting': '连接已断开，正在重连…',
    'overlay.shellExited': 'Shell 已退出，点击右上角「重启 Shell」重新打开',
    'overlay.agentOffline': '电脑端离线，等待 agent 重新连接…',

    // 致命错误
    'fatal.invalidTitle': '连接码无效',
    'fatal.invalidDesc':
      '这个连接码不存在，或者电脑端 agent 已经退出。电脑端每次重启都会生成新的连接码，请查看电脑屏幕上的最新连接码。',
    'fatal.serverTitle': '无法连接到服务器',
    'fatal.serverDesc': '多次尝试连接服务器都失败了，请检查网络后重试。',
    'fatal.offlineTitle': '电脑端已离线',
    'fatal.offlineDesc':
      '电脑上的 agent 已断开连接。如果它重启过，连接码会变化，请查看电脑屏幕上的新连接码。',

    // 终端内与确认框
    'exit.message': '[shell 已退出，退出码 {code}]',
    'exit.unknown': '未知',
    'confirm.restart': '重启远端 Shell？当前 shell 会话中的前台进程会被终止。',
  },

  en: {
    // Home
    'app.title': 'TERMCATU · Connect to a computer',
    'app.brandSub': 'Enter the code shown on your computer to open its terminal',
    'app.h1': 'Connect to a computer',
    'app.sub':
      'Start the agent on your computer, then enter the 12-character connection code it shows below.',
    'app.codeLabel': 'Connection code',
    'app.connect': 'Connect',
    'app.recent': 'Recent connections',
    'app.clear': 'Clear',
    'app.hint': 'Agent not running yet? Run this on the computer you want to access:<br /><code>npx -y maocatooo/termcatu -d</code>',
    'app.invalidCode':
      'The connection code must be 12 letters or digits (like XXXX-XXXX-XXXX), excluding I, O, 0 and 1',

    // Terminal page
    'term.title': 'Terminal · TERMCATU',
    'term.back': '← Back',
    'term.backTitle': 'Back to enter a new connection code',
    'term.defaultName': 'Terminal',
    'term.reconnect': 'Reconnect',
    'term.reconnectTitle': 'Reconnect the WebSocket (does not restart the shell)',
    'term.restart': 'Restart shell',
    'term.restartTitle': 'Restart the remote shell',
    'term.failed': 'Connection failed',
    'term.backToCode': 'Back to enter a new connection code',
    'term.disconnected': 'Disconnected',

    // Status
    'status.online': 'Online',
    'status.disconnected': 'Disconnected',
    'status.connecting': 'Connecting',
    'status.waiting': 'Waiting for computer',
    'status.failed': 'Connection failed',
    'status.shellExited': 'Shell exited',

    // Status bar & overlay
    'conn.disconnectedReconnecting': 'Disconnected, reconnecting…',
    'conn.waitingAgent': 'Connected to the server, waiting for the agent on your computer…',
    'conn.restartHint': 'Click “Restart shell” in the top-right to reopen',
    'conn.code': 'Code {code}',
    'conn.reconnectIn': 'Disconnected, reconnecting in {sec}s…',
    'overlay.connecting': 'Connecting…',
    'overlay.disconnectedReconnecting': 'Disconnected, reconnecting…',
    'overlay.shellExited': 'Shell exited. Click “Restart shell” in the top-right to reopen.',
    'overlay.agentOffline': 'Computer offline, waiting for the agent to reconnect…',

    // Fatal errors
    'fatal.invalidTitle': 'Invalid connection code',
    'fatal.invalidDesc':
      'This connection code does not exist, or the agent on your computer has exited. A new code is generated each time the agent restarts; check the latest code on your computer screen.',
    'fatal.serverTitle': 'Cannot connect to the server',
    'fatal.serverDesc': 'Multiple attempts to reach the server failed. Check your network and try again.',
    'fatal.offlineTitle': 'Computer offline',
    'fatal.offlineDesc':
      'The agent on your computer has disconnected. If it was restarted, the connection code has changed; check the latest code on your computer screen.',

    // In-terminal text & confirm dialog
    'exit.message': '[Shell exited with code {code}]',
    'exit.unknown': 'unknown',
    'confirm.restart': 'Restart the remote shell? Foreground processes in the current session will be terminated.',
  },
};

function normalizeLang(value) {
  const s = String(value || '').toLowerCase();
  if (s.startsWith('zh')) return 'zh-CN';
  if (s.startsWith('en')) return 'en';
  return '';
}

function detectLang() {
  try {
    const fromUrl = normalizeLang(new URLSearchParams(location.search).get('lang'));
    if (fromUrl) return fromUrl;
  } catch {}
  try {
    const fromStorage = normalizeLang(localStorage.getItem(STORAGE_KEY));
    if (fromStorage) return fromStorage;
  } catch {}
  const list =
    Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages
      : [navigator.language || ''];
  for (const item of list) {
    const l = normalizeLang(item);
    if (l) return l;
  }
  return FALLBACK;
}

/** 当前页面语言：'zh-CN' 或 'en' */
export const lang = detectLang();

/** 手动记住语言选择（下次打开生效） */
export function setLang(next) {
  const l = normalizeLang(next);
  if (!l) return;
  try {
    localStorage.setItem(STORAGE_KEY, l);
  } catch {}
}

/** 取当前语言的文案，{name} 占位符会被 vars 替换 */
export function t(key, vars) {
  let s = (DICT[lang] && DICT[lang][key]) ?? DICT[FALLBACK][key] ?? key;
  if (vars) {
    s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
  }
  return s;
}

/**
 * 把页面上的多语言标记替换为当前语言：
 *   data-i18n            文本内容
 *   data-i18n-html       含标签的文本（如带 <br><code> 的提示）
 *   data-i18n-title      title 属性
 *   data-i18n-placeholder placeholder 属性
 */
export function applyI18n(root = document) {
  if (root === document) document.documentElement.lang = lang;
  for (const node of root.querySelectorAll('[data-i18n]')) {
    node.textContent = t(node.getAttribute('data-i18n'));
  }
  for (const node of root.querySelectorAll('[data-i18n-html]')) {
    node.innerHTML = t(node.getAttribute('data-i18n-html'));
  }
  for (const node of root.querySelectorAll('[data-i18n-title]')) {
    node.title = t(node.getAttribute('data-i18n-title'));
  }
  for (const node of root.querySelectorAll('[data-i18n-placeholder]')) {
    node.placeholder = t(node.getAttribute('data-i18n-placeholder'));
  }
}

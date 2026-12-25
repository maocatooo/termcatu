// 连接码相关的共享工具：格式化、校验、浏览器本地“最近连接”记录

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LEN = 12;

/** 去掉分隔符并转大写（用于输入框回显/参数归一化，不校验长度） */
export function stripCode(input) {
  return String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** 只保留字母表内字符，并按 4-4-4 加横线 */
export function fmtCode(input) {
  let raw = '';
  for (const ch of stripCode(input)) {
    if (CODE_ALPHABET.includes(ch)) raw += ch;
  }
  return raw.replace(/(.{4})(?=.)/g, '$1-');
}

/** 校验并返回 12 位原始连接码；不合法返回 null */
export function normalizeCode(input) {
  const s = stripCode(input);
  if (s.length !== CODE_LEN) return null;
  for (const ch of s) if (!CODE_ALPHABET.includes(ch)) return null;
  return s;
}

const KEY = 'termcatu:recent';
const CURRENT_KEY = 'termcatu:current';

/** 当前要连接的连接码：放在浏览器本地，避免出现在页面 URL 里 */
export function setCurrentCode(code) {
  try {
    localStorage.setItem(CURRENT_KEY, code);
  } catch {}
}

export function getCurrentCode() {
  try {
    return localStorage.getItem(CURRENT_KEY) || '';
  } catch {
    return '';
  }
}

export function clearCurrentCode() {
  try {
    localStorage.removeItem(CURRENT_KEY);
  } catch {}
}

export function getRecent() {
  try {
    const arr = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => x && typeof x.code === 'string') : [];
  } catch {
    return [];
  }
}

export function addRecent(code, name = '') {
  const list = getRecent().filter((x) => x.code !== code);
  list.unshift({ code, name, ts: Date.now() });
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, 6)));
  } catch {}
}

export function setRecentName(code, name) {
  if (!name) return;
  const list = getRecent();
  const hit = list.find((x) => x.code === code);
  if (!hit || hit.name === name) return;
  hit.name = name;
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {}
}

export function clearRecent() {
  try {
    localStorage.removeItem(KEY);
  } catch {}
}

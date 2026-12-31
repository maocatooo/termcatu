import { fmtCode, normalizeCode, getRecent, addRecent, clearRecent, setCurrentCode } from './recent.js';
import { applyI18n, t } from './i18n.js';

applyI18n();

const $ = (sel) => document.querySelector(sel);
const form = $('#join-form');
const input = $('#code');
const errorEl = $('#join-error');
const recentBox = $('#recent');
const recentList = $('#recent-list');
const recentClear = $('#recent-clear');

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function renderRecent() {
  const list = getRecent();
  recentBox.classList.toggle('hidden', list.length === 0);
  recentList.innerHTML = list
    .map((item) => {
      const label = item.name ? `${esc(item.name)}` : '';
      return `
        <button type="button" class="chip" data-code="${esc(item.code)}" title="${esc(fmtCode(item.code))}">
          <span class="chip-name">${label || fmtCode(item.code)}</span>
          ${label ? `<span class="chip-code">${esc(fmtCode(item.code))}</span>` : ''}
        </button>`;
    })
    .join('');
}

function openTerminal(code) {
  setCurrentCode(code);
  location.href = '/t';
}

recentList.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  const code = normalizeCode(chip.dataset.code || '');
  if (code) openTerminal(code);
});

// 输入时自动转大写、加横线、过滤非法字符
input.addEventListener('input', () => {
  const raw = input.value;
  const cleaned = fmtCode(raw);
  if (cleaned !== raw) input.value = cleaned;
  errorEl.textContent = '';
});

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = normalizeCode(input.value);
  if (!code) {
    errorEl.textContent = t('app.invalidCode');
    input.focus();
    return;
  }
  addRecent(code);
  openTerminal(code);
});

recentClear.addEventListener('click', () => {
  clearRecent();
  renderRecent();
});

input.focus();
renderRecent();

/**
 * 工地危害巡檢記錄 — 前端
 *
 * 對應規格：spec/01-spec.md、spec/02-api.md
 *
 * 後端是 Google Apps Script。它的 POST 會 302 轉址，轉址後的回應不一定帶 CORS 標頭，
 * 瀏覽器可能讀不到。因此送出流程採「三段式」：
 *   1. POST（Content-Type: text/plain，避免觸發 CORS 預檢）
 *   2. 不論讀不讀得到回應，立刻 GET ?action=info 取 total
 *   3. total 比送出前 +1 → 視為成功（客觀數字佐證）
 */

// ─────────────────────── 設定 ───────────────────────

// 本機開發：server/server.js 提供「相同契約」的 API；部署到 GitHub Pages 時自動改用 GAS。
const IS_LOCAL = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

const CONFIG = {
  // Google Apps Script Web App 網址（部署 → 管理部署作業 裡取得）
  // ⚠ 換部署時這裡要跟著改；用「管理部署作業 → 編輯 → 新版本」可讓網址不變。
  endpoint: IS_LOCAL
    ? location.origin + '/api'
    : 'https://script.google.com/macros/s/AKfycbx3IWvD1cjcZ0wvCfVjz1VHqoZLKasUuHFaepCQdp4MEgPYPsjTaLUim3c1pUTojOe4zw/exec',

  listLimit: 20,

  // 檢查項目（要增刪改，改這裡就好）
  checkItems: [
    '墜落／開口防護',
    '施工架與支撐',
    '感電與臨時用電',
    '物體飛落／堆置',
    '機械設備與防護罩',
    '火災爆炸（易燃物、動火作業）',
    '缺氧／中毒（局限空間）',
    '個人防護具（PPE）',
    '警示標示與圍籬',
    '交通與動線',
    '環境衛生',
    '其他',
  ],

  // 工地名稱建議（可留空；使用者實際填過的名稱也會自動加入）
  siteSuggestions: [],

  maxLen: { site: 50, area: 50, desc: 500, inspector: 30 },
};

// ─────────────────────── DOM ───────────────────────

const $ = (sel) => document.querySelector(sel);

// 表單欄位一律用 querySelector 取，避免 el.form.elements['item'] 取到集合方法而不是元素。
const formField = (name) => el.form.querySelector(`[name="${name}"]`);

const el = {
  form: $('#inspection-form'),
  item: $('#f-item'),
  siteList: $('#site-list'),
  submitBtn: $('#submit-btn'),
  formMsg: $('#form-message'),
  desc: $('#f-desc'),
  descCount: $('#desc-count'),
  status: $('#backend-status'),
  records: $('#record-list'),
  listEmpty: $('#list-empty'),
  listError: $('#list-error'),
  refreshBtn: $('#refresh-btn'),
  filterKeyword: $('#filter-keyword'),
  filterStatus: $('#filter-status'),
  filterSeverity: $('#filter-severity'),
  filterClear: $('#filter-clear'),
  filterSummary: $('#filter-summary'),
  exportCsv: $('#export-csv'),
  template: $('#record-template'),
  stats: {
    total: $('#stat-total'),
    open: $('#stat-open'),
    high: $('#stat-high'),
  },
};

let lastKnownTotal = null;

// 篩選狀態與目前載入的記錄（client-side 篩選，不動後端）
const state = {
  records: [],
  filters: { keyword: '', status: '', severity: '' },
};

const HC = window.HC || {};
const hasLib = typeof HC.filterRecords === 'function' && typeof HC.toCsv === 'function';

// ─────────────────────── API ───────────────────────

async function apiGet(params = {}) {
  const url = new URL(CONFIG.endpoint);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  url.searchParams.set('t', Date.now()); // 避免快取

  const res = await fetch(url.toString(), {
    method: 'GET',
    cache: 'no-store',
    credentials: 'omit',
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function apiPost(payload) {
  // text/plain：讓請求成為「簡單請求」，不觸發 GAS 不支援的 CORS 預檢
  const res = await fetch(CONFIG.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'follow',
  });

  // 可能讀不到（CORS），交由呼叫端用 GET 佐證
  try {
    const text = await res.text();
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ─────────────────────── 初始化 ───────────────────────

function populateOptions() {
  CONFIG.checkItems.forEach((name) => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    el.item.appendChild(opt);
  });
  refreshSiteSuggestions(CONFIG.siteSuggestions);
}

function refreshSiteSuggestions(extra = []) {
  const names = new Set(CONFIG.siteSuggestions);
  extra.forEach((n) => { if (n) names.add(n); });

  el.siteList.textContent = '';
  names.forEach((name) => {
    const opt = document.createElement('option');
    opt.value = name;
    el.siteList.appendChild(opt);
  });
}

function setStatus(state, text) {
  el.status.className = `status status--${state}`;
  el.status.querySelector('.status-text').textContent = text;
}

// ─────────────────────── 後端檢查 ───────────────────────

async function checkBackend() {
  setStatus('idle', '檢查後端…');
  try {
    const info = await apiGet({ action: 'info' });
    if (!info.ok) throw new Error(info.message || info.error || '後端回應異常');
    lastKnownTotal = typeof info.total === 'number' ? info.total : null;
    setStatus('ok', '後端正常');
    return true;
  } catch (err) {
    setStatus('bad', '後端未就緒');
    showListError(`無法連線到後端（${err.message}）。請確認 Apps Script 已部署，且存取權設為「任何人」。`);
    return false;
  }
}

// ─────────────────────── 列表 ───────────────────────

function showListError(text) {
  el.listError.textContent = text;
  el.listError.hidden = false;
}

function clearListError() {
  el.listError.textContent = '';
  el.listError.hidden = true;
}

function severityClass(sev) {
  return sev === '高' ? 'record--high' : sev === '中' ? 'record--mid' : 'record--low';
}

/** 今天的日期字串（YYYY-MM-DD，本地時區） */
function todayString() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * 判斷是否逾期：只有「待改善」且「有填期限」且「期限早於今天」才算。
 * 日期皆為 YYYY-MM-DD 字串，可直接用字串比較。
 */
function overdueInfo(row) {
  if (!row.dueDate || row.status !== '待改善') return { overdue: false, days: 0 };
  const today = todayString();
  if (row.dueDate >= today) return { overdue: false, days: 0 };
  const diff = new Date(`${today}T00:00:00`) - new Date(`${row.dueDate}T00:00:00`);
  return { overdue: true, days: Math.round(diff / 86400000) };
}

function renderRecords(items) {
  el.records.textContent = '';
  el.listEmpty.hidden = items.length > 0;

  items.forEach((row) => {
    const node = el.template.content.cloneNode(true);
    const li = node.querySelector('.record');
    const due = overdueInfo(row);

    li.classList.add(severityClass(row.severity));
    node.querySelector('.record-sev').textContent = row.severity || '—';
    node.querySelector('.record-site').textContent = row.site || '—';
    node.querySelector('.record-time').textContent = row.timestamp || '';
    node.querySelector('.record-area').textContent = row.area ? `位置：${row.area}` : '';
    node.querySelector('.record-item').textContent = row.item || '';
    node.querySelector('.record-desc').textContent = row.desc || '';

    const badge = node.querySelector('.record-overdue');
    if (due.overdue) {
      badge.hidden = false;
      badge.title = `改善期限 ${row.dueDate}，已逾期 ${due.days} 天`;
    }

    const dueText = row.dueDate
      ? `改善期限：${row.dueDate}${due.overdue ? `（已逾期 ${due.days} 天）` : ''}`
      : '改善期限：未填';

    node.querySelector('.record-foot').textContent = [
      `巡檢人：${row.inspector || '—'}`,
      `狀態：${row.status || '—'}`,
      dueText,
    ].join('　·　');

    // 狀態切換：待改善 ⇄ 已改善
    const toggle = node.querySelector('.record-toggle');
    const isDone = row.status === '已改善';
    if (isDone) li.classList.add('record--done');
    toggle.textContent = isDone ? '改回待改善' : '標記已改善';
    toggle.setAttribute('aria-label',
      `${row.site || '此筆記錄'}（${row.timestamp}）${isDone ? '改回待改善' : '標記為已改善'}`);
    toggle.addEventListener('click', () => toggleStatus(row, toggle));

    el.records.appendChild(node);
  });
}

/**
 * 更新單筆記錄狀態。
 * 送出 row + timestamp：後端用時間戳做樂觀鎖，資料若被移動或改過會回 CONFLICT。
 */
async function toggleStatus(row, button) {
  const isDone = row.status === '已改善';
  const nextStatus = isDone ? '待改善' : '已改善';

  if (!confirm(`確定要把「${row.site}　${row.item}」\n\n${row.status} → ${nextStatus} 嗎？`)) return;

  const original = button.textContent;
  button.disabled = true;
  button.textContent = '更新中…';
  clearListError();

  try {
    const res = await apiPost({ action: 'status', row: row._row, timestamp: row.timestamp, status: nextStatus });

    if (res && res.ok) {
      await loadRecords();
      return;
    }
    if (res && res.error === 'CONFLICT') {
      throw new Error('資料已被其他人或試算表改動，已為你重新載入最新內容，請確認後再試');
    }
    throw new Error((res && res.message) || '更新失敗');
  } catch (err) {
    showListError(`狀態更新失敗：${err.message}`);
    button.disabled = false;
    button.textContent = original;
    // 失敗時重新載入，確保畫面與試算表一致
    await loadRecords();
  }
}

function renderStats(stats) {
  if (!stats) return;
  el.stats.total.textContent = stats.total ?? '—';
  el.stats.open.textContent = stats.open ?? '—';
  el.stats.high.textContent = stats.highOpen ?? '—';
  lastKnownTotal = typeof stats.total === 'number' ? stats.total : lastKnownTotal;
}

function currentFiltered() {
  if (!hasLib) return state.records;
  return HC.filterRecords(state.records, state.filters);
}

function applyFilters() {
  const items = currentFiltered();
  renderRecords(items);

  const total = state.records.length;
  const shown = items.length;
  const active = Boolean(state.filters.keyword || state.filters.status || state.filters.severity);

  if (el.filterSummary) {
    el.filterSummary.textContent = active
      ? `顯示 ${shown} / ${total} 筆（已套用篩選）`
      : `共 ${total} 筆`;
  }

  if (el.listEmpty) {
    el.listEmpty.textContent = total === 0
      ? '還沒有任何記錄。填寫第一筆吧。'
      : '沒有符合篩選條件的記錄，試著放寬條件。';
  }
}

function bindFilters() {
  const onFilterChange = () => {
    state.filters.keyword = el.filterKeyword ? el.filterKeyword.value : '';
    state.filters.status = el.filterStatus ? el.filterStatus.value : '';
    state.filters.severity = el.filterSeverity ? el.filterSeverity.value : '';
    applyFilters();
  };

  if (el.filterKeyword) el.filterKeyword.addEventListener('input', onFilterChange);
  if (el.filterStatus) el.filterStatus.addEventListener('change', onFilterChange);
  if (el.filterSeverity) el.filterSeverity.addEventListener('change', onFilterChange);

  if (el.filterClear) {
    el.filterClear.addEventListener('click', () => {
      if (el.filterKeyword) el.filterKeyword.value = '';
      if (el.filterStatus) el.filterStatus.value = '';
      if (el.filterSeverity) el.filterSeverity.value = '';
      onFilterChange();
      if (el.filterKeyword) el.filterKeyword.focus();
    });
  }

  if (el.exportCsv) el.exportCsv.addEventListener('click', exportCsv);

  // 鍵盤：/ 聚焦搜尋、Esc 清除
  document.addEventListener('keydown', (event) => {
    const tag = (event.target && event.target.tagName) || '';
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(tag);

    if (event.key === '/' && !typing) {
      if (el.filterKeyword) {
        event.preventDefault();
        el.filterKeyword.focus();
      }
    }
    if (event.key === 'Escape' && typing && event.target === el.filterKeyword) {
      if (el.filterClear) el.filterClear.click();
    }
  });
}

function exportCsv() {
  if (!hasLib) return;
  const items = currentFiltered();
  if (!items.length) {
    showListError('目前沒有可匯出的記錄（可能是篩選後為空）。');
    return;
  }
  clearListError();

  const csv = '﻿' + HC.toCsv(items);      // BOM：Excel 開中文才不會亂碼
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = (HC.todayISO ? HC.todayISO() : new Date().toISOString().slice(0, 10));
  a.href = url;
  a.download = `hazard-records-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function loadRecords() {
  clearListError();
  try {
    const data = await apiGet({ action: 'list', limit: String(CONFIG.listLimit) });
    if (!data.ok) throw new Error(data.message || data.error || '讀取失敗');

    renderStats(data.stats);
    state.records = Array.isArray(data.items) ? data.items : [];
    applyFilters();
    refreshSiteSuggestions(state.records.map((r) => r.site));
    setStatus('ok', '後端正常');
  } catch (err) {
    showListError(`讀取記錄失敗（${err.message}）。可稍後按「重新整理」再試。`);
    setStatus('bad', '讀取失敗');
  }
}

// ─────────────────────── 表單驗證 ───────────────────────

function fieldError(name, message) {
  const target = document.querySelector(`[data-error-for="${name}"]`);
  if (target) target.textContent = message || '';
  const input = formField(name);
  if (input && input.setAttribute && message) input.setAttribute('aria-invalid', 'true');
  else if (input && input.removeAttribute) input.removeAttribute('aria-invalid');
}

function clearAllErrors() {
  el.form.querySelectorAll('[data-error-for]').forEach((p) => { p.textContent = ''; });
  el.form.querySelectorAll('[aria-invalid]').forEach((i) => i.removeAttribute('aria-invalid'));
}

function readForm() {
  const data = new FormData(el.form);
  return {
    site: (data.get('site') || '').trim(),
    area: (data.get('area') || '').trim(),
    item: (data.get('item') || '').trim(),
    severity: (data.get('severity') || '').trim(),
    desc: (data.get('desc') || '').trim(),
    dueDate: (data.get('dueDate') || '').trim(),
    inspector: (data.get('inspector') || '').trim(),
  };
}

function validate(payload) {
  clearAllErrors();
  let ok = true;

  const required = [
    ['site', '請填寫工地／專案名稱'],
    ['area', '請填寫區域或位置'],
    ['item', '請選擇檢查項目'],
    ['severity', '請選擇嚴重度'],
    ['desc', '請描述缺失內容'],
    ['inspector', '請填寫巡檢人'],
  ];

  required.forEach(([name, message]) => {
    if (!payload[name]) { fieldError(name, message); ok = false; }
  });

  Object.entries(CONFIG.maxLen).forEach(([name, max]) => {
    if (payload[name] && payload[name].length > max) {
      fieldError(name, `最多 ${max} 字（目前 ${payload[name].length} 字）`);
      ok = false;
    }
  });

  if (payload.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(payload.dueDate)) {
    fieldError('dueDate', '日期格式須為 YYYY-MM-DD');
    ok = false;
  }

  return ok;
}

// ─────────────────────── 送出 ───────────────────────

function showFormMessage(text, type) {
  el.formMsg.textContent = text;
  el.formMsg.className = `message message--${type}`;
}

function clearFormMessage() {
  el.formMsg.textContent = '';
  el.formMsg.className = 'message';
}

function setSubmitting(busy) {
  el.submitBtn.disabled = busy;
  el.submitBtn.textContent = busy ? '送出中…' : '送出記錄';
}

async function handleSubmit(event) {
  event.preventDefault();
  clearFormMessage();

  const payload = readForm();
  if (!validate(payload)) {
    showFormMessage('還有欄位需要修正，請看紅字提示。', 'error');
    return;
  }

  const before = lastKnownTotal;
  setSubmitting(true);

  try {
    const posted = await apiPost(payload);

    // 情況一：讀得到 POST 回應
    if (posted && posted.ok === true) {
      finishSuccess(payload, posted.count);
      return;
    }
    if (posted && posted.ok === false) {
      throw new Error(posted.message || posted.error || '後端拒絕此筆資料');
    }

    // 情況二：讀不到回應（CORS）→ 用 GET 取 total 佐證
    const info = await apiGet({ action: 'info' });
    const after = typeof info.total === 'number' ? info.total : null;

    if (after !== null && before !== null && after === before + 1) {
      finishSuccess(payload, after);
    } else if (after !== null && before === null) {
      // 送出前沒有基準值，無法比對；保守回報「已送出，請確認列表」
      showFormMessage('已送出。請看下方「最近記錄」確認是否成功。', 'ok');
      await loadRecords();
    } else {
      throw new Error('後端未確認寫入成功');
    }
  } catch (err) {
    showFormMessage(`送出失敗：${err.message}。已填內容保留，可修正後重試。`, 'error');
  } finally {
    setSubmitting(false);
  }
}

function finishSuccess(payload, count) {
  showFormMessage(
    `已新增一筆記錄${typeof count === 'number' ? `（目前共 ${count} 筆）` : ''}。資料已寫入 Google Sheets。`,
    'ok'
  );

  // 只清空內容欄位，保留「巡檢人」與「工地」，方便連續填寫
  ['area', 'item', 'desc', 'dueDate'].forEach((name) => {
    const field = formField(name);
    if (!field) return;
    if (field.type === 'radio') return;
    field.value = '';
  });
  el.form.querySelectorAll('input[name="severity"]').forEach((r) => { r.checked = false; });
  el.descCount.textContent = '0';
  clearAllErrors();

  lastKnownTotal = typeof count === 'number' ? count : lastKnownTotal;
  clearDraft();
  loadRecords();
}

// ─────────────────────── 表單草稿 ───────────────────────
// 現場常打到一半被叫走；把表單暫存在瀏覽器，重開還在。

const DRAFT_KEY = 'hazard-check-draft-v1';
const DRAFT_FIELDS = ['site', 'area', 'item', 'desc', 'inspector', 'dueDate'];
let draftTimer = null;

function readDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function saveDraft() {
  try {
    const data = {};
    DRAFT_FIELDS.forEach((name) => {
      const field = formField(name);
      if (field) data[name] = field.value;
    });
    const severity = el.form.querySelector('input[name="severity"]:checked');
    data.severity = severity ? severity.value : '';
    localStorage.setItem(DRAFT_KEY, JSON.stringify(data));
  } catch (_) {
    /* 無痕模式不支援就跳過 */
  }
}

function clearDraft() {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch (_) {
    /* 忽略 */
  }
}

function restoreDraft() {
  const data = readDraft();
  if (!data) return;

  let restored = 0;
  DRAFT_FIELDS.forEach((name) => {
    const field = formField(name);
    if (!field || !data[name]) return;
    field.value = data[name];
    restored++;
  });
  if (data.severity) {
    const radio = el.form.querySelector(`input[name="severity"][value="${data.severity}"]`);
    if (radio) {
      radio.checked = true;
      restored++;
    }
  }
  if (restored > 0) {
    el.descCount.textContent = String(el.desc.value.length);
    showFormMessage('已還原上次未送出的內容（送出成功後會自動清除）。', 'ok');
  }
}

function bindDraft() {
  const schedule = () => {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, 400);
  };
  DRAFT_FIELDS.forEach((name) => {
    // 注意：form.elements[name] 可能是 RadioNodeList（同名多個）或集合方法，
    // 一定要確認是單一元素才綁事件，否則會出現 field.addEventListener is not a function。
    const field = formField(name);
    if (!field) return;
    if (typeof field.addEventListener === 'function') {
      field.addEventListener('input', schedule);
    } else if (field.length) {
      Array.from(field).forEach((node) => node.addEventListener('change', schedule));
    }
  });
  el.form.querySelectorAll('input[name="severity"]').forEach((r) => r.addEventListener('change', schedule));
}

// ─────────────────────── 事件綁定 ───────────────────────

function bindEvents() {
  el.form.addEventListener('submit', handleSubmit);

  el.desc.addEventListener('input', () => {
    el.descCount.textContent = String(el.desc.value.length);
  });

  el.form.addEventListener('reset', () => {
    setTimeout(() => {
      clearAllErrors();
      clearFormMessage();
      el.descCount.textContent = '0';
      clearDraft();
    }, 0);
  });

  el.refreshBtn.addEventListener('click', loadRecords);

  bindFilters();
  bindDraft();

  // 失去焦點時即時檢查必填（提升體驗，不取代送出時的驗證）
  el.form.querySelectorAll('input[required], select[required], textarea[required]').forEach((field) => {
    field.addEventListener('blur', () => {
      if (field.type === 'radio') return;
      if (!field.value.trim()) return; // 空值留給送出時統一回報
      field.removeAttribute('aria-invalid');
      const hint = document.querySelector(`[data-error-for="${field.name}"]`);
      if (hint) hint.textContent = '';
    });
  });
}

async function init() {
  populateOptions();
  bindEvents();
  restoreDraft();

  if (!CONFIG.endpoint || !/^https?:\/\//.test(CONFIG.endpoint)) {
    setStatus('bad', '未設定後端');
    showListError('尚未設定後端網址（app.js 最上方的 CONFIG.endpoint）。');
    return;
  }

  const ok = await checkBackend();
  if (ok) await loadRecords();
}

document.addEventListener('DOMContentLoaded', init);

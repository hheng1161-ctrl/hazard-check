/**
 * HazardCheck — 純函式工具（不碰 DOM，可在 Node 測試）
 *
 * 提供：日期判斷、篩選、CSV 產生。
 * 掛在 globalThis.HC，同時支援 module.exports。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.HC = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const SEVERITY_ORDER = { 高: 3, 中: 2, 低: 1 };

  function todayISO(date) {
    const d = date || new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  /** 回傳 { overdue, days }；沒填期限或格式不對都視為未逾期 */
  function isOverdue(row, today) {
    if (!row || !row.dueDate || row.status === '已改善') return { overdue: false, days: 0 };
    const due = String(row.dueDate).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return { overdue: false, days: 0 };

    const now = today || todayISO();
    if (due >= now) return { overdue: false, days: 0 };

    const ms = Date.parse(now + 'T00:00:00') - Date.parse(due + 'T00:00:00');
    return { overdue: true, days: Math.max(1, Math.round(ms / 86400000)) };
  }

  function severityRank(sev) {
    return SEVERITY_ORDER[sev] || 0;
  }

  function normalize(text) {
    return String(text == null ? '' : text).toLowerCase().replace(/\s+/g, '');
  }

  /**
   * filters: { keyword, status, severity }
   *   status: '' | '待改善' | '已改善' | 'overdue'
   */
  function filterRecords(records, filters, today) {
    const list = Array.isArray(records) ? records : [];
    const f = filters || {};
    const keyword = normalize(f.keyword);

    return list.filter((row) => {
      if (f.severity && row.severity !== f.severity) return false;

      if (f.status === 'overdue') {
        if (!isOverdue(row, today).overdue) return false;
      } else if (f.status && row.status !== f.status) {
        return false;
      }

      if (!keyword) return true;

      const haystack = [
        row.site, row.area, row.item, row.desc, row.inspector, row.status, row.severity,
      ].map(normalize).join(' ');
      return haystack.includes(keyword);
    });
  }

  function csvEscape(value) {
    const text = value == null ? '' : String(value);
    if (/[",\n\r]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
    return text;
  }

  const CSV_HEADERS = ['時間', '嚴重度', '工地', '位置', '檢查項目', '說明', '巡檢人', '狀態', '改善期限'];

  function toCsv(records) {
    const list = Array.isArray(records) ? records : [];
    const lines = [CSV_HEADERS.join(',')];
    list.forEach((row) => {
      lines.push([
        row.timestamp, row.severity, row.site, row.area, row.item, row.desc, row.inspector, row.status, row.dueDate,
      ].map(csvEscape).join(','));
    });
    return lines.join('\r\n');
  }

  return { SEVERITY_ORDER, todayISO, isOverdue, severityRank, normalize, filterRecords, csvEscape, toCsv, CSV_HEADERS };
});

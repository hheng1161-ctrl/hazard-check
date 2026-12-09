/**
 * lib.js 的單元測試（不需要瀏覽器）
 * 用法：node tests/lib.test.cjs
 */
const assert = require('node:assert');
const HC = require('../assets/js/lib.js');

let pass = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    pass++;
  } catch (err) {
    failures.push(`${name} → ${err.message}`);
  }
}

// ── 日期與逾期 ─────────────────────────────────────────
check('今天格式為 YYYY-MM-DD', () => {
  assert.match(HC.todayISO(new Date(2026, 10, 20)), /^2026-11-20$/);
});

check('未填期限不算逾期', () => {
  assert.deepStrictEqual(HC.isOverdue({ status: '待改善' }), { overdue: false, days: 0 });
});

check('期限等於今天不算逾期', () => {
  assert.strictEqual(HC.isOverdue({ dueDate: '2026-11-20', status: '待改善' }, '2026-11-20').overdue, false);
});

check('期限已過 → 逾期且天數正確', () => {
  const r = HC.isOverdue({ dueDate: '2026-11-15', status: '待改善' }, '2026-11-20');
  assert.strictEqual(r.overdue, true);
  assert.strictEqual(r.days, 5);
});

check('已改善不算逾期（即使期限已過）', () => {
  assert.strictEqual(HC.isOverdue({ dueDate: '2026-11-01', status: '已改善' }, '2026-11-20').overdue, false);
});

check('期限格式錯誤 → 視為未逾期', () => {
  assert.strictEqual(HC.isOverdue({ dueDate: '11/20', status: '待改善' }, '2026-11-20').overdue, false);
});

// ── 嚴重度 ─────────────────────────────────────────────
check('嚴重度排序：高 > 中 > 低 > 其他', () => {
  assert.ok(HC.severityRank('高') > HC.severityRank('中'));
  assert.ok(HC.severityRank('中') > HC.severityRank('低'));
  assert.strictEqual(HC.severityRank('未知'), 0);
});

// ── 篩選 ───────────────────────────────────────────────
const rows = [
  { site: '示範工地 A', area: '3F', item: '墜落／開口防護', desc: '開口未設護欄', inspector: '王小明', status: '待改善', severity: '高', dueDate: '2026-11-10', timestamp: '2026-11-01 09:00' },
  { site: '示範工地 B', area: '1F', item: '臨時用電', desc: '電線破損', inspector: '陳大華', status: '已改善', severity: '中', dueDate: '2026-11-30', timestamp: '2026-11-02 10:00' },
  { site: '示範工地 A', area: 'RF', item: '環境衛生', desc: '廢料堆置', inspector: '王小明', status: '待改善', severity: '低', dueDate: '2026-12-01', timestamp: '2026-11-03 11:00' },
];

check('無篩選時回傳全部', () => {
  assert.strictEqual(HC.filterRecords(rows, {}).length, 3);
});

check('關鍵字比對工地', () => {
  assert.strictEqual(HC.filterRecords(rows, { keyword: '工地 A' }).length, 2);
});

check('關鍵字比對檢查項目', () => {
  assert.strictEqual(HC.filterRecords(rows, { keyword: '用電' }).length, 1);
});

check('關鍵字比對巡檢人', () => {
  assert.strictEqual(HC.filterRecords(rows, { keyword: '王小明' }).length, 2);
});

check('關鍵字忽略空白與大小寫', () => {
  assert.strictEqual(HC.filterRecords(rows, { keyword: ' 王 小明 ' }).length, 2);
});

check('狀態篩選：待改善', () => {
  assert.strictEqual(HC.filterRecords(rows, { status: '待改善' }).length, 2);
});

check('狀態篩選：已逾期', () => {
  const overdue = HC.filterRecords(rows, { status: 'overdue' }, '2026-11-20');
  assert.strictEqual(overdue.length, 1);
  assert.strictEqual(overdue[0].site, '示範工地 A');
});

check('嚴重度篩選', () => {
  assert.strictEqual(HC.filterRecords(rows, { severity: '中' }).length, 1);
});

check('多重條件同時套用', () => {
  assert.strictEqual(HC.filterRecords(rows, { keyword: '工地 A', status: '待改善', severity: '低' }, '2026-11-20').length, 1);
});

check('找不到時回傳空陣列', () => {
  assert.deepStrictEqual(HC.filterRecords(rows, { keyword: '不存在的工地' }), []);
});

check('非陣列輸入不會爆', () => {
  assert.deepStrictEqual(HC.filterRecords(null, {}), []);
});

// ── CSV ────────────────────────────────────────────────
check('CSV 有表頭', () => {
  const csv = HC.toCsv([]);
  assert.strictEqual(csv.split('\r\n')[0], HC.CSV_HEADERS.join(','));
});

check('CSV 每筆一列', () => {
  const csv = HC.toCsv(rows);
  assert.strictEqual(csv.split('\r\n').length, 4);
});

check('CSV 逗號與引號會轉義', () => {
  assert.strictEqual(HC.csvEscape('a,b'), '"a,b"');
  assert.strictEqual(HC.csvEscape('say "hi"'), '"say ""hi"""');
});

check('CSV 換行會轉義', () => {
  assert.strictEqual(HC.csvEscape('line1\nline2'), '"line1\nline2"');
});

check('CSV 空值變成空字串', () => {
  assert.strictEqual(HC.csvEscape(null), '');
  assert.strictEqual(HC.csvEscape(undefined), '');
});

check('CSV 內容包含工地與說明', () => {
  const csv = HC.toCsv([rows[0]]);
  assert.ok(csv.includes('示範工地 A'));
  assert.ok(csv.includes('開口未設護欄'));
});

// ── 結果 ───────────────────────────────────────────────
console.log(`\n通過 ${pass} 項，失敗 ${failures.length} 項`);
if (failures.length) {
  failures.forEach((f) => console.log('  ✗ ' + f));
  process.exit(1);
}
console.log('全部通過 ✓');


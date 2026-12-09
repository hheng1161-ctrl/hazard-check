/**
 * 本機後端 API 測試（node:test，不需額外套件）
 *
 * 執行：node --test tests/server.test.cjs
 */
'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const { createServer } = require('../server/server.js');

let server;
let db;
let base;
let dir;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'hazard-'));
  const created = createServer({ dbPath: join(dir, 'test.db') });
  server = created.server;
  db = created.db;
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  try { db.close(); } catch {}
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
});

const get = path => fetch(base + path).then(r => r.json());
const post = (body, raw = false) =>
  fetch(base + '/api', {
    method: 'POST',
    headers: { 'content-type': raw ? 'text/plain;charset=utf-8' : 'application/json' },
    body: JSON.stringify(body),
  }).then(async r => ({ status: r.status, body: await r.json() }));

test('info 回傳總筆數', async () => {
  const data = await get('/api?action=info');
  assert.equal(data.ok, true);
  assert.equal(data.total, 5);
});

test('list 回傳 5 筆與統計', async () => {
  const data = await get('/api?action=list&limit=20');
  assert.equal(data.ok, true);
  assert.equal(data.items.length, 5);
  assert.equal(data.stats.total, 5);
  assert.equal(data.stats.open, 3);
  assert.equal(data.stats.highOpen, 2);
});

test('list 依時間新到舊排序', async () => {
  const { items } = await get('/api?action=list');
  for (let i = 1; i < items.length; i += 1) {
    assert.ok(items[i - 1].timestamp >= items[i].timestamp);
  }
});

test('limit 會被夾在 1..100', async () => {
  const two = await get('/api?action=list&limit=2');
  assert.equal(two.items.length, 2);
  const big = await get('/api?action=list&limit=9999');
  assert.equal(big.items.length, 5);
});

test('新增記錄（text/plain，模擬 GAS 的簡單請求）', async () => {
  const res = await post({
    site: '示範工地 D',
    area: '2F',
    item: '感電與臨時用電',
    severity: '中',
    desc: '臨時電盤未上鎖',
    dueDate: '2026-12-20',
    inspector: '測試人員',
  }, true);

  assert.equal(res.status, 201);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.count, 6);

  const after = await get('/api?action=list');
  assert.equal(after.items[0].site, '示範工地 D');
});

test('缺必填欄位會被擋（400）', async () => {
  const res = await post({ site: '只有工地' });
  assert.equal(res.status, 400);
  assert.match(res.body.message, /缺少必填欄位/);
});

test('嚴重度不合法會被擋（400）', async () => {
  const res = await post({
    site: 'A', area: 'B', item: 'C', severity: '超高', desc: 'D', inspector: 'E',
  });
  assert.equal(res.status, 400);
});

test('狀態更新成功', async () => {
  const list = await get('/api?action=list');
  const target = list.items.find(i => i.status === '待改善');

  const res = await post({ action: 'status', row: target._row, timestamp: target.timestamp, status: '已改善' });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);

  const after = await get('/api?action=list');
  const updated = after.items.find(i => i._row === target._row);
  assert.equal(updated.status, '已改善');
  assert.equal(after.stats.open, list.stats.open - 1);
});

test('時間戳不符會回 409（樂觀鎖）', async () => {
  const list = await get('/api?action=list');
  const target = list.items.find(i => i.status === '待改善');

  const res = await post({ action: 'status', row: target._row, timestamp: '2000-01-01 00:00:00', status: '已改善' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, 'CONFLICT');
});

test('不存在的列號回 404', async () => {
  const res = await post({ action: 'status', row: 999999, timestamp: 'x', status: '已改善' });
  assert.equal(res.status, 404);
});

test('未知 action 回 400', async () => {
  const data = await get('/api?action=whatever');
  assert.equal(data.ok, false);
});

test('首頁與靜態資源可取得', async () => {
  const html = await fetch(base + '/');
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type'), /text\/html/);

  const css = await fetch(base + '/assets/css/style.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
});

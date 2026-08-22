/* ============================================================
   js/board.js —— 群聊看板：三态状态机 + 五种导入 + 预览 + 看板渲染
   状态：import（导入）→ preview（预览确认）→ board（看板+统计）
   导入：JSON 直导（WeChatDataAnalysis 导出，格式三）/ 上传 txt·csv / 粘贴 JSON 或文本 / 演示数据
   隐私：聊天记录只在内存中处理，绝不写入 localStorage（设计文档 §9-3）
   安全：用户内容一律 textContent/createElement 渲染，无 innerHTML 拼接（设计文档 §9-4）
   ============================================================ */

import { q, qa, el, fmtClock, timeToMs } from './main.js';
import { parseAll } from './parser.js';
import { classify, CATS, CAT_ORDER } from './classifier.js';
import { computeStats } from './stats.js';

const PAGE_BATCH = 200;   // 分页渲染：每批条数（审查意见 §7-2）
const FORMAT_NAMES = { txt: '文本(txt)', csv: 'CSV', json: 'JSON(微信导出)', unknown: '未识别(纯文本)' };

/* ---------------- 状态 ---------------- */
let phase = 'import';     // import | preview | board
let parseResult = null;   // parseAll 结果（仅内存）
let messages = [];        // 已分类消息
let stats = null;         // 统计结果
let activeCat = 'all';    // 当前分类 tab
let query = '';           // 搜索词
let chatExpanded = false; // 闲聊折叠状态（搜索清空后还原，审查意见 §5）
let visibleLimit = PAGE_BATCH;

function setPhase(p) {
  phase = p;
  q('#state-import').classList.toggle('hidden', p !== 'import');
  q('#state-preview').classList.toggle('hidden', p !== 'preview');
  q('#state-board').classList.toggle('hidden', p !== 'board');
}

/* ---------------- 导入五路（统一走 parseAll 自动识别） ---------------- */

function goParse(input) {
  try {
    parseResult = parseAll(input);
    // JSON schema 校验失败：明确中文提示（需求文档 §3，不静默失败），留在导入态
    if (parseResult.error) { alert('解析失败：' + parseResult.error); return; }
    renderPreview();
    setPhase('preview');
  } catch (e) {
    alert('解析失败：' + e.message);
  }
}

function setupImport() {
  // ① 演示数据（txt）
  q('#btnDemo').addEventListener('click', () => {
    fetch('demo/demo-chat.txt')
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then((t) => goParse(t))
      .catch((e) => alert('演示数据加载失败：' + e.message + '\n请用本地服务器打开（python -m http.server），file:// 下浏览器会拦截 fetch 请求'));
  });
  // ①′ JSON 演示数据（格式三直导，需求文档 §2）
  q('#btnDemoJson').addEventListener('click', () => {
    fetch('demo/demo-chat.json')
      .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then((t) => goParse(t))
      .catch((e) => alert('JSON 演示数据加载失败：' + e.message + '\n请用本地服务器打开（python -m http.server），file:// 下浏览器会拦截 fetch 请求'));
  });
  // ② 上传文件（.json/.txt/.csv；ArrayBuffer → decode 统一处理编码，设计文档 §9-2）
  q('#btnFile').addEventListener('click', () => q('#fileInput').click());
  q('#fileInput').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const buf = await f.arrayBuffer();
      goParse(buf);
    } catch (err) {
      alert('读取文件失败：' + err.message);
    }
    e.target.value = '';
  });
  // ③ 粘贴文本（txt/csv/json 自动识别）
  q('#btnParse').addEventListener('click', () => {
    const v = q('#pasteArea').value.trim();
    if (!v) { alert('请先粘贴聊天记录'); return; }
    goParse(v);
  });
  // 预览态：确认 / 返回
  q('#btnConfirm').addEventListener('click', enterBoard);
  q('#btnBack').addEventListener('click', () => setPhase('import'));
  // 看板态：重新导入（数据仅内存，换数据入口，审查意见 §5）
  q('#btnReimport').addEventListener('click', () => {
    messages = [];
    stats = null;
    parseResult = null;
    setPhase('import');
  });
}

/* ---------------- 预览态 ---------------- */

function renderPreview() {
  const p = parseResult;
  q('#pvTotal').textContent = String(p.preview.total);
  q('#pvOk').textContent = String(p.preview.ok);
  q('#pvFail').textContent = String(p.preview.fail);

  // 格式/编码角标
  const meta = q('#pvMeta');
  meta.replaceChildren();
  meta.appendChild(el('span', { class: 'badge', text: `格式：${FORMAT_NAMES[p.format]}` }));
  meta.appendChild(el('span', { class: 'badge', text: `编码：${p.encoding}` }));
  if (p.chatName) meta.appendChild(el('span', { class: 'badge', text: `群聊：${p.chatName}` }));
  if (p.preview.merged > 0) meta.appendChild(el('span', { class: 'badge', text: `跨行续接 ${p.preview.merged} 行已合并` }));

  // 警告：未知格式 / GBK
  const warn = q('#pvWarn');
  warn.classList.remove('hidden');
  warn.replaceChildren();
  if (p.format === 'unknown') {
    warn.appendChild(document.createTextNode('⚠ 未识别为聊天记录格式，已按纯文本导入（发送者记为「未知」）。可点击「重新导入」换一种格式试试。'));
  } else if (p.encoding === 'gbk') {
    warn.appendChild(document.createTextNode('ℹ 检测到 GBK 编码（常见于 Windows 导出的中文文件），已自动解码。'));
  } else {
    warn.classList.add('hidden');
  }

  // 预览表格（前 20 条）
  const tbody = q('#pvTable');
  tbody.replaceChildren();
  for (const m of p.preview.sample) {
    const tr = el('tr');
    tr.appendChild(el('td', { text: m.time || '未标注' }));
    tr.appendChild(el('td', { text: m.sender || '未知' }));
    tr.appendChild(el('td', { class: 'pv-content', text: shorten(m.content, 60) }));
    tbody.appendChild(tr);
  }

  // 失败行 + 下载清单（需求文档 §3：失败明细可下载，审查意见 §1）
  const fb = q('#pvFailBox');
  fb.replaceChildren();
  if (p.failed.length > 0) {
    fb.classList.remove('hidden');
    fb.appendChild(el('h3', { text: `失败行（${p.failed.length} 条，已跳过，不影响其他消息）` }));
    const ul = el('ul', { class: 'fail-list' });
    for (const f of p.failed.slice(0, 50)) {
      ul.appendChild(el('li', { text: `${f.reason}：${shorten(f.raw, 60)}` }));
    }
    if (p.failed.length > 50) ul.appendChild(el('li', { text: `…… 还有 ${p.failed.length - 50} 条` }));
    fb.appendChild(ul);
    fb.appendChild(el('button', { class: 'btn btn-sm', onclick: downloadFailed, text: '⬇ 下载失败清单' }));
  } else {
    fb.classList.add('hidden');
  }
}

function downloadFailed() {
  const lines = parseResult.failed.map((f) => `${f.reason}\t${f.raw}`).join('\n');
  downloadBlob('szu-failed-lines.txt', '# 未解析行（原因\t原文）\n' + lines, 'text/plain;charset=utf-8');
}

/* ---------------- 进入看板 ---------------- */

function enterBoard() {
  messages = classify(parseResult.messages);  // 原地附加 category + reasons
  stats = computeStats(messages);
  activeCat = 'all';
  query = '';
  chatExpanded = false;
  visibleLimit = PAGE_BATCH;
  q('#searchBox').value = '';
  setPhase('board');    // 先显示再渲染：canvas 需可见才能量到宽高（避免 0 尺寸画布）
  renderBoard();
}

function renderBoard() {
  renderOverview();
  renderTabs();
  renderList();
  renderCharts();
}

/* ---------------- 概览条 ---------------- */

function renderOverview() {
  const ov = q('#overview');
  ov.replaceChildren();
  const days = stats.dateRange.days > 0 ? `${stats.dateRange.days}天` : '—';
  const items = [
    ['总消息', String(stats.total), false],
    ['重要信息', String(stats.importantCount), true],
    ['参与人数', String(stats.senders), false],
    ['时间范围', days, false],
  ];
  for (const [label, val, hot] of items) {
    ov.appendChild(el('div', { class: 'stat' }, [el('b', { class: hot ? 'hot' : '', text: val }), el('span', { text: label })]));
  }
}

/* ---------------- 分类 tab（带计数角标） ---------------- */

function renderTabs() {
  const tabs = q('#catTabs');
  tabs.replaceChildren();
  const counts = {};
  for (const k of CAT_ORDER) counts[k] = 0;
  for (const m of messages) counts[m.category] = (counts[m.category] || 0) + 1;

  const defs = [['all', '全部'], ...CAT_ORDER.map((k) => [k, CATS[k]])];
  for (const [key, label] of defs) {
    const n = key === 'all' ? messages.length : counts[key] || 0;
    const btn = el('button', {
      class: 'tab' + (key === activeCat ? ' active' : ''),
      dataset: { cat: key },
      onclick: () => { activeCat = key; chatExpanded = key === 'chat'; visibleLimit = PAGE_BATCH; renderTabs(); renderList(); },
    });
    btn.appendChild(el('span', { text: label }));
    btn.appendChild(el('span', { class: 'badge', text: String(n) }));
    tabs.appendChild(btn);
  }
}

/* ---------------- 消息列表（置顶/折叠/搜索/分页/分类依据） ---------------- */

function renderList() {
  const box = q('#msgList');
  box.replaceChildren();
  const kw = query.trim().toLowerCase();
  const isNick = kw.startsWith('@');
  const nick = isNick ? kw.slice(1) : '';

  let pool;
  if (kw) {
    // 搜索时全部类别均可命中（含折叠闲聊），审查意见 §5
    pool = messages.filter((m) =>
      isNick
        ? (m.sender || '').toLowerCase().includes(nick)
        : ((m.content || '') + ' ' + (m.raw || '')).toLowerCase().includes(kw));
  } else if (activeCat === 'all') {
    pool = messages.slice();
  } else {
    pool = messages.filter((m) => m.category === activeCat);
  }
  if (pool.length === 0) {
    box.appendChild(el('p', { class: 'msg-empty', text: '没有匹配的消息' }));
    return;
  }

  // 排序：重要通知置顶（时间倒序），其余时间倒序（设计文档 §6）
  const sorted = pool.slice().sort((a, b) => {
    const aTop = a.category === 'notice' ? 0 : 1;
    const bTop = b.category === 'notice' ? 0 : 1;
    if (aTop !== bTop) return aTop - bTop;
    return timeToMs(b.time) - timeToMs(a.time);
  });

  // 闲聊折叠：无搜索词且（全部/闲聊 tab）时折叠成一组
  const chatMsgs = sorted.filter((m) => m.category === 'chat');
  const restMsgs = sorted.filter((m) => m.category !== 'chat');
  const collapseChat = !kw && (activeCat === 'all' || activeCat === 'chat') && chatMsgs.length > 0 && !chatExpanded;

  const display = collapseChat ? restMsgs : sorted;
  const slice = display.slice(0, visibleLimit);
  for (const m of slice) box.appendChild(msgCard(m));

  if (collapseChat) {
    const wrap = el('div', { class: 'card collapsed-chat' });
    wrap.appendChild(el('button', {
      class: 'btn btn-sm btn-ghost',
      text: `💬 日常闲聊 · ${chatMsgs.length} 条（已折叠，点击展开）`,
      onclick: () => { chatExpanded = true; renderList(); },
    }));
    box.appendChild(wrap);
  }

  // 分页：加载更多（审查意见 §7-2）
  if (display.length > visibleLimit) {
    const row = el('div', { class: 'load-more-row' });
    row.appendChild(el('button', {
      class: 'btn btn-sm',
      text: `加载更多（剩余 ${display.length - visibleLimit} 条）`,
      onclick: () => { visibleLimit += PAGE_BATCH; renderList(); },
    }));
    box.appendChild(row);
  }
}

/** 单条消息卡片（XSS 安全：全部 textContent） */
function msgCard(m) {
  const card = el('article', { class: 'card msg', dataset: { cat: m.category } });
  const top = el('div', { class: 'msg-top' });
  top.appendChild(el('span', { class: `tag tag-${m.category}`, text: CATS[m.category] || m.category }));
  top.appendChild(el('span', { class: 'meta', text: `${fmtClock(m.time)} · ${m.sender || '未知'}` }));
  card.appendChild(top);

  const content = el('p', { class: 'content clamp3', text: m.content || '(空)' });
  if ((m.content || '').length > 80) {
    content.title = '点击展开/收起全文';
    card.appendChild(content);
  } else {
    content.classList.remove('clamp3');
    card.appendChild(content);
  }

  // 分类依据（可解释、可演示，设计文档 §4）
  const why = el('details', { class: 'why' });
  why.appendChild(el('summary', { text: '分类依据' }));
  const ul = el('ul');
  for (const r of m.reasons || []) ul.appendChild(el('li', { text: r }));
  why.appendChild(ul);
  card.appendChild(why);
  return card;
}

function setupListEvents() {
  q('#msgList').addEventListener('click', (e) => {
    // 长文点击展开/收起
    const p = e.target.closest('.content');
    if (p && p.classList.contains('clamp3')) {
      p.classList.toggle('expanded');
    }
  });
  // 搜索实时过滤（@昵称 按发送者）
  q('#searchBox').addEventListener('input', (e) => {
    query = e.target.value;
    visibleLimit = PAGE_BATCH;
    renderList();
  });
}

/* ---------------- 统计图表（Canvas + CSS，零依赖） ---------------- */

function renderCharts() {
  drawTrend();
  renderHourly();
  renderCloud();
  renderSenders();
}

/** 消息量趋势：Canvas 柱状图（DPR 适配 + mousemove tooltip，设计文档 §9-6、审查意见 §6） */
let trendData = null;
function drawTrend() {
  const canvas = q('#trend');
  const tip = q('#trendTip');
  const perDay = stats.perDay;
  trendData = perDay;

  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 600;
  const h = canvas.clientHeight || 180;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  if (perDay.length === 0) {
    ctx.fillStyle = '#94A3B8';
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('无时间数据', w / 2, h / 2);
    return;
  }

  const max = Math.max(...perDay.map((d) => d.count), 1);
  const padL = 12, padR = 12, padT = 22, padB = 24;
  const bw = (w - padL - padR) / perDay.length;
  // 标签抽稀：>12 天时每 5 个显示一个，避免重叠（审查意见2 §2-2）
  const thin = perDay.length > 12 ? 5 : 1;
  perDay.forEach((d, i) => {
    const bh = (d.count / max) * (h - padT - padB);
    const x = padL + i * bw + bw * 0.15;
    const y = h - padB - bh;
    ctx.fillStyle = '#2563EB';
    ctx.fillRect(x, y, bw * 0.7, bh);
    ctx.fillStyle = '#0F172A';
    ctx.font = '11px sans-serif';
    ctx.textAlign = 'center';
    // 柱顶数值：天数 ≤15 才标注（设计文档 §3 图表 1）
    if (perDay.length <= 15) ctx.fillText(String(d.count), padL + i * bw + bw / 2, Math.max(y - 4, 10));
    ctx.fillStyle = '#64748B';
    if (i % thin === 0) ctx.fillText(d.date.slice(5), padL + i * bw + bw / 2, h - 8);
  });

  // mousemove 最近点 tooltip（canvas 内 title 无效，审查意见 §6）
  canvas.onmousemove = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const i = Math.floor((x - padL) / bw);
    if (i >= 0 && i < perDay.length) {
      const d = perDay[i];
      tip.textContent = `${d.date} · ${d.count} 条`;
      tip.style.left = Math.min(Math.max(x + 12, 0), rect.width - 120) + 'px';
      tip.style.top = Math.max(e.clientY - rect.top - 30, 0) + 'px';
      tip.classList.add('show');
    } else {
      tip.classList.remove('show');
    }
  };
  canvas.onmouseleave = () => tip.classList.remove('show');
}

/** 活跃时段：CSS 横向条形图（24 小时） */
function renderHourly() {
  const box = q('#hourlyChart');
  box.replaceChildren();
  const max = Math.max(...stats.hourly, 1);
  if (stats.untimed > 0) {
    box.appendChild(el('p', { class: 'hint', text: `另有 ${stats.untimed} 条消息无时间（归入「未标注」，未计入）` }));
  }
  for (let h = 0; h < 24; h++) {
    const row = el('div', { class: 'hbar' });
    row.appendChild(el('span', { class: 'hbar-label', text: `${String(h).padStart(2, '0')}:00` }));
    const track = el('span', { class: 'hbar-track' });
    const fill = el('span', { class: 'hbar-fill', title: `${String(h).padStart(2, '0')}:00 · ${stats.hourly[h]} 条` });
    fill.style.width = `${stats.hourly[h] > 0 ? Math.max((stats.hourly[h] / max) * 100, 1.5) : 0}%`;
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(el('span', { class: 'hbar-val', text: String(stats.hourly[h]) }));
    box.appendChild(row);
  }
}

/** 高频词 Top20：字号/颜色分 3 级 */
function renderCloud() {
  const box = q('#cloudChart');
  box.replaceChildren();
  if (stats.topWords.length === 0) {
    box.appendChild(el('p', { class: 'hint', text: '暂无词汇数据' }));
    return;
  }
  const max = stats.topWords[0].count;
  const colors = ['#2563EB', '#0EA5E9', '#10B981', '#8B5CF6', '#F59E0B'];
  stats.topWords.forEach((w, i) => {
    const size = w.count >= max * 0.6 ? 26 : w.count >= max * 0.3 ? 19 : 13;
    const span = el('span', { class: 'word', title: `${w.key} · ${w.count} 次`, text: w.key });
    span.style.fontSize = size + 'px';
    span.style.color = colors[i % colors.length];
    box.appendChild(span);
  });
}

/** 成员发言排行 Top10：CSS 横向条形图 */
function renderSenders() {
  const box = q('#senderChart');
  box.replaceChildren();
  if (stats.topSenders.length === 0) {
    box.appendChild(el('p', { class: 'hint', text: '暂无数据' }));
    return;
  }
  const max = Math.max(...stats.topSenders.map((s) => s.count), 1);
  for (const s of stats.topSenders) {
    const row = el('div', { class: 'hbar' });
    row.appendChild(el('span', { class: 'hbar-label', title: s.key, text: s.key }));
    const track = el('span', { class: 'hbar-track' });
    const fill = el('span', { class: 'hbar-fill', title: `${s.key} · ${s.count} 条` });
    fill.style.width = `${Math.max((s.count / max) * 100, 2)}%`;
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(el('span', { class: 'hbar-val', text: String(s.count) }));
    box.appendChild(row);
  }
}

/* ---------------- 导出 / 下载工具 ---------------- */

function downloadBlob(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 导出分类结果 JSON（需求文档 §2 P1，审查意见 §1） */
function exportJson() {
  const data = {
    exportedAt: new Date().toISOString(),
    total: messages.length,
    note: '本文件由「深大新生生存指南」群聊看板在本地导出，包含分类与统计结果。',
    stats: stats,
    messages: messages,
  };
  downloadBlob('szu-board-classified.json', JSON.stringify(data, null, 2), 'application/json');
}

function shorten(s, n) {
  const str = String(s || '');
  return str.length > n ? str.slice(0, n) + '…' : str;
}

/* ---------------- 初始化 ---------------- */

function setupResize() {
  let timer = null;
  window.addEventListener('resize', () => {
    if (phase !== 'board') return;
    clearTimeout(timer);
    timer = setTimeout(() => { if (phase === 'board') drawTrend(); }, 150); // 防抖重绘（设计文档 §9-6）
  });
}

function init() {
  setupImport();
  setupListEvents();
  q('#btnExport').addEventListener('click', exportJson);
  setupResize();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

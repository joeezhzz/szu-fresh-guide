/* ============================================================
   js/guide.js —— 新生指南：栏目渲染 + 搜索过滤 + 三阶段 Checklist
   数据源：data/guide.json（内容与代码分离）
   Checklist：localStorage key 'szu-checklist-v1'，值 {条目id: true}，
   只存打勾进度，绝不存聊天内容（需求文档 §8）
   ============================================================ */

import { q, qa, el } from './main.js';

const CHECK_KEY = 'szu-checklist-v1';

/** 三阶段 Checklist 条目（结合小红书真实新生经验，共 26 条） */
const CHECK_STAGES = [
  {
    id: 'pre',
    title: '入学前',
    items: [
      '确认录取通知与报到要求',
      '激活统一身份认证（账号密码存手机）',
      '下载企业微信',
      '完成网上报到预登记',
      '提交宿舍申请（8月下旬学工系统，不申请不分配！）',
      '缴学费住宿费',
      '备齐证件（录取通知书、身份证、证件照、团员档案）',
      '提前办好中国银行卡',
      '备考英语分级测试（成绩影响分班）',
      '准备军训防晒用品与生活用品',
    ],
  },
  {
    id: 'in',
    title: '入学当天',
    items: [
      '报到点交材料',
      '领取校园卡与宿舍钥匙',
      '圈存机激活校园卡（充值后必做）',
      '激活热水卡（实验食堂/信息中心）',
      '办理入住（异性家长不能进宿舍楼）',
      '熟悉宿舍→食堂→快递点路线',
      '加入班级群与新生群',
      '给家人报平安',
    ],
  },
  {
    id: 'post',
    title: '开学后',
    items: [
      '参加英语水平测试（9/8，影响分班）',
      '参加入学教育与体格复查（9/6–9/9）',
      '军训准备（9/10–9/23 校内夏训）',
      '完成选课（关注预选/正选时间节点）',
      '激活校园网（登录用校园卡号）',
      '开通图书馆借阅',
      '参加社团招新面试',
      '备份课表与重要群消息',
    ],
  },
];

let DATA = [];        // guide.json 栏目数据
let activeId = null;  // 当前展开的栏目 id

/* ---------------- 数据加载与卡片网格 ---------------- */

async function loadData() {
  const grid = q('#catGrid');
  try {
    const res = await fetch('data/guide.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    DATA = await res.json();
  } catch (e) {
    grid.appendChild(el('p', { class: 'hint', text: `栏目加载失败：${e.message}（请用本地服务器打开，file:// 下浏览器会拦截 fetch）` }));
    return;
  }
  renderGrid();
  // 支持从首页跳转 guide.html#id
  if (location.hash) openCategory(location.hash.slice(1));
}

/** 卡片网格 */
function renderGrid() {
  const grid = q('#catGrid');
  grid.replaceChildren();
  for (const cat of DATA) {
    const card = el('article', {
      class: 'card shortcut' + (cat.id === activeId ? ' active' : ''),
      dataset: { id: cat.id },
      onclick: () => openCategory(cat.id),
    });
    card.appendChild(el('div', { class: 'shortcut-emoji', text: cat.emoji }));
    card.appendChild(el('h3', { text: cat.title }));
    card.appendChild(el('p', { text: cat.intro }));
    const tags = el('div', { class: 'tags' });
    for (const t of cat.tags) tags.appendChild(el('span', { class: 'tag', text: t }));
    card.appendChild(tags);
    grid.appendChild(card);
  }
}

/* ---------------- 栏目详情 ---------------- */

function openCategory(id) {
  activeId = id;
  // 搜索进行中不重绘网格（否则会抹掉过滤结果，过滤由 applyFilter 管理）
  if (!q('#guideSearch').value.trim()) renderGrid();
  const detail = q('#detailArea');
  detail.replaceChildren();

  const cat = DATA.find((c) => c.id === id);
  if (!cat) return;

  const box = el('div', { class: 'card' });
  // 返回按钮（设计文档 §2：深链 + 返回键）
  box.appendChild(el('button', {
    class: 'btn btn-sm btn-ghost back-btn',
    text: '← 返回栏目',
    onclick: () => { try { history.back(); } catch (e) { /* 忽略 */ } },
  }));
  box.appendChild(el('h2', { text: `${cat.emoji} ${cat.title}` }));
  const tags = el('div', { class: 'detail-tags tags' });
  for (const t of cat.tags) tags.appendChild(el('span', { class: 'tag', text: t }));
  box.appendChild(tags);
  box.appendChild(el('p', { class: 'detail-intro', text: cat.intro }));
  for (const s of cat.sections) {
    const sec = el('div', { class: 'detail-section' });
    sec.appendChild(el('h3', { text: s.h }));
    for (const para of String(s.p || '').split('\n')) {
      if (para.trim()) sec.appendChild(el('p', { text: para }));
    }
    box.appendChild(sec);
  }
  detail.appendChild(box);
  detail.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // 更新 URL hash（产生历史记录，浏览器返回键可回退到栏目网格；审查意见2 §2-5）
  try { location.hash = id; } catch (e) { /* 忽略 */ }
}

/* hash 变化（返回键/手动改地址）：空 hash → 回栏目网格，有 hash → 打开对应栏目 */
window.addEventListener('hashchange', () => {
  const h = location.hash.slice(1);
  if (h && h !== activeId) {
    openCategory(h);
  } else if (!h && activeId) {
    activeId = null;
    renderGrid();
    q('#detailArea').replaceChildren();
    const kw = q('#guideSearch').value.trim();
    if (kw) applyFilter(kw); // 搜索态下重绘后恢复过滤
  }
});

/* ---------------- 搜索过滤（标题+标签+正文实时匹配） ---------------- */

function setupSearch() {
  const input = q('#guideSearch');
  input.addEventListener('input', () => {
    const kw = input.value.trim().toLowerCase();
    const detail = q('#detailArea');
    if (!kw) {
      renderGrid();
      if (activeId) openCategory(activeId);
      else detail.replaceChildren();
      return;
    }
    renderGrid();       // 重绘后统一应用过滤（避免 openCategory 内部重绘抹掉结果）
    applyFilter(kw);
    const current = activeId ? DATA.find((c) => c.id === activeId) : null;
    if (current && matchCategory(current, kw)) {
      openCategory(current.id);
    } else {
      detail.replaceChildren();
      detail.appendChild(el('p', { class: 'detail-empty', text: '当前栏目无匹配内容，请在卡片网格中选择其他栏目（输入框为空时恢复全部）' }));
    }
  });
}

/** 栏目是否命中关键词（标题 + 标签 + 简介 + 正文） */
function matchCategory(cat, kw) {
  const hay = [cat.title, cat.intro, ...(cat.tags || []), ...(cat.sections || []).map((s) => `${s.h} ${s.p}`)]
    .join(' ').toLowerCase();
  return hay.includes(kw);
}

/** 按关键词过滤卡片网格的可见性 */
function applyFilter(kw) {
  for (const card of qa('#catGrid .shortcut')) {
    const cat = DATA.find((c) => c.id === card.dataset.id);
    card.style.display = cat && matchCategory(cat, kw) ? '' : 'none';
  }
}

/* ---------------- Checklist（三阶段，localStorage 持久化） ---------------- */

function loadChecks() {
  try {
    return JSON.parse(localStorage.getItem(CHECK_KEY)) || {};
  } catch (e) {
    return {};
  }
}

function saveChecks(checks) {
  localStorage.setItem(CHECK_KEY, JSON.stringify(checks));
}

/** 渲染整个 Checklist 区块（含总进度条） */
function renderChecklist() {
  const box = q('#checklist');
  box.replaceChildren();
  const checks = loadChecks();

  // 头部：标题 + 总进度 + 一键重置
  const head = el('div', { class: 'checklist-head' });
  head.appendChild(el('h2', { text: '✅ 入学 Checklist' }));
  const overall = el('div', { class: 'check-overall' });
  const allIds = CHECK_STAGES.flatMap((s) => s.items.map((_, i) => `${s.id}-${i + 1}`));
  const doneCount = allIds.filter((id) => checks[id]).length;
  const overallBar = el('div', { class: 'bar' });
  overallBar.appendChild(el('i', {}));
  overallBar.querySelector('i').style.width = `${allIds.length ? Math.round((doneCount / allIds.length) * 100) : 0}%`;
  overall.appendChild(overallBar);
  overall.appendChild(el('span', { text: `${doneCount}/${allIds.length}` }));
  head.appendChild(overall);
  head.appendChild(el('button', { class: 'btn btn-sm', onclick: resetChecks, text: '一键重置' }));
  box.appendChild(head);

  // 三阶段
  const stages = el('div', { class: 'check-stages' });
  for (const stage of CHECK_STAGES) {
    const sec = el('section', { class: 'check', dataset: { stage: stage.id } });
    const ids = stage.items.map((_, i) => `${stage.id}-${i + 1}`);
    const done = ids.filter((id) => checks[id]).length;
    const title = el('h3', {}, [stage.title, el('b', { class: 'cnt', text: `${done}/${ids.length}` })]);
    sec.appendChild(title);
    const bar = el('div', { class: 'bar' });
    const fill = el('i', {});
    fill.style.width = `${ids.length ? Math.round((done / ids.length) * 100) : 0}%`;
    bar.appendChild(fill);
    sec.appendChild(bar);
    stage.items.forEach((item, i) => {
      const id = `${stage.id}-${i + 1}`;
      const label = el('label', {}, [
        el('input', { type: 'checkbox', dataset: { id }, checked: !!checks[id] }),
        el('span', { text: item }),
      ]);
      if (checks[id]) label.classList.add('checked');
      sec.appendChild(label);
    });
    stages.appendChild(sec);
  }
  box.appendChild(stages);
}

/** 打勾/取消 → 写 localStorage 并刷新进度（事件委托） */
function setupChecklistEvents() {
  q('#checklist').addEventListener('change', (e) => {
    const input = e.target;
    if (input.type !== 'checkbox' || !input.dataset.id) return;
    const checks = loadChecks();
    const id = input.dataset.id;
    if (input.checked) checks[id] = true;
    else delete checks[id];
    saveChecks(checks);
    // 勾选态样式
    input.closest('label').classList.toggle('checked', input.checked);
    renderChecklist(); // 重渲染刷新各阶段计数与进度条
  });
}

function resetChecks() {
  if (!confirm('确定要清空全部 Checklist 进度吗？此操作不可恢复。')) return;
  localStorage.removeItem(CHECK_KEY);
  renderChecklist();
}

/* ---------------- 初始化 ---------------- */

function init() {
  renderChecklist();
  setupChecklistEvents();
  setupSearch();
  loadData();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

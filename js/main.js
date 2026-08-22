/* ============================================================
   js/main.js —— 公共工具 + 导航高亮 + 首页栏目卡片
   被 guide.js / board.js 复用；不依赖其他模块（可独立运行）
   ============================================================ */

/** 轻量选择器 */
export function q(sel, root = document) { return root.querySelector(sel); }

/** 批量选择器（返回数组） */
export function qa(sel, root = document) { return [...root.querySelectorAll(sel)]; }

/**
 * 创建元素（XSS 安全：文本一律走 textContent，绝不拼接 innerHTML）
 * @param {string} tag 标签名
 * @param {object} attrs 属性（class/text/dataset/on* 事件等）
 * @param {Array|string|Node} children 子节点（字符串会作为文本节点）
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (typeof v === 'boolean') {
      // 布尔属性（checked/hidden/disabled…）：true 才设属性，false 必须移除（否则属性存在即生效）
      if (v) node.setAttribute(k, '');
      else node.removeAttribute(k);
    }
    else node.setAttribute(k, v);
  }
  const list = Array.isArray(children) ? children : [children];
  for (const c of list) {
    if (c == null || c === false) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

/** 补零到两位 */
export const pad2 = (n) => String(n).padStart(2, '0');

/**
 * 时间显示格式化：'2026-08-20 10:31:05' → '08-20 10:31'
 */
export function fmtClock(time) {
  if (!time) return '时间未知';
  const m = String(time).match(/^(\d{4})-(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})/);
  if (!m) return String(time);
  return `${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
}

/** 时间字符串 → 毫秒（排序用；缺失/非法返回 0） */
export function timeToMs(time) {
  if (!time) return 0;
  const v = Date.parse(String(time));
  return Number.isNaN(v) ? 0 : v;
}

/** 消息按时间倒序（重要通知置顶：分类 notice 排最前） */
export function sortBoard(messages) {
  return messages.slice().sort((a, b) => {
    const aTop = a.category === 'notice' ? 0 : 1;
    const bTop = b.category === 'notice' ? 0 : 1;
    if (aTop !== bTop) return aTop - bTop;
    return timeToMs(b.time) - timeToMs(a.time);
  });
}

/* ---------------- 导航高亮 ---------------- */
function initNav() {
  const page = document.body.dataset.page;
  if (!page) return;
  for (const a of qa('.nav-links a[data-nav]')) {
    a.classList.toggle('active', a.dataset.nav === page);
  }
}

/* ---------------- 首页：8 个栏目快捷入口 ---------------- */
async function renderIndexCards() {
  const grid = q('#indexCards');
  if (!grid) return;
  try {
    const res = await fetch('data/guide.json');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    for (const cat of data) {
      const card = el('a', { class: 'shortcut', href: `guide.html#${cat.id}` });
      card.appendChild(el('div', { class: 'shortcut-emoji', text: cat.emoji }));
      card.appendChild(el('h3', { text: cat.title }));
      card.appendChild(el('p', { text: cat.intro }));
      const tags = el('div', { class: 'tags' });
      for (const t of cat.tags.slice(0, 3)) tags.appendChild(el('span', { class: 'tag', text: t }));
      card.appendChild(tags);
      grid.appendChild(card);
    }
  } catch (e) {
    grid.appendChild(el('p', { class: 'hint', text: `栏目加载失败：${e.message}（请用本地服务器打开，file:// 下浏览器会拦截 fetch 请求）` }));
  }
}

function init() {
  initNav();
  if (document.body.dataset.page === 'index') renderIndexCards();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

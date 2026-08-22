/* 静态接线校验：HTML 中引用的所有元素 ID 是否在对应页面存在（纯静态检查，不依赖浏览器） */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
let fail = 0;
const check = (cond, label) => { if (cond) console.log('  ✓ ' + label); else { fail++; console.error('  ✗ ' + label); } };

// 1) 每个 js 模块引用的 #id / .class 静态选择器 → 对应 HTML 必须包含
const pages = {
  'js/main.js': 'index.html',
  'js/guide.js': 'guide.html',
  'js/board.js': 'board.html',
};
for (const [jsFile, htmlFile] of Object.entries(pages)) {
  const js = readFileSync(root + jsFile, 'utf8');
  const html = readFileSync(root + htmlFile, 'utf8');
  console.log(`\n[${jsFile} → ${htmlFile}]`);
  const ids = [...js.matchAll(/q\('#([\w-]+)'\)/g)].map((m) => m[1]);
  const uniq = [...new Set(ids)];
  for (const id of uniq) {
    check(html.includes(`id="${id}"`), `#${id} 存在于 ${htmlFile}`);
  }
}

// 2) 事件委托挂载点（guide.js 的 #checklist 已在上方校验）
console.log('\n[事件委托挂载点]');
const board = readFileSync(root + 'js/board.js', 'utf8');
for (const sel of ['#msgList', '#searchBox', '#catTabs']) {
  check(board.includes(`q('${sel}')`) || board.includes(`q("${sel}")`), `board.js 引用 ${sel}`);
}
const guide = readFileSync(root + 'js/guide.js', 'utf8');
check(guide.includes("q('#checklist')"), 'guide.js 引用 #checklist');

// 3) guide.json 结构校验
console.log('\n[data/guide.json]');
const guideData = JSON.parse(readFileSync(root + 'data/guide.json', 'utf8'));
check(guideData.length === 8, `8 个栏目（实际 ${guideData.length}）`);
const required = ['campus', 'food', 'express', 'course', 'club', 'military', 'dorm', 'admission'];
check(required.every((id) => guideData.some((c) => c.id === id)), '8 个栏目 id 齐全');
for (const cat of guideData) {
  const ok = cat.title && cat.emoji && Array.isArray(cat.tags) && cat.intro
    && Array.isArray(cat.sections) && cat.sections.length >= 2
    && cat.sections.every((s) => s.h && s.p);
  check(ok, `栏目 ${cat.id} 结构完整（${cat.sections.length} 个 section）`);
}

// 4) demo 数据校验
console.log('\n[demo/demo-chat.txt]');
const demo = readFileSync(root + 'demo/demo-chat.txt', 'utf8');
const lines = demo.split(/\r?\n/).filter((l) => l.trim());
check(lines.length >= 40 && lines.length <= 55, `约 45 行（实际 ${lines.length} 行）`);
check(lines.some((l) => l.includes('@所有人')), '含 @所有人');
check(lines.some((l) => l.includes('https://')), '含 https 链接');
check(lines.filter((l) => l.includes('[图片]')).length >= 2, '含 [图片] 占位');
check(lines.some((l) => /^\d{4}\/\d{1,2}\/\d{1,2}/.test(l)), '含斜杠日期变体');
check(lines.some((l) => {
  // 无冒号行：行首是时间戳，且时间戳后无「发送者:」分隔（注意时间戳本身含 ':'，须先剥掉）
  const rest = l.replace(/^\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\s*/, '');
  return rest && !rest.includes(':') && !rest.includes('：');
}), '含无冒号行（发送者未知）');
check(demo.includes('\n① ') && demo.includes('\n② ') && demo.includes('\n③ '), '含跨 3 行续接（①②③ 分条）');

// 5) 禁止 innerHTML 拼接用户内容
console.log('\n[XSS 检查]');
for (const f of ['js/board.js', 'js/guide.js', 'js/main.js']) {
  const js = readFileSync(root + f, 'utf8');
  const inner = [...js.matchAll(/innerHTML\s*=\s*(?!'')/g)].length; // 排除空串清空用法
  check(inner === 0, `${f} 无 innerHTML 拼接用户内容`);
}
console.log('\n静态校验 ' + (fail === 0 ? '全部通过 ✅' : `失败 ${fail} 项 ❌`));
process.exit(fail ? 1 : 0);

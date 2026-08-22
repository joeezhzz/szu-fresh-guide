/* ============================================================
   tests/smoke.mjs —— 冒烟测试：parseAll → classify → computeStats 全链路
   运行：node tests/smoke.mjs（项目 package.json 已设 "type":"module"）
   注意：parser/classifier/stats 均为纯函数模块，Node 可直接 import；
   TextDecoder 在 Node ≥11 内置，'gbk' 标签需要 full-ICU（现代 Node 默认自带）。
   ============================================================ */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAll, decodeText, normTs, splitCsvLine, mapExportedJson, normalizeTime } from '../js/parser.js';
import { classify, CATS, CAT_ORDER, RULES } from '../js/classifier.js';
import { computeStats } from '../js/stats.js';

let passed = 0;
let failed = 0;
const failures = [];

function assert(cond, label) {
  if (cond) { passed++; }
  else { failed++; failures.push(label); console.error(`  ✗ ${label}`); }
}

const demo = readFileSync(fileURLToPath(new URL('../demo/demo-chat.txt', import.meta.url)), 'utf8');

console.log('=== 1. 解析 demo/demo-chat.txt ===');
const parsed = parseAll(demo);
console.log(`  format=${parsed.format} encoding=${parsed.encoding} total=${parsed.preview.total} ok=${parsed.preview.ok} fail=${parsed.preview.fail} merged=${parsed.preview.merged}`);
assert(parsed.format === 'txt', 'demo 应识别为 txt 格式');
assert(parsed.encoding === 'utf-8', 'demo 应为 UTF-8 编码');
assert(parsed.preview.fail === 0, 'demo 不应有解析失败行');
assert(parsed.preview.merged >= 3, `跨行续接行数 ≥3（实际 ${parsed.preview.merged}）`);
assert(parsed.preview.ok >= 40, `成功消息数 ≥40（实际 ${parsed.preview.ok}）`);

// 特殊行检查：斜杠日期变体
const slashMsg = parsed.messages.find((m) => m.raw.includes('2026/8/20'));
assert(!!slashMsg, '存在斜杠日期变体行');
assert(slashMsg && slashMsg.time === '2026-08-20 10:31:05', `斜杠日期已归一补零（实际 ${slashMsg && slashMsg.time}）`);
assert(slashMsg && slashMsg.sender === '李四', '斜杠日期行发送者正确');
// 无冒号行 → 发送者"未知"
const noColon = parsed.messages.find((m) => m.sender === '未知');
assert(!!noColon && noColon.content.includes('[图片]'), '无冒号行解析为发送者"未知"');
// 跨行续接消息
const multi = parsed.messages.find((m) => m.content.includes('\n'));
assert(!!multi && multi.content.includes('①') && multi.content.includes('https://jwc.szu.edu.cn'), '跨行续接消息内容完整');
// 8 名成员齐全
const members = new Set(parsed.messages.map((m) => m.sender).filter((s) => s && s !== '未知'));
for (const name of ['群主大大', '学姐小周', '张三', '李四', '王五', '赵六', '陈七', '林同学']) {
  assert(members.has(name), `成员 ${name} 存在`);
}
console.log(`  成员(${members.size}): ${[...members].join(' ')}`);

console.log('=== 2. classify 五分类 ===');
const msgs = classify(parsed.messages);
const counts = {};
for (const m of msgs) counts[m.category] = (counts[m.category] || 0) + 1;
for (const k of CAT_ORDER) {
  assert((counts[k] || 0) >= 3, `分类 ${CATS[k]} 消息数 ≥3（实际 ${counts[k] || 0}）`); // 审查意见 §6 验收断言
}
console.log('  分类分布: ' + CAT_ORDER.map((k) => `${CATS[k]}=${counts[k] || 0}`).join(' '));
// 每条消息都有分类依据
const noReason = msgs.filter((m) => !Array.isArray(m.reasons) || m.reasons.length === 0);
assert(noReason.length === 0, '所有消息都有分类依据 reasons');
// 示例核对（需求文档 §4 示例 + 审查意见 §2）
const ex1 = msgs.find((m) => m.content.includes('荔园食堂门口集合，发放军训物资'));
assert(ex1 && ex1.category === 'notice', '「集合通知…荔园食堂…请准时到达」→ 重要通知');
const ex2 = msgs.find((m) => m.content.includes('哈哈哈哈哈笑死我了'));
assert(ex2 && ex2.category === 'chat', '「哈哈哈哈哈笑死我了」→ 日常闲聊');
const ex3 = msgs.find((m) => m.content.includes('请问选课系统几点开放'));
assert(ex3 && ex3.category === 'qa', '「请问选课系统几点开放？…」→ 问答求助');
const ex4 = msgs.find((m) => m.content.startsWith('666'));
assert(ex4 && ex4.category === 'other', '「666 我也要报名」→ 其他（平票兜底）');
const ex5 = msgs.find((m) => m.content.startsWith('收到'));
assert(ex5 && ex5.category === 'chat', '「收到」→ 日常闲聊');
// 规则表完整性：short_reply 必须为转义后的 \+1（审查意见 §2 致命①）
assert(RULES.some((r) => r.id === 'short_reply' && /\\\+1/.test(r.test.toString())), 'short_reply 规则含转义 \\+1（无裸加号语法错误）');
assert(RULES.some((r) => r.id === 'other_mark'), '存在 other_mark 规则（"其他"类非恒空）');

console.log('=== 3. computeStats ===');
const stats = computeStats(msgs);
console.log(`  total=${stats.total} important=${stats.importantCount} senders=${stats.senders} untimed=${stats.untimed} days=${stats.dateRange.days} (${stats.dateRange.start} ~ ${stats.dateRange.end})`);
assert(stats.total === msgs.length, 'total 与消息数一致');
assert(stats.importantCount === (counts.notice || 0), '重要信息数 = notice 分类数');
assert(stats.importantCount > 0, '重要通知数 > 0');
assert(stats.senders >= 8, `参与人数 ≥8（实际 ${stats.senders}）`);
assert(stats.perDay.length === 4, `按天聚合 4 天（实际 ${stats.perDay.length}）`);
assert(stats.perDay.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.date)), 'perDay 日期已补零归一');
assert(stats.hourly.length === 24 && stats.hourly.every((n) => Number.isInteger(n)), 'hourly 为长度 24 的整型数组');
assert(stats.hourly.reduce((a, b) => a + b, 0) === stats.total - stats.untimed, 'hourly 合计 = 有时间的消息数');
assert(stats.topWords.length === 20, `topWords 为 Top20（实际 ${stats.topWords.length}）`);
assert(stats.topWords.every((w) => w.count > 0 && w.key.length >= 2), 'topWords 词长≥2 且计数>0');
assert(stats.topSenders.length >= 1 && stats.topSenders.length <= 10, `topSenders 为 Top10（实际 ${stats.topSenders.length}）`);
assert(stats.topSenders.every((s) => s.key !== '未知'), 'topSenders 排除"未知"');
assert(stats.dateRange.days === 4, '时间范围为 4 天');
console.log('  topWords: ' + stats.topWords.slice(0, 10).map((w) => `${w.key}(${w.count})`).join(' '));
console.log('  topSenders: ' + stats.topSenders.map((s) => `${s.key}(${s.count})`).join(' '));

console.log('=== 4. CSV 解析 ===');
const csv = '时间,发送者,内容\n2026-08-20 10:30,张三,"明天下午三点,荔园食堂集合"\n2026-08-20 10:31,李四,收到\n';
const pc = parseAll(csv);
assert(pc.format === 'csv', 'csv 应识别为 csv 格式');
assert(pc.preview.ok === 2 && pc.preview.fail === 0, 'csv 解析 2 条全部成功');
assert(pc.messages[0].content === '明天下午三点,荔园食堂集合', 'csv 引号字段还原（含逗号内容）');
assert(pc.messages[0].time === '2026-08-20 10:30', 'csv 时间归一');
// 制表符分隔 csv
const tsv = '时间\t发送者\t内容\n2026-08-20 10:30\t张三\t内容A\n';
const pt = parseAll(tsv);
assert(pt.format === 'csv' && pt.preview.ok === 1, '制表符分隔 csv 可解析');
// splitCsvLine 引号状态机
assert(splitCsvLine('a,"b,c",d', ',').join('|') === 'a|b,c|d', 'splitCsvLine 引号状态机正确');

console.log('=== 5. 编码回退（GBK） ===');
// GBK 字节 0xA1 0xA3 = "。"：0xA1 不是合法 UTF-8 首字节，严格解码必失败 → 回退 GBK
const gbkBytes = new Uint8Array([0xA1, 0xA3, 0x41, 0x42]);
const dec = decodeText(gbkBytes);
assert(dec.encoding === 'gbk', `GBK 回退生效（encoding=${dec.encoding}）`);
assert(dec.text === '。AB', `GBK 解码内容正确（实际 ${JSON.stringify(dec.text)}）`);
// UTF-8 正常路径
const utf8Bytes = new TextEncoder().encode('你好 2026');
const dec2 = decodeText(utf8Bytes);
assert(dec2.encoding === 'utf-8' && dec2.text === '你好 2026', 'UTF-8 严格解码路径正常');
// UTF-8 BOM 剥离
const bom = new Uint8Array([0xEF, 0xBB, 0xBF, ...new TextEncoder().encode('abc')]);
assert(decodeText(bom).text === 'abc', 'UTF-8 BOM 剥离');

console.log('=== 6. 容错：未识别文本 → 纯文本导入 ===');
const junk = '这是一段没有时间戳的闲聊内容\n随便第二行\n2026-08-20 10:00 张三: 这一行带时间戳\n';
const pj = parseAll(junk);
assert(pj.format === 'unknown', '低命中率 → unknown');
assert(pj.messages.length >= 2 && pj.messages.some((m) => m.sender === '未知'), 'unknown 时纯文本导入（发送者"未知"）');
assert(pj.preview.fail === 0, '纯文本导入不产生失败行');
// 单行失败容错：txt 中混入坏行不中断（坏行须在开头才无"上一条"可续接；占比 4/5=80% ≥70% 保持 txt）
const mixed = '这是一行坏数据\n[2026-08-20 10:00] 张三: 好\n[2026-08-20 10:01] 李四: 收到\n[2026-08-20 10:02] 王五: 哈哈\n[2026-08-20 10:03] 赵六: 666\n';
const pm = parseAll(mixed);
assert(pm.format === 'txt' && pm.preview.ok === 4 && pm.preview.fail === 1, 'txt 坏行跳过不中断整体解析');

console.log('=== 7. JSON 直导（demo/demo-chat.json，格式三） ===');
const demoJson = readFileSync(fileURLToPath(new URL('../demo/demo-chat.json', import.meta.url)), 'utf8');
const pj2 = parseAll(demoJson);
console.log(`  format=${pj2.format} encoding=${pj2.encoding} total=${pj2.preview.total} ok=${pj2.preview.ok} fail=${pj2.preview.fail} chatName=${pj2.chatName}`);
assert(pj2.format === 'json', 'JSON 应识别为 json 格式');
assert(pj2.encoding === 'utf-8', 'JSON 应为 UTF-8 编码');
assert(pj2.preview.total === 43 && pj2.preview.ok === 43 && pj2.preview.fail === 0, 'JSON 43 条全部成功（与 txt 同源）');
assert(pj2.error === undefined, '合法 JSON 无 error');
assert(pj2.chatName === '2026级物光新生群', 'chatName 透传');
// 时间归一（demo 刻意混用多种格式：ISO T 分隔 / 斜杠日期带秒 / ISO 带时区）
assert(pj2.messages.find((m) => m.content === '收到').time === '2026-08-18 09:01', 'ISO T 分隔时间已归一');
assert(pj2.messages.find((m) => m.content === '请问在哪栋楼？').time === '2026-08-20 10:31', '斜杠日期带秒已补零去秒');
assert(pj2.messages.find((m) => m.content.includes('①')).time === '2026-08-21 10:00', 'ISO 时间（跨行续接消息）已归一');
assert(pj2.messages[pj2.messages.length - 1].time === '2026-08-21 09:00', 'ISO 带时区后缀取墙钟归一');
// 非 text 类型占位符：type=image → content 置 [图片]，仍参与分类
const imgMsgs = pj2.messages.filter((m) => m.type === 'image');
assert(imgMsgs.length >= 1 && imgMsgs.every((m) => m.content === '[图片]'), '图片消息 content 置占位符 [图片]');
// 与 txt 版五分类分布完全一致（期望：通知9/招募6/问答8/闲聊16/其他4，已实测一致）
const mj = classify(pj2.messages);
const cj = {};
for (const m of mj) cj[m.category] = (cj[m.category] || 0) + 1;
console.log('  JSON 分类分布: ' + CAT_ORDER.map((k) => `${CATS[k]}=${cj[k] || 0}`).join(' '));
assert(JSON.stringify(cj) === JSON.stringify(counts), `JSON 分类分布与 txt 一致（实际 ${JSON.stringify(cj)}）`);
assert(cj.notice === 9 && cj.recruit === 6 && cj.qa === 8 && cj.chat === 16 && cj.other === 4, '五分类分布 = 通知9/招募6/问答8/闲聊16/其他4');
// 统计与 txt 版一致（同一批消息，仅时间格式不同）
const sj = computeStats(mj);
assert(sj.total === stats.total && sj.perDay.length === 4 && sj.dateRange.days === 4, 'JSON 版统计：4 天 / 总数一致');
assert(JSON.stringify(sj) === JSON.stringify(stats), 'JSON 版统计结果与 txt 版逐字段一致');

console.log('=== 8. mapExportedJson schema 校验与字段适配 ===');
const bad1 = mapExportedJson({ chatName: 'x', exportedAt: '2026-08-22' });
assert(!!bad1.error && bad1.messages.length === 0 && bad1.error.includes('messages'), '缺 messages 字段 → 返回中文 error');
const bad2 = mapExportedJson({ messages: 'nope' });
assert(!!bad2.error && bad2.error.includes('messages'), 'messages 非数组 → 返回中文 error');
const bad3 = mapExportedJson('{not valid json');
assert(!!bad3.error && bad3.error.includes('JSON 解析失败'), '非法 JSON 字符串 → 返回中文 error');
assert(!!mapExportedJson(null).error, 'null 入参 → 返回 error');
// 顶层数组视为消息列表
const arrOk = mapExportedJson([{ time: '2026-08-20 10:00', sender: '张三', content: 'hi' }]);
assert(!arrOk.error && arrOk.messages.length === 1, '顶层数组直接作为消息列表');
// 字段适配层（实测 WeChatDataAnalysis 别名：createTime/nickName/strContent/msgType）
const alias = mapExportedJson({ messages: [{ createTime: 1787014860000, nickName: '李四', strContent: '你好', msgType: 1 }] });
assert(!alias.error && alias.messages[0].sender === '李四' && alias.messages[0].content === '你好' && alias.messages[0].type === 'text', '字段别名映射生效');
assert(alias.messages[0].time === normalizeTime(1787014860000), 'createTime 毫秒时间戳归一');
// 非 text 占位 + ISO 归一
const img = mapExportedJson({ messages: [{ time: '2026-08-20T10:31:05+08:00', sender: '张三', content: 'a.jpg', type: 'image' }] });
assert(!img.error && img.messages[0].content === '[图片]' && img.messages[0].time === '2026-08-20 10:31', 'image 消息置 [图片] 占位 + ISO 归一');
// 坏条目 → failed 不中断
const badItem = mapExportedJson({ messages: [42, { time: '2026-08-20 10:00', sender: '张三', content: 'ok' }] });
assert(badItem.failed.length === 1 && badItem.messages.length === 1 && !badItem.error, '坏条目进 failed 不中断');
const noContent = mapExportedJson({ messages: [{ time: '2026-08-20 10:00' }] });
assert(noContent.failed.length === 1 && noContent.failed[0].reason.includes('content'), '缺 content 且无类型 → 记失败');

console.log('=== 9. normalizeTime ===');
assert(normalizeTime('2026-08-20 10:31') === '2026-08-20 10:31', 'YYYY-MM-DD HH:mm 原样');
assert(normalizeTime('2026-08-20 10:31:05') === '2026-08-20 10:31', '带秒 → 去秒');
assert(normalizeTime('2026/8/20 10:31:05') === '2026-08-20 10:31', '斜杠日期 → 补零去秒');
assert(normalizeTime('2026-08-20T10:31:05+08:00') === '2026-08-20 10:31', 'ISO 8601 带时区 → 取墙钟归一');
assert(normalizeTime('2026-08-20T02:31:05.123Z') === '2026-08-20 02:31', 'ISO UTC 带小数秒 → 去秒');
assert(normalizeTime('2026-08-20T10:31') === '2026-08-20 10:31', 'ISO 无秒 → 原样');
const msExp = (() => { const d = new Date(1787014860000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; })();
assert(normalizeTime(1787014860000) === msExp, `毫秒时间戳 → 本机时区墙钟（${msExp}）`);
assert(normalizeTime(1787014860) === msExp, '秒级时间戳 ×1000 归一');
assert(normalizeTime('abc') === '' && normalizeTime('') === '' && normalizeTime(null) === '' && normalizeTime(undefined) === '', '非法/空输入 → 空串');
assert(normalizeTime('2026-13-40 25:99') === '', '非法字段值（月13时25）→ 空串');

console.log('\n========================================');
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`);
if (failures.length) {
  console.log('失败明细：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
console.log('全部通过 ✅');

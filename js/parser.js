/* ============================================================
   js/parser.js —— 聊天记录解析器（纯函数，不碰 DOM）
   接口（设计文档 §6）：
     decodeText(input)                    → {text, encoding}    // string | ArrayBuffer | Uint8Array
     detectFormat(text)                   → {format, encoding, hitRate}
     parseTxt(text)                       → {messages, failed, merged}
     parseCsv(text)                       → {messages, failed}
     parseAll(input)                      → {format, encoding, messages, failed, preview, error?, chatName?}
     normTs(raw)                          → string               // 旧版时间归一（保留秒），txt/csv 用
     normalizeTime(v)                     → string               // 新版时间归一（去秒），JSON 直导用
     mapExportedJson(raw)                 → {messages, failed, error?}
   容错：UTF-8 严格解码失败回退 GBK；单行失败记入 failed 不中断；
         无时间戳行续接到上一条消息；时间统一补零归一 YYYY-MM-DD HH:mm（审查意见 §4）。
   格式识别：字符串去首尾空白以 { 或 [ 开头 → JSON 路径（格式三，微信导出首选）；
         否则按行匹配率判 txt/csv（需求文档 §3 自动识别规则）。
   ============================================================ */

/** 主正则：日期(分隔符反向引用防混用)/时间/发送者(≤40字符)/内容（需求文档 §3 + 审查意见 §4） */
const MSG_RE = /^\[?(\d{4}([-/])\d{1,2}\2\d{1,2})\s+(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*([^:：]{1,40})[：:]\s*(.*)$/;

/** 仅时间戳（带捕获组，供无冒号行提取时间戳后内容，审查意见 §3） */
const TS_RE = /^\[?(\d{4}([-/])\d{1,2}\2\d{1,2})\s+(\d{1,2}:\d{2}(?::\d{2})?)\]?\s*(.*)$/;

/** 有效聊天记录的匹配行占比阈值（需求文档 §3） */
const VALID_RATE = 0.7;

export const pad2 = (n) => String(n).padStart(2, '0');

/**
 * 解码：去 BOM → UTF-8 严格解码（fatal）→ 失败回退 GBK（中文导出常见 GBK，设计文档 §9-2）
 * @param {string|ArrayBuffer|Uint8Array} input
 */
export function decodeText(input) {
  if (typeof input === 'string') {
    // 粘贴文本已是 JS 字符串，无需重解码
    return { text: stripBom(input), encoding: 'utf-8' };
  }
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let start = 0;
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) start = 3; // UTF-8 BOM
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start)), encoding: 'utf-8' };
  } catch (e) {
    return { text: new TextDecoder('gbk').decode(bytes.subarray(start)), encoding: 'gbk' };
  }
}

function stripBom(s) {
  return s && s.charCodeAt(0) === 0xFEFF ? s.slice(1) : s;
}

/** 时间归一：'2026/8/20 10:31:05' → '2026-08-20 10:31:05'（补零，保证字符串排序正确，审查意见 §4） */
export function normTs(raw) {
  const m = String(raw).match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return String(raw).trim();
  const sec = m[6] ? `:${m[6]}` : '';
  return `${m[1]}-${pad2(m[2])}-${pad2(m[3])} ${pad2(m[4])}:${m[5]}${sec}`;
}

/**
 * 时间归一（新版，JSON 直导用，设计文档 §4）：
 * 支持 'YYYY-MM-DD HH:mm[:ss]' / '2026/8/20 10:31:05' / ISO 8601（T 分隔、可带秒/小数秒/时区后缀）
 * / 毫秒(13位)或秒(10位)时间戳 → 统一 'YYYY-MM-DD HH:mm'（补零、去秒）。
 * 解析失败返回 ''（消息保留、时间置空，需求文档 §3 容错策略）。
 * 注意：ISO 带时区后缀时取字符串中的墙钟时间原样归一（不按浏览器时区换算），
 * 保证看板显示的时段与微信导出内容一致。
 * 说明：normTs（旧版）保留秒且失败返回原串，供 txt/csv 保持历史行为（冒烟测试已锁定）；
 *       新数据（JSON）统一走本函数。
 */
export function normalizeTime(v) {
  if (v == null) return '';
  const raw = String(v).trim();
  if (!raw) return '';
  // 纯数字时间戳：13 位=毫秒，10 位=秒（转毫秒后按本机时区取墙钟）
  if (/^\d{10,13}$/.test(raw)) {
    const ms = raw.length === 13 ? Number(raw) : Number(raw) * 1000;
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  // 字符串格式：日期(支持 - / 与 ISO 的 T 分隔) + 时间，秒/小数秒/时区后缀可省略
  const m = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[ T](\d{1,2}):(\d{2})(?::\d{2})?(?:\.\d+)?/);
  if (!m) return '';
  const mo = +m[2], d = +m[3], h = +m[4], mi = +m[5];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return ''; // 轻量字段校验
  return `${m[1]}-${pad2(mo)}-${pad2(d)} ${pad2(h)}:${pad2(mi)}`;
}

/**
 * 非 text 消息的展示占位符（需求文档 §3：卡片上显示类型占位，仍参与分类与统计）
 */
const TYPE_PLACEHOLDER = {
  image: '[图片]', link: '[链接]', file: '[文件]',
  emoji: '[表情]', voice: '[语音]', video: '[视频]',
};

/**
 * 类型归一：约定 type 为 text/image/file/link 等字符串；
 * 同时兼容 WeChatDataAnalysis 常见的 msgType 数字编码（1=text, 3=image, 34=voice,
 * 43=video, 47=emoji），实测时如有其它编码在此扩展。
 */
function normalizeType(t) {
  if (t == null || t === '' || t === 1) return 'text';
  const s = String(t).toLowerCase();
  if (s === 'text' || s === '1' || s.includes('text')) return 'text';
  if (s.includes('img') || s === '3') return 'image';
  if (s.includes('link') || s.includes('url')) return 'link';
  if (s.includes('file')) return 'file';
  if (s.includes('emoji') || s.includes('expression') || s === '47') return 'emoji';
  if (s.includes('voice') || s.includes('audio') || s === '34') return 'voice';
  if (s.includes('video') || s === '43') return 'video';
  return s; // 未知类型原样保留，占位时走兜底
}

/** 字段适配：按候选键顺序取第一个非空值（映射层，见 mapExportedJson 注释）；
 *  精确键未命中时做大小写不敏感兜底（真实导出常见 camelCase 变体，如 nickName/msgTime）。 */
function pick(obj, keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  const lower = {};
  for (const [k, v] of Object.entries(obj)) lower[k.toLowerCase()] = v;
  for (const k of keys) {
    const v = lower[k.toLowerCase()];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

/**
 * JSON 直导解析（格式三，设计文档 §4）：schema 校验 + 字段适配 + 类型占位 + 时间归一
 * @param {object|string} raw 已解析对象 / JSON 字符串 / 直接是消息数组（部分工具只导数组）
 * @returns {{messages:Array, failed:Array, error?:string}}
 *   error：messages 缺失/非数组、JSON 非法 → 中文错误提示（不静默失败）；
 *   failed：逐条无法适配的消息（缺时间且缺内容等），记原因不中断。
 * ── 字段适配说明（需求文档 §3 风险 2）────────────────────────────
 * 约定结构：{chatName, exportedAt, messages:[{time, sender, content, type}]}。
 * WeChatDataAnalysis 实际导出字段可能与约定不同（常见别名：createTime/msgTime、
 * displayName/nickName/userName、strContent/msgContent、msgType 数字编码）。
 * 实测拿到真实导出文件后，把实际字段名加进下方 pick() 的候选键列表即可，勿改其它逻辑。
 * ────────────────────────────────────────────────────────────────
 */
export function mapExportedJson(raw) {
  // 1) 字符串入参先解析；失败 → 中文错误，不静默
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (e) {
      return { messages: [], failed: [], error: `JSON 解析失败：${e.message}` };
    }
  }
  // 2) schema 校验：顶层数组视为消息列表；对象须含 messages 数组
  const arr = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray(raw.messages) ? raw.messages : null);
  if (!arr) {
    const error = raw && typeof raw === 'object'
      ? 'messages 字段缺失或不是数组，无法解析为聊天记录'
      : '内容不是有效的 JSON 对象';
    return { messages: [], failed: [], error };
  }
  // 3) 逐条适配
  const messages = [];
  const failed = [];
  for (const it of arr) {
    if (!it || typeof it !== 'object') {
      failed.push({ raw: String(it ?? ''), reason: '消息项不是对象' });
      continue;
    }
    // 字段适配映射集中在此（见函数头注释：实测时在此改键名）
    const rawTime = pick(it, ['time', 'createTime', 'msgTime', 'strTime']);
    const sender = pick(it, ['sender', 'senderName', 'nickname', 'displayName', 'userName', 'talker']);
    const content = pick(it, ['content', 'strContent', 'msgContent', 'text', 'message']);
    const type = pick(it, ['type', 'msgType']);

    const typeNorm = normalizeType(type);
    const orig = content === undefined ? '' : String(content);
    if (!orig && type === undefined) {
      // 既无内容也无类型：无法展示，记失败（时间缺失可接受，消息保留时间置空）
      failed.push({ raw: JSON.stringify(it), reason: '缺少 content 字段' });
      continue;
    }
    // 非 text 消息：content 置类型占位符，原始内容保留在 raw 供搜索命中
    const contentFinal = typeNorm !== 'text'
      ? (TYPE_PLACEHOLDER[typeNorm] || '[非文本消息]')
      : orig;
    messages.push({
      time: normalizeTime(rawTime),
      sender: sender === undefined ? '未知' : String(sender),
      content: contentFinal,
      type: typeNorm,
      raw: orig,
    });
  }
  return { messages, failed };
}

/** 判断文本是否为 JSON（去首尾空白后以 { 开头，或 [ 开头且后跟 { / " —— 后者避开 txt 时间戳行 '[2026-…'） */
function looksLikeJson(text) {
  const t = text.trim();
  if (t.startsWith('{')) return true;
  if (t.startsWith('[')) {
    const rest = t.slice(1).trimStart();
    return rest.startsWith('{') || rest.startsWith('"') || rest === '';
  }
  return false;
}

/** 统计某字符出现次数 */
function countChar(s, ch) {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

/** CSV 行切列：手写状态机处理引号（" 进出引号，"" 还原 "），审查意见无此项、设计文档 §5 要求 */
export function splitCsvLine(line, delim) {
  const fields = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === delim) {
      fields.push(cur); cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

/** 判定某行是否像 csv 数据行（≥3 列且首列是时间戳） */
function csvLineLike(line, delim) {
  const fields = splitCsvLine(line, delim);
  return fields.length >= 3 && TS_RE.test(fields[0].trim());
}

/**
 * 自动识别格式（需求文档 §3）：
 * txt 主正则命中占比 ≥70% → txt；csv 行占比 ≥70% → csv；否则 unknown
 */
export function detectFormat(text) {
  const clean = stripBom(text);
  const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const total = lines.length;
  if (total === 0) return { format: 'unknown', encoding: 'utf-8', hitRate: 0 };

  // 分隔符：取首个非空行，\t 多于 , 则按制表符切（设计文档 §5）
  const first = lines[0];
  const delim = countChar(first, '\t') > countChar(first, ',') ? '\t' : ',';

  // 表头行（csv：时间,发送者,内容）不参与占比计算，避免拉低命中率
  const headFields = splitCsvLine(first, delim).map((s) => s.trim());
  const hasHeader = headFields.length >= 3
    && ['时间', '发送者', '内容'].every((w) => headFields.includes(w));
  const scanLines = hasHeader ? lines.slice(1) : lines;
  if (scanLines.length === 0) return { format: 'unknown', encoding: 'utf-8', hitRate: 0 };

  let txtHits = 0;
  let csvHits = 0;
  for (const line of scanLines) {
    if (MSG_RE.test(line)) txtHits++;
    else if (csvLineLike(line, delim)) csvHits++;
  }
  const n = scanLines.length;
  const txtRate = txtHits / n;
  const csvRate = csvHits / n;

  let format = 'unknown';
  if (txtRate >= VALID_RATE) format = 'txt';
  else if (csvRate >= VALID_RATE) format = 'csv';
  const hitRate = format === 'txt' ? txtRate : format === 'csv' ? csvRate : 0;
  return { format, encoding: 'utf-8', hitRate };
}

/**
 * txt 解析（设计文档 §5）：
 * 主正则命中 → 消息；仅时间戳无冒号 → sender='未知'（首行同样处理，审查意见 §4）；
 * 其余有上一条 → 跨行续接；否则 → failed
 */
export function parseTxt(text) {
  const messages = [];
  const failed = [];
  let merged = 0;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const m = MSG_RE.exec(t);
    if (m) {
      messages.push({
        time: normTs(`${m[1]} ${m[3]}`),
        sender: m[4].trim(),
        content: m[5].trim(),
        raw: t,
      });
      continue;
    }
    const ts = TS_RE.exec(t);
    if (ts) {
      // 只有时间戳无冒号：发送者记"未知"，内容取时间戳后部分
      messages.push({
        time: normTs(`${ts[1]} ${ts[3]}`),
        sender: '未知',
        content: ts[4].trim(),
        raw: t,
      });
      continue;
    }
    const prev = messages[messages.length - 1];
    if (prev) {
      prev.content += '\n' + t;   // 跨行续接（长消息换行）
      merged++;
    } else {
      failed.push({ raw: t, reason: '无时间戳' });
    }
  }
  return { messages, failed, merged };
}

/**
 * csv 解析（设计文档 §5）：去 BOM → 定分隔符 → 跳过表头 → 状态机切列
 * 时间字段须过 TS_RE 校验，失败进 failed
 */
export function parseCsv(text) {
  const clean = stripBom(text);
  const lines = clean.split(/\r?\n/);
  const messages = [];
  const failed = [];
  let idx = 0;
  while (idx < lines.length && !lines[idx].trim()) idx++;
  const first = lines[idx] || '';
  const delim = countChar(first, '\t') > countChar(first, ',') ? '\t' : ',';
  const head = splitCsvLine(first, delim).map((s) => s.trim());
  if (head.includes('时间') && head.includes('发送者') && head.includes('内容')) idx++; // 跳过表头

  for (; idx < lines.length; idx++) {
    const line = lines[idx];
    if (!line.trim()) continue;
    const fields = splitCsvLine(line, delim).map((s) => s.trim());
    if (fields.length >= 3 && TS_RE.test(fields[0])) {
      messages.push({
        time: normTs(fields[0]),
        sender: fields[1] || '未知',
        content: fields.slice(2).join(delim),   // 内容可能含分隔符（引号包裹还原）
        raw: line,
      });
    } else {
      failed.push({ raw: line, reason: '列数不足或时间格式不符' });
    }
  }
  return { messages, failed };
}

/**
 * 一键解析入口（设计文档 §5/§6）：
 * 解码 → 若为 JSON（去首尾空白以 { 或 [ 开头）走 mapExportedJson 直导；
 * 否则识别格式 → 分发解析；unknown 时按纯文本导入（逐行当内容，发送者"未知"）。
 * 返回 {format, encoding, messages, failed, preview:{total, ok, fail, merged, sample}}
 *   JSON 路径额外返回 error?（schema 校验失败的中文提示）与 chatName?（导出群聊名）
 */
export function parseAll(input) {
  const { text, encoding } = decodeText(input);

  // JSON 直导路径（格式三，需求文档 §3）：{chatName, exportedAt, messages:[…]}
  if (looksLikeJson(text)) {
    let obj;
    try {
      obj = JSON.parse(text);
    } catch (e) {
      return {
        format: 'json', encoding,
        messages: [], failed: [],
        error: `JSON 解析失败：${e.message}`,
        preview: { total: 0, ok: 0, fail: 0, merged: 0, sample: [] },
      };
    }
    const r = mapExportedJson(obj);
    const chatName = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj.chatName : undefined;
    return {
      format: 'json',
      encoding,
      messages: r.messages,
      failed: r.failed,
      error: r.error,
      chatName: chatName === undefined ? undefined : String(chatName),
      preview: {
        total: r.messages.length + r.failed.length,
        ok: r.messages.length,
        fail: r.failed.length,
        merged: 0,
        sample: r.messages.slice(0, 20),
      },
    };
  }

  const det = detectFormat(text);
  let messages = [];
  let failed = [];
  let merged = 0;

  if (det.format === 'txt') {
    ({ messages, failed, merged } = parseTxt(text));
  } else if (det.format === 'csv') {
    ({ messages, failed } = parseCsv(text));
  } else {
    // 纯文本导入兜底：每行一条，发送者"未知"
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      const m = MSG_RE.exec(t);
      if (m) {
        messages.push({ time: normTs(`${m[1]} ${m[3]}`), sender: m[4].trim(), content: m[5].trim(), raw: t });
      } else {
        messages.push({ time: '', sender: '未知', content: t, raw: t });
      }
    }
  }

  return {
    format: det.format,
    encoding,
    messages,
    failed,
    preview: {
      total: messages.length + failed.length, // 有效行数 = 消息数 + 失败行数（续接行已并入消息）
      ok: messages.length,
      fail: failed.length,
      merged,
      sample: messages.slice(0, 20),
    },
  };
}

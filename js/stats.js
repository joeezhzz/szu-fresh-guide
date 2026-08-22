/* ============================================================
   js/stats.js —— 消息统计计算（纯函数，不碰 DOM；可在 Node 中直接 import 测试）
   computeStats(messages) → {
     total, importantCount, senders, untimed,
     perDay:[{date,count}], hourly:Array(24),
     topWords:[{word,count}]×20, topSenders:[{sender,count}]×10,
     dateRange:{start,end,days}
   }
   说明：
   - 日期已由 parser 归一为 YYYY-MM-DD，字符串比较即时间序（审查意见 §3）；
   - senders / topSenders 排除 sender='未知'（审查意见 §7-6）；
   - untimed 为时间缺失（'未标注'）的消息数；
   - 分词策略（审查意见 §3）：① 关键词词典优先（覆盖长句无法切分的场景），
     ② 剔除词典词后按标点/空格切分剩余片段兜底，③ 停用词过滤。
   ============================================================ */

const pad2 = (n) => String(n).padStart(2, '0');

/** 停用词（高频无意义词，按长度排序由调用方保证词典优先） */
const STOPWORDS = new Set([
  '的', '了', '是', '在', '有', '就', '都', '也', '很', '吧', '呢', '啊', '哦', '嗯',
  '要', '会', '能', '去', '来', '和', '与', '及', '或', '个', '们', '我', '你', '他',
  '她', '它', '这', '那', '么', '不', '没', '上', '下', '中', '大', '小', '好', '吗',
  '呀', '啦', '被', '把', '让', '对', '从', '到', '等', '并', '而', '之', '其', '一',
  '二', '三', '四', '五', '六', '七', '八', '九', '十', '天', '点', '时', '分', '月',
  '日', '年', '人', '群', '里', '大家', '同学', '东西', '什么', '怎么', '可以',
]);

/** 关键词词典（话题词，按长度降序使用，长词优先避免被短词拆碎） */
const WORD_DICT = [
  '报名表', '统计表', '图书馆', '教学楼', '实验楼', '体育馆', '校园卡', '快递柜',
  '教官', '宿舍', '食堂', '荔园', '操场', '教室', '报名', '招募', '招新', '纳新',
  '面试', '宣讲会', '讲座', '活动', '比赛', '参赛', '奖品', '名额', '集合', '通知',
  '公告', '缴费', '截止', '签到', '点名', '紧急', '军训', '选课', '快递', '社团',
  '实验室', '照片', '证件', '正装', '钥匙', '充值', '报到', '体检', '银行', '户口',
  '车票', '空调', '门禁', '报修', '取件', '链接', '图片', '鞋垫', '防晒', '闹钟',
  '麻辣烫', '抽签', '预选', '正选', '补选', '教务', '时间', '明天', '今天', '下午',
  '上午', '晚上', '几点', '请问', '如何', '哪里', '在哪', '新生', '师兄', '师姐',
  '学姐', '学长', '主席', '部长', '干事', '骨干', '宣传', '策划', '排班', '值班',
];

/**
 * 中文分词：词典词计数 + 剩余片段切分（见文件头策略说明）
 * @returns {Array<[string, number]>}
 */
function segment(content) {
  if (!content) return [];
  const counts = new Map();
  const add = (w, n = 1) => {
    if (!w || w.length < 2 || STOPWORDS.has(w)) return;
    counts.set(w, (counts.get(w) || 0) + n);
  };

  let rest = content;
  const dict = WORD_DICT.slice().sort((a, b) => b.length - a.length);
  for (const w of dict) {
    if (!rest.includes(w)) continue;
    const n = rest.split(w).length - 1; // 出现次数
    add(w, n);
    rest = rest.split(w).join(' ');     // 占位替换，避免片段重复计数
  }
  // 兜底：按标点/空白切分剩余文本
  rest = rest.replace(/https?:\/\/\S+/g, ' '); // URL 残余（https/www/com 等）不进词云
  for (const piece of rest.split(/[^\u4e00-\u9fa5A-Za-z0-9]+/)) {
    if (piece.length >= 2 && !/^\d+$/.test(piece)) add(piece); // 纯数字（00/2026 等）是时间噪音
  }
  return [...counts.entries()];
}

/** 取 Top N（次数降序，同次数按名称字典序保证稳定） */
function topN(entries, n) {
  return entries
    .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, n)
    .map(([k, v]) => ({ key: k, count: v }));
}

export function computeStats(messages) {
  const total = messages.length;
  let importantCount = 0;
  const senderSet = new Set();
  const senderCounts = new Map();
  const perDayMap = new Map();
  const hourly = Array(24).fill(0);
  const wordCounts = new Map();
  let untimed = 0;
  let minDate = null;
  let maxDate = null;

  for (const m of messages) {
    if (m.category === 'notice') importantCount++;
    if (m.sender && m.sender !== '未知') {
      senderSet.add(m.sender);
      senderCounts.set(m.sender, (senderCounts.get(m.sender) || 0) + 1);
    }

    const t = (m.time || '').trim();
    if (!t) {
      untimed++; // 时间缺失 → 归"未标注"
    } else {
      const [date, time] = t.split(' ');
      perDayMap.set(date, (perDayMap.get(date) || 0) + 1);
      if (!minDate || date < minDate) minDate = date;
      if (!maxDate || date > maxDate) maxDate = date;
      const h = parseInt((time || '').slice(0, 2), 10);
      if (!Number.isNaN(h) && h >= 0 && h < 24) hourly[h]++;
    }

    for (const [w, n] of segment(m.content)) {
      wordCounts.set(w, (wordCounts.get(w) || 0) + n);
    }
  }

  const perDay = [...perDayMap.entries()]
    .map(([date, count]) => ({ date, count }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  // 时间范围（天数）
  let days = 0;
  if (minDate && maxDate) {
    const ms = Date.parse(`${maxDate}T00:00:00`) - Date.parse(`${minDate}T00:00:00`);
    days = Math.floor(ms / 86400000) + 1;
  }

  return {
    total,
    importantCount,
    senders: senderSet.size,
    untimed,
    perDay,
    hourly,
    topWords: topN([...wordCounts.entries()], 20),
    topSenders: topN([...senderCounts.entries()], 10),
    dateRange: { start: minDate, end: maxDate, days },
  };
}

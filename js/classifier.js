/* ============================================================
   js/classifier.js —— 消息分类：规则表 + 评分引擎（纯函数，不碰 DOM）
   分类体系：重要通知 / 活动招募 / 问答求助 / 日常闲聊 / 其他
   实现说明（依设计文档 §4，并已应用审查意见 §2 的修复）：
     ① short_reply 的 "+1" 已转义为 \+1（原设计含裸 +，JS 直接 SyntaxError）；
     ② 新增 other_mark 规则（广告/代购等），解决"其他"类恒空；
     ③ time_place 降为 w:1，定类第 1 条要求命中 at_all 或 notice_w 才可判通知（防误判 A）；
     ④ link「best」与「链接兼招募」后置结算：全部规则跑完后按当前最高分类追加（防误判 C）；
     ⑤ 定类第 3 条：命中疑问句且 qa 分 ≥ 其余各类 → 问答（防误判 B）；
     ⑥ @ 与"所有人"之间允许空白（设计文档 §9 风险 8）。
   ============================================================ */

/** 分类名（key → 中文名） */
export const CATS = {
  notice: '重要通知',
  recruit: '活动招募',
  qa: '问答求助',
  chat: '日常闲聊',
  other: '其他',
};

/** 平票优先级：notice > recruit > qa > chat > other（供 link 规则"加到当前最高分类"使用） */
export const CAT_ORDER = ['notice', 'recruit', 'qa', 'chat', 'other'];

/**
 * 规则表（集中调参处，设计文档 §4 照抄 + 审查意见修复）
 * 字段：id 唯一；cat 目标分类（数组=同时给多类加分，'best'=后置加到当前最高分类）；
 *       w 分值；re 正则命中即加；test 自定义判定（与 re 二选一）；note 展示用文案
 */
export const RULES = [
  // 需求文档 §4 为 @全员 +3，设计文档 §4 定为 +2；此处按设计文档，注释说明差异
  { id: 'at_all', cat: 'notice', w: 2, re: /@\s*(所有人|全体成员)/, note: '@全员' },
  { id: 'notice_w', cat: 'notice', w: 2, re: /通知|公告|请注意|务必|请各位|截止|ddl|缴费|交费|报名表|填报|签到|点名|集合|紧急|临时|改为|延期|取消|重要/, note: '强通知词' },
  { id: 'recruit_w', cat: 'recruit', w: 2, re: /报名|招募|招新|纳新|面试|宣讲会|讲座|活动|比赛|参赛|奖品|名额/, note: '强招募词' },
  { id: 'question', cat: 'qa', w: 2, re: /[？?]\s*$|怎么|如何|请问|有没有|在哪|求|求助|有人知道|想问|几点/, note: '疑问句式' },
  { id: 'time_place', cat: ['notice', 'recruit'], w: 1, note: '时间+地点',
    test: (c) => /(\d{1,2}[:：]\d{2}|今天|明天|本周|下周|\d{1,2}月\d{1,2}日)/.test(c)
      && /(荔园|食堂|教学楼|实验楼|宿舍|教室|操场|图书馆|体育馆)/.test(c) },
  { id: 'link', cat: 'best', w: 1, re: /https?:\/\//, note: '含链接' },
  { id: 'long_list', cat: 'notice', w: 1,
    test: (c) => c.length > 100 && /(1\.\s*2\.)|[①②③]/.test(c), note: '长文条理' },
  // 审查意见 §2-②：补 other 规则，避免"其他"类恒空
  { id: 'other_mark', cat: 'other', w: 2, re: /代购|微商|广告|加群|转卖|兼职|拼单/, note: '广告/代购/转卖' },
  { id: 'short_reply', cat: 'chat', w: 2,
    test: (c) => c.length <= 8 && /收到|好的|OK|\+1|谢谢|赞|可以/.test(c), note: '短回复' },
  { id: 'water', cat: 'chat', w: 2, re: /哈哈|笑死|666|真的假的|牛|\[图片\]|？{3,}/, note: '水词/图片/连问号' },
];

/** 取最高分分类（平票按 CAT_ORDER） */
function argmax(scores) {
  let best = null;
  let bestScore = -1;
  for (const k of CAT_ORDER) {
    if (scores[k] > bestScore) { best = k; bestScore = scores[k]; }
  }
  return best;
}

/**
 * 评分 + 定类（设计文档 §4 伪代码 + 审查意见修复）
 * 对 messages 原地附加 category（CATS 的 key）与 reasons（命中规则说明数组）
 */
export function classify(messages) {
  for (const msg of messages) {
    const c = msg.content || '';
    const scores = { notice: 0, recruit: 0, qa: 0, chat: 0, other: 0 };
    const reasons = [];
    let hitQuestion = false;
    let hitNoticeSignal = false; // 命中 at_all 或 notice_w（定类第 1 条前置条件）

    for (const rule of RULES) {
      if (rule.id === 'link') continue; // link 后置结算（审查意见 §2-③）
      const hit = rule.re ? rule.re.test(c) : rule.test(c);
      if (!hit) continue;
      if (rule.id === 'question') hitQuestion = true;
      if (rule.id === 'at_all' || rule.id === 'notice_w') hitNoticeSignal = true;
      const targets = Array.isArray(rule.cat) ? rule.cat : [rule.cat];
      for (const t of targets) {
        scores[t] += rule.w;
        reasons.push(`${rule.note} → ${CATS[t]} +${rule.w}`);
      }
    }

    // 链接后置：按当前最高分类（平票按 CAT_ORDER）追加；兼含报名/招募词再给招募 +1
    if (/https?:\/\//.test(c)) {
      const best = argmax(scores);
      scores[best] += 1;
      reasons.push(`含链接 → ${CATS[best]} +1`);
      if (/报名|招募/.test(c)) {
        scores.recruit += 1;
        reasons.push('链接兼招募 → 活动招募 +1');
      }
    }

    // 无任何信号且内容短 → 闲聊 +1（需求文档 §4）
    if (reasons.length === 0 && c.length < 15) {
      scores.chat = 1;
      reasons.push('无信号短消息 → 日常闲聊 +1');
    }

    // 定类（优先级从高到低，审查意见 §2 修复版）
    let cat;
    if (hitNoticeSignal && scores.notice >= 4) {
      cat = 'notice';                       // ① 强通知信号且通知分≥4
    } else if (scores.recruit >= 3 && scores.recruit > scores.qa) {
      cat = 'recruit';                      // ② 招募分≥3 且超过问答分
    } else if (hitQuestion && scores.qa >= Math.max(scores.notice, scores.recruit, scores.chat, scores.other)) {
      cat = 'qa';                           // ③ 疑问句且问答分不低于其余各类
    } else {
      const max = Math.max(...Object.values(scores));
      if (max >= 2) {
        const tied = CAT_ORDER.filter((k) => scores[k] === max);
        cat = tied.length === 1 ? tied[0] : 'other';  // ④ 有得分取最高，平票→其他（人工确认）
      } else {
        cat = 'chat';                       // ⑤ 其余 → 闲聊
      }
    }

    if (reasons.length === 0) reasons.push('无命中规则 → 日常闲聊');
    msg.category = cat;
    msg.reasons = reasons;
  }
  return messages;
}

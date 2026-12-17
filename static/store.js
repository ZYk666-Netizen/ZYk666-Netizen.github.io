"use strict";
/* 词境 · 离线版客户端数据层
 * 把原版 store.py / planning.py / app.py 的只读 + 写入逻辑搬到浏览器；
 * 初始数据在 /data.js（window.LEXIREAD_DATA），本机改动存 localStorage 的增量 overlay。
 */
(function (global) {
  const KEY = "lexiread-offline-v1";
  const TOPICS = ["教育", "社会", "科技", "工作", "环境", "商业", "文化"];
  const PAIR_SRC = "\\[\\[([a-z][a-z .'-]{0,60})\\|([^\\[\\]\\r\\n|]{1,85})\\]\\]";
  const TERM_RE = /^[a-z]+(?:(?:[ .'\-]|\.\.\. )[a-z]+)*(?:\.\.\.)?$/;
  const ENGLISH_SRC = "[A-Za-z]+(?:[’'-][A-Za-z]+)*";
  const CJK_RE = /[\u3400-\u9fff]/;
  const PHRASE_FORMS = {
    "be accustomed to sth": "(?:am|is|are|was|were|be|been|being) accustomed to [a-z][a-z '’-]*",
    "be bound to do": "(?:am|is|are|was|were|be|been|being) bound to [a-z][a-z '’-]*",
    "be meant to do": "(?:am|is|are|was|were|be|been|being) meant to [a-z][a-z '’-]*",
    "in one's own right": "in (?:one's|my|our|your|his|her|its|their) own right",
    "devote... to...": "devot(?:e|es|ed|ing) [a-z][a-z '’-]* to [a-z][a-z '’-]*",
  };
  const IRREGULAR = {
    write: ["wrote", "written"], take: ["took", "taken"], lead: ["led"], find: ["found"],
    make: ["made"], keep: ["kept"], hold: ["held"], go: ["went", "gone"], build: ["built"],
    buy: ["bought"], sell: ["sold"], give: ["gave", "given"], grow: ["grew", "grown"],
    learn: ["learnt"], think: ["thought"], seek: ["sought"], teach: ["taught"], catch: ["caught"],
    lose: ["lost"], deal: ["dealt"], feel: ["felt"], leave: ["left"], meet: ["met"],
    pay: ["paid"], spend: ["spent"], choose: ["chose", "chosen"], child: ["children"],
    person: ["people"], man: ["men"], woman: ["women"], run: ["ran", "running"],
    begin: ["began", "begun"], show: ["shown"], rise: ["rose", "risen"], fall: ["fell", "fallen"],
    bring: ["brought"],
  };

  function normalize(value) {
    return String(value ?? "").normalize("NFKC").toLowerCase().replace(/’/g, "'").trim().split(/\s+/).filter(Boolean).join(" ");
  }
  function chunks(text) {
    const parts = [];
    let end = 0;
    const re = new RegExp(PAIR_SRC, "g");
    let m;
    while ((m = re.exec(text))) {
      if (m.index > end) parts.push([text.slice(end, m.index)]);
      parts.push([m[2], m[1]]);
      end = m.index + m[0].length;
    }
    if (end < text.length) parts.push([text.slice(end)]);
    return parts;
  }
  function plain(text) {
    return text.replace(new RegExp(PAIR_SRC, "g"), (_, w, s) => s);
  }
  function expand(parts) {
    return parts.map(p => p.length > 1 ? { text: p[0], word: p[1] } : { text: p[0] });
  }
  function matchesSurface(word, surface) {
    const value = normalize(surface);
    if (PHRASE_FORMS[word] && new RegExp("^(?:" + PHRASE_FORMS[word] + ")$").test(value)) return true;
    if (value === word || [word + "s", word + "es", word + "ed", word + "ing", word + "'s"].includes(value)) return true;
    const base = word.endsWith("e") ? word.slice(0, -1) : word;
    if (word.endsWith("e") && [word + "d", base + "ing"].includes(value)) return true;
    if (word.endsWith("y") && [word.slice(0, -1) + "ies", word.slice(0, -1) + "ied"].includes(value)) return true;
    if (word.length >= 3 && [word + word[word.length - 1] + "ed", word + word[word.length - 1] + "ing"].includes(value)) return true;
    return (IRREGULAR[word] || []).includes(value);
  }
  function decodeText(text, what) {
    let cleaned = String(text ?? "").replace(/^\ufeff/, "").trim();
    const fence = "```";
    if (cleaned.startsWith(fence) && cleaned.endsWith(fence)) {
      cleaned = cleaned.slice(cleaned.indexOf("\n") + 1, -3).trim();
    }
    try { return JSON.parse(cleaned); } catch (e) { throw new Error((what || "内容") + "不是有效的 JSON。"); }
  }
  function validateArticle(document, allowed) {
    if (!document || typeof document !== "object" || Array.isArray(document)) throw new Error("每篇文章需要是一个 JSON 对象。");
    const result = {};
    for (const [name, limit] of [["title", 105], ["title_zh", 50], ["topic", 15]]) {
      const field = document[name];
      if (typeof field !== "string" || !field.trim() || field.trim().length > limit || field.includes("\n")) {
        throw new Error("请检查文章字段 " + name + "。");
      }
      result[name] = field.trim();
    }
    const paragraphs = document.paragraphs;
    if (!Array.isArray(paragraphs) || paragraphs.length < 4 || paragraphs.length > 6) throw new Error("每篇文章应有 4–6 组双语段落。");
    result.paragraphs = [];
    const allWords = new Set();
    paragraphs.forEach((paragraph, index) => {
      const number = index + 1;
      const row = {};
      const groups = {};
      for (const [language, limit] of [["en", 1300], ["zh", 550]]) {
        const value = paragraph && typeof paragraph === "object" ? paragraph[language] : null;
        if (typeof value !== "string" || !value.trim() || value.trim().length > limit || value.trim().includes("\n")) {
          throw new Error("第 " + number + " 段的 " + language + " 内容格式有误。");
        }
        row[language] = value.trim();
        const marks = [...row[language].matchAll(new RegExp(PAIR_SRC, "g"))];
        const stripped = plain(row[language]);
        if (stripped.includes("[[") || stripped.includes("]]")) throw new Error("第 " + number + " 段存在未闭合的重点词标记。");
        groups[language] = {};
        for (const mark of marks) {
          const word = mark[1], surface = mark[2];
          if (!allowed.has(word)) throw new Error("重点词 " + word + " 不在本次可用词汇中。");
          if (language === "en" && !matchesSurface(word, surface)) throw new Error("请检查 " + word + " 与英文原文 " + surface + " 的词形对应。");
          if (language === "zh" && !CJK_RE.test(surface)) throw new Error("请为 " + word + " 标注实际出现在句子里的中文释义。");
          groups[language][word] = (groups[language][word] || 0) + 1;
        }
      }
      const normGroups = obj => JSON.stringify(Object.keys(obj).sort().map(k => [k, obj[k]]));
      if (normGroups(groups.en) !== normGroups(groups.zh)) throw new Error("第 " + number + " 段的中英文标记不匹配。");
      Object.keys(groups.en).forEach(w => allWords.add(w));
      result.paragraphs.push(row);
    });
    result.count = result.paragraphs.reduce((n, p) => n + (plain(p.en).match(new RegExp(ENGLISH_SRC, "g")) || []).length, 0);
    const chineseLength = result.paragraphs.reduce((n, p) => n + plain(p.zh).length, 0);
    if (result.count < 310 || result.count > 425 || chineseLength < 350 || chineseLength > 900) {
      throw new Error("正文篇幅不符合单页排版范围（英文 " + result.count + " 词，中文 " + chineseLength + " 字符）。");
    }
    if (allWords.size < 14) throw new Error("只验证到 " + allWords.size + " 个重点词，至少需要 14 个。");
    result.terms = [...allWords].sort();
    return result;
  }
  function parseCsv(text) {
    const rows = [];
    let row = [], cell = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") { row.push(cell); cell = ""; }
      else if (ch === "\r") { /* skip */ }
      else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
      else cell += ch;
    }
    if (cell.length || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  function readWords(text) {
    text = String(text ?? "").replace(/^\ufeff/, "").trim();
    if (!text) throw new Error("请传入带有英文单词的 CSV 或 TXT。");
    const rows = parseCsv(text);
    const columns = (rows[0] || []).map(normalize);
    const wordColumn = ["单词", "word", "英文", "english", "词汇"].map(n => columns.indexOf(n)).find(n => n >= 0);
    const statusColumn = ["学习状态", "状态", "status"].map(n => columns.indexOf(n)).find(n => n >= 0);
    const incoming = new Map();
    let bad = 0;
    let source;
    if (wordColumn === undefined) source = text.split(/[,;\r\n，；\t]+/).map(line => [line, ""]);
    else source = rows.slice(1).filter(row => row.length > wordColumn).map(row => [row[wordColumn], statusColumn !== undefined && row.length > statusColumn ? row[statusColumn] : ""]);
    for (const [raw, status] of source) {
      const word = normalize(raw);
      if (!word) continue;
      if (word.length > 60 || !TERM_RE.test(word)) { bad++; continue; }
      incoming.set(word, String(status ?? "").trim().slice(0, 30));
    }
    if (!incoming.size) throw new Error("未识别到英文单词。TXT 每行填写一个单词或短语。");
    return { incoming, bad };
  }
  function nowIso() { return new Date().toISOString(); }

  /* ---------------- runtime state ---------------- */
  let DATA = null;
  let overlay = null;
  let articles = [];       // full article objects, live state applied
  let articleMap = new Map();
  let wordMap = new Map(); // word -> {word,status,batch,added,difficult}
  let wordRows = new Map(); // word -> {assigned, encountered}
  let nextId = 1;

  function emptyOverlay() { return { articles: {}, words: {}, addedWords: [], addedArticles: [] }; }
  function loadOverlay() {
    try {
      const raw = localStorage.getItem(KEY);
      if (!raw) return emptyOverlay();
      const parsed = JSON.parse(raw);
      return Object.assign(emptyOverlay(), parsed || {});
    } catch (e) { return emptyOverlay(); }
  }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(overlay)); }
    catch (e) { throw new Error("本机存储空间不足或不可用，改动可能无法保存。"); }
  }
  function recompute() {
    articleMap = new Map(articles.map(a => [a.id, a]));
    wordRows = new Map();
    for (const a of articles) {
      for (const word of a.terms) {
        let row = wordRows.get(word);
        if (!row) { row = { assigned: 0, encountered: 0 }; wordRows.set(word, row); }
        row.assigned++;
        if (a.finished) row.encountered++;
      }
    }
  }
  function init() {
    DATA = global.LEXIREAD_DATA;
    if (!DATA) throw new Error("离线数据缺失（data.js 未加载）。");
    overlay = loadOverlay();
    articles = [];
    for (const raw of DATA.articles) {
      const state = overlay.articles[raw.id] || {};
      articles.push({
        id: raw.id, title: raw.title, title_zh: raw.title_zh, topic: raw.topic, origin: raw.origin,
        created: raw.created, count: raw.count, terms: raw.terms, paragraphs: raw.paragraphs,
        finished: state.finished ?? raw.finished ?? 0,
        saved: state.saved ?? raw.saved ?? 0,
        progress: state.progress ?? raw.progress ?? 0,
        opened: state.opened ?? raw.opened ?? null,
      });
    }
    for (const a of overlay.addedArticles || []) articles.push(Object.assign({}, a));
    nextId = articles.reduce((m, a) => Math.max(m, a.id), 0) + 1;
    wordMap = new Map();
    for (const row of DATA.words) wordMap.set(row[0], { word: row[0], status: row[1], batch: row[2], added: row[3], difficult: row[4] });
    for (const w of overlay.addedWords || []) if (!wordMap.has(w.word)) wordMap.set(w.word, Object.assign({}, w));
    for (const [word, patch] of Object.entries(overlay.words || {})) {
      const target = wordMap.get(word);
      if (target) Object.assign(target, patch);
    }
    recompute();
  }

  /* ---------------- read APIs ---------------- */
  function articleMeta(a) {
    return { id: a.id, origin: a.origin, finished: a.finished, saved: a.saved, progress: a.progress, opened: a.opened,
             created: a.created, title: a.title, title_zh: a.title_zh, topic: a.topic, count: a.count, terms: a.terms };
  }
  function articleFull(a) {
    return Object.assign(articleMeta(a), { paragraphs: a.paragraphs.map(p => ({ en: expand(p.en), zh: expand(p.zh) })) });
  }
  function snapshot() {
    const metas = articles.map(articleMeta);
    const unread = metas.filter(a => !a.finished);
    const active = unread.filter(a => a.opened).sort((x, y) => (x.opened < y.opened ? 1 : x.opened > y.opened ? -1 : 0))[0] || null;
    let total = 0, difficult = 0;
    for (const w of wordMap.values()) { total++; if (w.difficult) difficult++; }
    let assigned = 0, covered = 0, unassigned = 0;
    for (const w of wordMap.values()) {
      const row = wordRows.get(w.word);
      if (row && row.assigned > 0) { assigned++; if (row.encountered > 0) covered++; } else unassigned++;
    }
    return {
      articles: metas,
      next: active || unread[0] || null,
      stats: { total, difficult, covered, assigned, unassigned, finished: metas.length - unread.length, ready: unread.length },
    };
  }
  function getArticle(number) {
    const a = articleMap.get(Number(number));
    if (!a) throw Object.assign(new Error("没有找到这篇文章。"), { status: 400 });
    return articleFull(a);
  }
  function wordlist(search, scope, page) {
    const scopes = ["all", "unassigned", "assigned", "read", "difficult"];
    if (!scopes.includes(scope) || page < 1) throw new Error("词库筛选条件不正确。");
    const needle = normalize(search);
    const rows = [];
    for (const w of wordMap.values()) {
      if (needle && !w.word.includes(needle)) continue;
      const r = wordRows.get(w.word) || { assigned: 0, encountered: 0 };
      if (scope === "unassigned" && r.assigned !== 0) continue;
      if (scope === "assigned" && !(r.assigned > 0 && r.encountered === 0)) continue;
      if (scope === "read" && !(r.encountered > 0)) continue;
      if (scope === "difficult" && !w.difficult) continue;
      rows.push({ word: w.word, status: w.status, batch: w.batch, difficult: w.difficult, assigned: r.assigned, encountered: r.encountered });
    }
    rows.sort((a, b) => (b.difficult - a.difficult) || (b.batch - a.batch) || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
    const total = rows.length, pageSize = 60;
    const maxPage = Math.max(1, Math.ceil(total / pageSize));
    const p = Math.min(page, maxPage);
    return { items: rows.slice((p - 1) * pageSize, p * pageSize), total, page: p, size: pageSize };
  }
  function contexts(term) {
    const word = normalize(term);
    if (!word) throw new Error("请指定一个单词。");
    const output = [];
    const matched = articles.filter(a => a.terms.includes(word))
      .sort((a, b) => (b.finished - a.finished) || (a.id - b.id));
    for (const a of matched) {
      const passages = [];
      for (const p of a.paragraphs) {
        const en = Array.isArray(p.en[0]) ? p.en : p.en.map(x => [x.text, x.word]);
        const zh = Array.isArray(p.zh[0]) ? p.zh : p.zh.map(x => [x.text, x.word]);
        if (en.some(part => part[1] === word)) passages.push({ en: expand(en), zh: expand(zh) });
      }
      output.push({ id: a.id, title: a.title, finished: a.finished, passages });
      if (output.length >= 25) break;
    }
    return output;
  }
  function prng(seed) {
    let s = (Number(seed) || 1) >>> 0;
    return function () {
      s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
      return s / 4294967296;
    };
  }
  function plan(count) {
    const rows = [];
    for (const w of wordMap.values()) {
      const r = wordRows.get(w.word) || { assigned: 0, encountered: 0 };
      let lastArticle = 0;
      for (const a of articles) if (a.terms.includes(w.word) && a.id > lastArticle) lastArticle = a.id;
      rows.push({ word: w.word, batch: w.batch, difficult: w.difficult, assigned: r.assigned, seen: r.encountered, last_article: lastArticle });
    }
    const recent = articles.slice().sort((a, b) => b.id - a.id).slice(0, 12).map(a => ({ id: a.id, title: a.title, topic: a.topic }));
    const finished = articles.filter(a => a.finished).length;
    const last = recent.length ? recent[0].id : 0;
    const newest = rows.reduce((m, w) => Math.max(m, w.batch), 1);
    const lowOverlap = rows.filter(w => !w.assigned).sort((a, b) => (a.batch - b.batch) || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
    const candidateLimit = Math.max(55, count * 35);
    const fresh = newest > 1 ? lowOverlap.filter(w => w.batch === newest).slice(0, Math.floor(candidateLimit / 2)).map(w => w.word) : [];
    const freshSet = new Set(fresh);
    const older = lowOverlap.filter(w => !freshSet.has(w.word));
    const rng = prng(last);
    const pool = older.slice(0, Math.max(candidateLimit, Math.min(candidateLimit * 4, older.length))).map(w => w.word);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const review = rows.filter(w => w.seen || w.difficult)
      .sort((a, b) => (b.difficult - a.difficult) || ((a.last_article || 0) - (b.last_article || 0)) || (a.seen - b.seen));
    let reserve = review.filter(w => w.difficult || (w.last_article || 0) <= last - 3).slice(0, Math.max(20, count * 7)).map(w => w.word);
    if (new Set([...fresh, ...pool, ...reserve]).size < 30) {
      reserve = reserve.concat(rows.slice().sort((a, b) => ((a.last_article || 0) - (b.last_article || 0)) || (a.seen - b.seen)).slice(0, 80).map(w => w.word));
    }
    const level = finished < 6 ? "适应期，英文 325–365 词，2–4 个可拆解的长句" : (finished < 20 ? "提升期，英文 345–395 词，3–5 个可拆解的长句" : "英二实战，英文 365–415 词");
    const topics = TOPICS.slice().sort((x, y) => recent.slice(0, 5).filter(i => i.topic === x).length - recent.slice(0, 5).filter(i => i.topic === y).length);
    return { new: fresh, waiting: pool.slice(0, candidateLimit), review: [...new Set(reserve)], themes: topics, recent: recent.map(i => i.title), level };
  }
  const SYSTEM = "你是考研英语二原创精读材料编辑。用指定个人词库写一篇独立成篇的英语社科短文，并逐段准确翻译。只输出 JSON，无阅读题和额外讲解。";
  const SCHEMA_EXAMPLE = {
    title: "An original English title",
    title_zh: "对应的中文标题",
    topic: "教育",
    paragraphs: [{ en: "A measure may [[hinder|hinder]] progress.", zh: "某项措施可能会[[hinder|阻碍]]进步。" }],
  };
  function planPrompt(count) {
    const p = plan(count);
    const blocks = [
      "难度：" + p.level + "。4–6 个自然段，简体中文译文 350–850 字符。",
      "写作风格：成熟的社会科学报道或评论，开头提出具体现象，段落间有让步、辨析或因果递进，结尾有推论。合理使用从句、非谓语和抽象表达，避免流水账、空洞模板、捏造研究或数据。优先保证自然可读。",
      "可用题材（优先前几个）：" + p.themes.join("、") + "。近期题目，避免重复：" + (p.recent.join("; ") || "无") + "。",
      "从候选中自动挑选 18–25 个适合共同服务一个论点的词，至少标注 14 个不同的词。新词与待覆盖词为主，适合时加少量复现词。标注只能使用候选词，其他普通用词不限。优先使用易准确标注的原词或常规变形。",
      "重点词原形和正文表面词形分别写在 [[原形|表面词形]] 内。译文相应位置写 [[同一原形|实际中文译法]]。同段中英文标记逐词数量一致。每段两种语言分别是一整段字符串，无编号、换行、Markdown。正文自然翻译，不重复解释重点词。",
      "JSON 格式示例（正式输出补齐全部段落，示例词仅在候选中可用时标注）：",
      JSON.stringify(SCHEMA_EXAMPLE, null, 2),
      "近期新词：" + (p.new.join(", ") || "无"),
      "待覆盖词：" + (p.waiting.join(", ") || "无"),
      "复现词：" + (p.review.join(", ") || "无"),
    ];
    return SYSTEM + "\n\n" + "请编排并创作 " + count + " 篇文章，返回 JSON 数组。每篇选不同的主题和论证结构。优先覆盖不同的待遇见词，允许少量跨篇复现。请依据候选词决定每篇的主题和重点，直接交付文章包。检查每个标注在原文词形、词义和对应译文中的准确性。可以使用项目内 agent.py import-articles 验证并直接导入。\n\n" + blocks.join("\n\n") + "\n";
  }

  /* ---------------- write APIs ---------------- */
  function updateArticle(number, payload) {
    const a = articleMap.get(Number(number));
    if (!a) throw Object.assign(new Error("没有找到这篇文章。"), { status: 400 });
    const patch = overlay.articles[a.id] || (overlay.articles[a.id] = {});
    if (payload && Object.prototype.hasOwnProperty.call(payload, "progress")) {
      const fraction = Math.max(0, Math.min(1, Number(payload.progress)));
      a.progress = fraction; a.opened = nowIso();
      patch.progress = fraction; patch.opened = a.opened;
    }
    for (const field of ["finished", "saved"]) {
      if (payload && Object.prototype.hasOwnProperty.call(payload, field)) {
        const value = payload[field] ? 1 : 0;
        a[field] = value; patch[field] = value;
      }
    }
    persist(); recompute();
  }
  function setDifficult(word, value) {
    const key = normalize(word);
    const target = wordMap.get(key);
    if (!target) throw Object.assign(new Error("词库里没有这个词。"), { status: 400 });
    target.difficult = value ? 1 : 0;
    (overlay.words[key] || (overlay.words[key] = {})).difficult = target.difficult;
    persist();
  }
  function importWords(text) {
    const { incoming, bad } = readWords(text);
    let maxBatch = 0;
    for (const w of wordMap.values()) maxBatch = Math.max(maxBatch, w.batch || 0);
    const batch = maxBatch + 1;
    let added = 0;
    for (const [word, status] of incoming) {
      if (!wordMap.has(word)) {
        const item = { word, status, batch, added: nowIso(), difficult: 0 };
        wordMap.set(word, item); overlay.addedWords.push(item); added++;
      } else if (status) {
        const target = wordMap.get(word);
        target.status = status;
        (overlay.words[word] || (overlay.words[word] = {})).status = status;
      }
    }
    persist(); recompute();
    return { added, existing: incoming.size - added, ignored: bad, batch: added ? batch : null };
  }
  function importArticles(text) {
    const payload = decodeText(text, "文章包");
    const documents = Array.isArray(payload) ? payload : [payload];
    if (documents.length < 1 || documents.length > 20) throw new Error("一次可导入 1–20 篇文章。");
    const allowed = new Set(wordMap.keys());
    let count = 0;
    for (const document of documents) {
      const article = validateArticle(document, allowed);
      if (articles.some(a => a.title === article.title)) continue;
      const id = nextId++;
      const printable = {
        id, title: article.title, title_zh: article.title_zh, topic: article.topic, origin: "导入",
        created: nowIso(), finished: 0, saved: 0, progress: 0, opened: null,
        count: article.count, terms: article.terms,
        paragraphs: article.paragraphs.map(p => ({ en: chunks(p.en), zh: chunks(p.zh) })),
      };
      articles.push(printable);
      overlay.addedArticles.push(JSON.parse(JSON.stringify(printable)));
      count++;
    }
    persist(); recompute();
    return { added: count };
  }
  function reset() {
    overlay = emptyOverlay();
    try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    init();
  }

  /* ---------------- offline API router ---------------- */
  async function handle(method, path, bodyText) {
    try {
      const url = new URL(path, "https://lexiread.local");
      const p = url.pathname, args = url.searchParams;
      let payload = null;
      const readBody = () => {
        if (payload !== null) return payload;
        let raw = bodyText;
        if (raw === undefined || raw === null) raw = "{}";
        try { payload = JSON.parse(String(raw)); } catch (e) { throw new Error("请求内容格式不正确。"); }
        if (!payload || typeof payload !== "object") throw new Error("请求内容格式不正确。");
        return payload;
      };
      if (method === "GET" && p === "/api/state") return { status: 200, data: snapshot() };
      const articleMatch = /^\/api\/article\/(\d+)$/.exec(p);
      if (method === "GET" && articleMatch) return { status: 200, data: getArticle(articleMatch[1]) };
      if (method === "GET" && p === "/api/words") {
        return { status: 200, data: wordlist(args.get("q") || "", args.get("scope") || "all", Number(args.get("page") || "1")) };
      }
      if (method === "GET" && p === "/api/contexts") return { status: 200, data: contexts(args.get("word") || "") };
      if (method === "GET" && p === "/api/plan") {
        const count = Number(args.get("count") || "3");
        if (!(count >= 1 && count <= 20)) throw new Error("每批可编排 1–20 篇。");
        return { status: 200, data: { prompt: planPrompt(count) } };
      }
      if (method === "POST" && p === "/api/login") return { status: 200, data: { ok: true } };
      if (method === "POST" && articleMatch) { updateArticle(articleMatch[1], readBody()); return { status: 200, data: { ok: true } }; }
      if (method === "POST" && p === "/api/import") return { status: 200, data: importWords(readBody().text || "") };
      if (method === "POST" && p === "/api/articles/import") return { status: 200, data: importArticles(readBody().text || "") };
      if (method === "POST" && p === "/api/word") { const b = readBody(); setDifficult(b.word || "", b.difficult); return { status: 200, data: { ok: true } }; }
      if (method === "GET" && p === "/api/pdf") throw new Error("离线版请用「打印 / 存为 PDF」导出。");
      return { status: 404, data: { error: "页面不存在。" } };
    } catch (error) {
      return { status: error.status || 400, data: { error: error.message || "离线版发生错误。" } };
    }
  }

  /* ---------------- PDF / print ---------------- */
  const PRINT_CSS = `
@page { size: A4; margin: 0; }
#print-root { display: none; }
@media print {
  html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
  body > *:not(#print-root) { display: none !important; }
  #print-root { display: block !important; }
  #print-root .lp-page { width: 210mm; height: 297mm; box-sizing: border-box; padding: 19mm 22mm 15mm; position: relative; page-break-after: always; break-after: page; overflow: hidden; background: #fff; color: #151a15; }
  #print-root .lp-page:last-child { page-break-after: auto; break-after: auto; }
  #print-root .lp-head { display: flex !important; justify-content: space-between !important; align-items: baseline !important; border-bottom: 0.65pt solid #bcc9bd !important; padding-bottom: 2.2mm !important; }
  #print-root .lp-brand { font-family: "Songti SC", "STSong", "Noto Serif CJK SC", serif !important; font-weight: 700 !important; color: #29493a !important; font-size: 12pt !important; }
  #print-root .lp-meta { font-family: "Songti SC", "STSong", "Noto Serif CJK SC", serif !important; color: #29493a !important; font-size: 9.5pt !important; }
  #print-root .lp-label { text-align: center !important; font-family: "Songti SC", "STSong", "Noto Serif CJK SC", serif !important; font-size: 9.2pt !important; color: #29493a !important; margin: 4.6mm 0 0 !important; }
  #print-root .lp-title { text-align: center !important; font-family: Georgia, "Times New Roman", serif !important; font-size: 22pt !important; line-height: 1.28 !important; font-weight: 700 !important; margin: 3.2mm 0 6.4mm !important; color: #151a15 !important; }
  #print-root .lp-title.zh { font-family: "Songti SC", "STSong", "Noto Serif CJK SC", serif !important; }
  #print-root .lp-body { color: #151a15 !important; }
  #print-root .lp-body.en { font-family: Georgia, "Times New Roman", serif !important; font-size: 11.6pt !important; line-height: 1.56 !important; }
  #print-root .lp-body.zh { font-family: "Songti SC", "STSong", "Noto Serif CJK SC", serif !important; font-size: 12pt !important; line-height: 1.7 !important; }
  #print-root .lp-body p { margin: 0 0 3.0mm !important; text-align: justify !important; text-indent: 0 !important; }
  #print-root .lp-body b { color: #000 !important; font-weight: 700 !important; }
  #print-root .lp-foot { position: absolute !important; left: 22mm !important; right: 22mm !important; bottom: 11mm !important; border-top: 0.65pt solid #bcc9bd !important; padding-top: 1.8mm !important; display: flex !important; justify-content: space-between !important; color: #5e655e !important; font-family: "Songti SC", "STSong", "Noto Serif CJK SC", serif !important; font-size: 8.5pt !important; }
}`;
  function escOut(value) {
    return String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  }
  function renderParts(parts, side, bold) {
    return expand(parts).map(p => {
      if (!p.word) return escOut(p.text);
      return (side === "zh" || bold) ? "<b>" + escOut(p.text) + "</b>" : escOut(p.text);
    }).join("");
  }
  function buildPrint(ids, bold) {
    const numbers = ids.map(Number).filter(n => Number.isInteger(n) && articleMap.has(n));
    if (numbers.length < 1 || numbers.length > 60) throw new Error("请选择 1–60 篇文章。");
    const picked = numbers.map(n => articleMap.get(n));
    let html = "";
    let page = 0;
    for (const a of picked) {
      page++;
      html += `<section class="lp-page"><div class="lp-head"><span class="lp-brand">词境</span><span class="lp-meta">${escOut(a.topic)}&nbsp; / &nbsp;考研英语二精读</span></div><div class="lp-label">英文原文</div><h1 class="lp-title">${escOut(a.title)}</h1><div class="lp-body en">${a.paragraphs.map(p => `<p>${renderParts(p.en, "en", bold)}</p>`).join("")}</div><div class="lp-foot"><span>${a.count} 英文词</span><span>英文原文&nbsp; ${String(page).padStart(2, "0")}</span></div></section>`;
      page++;
      html += `<section class="lp-page"><div class="lp-head"><span class="lp-brand">词境</span><span class="lp-meta">${escOut(a.topic)}&nbsp; / &nbsp;考研英语二精读</span></div><div class="lp-label">参考译文</div><h1 class="lp-title zh">${escOut(a.title_zh)}</h1><div class="lp-body zh">${a.paragraphs.map(p => `<p>${renderParts(p.zh, "zh", bold)}</p>`).join("")}</div><div class="lp-foot"><span>${a.terms.length} 个重点词</span><span>参考译文&nbsp; ${String(page).padStart(2, "0")}</span></div></section>`;
    }
    const title = picked.length === 1 ? picked[0].title_zh + " · 词境" : "词境精读合集";
    return { title, html };
  }
  function buildPrintDocument(ids, bold) {
    const { title, html } = buildPrint(ids, bold);
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escOut(title)}</title><style>${PRINT_CSS}</style></head><body><div id="print-root">${html}</div></body></html>`;
  }

  global.LexiOffline = {
    init, handle, snapshot, getArticle, wordlist, contexts, plan, planPrompt,
    updateArticle, setDifficult, importWords, importArticles, reset,
    buildPrint, buildPrintDocument, PRINT_CSS,
    // 测试用
    _debug: { normalize, chunks, plain, validateArticle, readWords, matchesSurface, loadOverlay },
  };
  init();
})(typeof window !== "undefined" ? window : globalThis);

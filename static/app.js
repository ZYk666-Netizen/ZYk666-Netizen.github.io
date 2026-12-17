"use strict";
const app = document.querySelector("#app");
const dialog = document.querySelector("#dialog");
const toast = document.querySelector("#toast");
let state, reader, scrollTimer, toastTimer, searchTimer;
let mode = "en", filter = "all", batch = false, routeNumber = 0;
let shelfQuery = "", shelfTopic = "", shelfEdition = "", shelfPage = 1;
let wordScope = "all", wordPage = 1;
let marked = localStorage.getItem("lexiread-bold") === "1";
const selection = new Set();
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const fmt = value => Number(value).toLocaleString("zh-CN");
const original = article => `${article.count} 词 · ${article.terms.length} 个重点词`;
const link = (label, href, primary = false) => `<a class="btn ${primary ? "primary" : ""}" href="${href}">${label}</a>`;
const btn = (label, action, primary = false, extra = "") =>
  `<button class="btn ${primary ? "primary" : ""}" data-action="${action}" ${extra}>${label}</button>`;

async function api(path, body, options = {}) {
  const response = await fetch(`/api${path}`, body === undefined ? options : {
    ...options, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || "操作失败，请重试。");
    error.status = response.status;
    throw error;
  }
  return data;
}
function speak(message) {
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.classList.add("visible");
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 4800);
}
function showDialog(content) {
  dialog.innerHTML = `<button class="close" data-action="close" aria-label="关闭">×</button>${content}`;
  if (!dialog.open) dialog.showModal();
}
function rows(list, selectable = false) {
  if (!list.length) return `<p class="notice">这里暂时没有文章。</p>`;
  return `<div class="story-list">${list.map(item => `<article class="story">
    ${selectable ? `<label><input type="checkbox" data-pick="${item.id}" ${selection.has(item.id) ? "checked" : ""} aria-label="选择 ${esc(item.title_zh)}"></label>` : ""}
    <a href="#read/${item.id}" class="story-link"><span class="story-topic">${esc(item.topic)}</span>
      <span><span class="story-name" lang="en">${esc(item.title)}</span><span class="story-zh">${esc(item.title_zh)}</span></span>
      <span class="story-count">${item.finished ? "已读 · " : ""}${item.count} 词　→</span></a></article>`).join("")}</div>`;
}
function home() {
  const article = state.next, stats = state.stats;
  const queue = state.articles.filter(item => !item.finished && item.id !== article?.id).slice(0, 3);
  app.innerHTML = `<section class="heading-row"><div><p class="eyebrow">考研英语二 · 个人精读</p><h1>今日精读</h1></div>
      ${btn("＋ 导入新词", "import")}</section>
    <section class="hero"><div class="hero-text">
      <p class="eyebrow">${article ? `${esc(article.topic)}　/　${article.opened ? "继续阅读" : "下一篇"}` : "阅读计划"}</p>
      ${article ? `<h2 lang="en">${esc(article.title)}</h2><p class="subtitle">${esc(article.title_zh)}</p>
      <p class="meta">${original(article)}</p><div class="actions">${link(article.opened ? "继续阅读 →" : "开始阅读 →", `#read/${article.id}`, true)}
      ${btn("↓ 导出 PDF", `export:${article.id}`)}</div>` :
      `<h2>下一篇阅读</h2><p class="meta">书架的文章已读完。</p>${link("编排下一批阅读","#settings",true)}`}
    </div><div class="hero-image"><img src="/static/cover.webp" alt="阳光照在一本摊开的书上" width="1133" height="850"></div></section>
    <div class="metrics" aria-label="学习统计">${[[stats.total,"词库累计"],[stats.assigned,"已编入文章"],[stats.covered,"已实际读到"],[stats.ready,"待阅读文章"]]
      .map(([value,label]) => `<div class="metric"><strong>${fmt(value)}</strong><span>${label}</span></div>`).join("")}</div>
    <section><div class="section-heading"><h2>接下来的阅读</h2><a class="text-link" href="#library">查看书架 →</a></div>
    ${rows(queue)}</section>`;
}
function options(values, selected, label) {
  return `<option value="">${label}</option>${values.map(value =>
    `<option value="${esc(value)}" ${value === selected ? "selected" : ""}>${esc(value)}</option>`).join("")}`;
}
function pagination(page, pages, action) {
  if (pages < 2) return "";
  return `<div class="pagination">
    ${btn("上一页", `${action}:${page - 1}`, false, page <= 1 ? "disabled" : "")}
    <span>第 ${page} / ${pages} 页</span>
    ${btn("下一页", `${action}:${page + 1}`, false, page >= pages ? "disabled" : "")}</div>`;
}
function matchingArticles() {
  const query = shelfQuery.trim().toLowerCase();
  return state.articles.filter(item =>
    (!shelfTopic || item.topic === shelfTopic) &&
    (!shelfEdition || item.origin === shelfEdition) &&
    (filter === "all" || (filter === "unread" && !item.finished) ||
      (filter === "finished" && item.finished) || (filter === "saved" && item.saved)) &&
    (!query || item.title.toLowerCase().includes(query) || item.title_zh.includes(query) ||
      item.terms.some(term => term.includes(query))));
}
function shelfResults() {
  const items = matchingArticles();
  const pages = Math.max(1, Math.ceil(items.length / 14));
  shelfPage = Math.min(shelfPage, pages);
  document.querySelector("#shelf-results").innerHTML =
    `<p class="muted query-count">${items.length} 篇${batch ? ` · 已选 ${selection.size} 篇` : ""}</p>
      ${rows(items.slice((shelfPage - 1) * 14, shelfPage * 14), batch)}
      ${pagination(shelfPage, pages, "shelfPage")}`;
}
function library() {
  app.innerHTML = `<section class="heading-row"><div><p class="eyebrow">考研英语二 · 原创阅读</p><h1>阅读书架</h1>
    <p>${state.articles.length} 篇文章 · ${fmt(state.stats.assigned)} 个重点词已编入</p></div>
    <div class="actions">${btn("导入文章包","articleImport",true)}
    ${btn(batch ? "完成选择" : "选篇导出","batch")}${batch ? btn("选中当前筛选","selectFiltered") + btn("导出所选","batchPdf") : ""}</div></section>
    <div class="shelf-search">
     <label class="field">搜索标题或重点词<input id="shelf-search" type="search" value="${esc(shelfQuery)}" placeholder="例如 convenience"></label>
     <label class="field">辑别<select id="shelf-edition">${options([...new Set(state.articles.map(a => a.origin))],shelfEdition,"所有辑别")}</select></label>
     <label class="field">题材<select id="shelf-topic">${options([...new Set(state.articles.map(a => a.topic))],shelfTopic,"所有题材")}</select></label>
    </div>
    <div class="filters" aria-label="筛选文章">${[["all","全部"],["unread","待阅读"],["finished","已读"],["saved","已收藏"]]
    .map(([key,label]) => `<button class="pill" data-action="filter:${key}" aria-pressed="${filter === key}">${label}</button>`).join("")}</div>
    <div id="shelf-results" aria-live="polite"></div>`;
  shelfResults();
}
function parts(items, side, paragraph) {
  return items.map((p, index) => !p.word ? esc(p.text) : side === "zh" ? `<strong>${esc(p.text)}</strong>` :
    `<button class="term" data-action="term:${paragraph}:${index}" title="查看语境释义">${esc(p.text)}</button>`).join("");
}
function read(article) {
  const unread = state.articles.filter(item => !item.finished && item.id !== article.id);
  const next = unread.find(item => item.id > article.id) || unread[0];
  app.innerHTML = `<article class="read-shell">
    <div class="reader-top"><a class="text-link" href="#library">← 返回书架</a><div class="actions">
    ${btn(article.saved ? "★ 已收藏" : "☆ 收藏","save",false,`aria-pressed="${Boolean(article.saved)}"`)}
    ${btn("↓ 导出 PDF",`export:${article.id}`)}</div></div>
    <header class="read-title"><p class="eyebrow">${esc(article.topic)}　/　英语二精读</p>
    <h1 lang="en">${esc(article.title)}</h1><p class="sub">${esc(article.title_zh)}</p><p class="meta">${original(article)}</p></header>
    <div class="readbar"><div class="filters" aria-label="阅读模式">
      ${[["en","英文原文"],["zh","中文译文"],["dual","双语对照"]].map(([key,label]) =>
      `<button class="pill" data-action="mode:${key}" aria-pressed="${mode === key}">${label}</button>`).join("")}</div>
      <button class="pill" data-action="highlight" aria-pressed="${marked}">重点词</button></div>
    <div class="read-copy ${marked ? "highlight" : ""}">${article.paragraphs.map((p,i) =>
      `<section class="pair ${mode === "dual" ? "dual" : ""}">
      ${mode !== "zh" ? `<p class="en" lang="en">${parts(p.en,"en",i)}</p>` : ""}
      ${mode !== "en" ? `<p class="zh">${parts(p.zh,"zh",i)}</p>` : ""}</section>`).join("")}</div>
    <div class="read-end">${btn(article.finished ? "✓ 已读完" : "标记读完","finish",true)}
    ${next ? link("下一篇 →",`#read/${next.id}`) : link("回到今日精读 →","#home")}</div></article>`;
  document.title = `${article.title_zh} · 词境`;
  if (window.LexiNotes) window.LexiNotes.mount(article, mode);
}
function words() {
  app.innerHTML = `<section class="heading-row"><div><p class="eyebrow">个人词库</p><h1>我的词库</h1>
    <p>已收录 ${fmt(state.stats.total)} 词 · 编入文章 ${fmt(state.stats.assigned)} 词 · 已实际读到 ${fmt(state.stats.covered)} 词</p></div>
    ${btn("＋ 导入新词","import",true)}</section>
    <label class="field word-tabs">搜索英文单词<input type="search" id="word-search" placeholder="输入英文，例如 hinder"></label>
    <div id="word-filters" class="filters" aria-label="词库筛选">${[["all","全部"],["unassigned","待编入"],["assigned","已编入待读"],
    ["read","已实际读到"],["difficult","待强化"]].map(([key,label]) =>
      `<button class="pill" data-action="wordScope:${key}" aria-pressed="${wordScope === key}">${label}</button>`).join("")}</div>
    <div id="word-results" aria-live="polite"></div>`;
  wordPage = 1;
  loadWords().catch(error => speak(error.message));
}
async function loadWords() {
  const box = document.querySelector("#word-search");
  const results = document.querySelector("#word-results");
  if (!results || !box) return;
  const search = box.value, scope = wordScope, page = wordPage;
  const list = await api(`/words?q=${encodeURIComponent(search)}&scope=${scope}&page=${page}`);
  if (box.value !== search || scope !== wordScope || page !== wordPage || !results.isConnected) return;
  wordPage = list.page;
  results.innerHTML = !list.total ? `<p class="notice">没有匹配的单词。</p>` :
    `<p class="muted query-count">${fmt(list.total)} 个匹配词</p><div class="word-grid">${list.items.map(w =>
    `<div class="word-row"><div><button class="word-card-link" data-action="context" data-word="${esc(w.word)}" lang="en">${esc(w.word)}</button>
      <br><small>${w.encountered ? `已读 ${w.encountered} 篇` : w.assigned ? `已编入 ${w.assigned} 篇` : "待编入"}</small></div>
    <button class="pill" data-difficult="${esc(w.word)}" aria-pressed="${Boolean(w.difficult)}" aria-label="标记强化 ${esc(w.word)}">${w.difficult ? "★" : "☆"}</button></div>`).join("")}</div>
    ${pagination(list.page, Math.ceil(list.total/list.size), "wordPage")}`;
}
async function showContexts(word) {
  const records = await api(`/contexts?word=${encodeURIComponent(word)}`);
  const quote = (segments, selected) => segments.map(part =>
    part.word === selected ? `<strong>${esc(part.text)}</strong>` : esc(part.text)).join("");
  showDialog(`<p class="eyebrow">个人语境词典</p><h2 lang="en">${esc(word)}</h2>
    ${records.length ? records.map(record => `<section class="context-entry">
     <a href="#read/${record.id}" class="text-link" lang="en">${esc(record.title)}</a>
     ${record.passages.map(p => `<p lang="en">${quote(p.en,word)}</p><p>${quote(p.zh,word)}</p>`).join("")}</section>`).join("") :
     `<p>这个词还在等待编入文章。</p>`}`);
}
function settings() {
  app.innerHTML = `<section class="standalone"><p class="eyebrow">继续扩充你的精读材料</p><h1>编排与导入</h1></section>
    <section class="panel"><h2>导入新词</h2><p>背完新一批单词后，上传最新词表。整份重新导入也会自动去重。</p>
      <div class="actions">${btn("＋ 导入新词","import")}</div></section>
    <section class="panel"><h2>准备下一批阅读</h2><p>系统按新增、待覆盖和需要复现的词自动生成编排任务。交给 Codex 或其他 agent 写作后，把收到的文章包加入书架。</p>
      <label class="field plan-count">每批篇数<input id="plan-count" type="number" min="1" max="20" value="3"></label><div class="actions">${btn("下载编排任务","plan")}${btn("导入文章 JSON","articleImport",true)}</div></section>
    <section class="panel"><h2>离线版 · 数据与更新</h2><p>这是词境的离线网站：文章、词库、PDF 组件与字体都随网站缓存，<b>断网也能读、能写笔记、能导出 PDF</b>；阅读记录、待强化、导入的词和文章保存在这台设备（本机浏览器）里。电脑端更新后重新发布网站，联网打开一次即会更新文章，本机记录会保留；若想丢弃本机改动、回到最新快照，点下面按钮。</p><p class="muted">当前离线数据版本：${esc((window.LEXIREAD_DATA && (window.LEXIREAD_DATA.generated || window.LEXIREAD_DATA.version)) || "未知")}</p><div class="actions">${btn("清除本机记录（回到最新快照）","resetLocal")}</div></section>
    <section class="panel"><h2>手写笔记 · 导出 PDF</h2><p>阅读页点「✎ 笔记」即可在文章上手写（Apple Pencil 或手指）；笔迹按文章和阅读模式保存在本机，可随时回看。导出 PDF 时会把手写笔记一起画进对应页面（英文页/中文页），两页 A4 一篇。</p><div class="actions">${btn("清除本机手写笔记（全部）","clearNotes")}</div></section>`;
}
async function saveProgress(keepalive = false) {
  clearTimeout(scrollTimer);
  if (!reader) return;
  const maximum = document.documentElement.scrollHeight - innerHeight;
  const progress = maximum > 0 ? Math.min(1, Math.max(0, scrollY / maximum)) : 0;
  if (Math.abs(reader.progress - progress) < .01) return;
  const current = reader;
  current.progress = progress;
  await api(`/article/${current.id}`, { progress }, { keepalive });
}
function login() {
  app.innerHTML = `<section class="panel login"><h1>连接电脑上的词境</h1><p>输入 Windows 启动窗口里的 Connection code。</p>
    <form id="login"><label class="field">连接码<input name="code" required autocomplete="off" autocapitalize="off"></label>
    <button class="btn primary" type="submit">连接</button></form></section>`;
}
async function navigate() {
  const ticket = ++routeNumber;
  if (dialog.open) dialog.close();
  saveProgress(true).catch(() => {});
  reader = null;
  if (window.LexiNotes) window.LexiNotes.unmount();
  clearTimeout(scrollTimer);
  const [page,id] = (location.hash.slice(1) || "home").split("/");
  for (const item of document.querySelectorAll("nav a")) {
    if (item.hash === `#${page === "read" ? "library" : page}`) item.setAttribute("aria-current","page");
    else item.removeAttribute("aria-current");
  }
  document.title = "词境 · LexiRead";
  try {
    const current = await api("/state");
    if (ticket !== routeNumber) return;
    state = current;
    if (page === "read" && /^\d+$/.test(id)) {
      const article = await api(`/article/${id}`);
      if (ticket !== routeNumber) return;
      mode = "en";
      read(article);
      scrollTo(0, Math.max(0, document.documentElement.scrollHeight - innerHeight) * article.progress);
      reader = article;
      await api(`/article/${id}`, { progress: article.progress });
    } else {
      if (page === "library") library();
      else if (page === "words") words();
      else if (page === "settings") settings();
      else home();
      scrollTo(0,0);
    }
  } catch (error) {
    if (ticket !== routeNumber) return;
    if (error.status === 401) login();
    else app.innerHTML = `<p class="notice">${esc(error.message)}</p>`;
  }
}
function importDialog(articles) {
  showDialog(`<h2>${articles ? "导入文章包" : "导入新词"}</h2><p>${articles ?
    "上传对应编排任务生成的 JSON。重点词和段落通过校验后会加入书架。" :
    "上传最新的 CSV 或 TXT，也可以粘贴。已有词会自动去重，阅读记录继续保留。"}</p>
    <form id="${articles ? "article-import" : "word-import"}"><label class="field">选择文件
    <input name="file" type="file" accept="${articles ? ".json,application/json" : ".csv,.txt,text/csv,text/plain"}"></label>
    <label class="field">或粘贴内容<textarea name="text" placeholder="${articles ? "粘贴文章 JSON" : "每行一个英文单词或短语"}"></textarea></label>
    <button class="btn primary" type="submit">${articles ? "加入书架" : "导入词库"}</button></form>`);
}
function showExport(ids) {
  showDialog(`<h2>${ids.length > 1 ? "导出精读合集" : "导出精读 PDF"}</h2><p>每篇两页 A4：英文原文一页、参考译文一页，中文重点释义为黑色粗体；<b>手写笔记会一起画进对应页面</b>。点「生成 PDF」后可直接存到「文件」、AirDrop 或分享。</p>
    <p><label><input id="pdfBold" type="checkbox" ${marked ? "checked" : ""}> 英文重点词也加粗</label></p>
    <p><label><input id="pdfInk" type="checkbox" checked> 包含手写笔记（英文层→英文页，中文层→中文页）</label></p>
    <div class="actions">${btn("生成 PDF",`download:${ids.join(",")}`,true)}${btn("打印（旧版，不含手写）",`print:${ids.join(",")}`)}</div>`);
}
function download(blob, name) {
  const uri = URL.createObjectURL(blob);
  const anchor = Object.assign(document.createElement("a"), { href: uri, download: name });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(uri), 30000);
}
async function onAction(target) {
  const [action,a,b] = target.dataset.action.split(":");
  if (action === "close") dialog.close();
  if (action === "resetLocal") {
    if (!confirm("清除本机阅读记录、待强化和导入内容，回到最新快照数据？")) return;
    window.LexiOffline.reset();
    speak("已恢复为最新快照。");
    location.hash = "#home";
    location.reload();
    return;
  }
  if (action === "clearNotes") {
    if (!confirm("清除这台设备上所有文章的手写笔记？此操作不可恢复。")) return;
    await window.LexiNotes.clearAllNotes();
    speak("已清除本机手写笔记。");
    return;
  }
  if (action === "import" || action === "articleImport") importDialog(action === "articleImport");
  if (action === "export") showExport([Number(a)]);
  if (action === "batchPdf") {
    if (!selection.size) return speak("先选中要导出的文章。");
    showExport([...selection].sort((x,y) => x-y));
  }
  if (action === "download") {
    if (!window.LexiPdf) throw new Error("PDF 组件未加载，请刷新后重试。");
    const bold = Boolean(document.querySelector("#pdfBold")?.checked);
    const ink = Boolean(document.querySelector("#pdfInk")?.checked);
    await window.LexiPdf.exportPdf(a, { bold, ink });
    return;
  }
  if (action === "print") {
    const bold = Number(document.querySelector("#pdfBold")?.checked);
    window.LexiOffline.print(a, bold);
    dialog.close();
  }
  if (action === "plan") {
    const count = Number(document.querySelector("#plan-count")?.value ?? 3);
    const { prompt } = await api(`/plan?count=${count}`);
    download(new Blob([prompt],{type:"text/plain;charset=utf-8"}),"词境-下一篇编排任务.txt");
  }
  if (action === "batch") { batch = !batch; if (!batch) selection.clear(); library(); }
  if (action === "filter") { filter = a; shelfPage = 1; library(); }
  if (action === "shelfPage") { shelfPage = Number(a); shelfResults(); }
  if (action === "selectFiltered") {
    const ids = matchingArticles().map(item => item.id);
    if (ids.length > 60) return speak("一次最多导出 60 篇，请先缩小筛选范围。");
    selection.clear();
    for (const id of ids) selection.add(id);
    shelfResults();
  }
  if (action === "wordScope" || action === "wordPage") {
    if (action === "wordScope") {
      wordScope = a;
      wordPage = 1;
      for (const tab of document.querySelectorAll("#word-filters button"))
        tab.setAttribute("aria-pressed", String(tab === target));
    } else wordPage = Number(a);
    await loadWords();
  }
  if (action === "context") await showContexts(target.dataset.word);
  if (action === "highlight" && reader) {
    marked = !marked;
    localStorage.setItem("lexiread-bold", marked ? "1" : "0");
    app.querySelector(".read-copy").classList.toggle("highlight",marked);
    target.setAttribute("aria-pressed",String(marked));
  }
  if (action === "mode" && reader) {
    const top = document.querySelector(".read-copy").getBoundingClientRect().top + scrollY;
    mode = a;
    read(reader);
    scrollTo(0, Math.min(scrollY, Math.max(0,top - 65)));
  }
  if ((action === "save" || action === "finish") && reader) {
    const prop = action === "save" ? "saved" : "finished";
    const value = !reader[prop];
    await api(`/article/${reader.id}`,{[prop]:value});
    reader[prop] = value;
    if (action === "finish") {
      target.textContent = value ? "✓ 已读完" : "标记读完";
      speak(value ? "已记录本篇的词汇遇见次数。" : "已改为待阅读。");
    } else {
      target.textContent = value ? "★ 已收藏" : "☆ 收藏";
      target.setAttribute("aria-pressed",String(value));
    }
  }
  if (action === "term" && reader) {
    const paragraph = reader.paragraphs[Number(a)];
    const part = paragraph.en[Number(b)];
    const meanings = [...new Set(paragraph.zh.filter(p => p.word === part.word).map(p => p.text))];
    showDialog(`<p class="eyebrow">语境释义</p><h2 lang="en">${esc(part.word)}</h2><p><strong>${esc(meanings.join(" / "))}</strong></p>
      ${btn("★ 加入待强化","difficult",true,`data-word="${esc(part.word)}"`)}`);
  }
  if (action === "difficult") {
    await api("/word",{word:target.dataset.word,difficult:true});
    speak("已加入待强化，合适时会出现在后续文章。");
    dialog.close();
  }
}
document.addEventListener("click",async event => {
  const target = event.target.closest("button[data-action],button[data-difficult]");
  if (!target) return;
  target.disabled = true;
  try {
    if (target.dataset.difficult) {
      await api("/word",{word:target.dataset.difficult,difficult:target.getAttribute("aria-pressed") !== "true"});
      await loadWords();
    } else await onAction(target);
  } catch (error) { speak(error.message); }
  finally { target.disabled = false; }
});
document.addEventListener("submit",async event => {
  event.preventDefault();
  const form = event.target, data = new FormData(form), submit = form.querySelector("[type=submit]");
  submit.disabled = true;
  try {
    if (form.id === "login") {
      await api("/login",{code:data.get("code").trim()});
      await navigate();
      return;
    }
    const file = data.get("file");
    if (file?.size > 3500000) throw new Error("文件过大，请分批导入。");
    const text = file?.size ? await file.text() : String(data.get("text") || "").trim();
    if (!text) throw new Error("请选择文件或粘贴内容。");
    if (form.id === "word-import") {
      const result = await api("/import",{text});
      speak(`新增 ${result.added} 词，已有 ${result.existing} 词${result.ignored ? `，跳过 ${result.ignored} 条无效内容` : ""}。`);
    } else {
      const result = await api("/articles/import",{text});
      speak(`已加入 ${result.added} 篇文章。`);
    }
    dialog.close();
    await navigate();
  } catch (error) { speak(error.message); }
  finally { submit.disabled = false; }
});
document.addEventListener("change",event => {
  if (event.target.id === "shelf-edition" || event.target.id === "shelf-topic") {
    if (event.target.id === "shelf-edition") shelfEdition = event.target.value;
    else shelfTopic = event.target.value;
    shelfPage = 1;
    shelfResults();
  }
  if (!event.target.dataset.pick) return;
  const id = Number(event.target.dataset.pick);
  if (event.target.checked) selection.add(id);
  else selection.delete(id);
  const count = document.querySelector("#shelf-results .query-count");
  if (count) count.textContent = `${matchingArticles().length} 篇 · 已选 ${selection.size} 篇`;
});
document.addEventListener("input",event => {
  if (event.target.id === "shelf-search") {
    shelfQuery = event.target.value;
    shelfPage = 1;
    shelfResults();
  } else if (event.target.id === "word-search") {
    clearTimeout(searchTimer);
    wordPage = 1;
    searchTimer = setTimeout(() => loadWords().catch(error => speak(error.message)),120);
  }
});
addEventListener("hashchange",navigate);
addEventListener("scroll",() => {
  if (!reader) return;
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => saveProgress().catch(() => {}),550);
},{passive:true});
addEventListener("pagehide",() => saveProgress(true).catch(() => {}));
setInterval(async () => {
  if (!state || document.hidden) return;
  try {
    const next = await api("/state");
    const changed = next.articles.length !== state.articles.length;
    state = next;
    if (changed && !reader && !dialog.open) {
      if (!location.hash || location.hash === "#home") home();
      else if (location.hash === "#library") library();
    }
  } catch {}
},4200);
navigate();

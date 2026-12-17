"use strict";
/* 词境 · 离线版：浏览器端真 PDF 导出（pdf-lib + @pdf-lib/fontkit，嵌入中英文字体子集）。
 * - 两页 A4 / 篇：英文原文一页、参考译文一页，版式对齐电脑版 pdf_export.py（reportlab）。
 * - 手写笔记按“所在段落/标题 + 归一化坐标”映射进 PDF：英文层 → 英文页，中文层 → 中文页，双语层按锚点拆到两页。
 * - 导出后用系统分享（iPad：存储到文件/AirDrop）或下载保存。
 */
(function (global) {
  const MM = 72 / 25.4;
  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const LEFT = 22 * MM;
  const LINE_W = PAGE_W - 2 * LEFT;
  const TITLE_SIZE = 23, TITLE_LEADING = 29;
  const INK_REF_WIDTH = 735; // 网页阅读栏宽（CSS px），用来换算手写笔迹粗细
  const CLOSING = new Set([...'，。！？、；：）》】」』”’％…,.!?;:%']);
  const OPENING = new Set([...'（《【「『“‘(']);
  const FONT_URLS = {
    zhRegular: '/fonts/pdf/zh-regular.ttf',
    zhBold: '/fonts/pdf/zh-bold.ttf',
    enRegular: '/fonts/pdf/en-regular.ttf',
    enBold: '/fonts/pdf/en-bold.ttf',
  };

  function rgb(color) {
    const n = parseInt(String(color).replace('#', ''), 16);
    return global.PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }
  const INK_COLOR = '#151a15', GREEN = '#29493a', GRAY = '#5e655e', LINE = '#bcc9bd', BLACK = '#000000';

  /* ---------------- loading ---------------- */
  let libsPromise = null;
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error('PDF 组件加载失败：' + src + '（请检查网络后重试）'));
      document.head.appendChild(script);
    });
  }
  async function ensureLibs() {
    if (global.PDFLib && global.fontkit) return;
    if (!libsPromise) {
      libsPromise = (async () => {
        if (!global.PDFLib) await loadScript('/vendor/pdf-lib.min.js');
        if (!global.fontkit) await loadScript('/vendor/fontkit.umd.min.js');
        if (!global.PerfectFreehand) await loadScript('/vendor/perfect-freehand.js');
      })().finally(() => { libsPromise = null; });
    }
    await libsPromise;
    if (!global.PDFLib || !global.fontkit) throw new Error('PDF 组件加载失败，请联网后重试。');
    if (!global.PerfectFreehand) throw new Error('手写组件加载失败，请刷新后重试。');
  }
  async function loadBytes(url) {
    if (global.__lexiPdfLoadBytes) return global.__lexiPdfLoadBytes(url);
    const response = await fetch(url);
    if (!response.ok) throw new Error('PDF 字体加载失败：' + url);
    return new Uint8Array(await response.arrayBuffer());
  }
  let fontBytesPromise = null;
  function loadFonts() {
    if (!fontBytesPromise) {
      fontBytesPromise = Promise.all(Object.entries(FONT_URLS).map(async ([key, url]) => [key, await loadBytes(url)]))
        .then(entries => Object.fromEntries(entries))
        .catch(error => { fontBytesPromise = null; throw error; });
    }
    return fontBytesPromise;
  }

  /* ---------------- measuring ---------------- */
  function wrapFonts(raw) {
    const cache = new Map();
    const wrap = font => ({
      raw: font,
      w(text, size) {
        const key = size + '|' + text;
        let value = cache.get(key);
        if (value === undefined) { value = font.widthOfTextAtSize(text, size); cache.set(key, value); }
        return value;
      },
    });
    return {
      zh: { regular: wrap(raw.zhRegular), bold: wrap(raw.zhBold) },
      en: { regular: wrap(raw.enRegular), bold: wrap(raw.enBold) },
    };
  }

  /* ---------------- line breaking ---------------- */
  function wrapPlainWords(text, font, size, lineWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '', width = 0;
    const space = font.w(' ', size);
    for (const word of words) {
      const w = font.w(word, size);
      if (line && width + space + w > lineWidth + 0.05) { lines.push(line); line = word; width = w; }
      else { if (line) { line += ' ' + word; width += space + w; } else { line = word; width = w; } }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [''];
  }
  function wrapPlainCJK(text, font, size, lineWidth) {
    const chars = [...String(text)];
    const lines = [];
    let line = [], width = 0;
    for (const ch of chars) {
      const w = font.w(ch, size);
      if (line.length && width + w > lineWidth + 0.05) {
        while (line.length > 1 && (CLOSING.has(ch) || OPENING.has(line[line.length - 1]))) {
          const moved = line.pop();
          lines.push(line.join(''));
          line = [moved];
          width = font.w(moved, size);
        }
        if (line.length) { lines.push(line.join('')); line = []; width = 0; }
      }
      line.push(ch);
      width += w;
    }
    if (line.length) lines.push(line.join(''));
    return lines.length ? lines : [''];
  }
  function wrapEnglishRuns(runs, lineWidth, size, fonts) {
    const atoms = [];
    for (const run of runs) {
      for (const piece of String(run.text).split(/(\s+)/)) {
        if (!piece) continue;
        if (/^\s+$/.test(piece)) atoms.push({ space: true, text: ' ', bold: run.bold });
        else atoms.push({ space: false, text: piece, bold: run.bold });
      }
    }
    const spaceWidth = fonts.en.regular.w(' ', size);
    const lines = [];
    let line = [], width = 0;
    const flush = () => {
      while (line.length && line[line.length - 1].space) line.pop();
      if (line.length) lines.push(line);
      line = []; width = 0;
    };
    for (const atom of atoms) {
      if (atom.space) {
        if (!line.length) continue;
        line.push(atom); width += spaceWidth;
        continue;
      }
      const font = atom.bold ? fonts.en.bold : fonts.en.regular;
      const w = font.w(atom.text, size);
      if (line.length && width + w > lineWidth + 0.05) flush();
      line.push(atom); width += w;
    }
    flush();
    return lines;
  }
  function wrapChineseParts(parts, lineWidth, size, fonts) {
    const chars = [];
    for (const part of parts) for (const ch of [...String(part.text)]) chars.push([ch, !!part.word]);
    const measures = chars.map(([ch, bold]) => (bold ? fonts.zh.bold : fonts.zh.regular).w(ch, size));
    const lines = [];
    let start = 0;
    while (start < chars.length) {
      let end = start, width = 0;
      while (end < chars.length && width + measures[end] <= lineWidth + 0.05) { width += measures[end]; end++; }
      while (end > start + 1 && end < chars.length) {
        if (chars[end][0] !== undefined && !CLOSING.has(chars[end][0]) && !OPENING.has(chars[end - 1][0])) break;
        end--;
      }
      end = Math.max(start + 1, end);
      lines.push(chars.slice(start, end));
      start = end;
    }
    return lines;
  }

  /* ---------------- body layout ---------------- */
  const EN_SIZES = [[12, 18.4, 11], [11.6, 17.0, 9], [11.2, 16.1, 8], [10.8, 15.3, 7]];
  const ZH_SIZES = [[12.8, 21.5, 15], [12.2, 19.7, 13], [11.6, 17.9, 10], [10.8, 15.8, 8]];

  function layoutEnglish(paragraphs, size, leading, gap, fonts, emphasize) {
    const paras = paragraphs.map(paragraph => {
      const runs = paragraph.en.map(part => ({ text: part.text, bold: !!(emphasize && part.word) }));
      const lines = wrapEnglishRuns(runs, LINE_W, size, fonts);
      return { lines, height: lines.length * leading };
    });
    const total = paras.reduce((n, p) => n + p.height, 0) + gap * (paras.length - 1);
    return { paras, total, size, leading, gap };
  }
  function layoutChinese(paragraphs, size, leading, gap, fonts) {
    const paras = paragraphs.map(paragraph => {
      const lines = wrapChineseParts(paragraph.zh, LINE_W, size, fonts);
      return { lines, height: lines.length * leading };
    });
    const total = paras.reduce((n, p) => n + p.height, 0) + gap * (paras.length - 1);
    return { paras, total, size, leading, gap };
  }
  function fitLayout(paragraphs, sizes, fonts, emphasize, available, chinese) {
    for (const [size, leading, gap] of sizes) {
      const layout = chinese ? layoutChinese(paragraphs, size, leading, gap, fonts) : layoutEnglish(paragraphs, size, leading, gap, fonts, emphasize);
      if (layout.total <= available + 0.05) return layout;
    }
    throw new Error('文章超出单页可读范围，请先调整篇幅再导出。');
  }

  /* ---------------- drawing ---------------- */
  function mergeRuns(items, keyOf, textOf = item => item.text) {
    const runs = [];
    for (const item of items) {
      const key = keyOf(item);
      const text = textOf(item);
      if (runs.length && runs[runs.length - 1].key === key) runs[runs.length - 1].text += text;
      else runs.push({ key, text });
    }
    return runs;
  }
  function drawEnglishBody(page, layout, startTop, fonts) {
    // 统一用「顶部向下」的坐标：top（y）向下增大；写 PDF 时转成 PAGE_H - y
    let top = startTop;
    const regions = [];
    for (const para of layout.paras) {
      regions.push({ x: LEFT, y: top, width: LINE_W, height: para.height });
      for (const line of para.lines) {
        const baseline = top + (layout.leading - layout.size) / 2 + layout.size * 0.82;
        const runs = mergeRuns(line, atom => atom.bold ? 1 : 0);
        let x = LEFT;
        for (const run of runs) {
          const font = run.key ? fonts.en.bold : fonts.en.regular;
          page.drawText(run.text, { x, y: PAGE_H - baseline, size: layout.size, font: font.raw, color: rgb(run.key ? BLACK : INK_COLOR) });
          x += font.w(run.text, layout.size);
        }
        top += layout.leading;
      }
      top += layout.gap;
    }
    return regions;
  }
  function drawChineseBody(page, layout, startTop, fonts) {
    let top = startTop;
    const regions = [];
    for (const para of layout.paras) {
      regions.push({ x: LEFT, y: top, width: LINE_W, height: para.height });
      for (const line of para.lines) {
        const baseline = top + layout.size;
        const runs = mergeRuns(line, pair => pair[1] ? 1 : 0, pair => pair[0]);
        let x = LEFT;
        for (const run of runs) {
          const font = run.key ? fonts.zh.bold : fonts.zh.regular;
          page.drawText(run.text, { x, y: PAGE_H - baseline, size: layout.size, font: font.raw, color: rgb(run.key ? BLACK : INK_COLOR) });
          x += font.w(run.text, layout.size);
        }
        top += layout.leading;
      }
      top += layout.gap;
    }
    return regions;
  }
  function drawTitle(page, article, side, fonts, emphasisUnused) {
    const chinese = side === 'zh';
    const titleText = chinese ? article.title_zh : article.title;
    const font = chinese ? fonts.zh.bold : fonts.en.bold;
    const lines = chinese ? wrapPlainCJK(titleText, font, TITLE_SIZE, LINE_W) : wrapPlainWords(titleText, font, TITLE_SIZE, LINE_W);
    const titleTop = 40 * MM;
    let top = titleTop;
    for (const line of lines) {
      const w = font.w(line, TITLE_SIZE);
      const x = LEFT + (LINE_W - w) / 2;
      const baseline = top + (TITLE_LEADING - TITLE_SIZE) / 2 + TITLE_SIZE * 0.82;
      page.drawText(line, { x, y: PAGE_H - baseline, size: TITLE_SIZE, font: font.raw, color: rgb(INK_COLOR) });
      top += TITLE_LEADING;
    }
    const height = lines.length * TITLE_LEADING;
    return { height, region: { x: LEFT, y: 40 * MM, width: LINE_W, height: height + 9 * MM } };
  }
  function drawArticlePage(page, article, side, fonts, pageNo, options) {
    const chinese = side === "zh";
    const label = chinese ? "参考译文" : "英文原文";
    // 以下都用「顶部向下」坐标（y 向下增大），画到 PDF 时转成 PAGE_H - y
    // header
    page.drawLine({ start: { x: LEFT, y: PAGE_H - 24 * MM }, end: { x: PAGE_W - LEFT, y: PAGE_H - 24 * MM }, thickness: 0.65, color: rgb(LINE) });
    page.drawText('词境', { x: LEFT, y: PAGE_H - 20 * MM, size: 12, font: fonts.zh.bold.raw, color: rgb(GREEN) });
    const meta = article.topic + '  /  考研英语二精读';
    page.drawText(meta, { x: PAGE_W - LEFT - fonts.zh.regular.w(meta, 9.5), y: PAGE_H - 20 * MM, size: 9.5, font: fonts.zh.regular.raw, color: rgb(GREEN) });
    page.drawText(label, { x: (PAGE_W - fonts.zh.regular.w(label, 9.2)) / 2, y: PAGE_H - 35 * MM, size: 9.2, font: fonts.zh.regular.raw, color: rgb(GREEN) });
    // title
    const title = drawTitle(page, article, side, fonts);
    const bodyTop = 40 * MM + title.height + 9 * MM;
    const available = PAGE_H - 26 * MM - bodyTop;
    // body
    let layout, regions;
    if (chinese) {
      layout = fitLayout(article.paragraphs, ZH_SIZES, fonts, false, available, true);
      regions = drawChineseBody(page, layout, bodyTop, fonts);
    } else {
      layout = fitLayout(article.paragraphs, EN_SIZES, fonts, !!options.bold, available, false);
      regions = drawEnglishBody(page, layout, bodyTop, fonts);
    }
    // footer
    page.drawLine({ start: { x: LEFT, y: 21 * MM }, end: { x: PAGE_W - LEFT, y: 21 * MM }, thickness: 0.65, color: rgb(LINE) });
    const footLeft = chinese ? (article.terms.length + ' 个重点词') : (article.count + ' 英文词');
    page.drawText(footLeft, { x: LEFT, y: 15.8 * MM, size: 8.5, font: fonts.zh.regular.raw, color: rgb(GRAY) });
    const footRight = label + '   ' + String(pageNo).padStart(2, '0');
    page.drawText(footRight, { x: PAGE_W - LEFT - fonts.zh.regular.w(footRight, 8.5), y: 15.8 * MM, size: 8.5, font: fonts.zh.regular.raw, color: rgb(GRAY) });
    return { side, titleRegion: title.region, paraRegions: regions, bodyTop };
  }

  /* ---------------- ink ---------------- */
  function collectInkStrokes(layers, article, side, info) {
    const prefix = article.id + ':';
    const out = [];
    const push = (stroke) => {
      const anchor = stroke && stroke.anchor;
      if (!anchor) return;
      let region = null;
      if (anchor.kind === 'title') region = info.titleRegion;
      else if (side === 'en' && anchor.kind === 'en') region = info.paraRegions[anchor.index];
      else if (side === 'zh' && anchor.kind === 'zh') region = info.paraRegions[anchor.index];
      if (region) out.push({ stroke, region });
    };
    if (side === 'en') {
      for (const stroke of layers[prefix + 'en'] || []) push(stroke);
      for (const stroke of layers[prefix + 'dual'] || []) {
        if (stroke.anchor && (stroke.anchor.kind === 'en' || stroke.anchor.kind === 'title')) push(stroke);
      }
    } else {
      for (const stroke of layers[prefix + 'zh'] || []) push(stroke);
      for (const stroke of layers[prefix + 'dual'] || []) {
        if (stroke.anchor && stroke.anchor.kind === 'zh') push(stroke);
      }
    }
    return out;
  }
  function drawInk(page, items) {
    const scale = LINE_W / INK_REF_WIDTH;
    for (const { stroke, region } of items) {
      if (!Array.isArray(stroke.points) || !stroke.points.length) continue;
      const highlighter = stroke.tool === 'highlighter';
      const points = [];
      for (const point of stroke.points) {
        const nx = Number(point[0]) || 0, ny = Number(point[1]) || 0, pressure = Number(point[2]) || 0.5;
        let x = region.x + nx * region.width;
        let y = region.y + ny * region.height;
        x = Math.max(4 * MM, Math.min(PAGE_W - 4 * MM, x));
        y = Math.max(4 * MM, Math.min(PAGE_H - 4 * MM, y));
        points.push([x, y, Math.max(0.05, Math.min(1, pressure))]);
      }
      const rawSize = Number(stroke.size) || 3;
      const size = Math.max(0.6, Math.min(highlighter ? 34 : 16, rawSize * scale));
      const outline = global.PerfectFreehand.getStroke(points, {
        size, thinning: highlighter ? 0.12 : 0.55, smoothing: 0.55, streamline: 0.5,
        simulatePressure: !points.some(p => Math.abs(p[2] - 0.5) > 0.03), last: true,
      });
      if (!outline || outline.length < 3) continue;
      const path = 'M ' + outline.map(p => p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join(' L ') + ' Z';
      const options = { x: 0, y: PAGE_H, color: rgb(stroke.color || '#1b1b1b') };
      if (highlighter) {
        options.opacity = 0.34;
        const multiply = global.PDFLib.BlendMode && global.PDFLib.BlendMode.Multiply;
        if (multiply) options.blendMode = multiply;
      }
      try { page.drawSvgPath(path, options); } catch (error) { /* 单笔异常不影响整份导出 */ }
    }
  }

  /* ---------------- build ---------------- */
  function pageNumbers(ids) {
    const numbers = String(ids).split(',').map(Number).filter(n => Number.isInteger(n) && n > 0);
    if (!numbers.length) throw new Error('请选择要导出的文章。');
    if (numbers.length > 60) throw new Error('一次最多导出 60 篇。');
    return numbers;
  }
  async function buildPdf(ids, options = {}) {
    await ensureLibs();
    const numbers = pageNumbers(ids);
    const articles = numbers.map(n => global.LexiOffline.getArticle(n));
    const layers = options.ink === false ? {} : (global.LexiNotes && global.LexiNotes.exportLayers ? await global.LexiNotes.exportLayers(numbers) : {});
    const bytes = await loadFonts();
    const doc = await global.PDFLib.PDFDocument.create();
    doc.registerFontkit(global.fontkit);
    const raw = {
      zhRegular: await doc.embedFont(bytes.zhRegular, { subset: true }),
      zhBold: await doc.embedFont(bytes.zhBold, { subset: true }),
      enRegular: await doc.embedFont(bytes.enRegular, { subset: true }),
      enBold: await doc.embedFont(bytes.enBold, { subset: true }),
    };
    const fonts = wrapFonts(raw);
    let pageNo = 0;
    for (const article of articles) {
      for (const side of ['en', 'zh']) {
        pageNo++;
        const page = doc.addPage([PAGE_W, PAGE_H]);
        const info = drawArticlePage(page, article, side, fonts, pageNo, options);
        if (options.ink !== false) {
          const items = collectInkStrokes(layers, article, side, info);
          if (items.length) drawInk(page, items);
        }
      }
    }
    const first = articles[0];
    doc.setTitle(articles.length === 1 ? first.title : '词境精读合集');
    doc.setAuthor('词境');
    doc.setSubject('考研英语二精读 · 词境 LexiRead 离线版');
    doc.setCreator('词境 LexiRead（离线版）');
    doc.setProducer('pdf-lib');
    const out = await doc.save();
    return { bytes: out, pages: pageNo, count: articles.length, articles: numbers };
  }

  /* ---------------- delivery UI ---------------- */
  let lastPdf = null;
  function safeName(value) {
    return String(value || '词境精读').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '词境精读';
  }
  function canShareFiles(file) {
    try {
      return typeof navigator !== 'undefined' && typeof navigator.share === 'function' &&
        (!navigator.canShare || navigator.canShare({ files: [file] }));
    } catch (error) { return false; }
  }
  function isIOSStandalone() {
    try {
      const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
      const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
      const standalone = (typeof navigator !== "undefined" && navigator.standalone === true) ||
        (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches);
      return ios && standalone;
    } catch (error) { return false; }
  }
  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const anchor = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  }
  async function shareLast() {
    if (!lastPdf) return;
    const file = new File([lastPdf.bytes], lastPdf.name, { type: 'application/pdf' });
    try {
      if (typeof navigator.share !== 'function' || (navigator.canShare && !navigator.canShare({ files: [file] }))) {
        if (isIOSStandalone()) {
          if (global.showDialog) global.showDialog(`<p class="eyebrow">导出完成</p><h2>PDF 已生成</h2>
            <p>当前系统分享不可用。主屏幕模式下直接下载可能无法返回应用，建议把本站用 Safari 标签页打开后再导出。</p>
            <div class="actions pdf-actions"><button class="btn primary" data-pdf-action="download">仍然下载 PDF</button><button class="btn" data-pdf-action="open">打开预览</button></div>`);
          return;
        }
        saveBlob(new Blob([lastPdf.bytes], { type: 'application/pdf' }), lastPdf.name);
        if (global.speak) global.speak('已开始下载 PDF。');
        return;
      }
      await navigator.share({ files: [file], title: lastPdf.name });
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      if (isIOSStandalone()) {
        if (global.showDialog) global.showDialog(`<p class="eyebrow">导出完成</p><h2>PDF 已生成</h2>
          <p>系统分享未完成。iOS 主屏幕模式下直接下载可能无法返回应用；可以再试一次分享，或改用 Safari 标签页打开本站导出。</p>
          <div class="actions pdf-actions"><button class="btn primary" data-pdf-action="share">再试一次分享</button><button class="btn" data-pdf-action="download">仍然下载 PDF</button></div>`);
        return;
      }
      saveBlob(new Blob([lastPdf.bytes], { type: 'application/pdf' }), lastPdf.name);
      if (global.speak) global.speak('系统分享不可用，已改为下载 PDF。');
    }
  }
  function presentPdf(result, options) {
    const file = new File([result.bytes], result.name, { type: 'application/pdf' });
    lastPdf = result;
    const shareable = canShareFiles(file);
    const iosStandalone = isIOSStandalone();
    let actions = '';
    if (shareable) actions += '<button class="btn primary" data-pdf-action="share">存储 / 分享 PDF</button>';
    if (!iosStandalone || !shareable) {
      actions += `<button class="btn ${shareable ? '' : 'primary'}" data-pdf-action="download">下载 PDF</button>`;
      actions += '<button class="btn" data-pdf-action="open">打开预览</button>';
    }
    const tip = shareable
      ? (iosStandalone ? '点「存储 / 分享 PDF」→ 选「存储到文件」；也可以 AirDrop 或发到微信。' : '点「存储 / 分享 PDF」可存到「文件」/ AirDrop；桌面浏览器会走系统分享或下载。')
      : (iosStandalone ? '当前系统分享不可用：建议改用 Safari 标签页打开本站再导出。' : '点「下载 PDF」保存；iPad 上也可用系统分享面板存到「文件」。');
    const html = `<p class="eyebrow">导出完成</p><h2>PDF 已生成</h2>
      <p>${result.count} 篇 · ${result.pages} 页 A4${options.ink === false ? '（不含手写笔记）' : ' · 含手写笔记'}，已嵌入中英文字体。</p>
      <p class="muted">${tip}</p>
      <div class="actions pdf-actions">${actions}</div>`;
    if (typeof global.showDialog === 'function') global.showDialog(html);
    else if (global.dialog) { global.dialog.innerHTML = html; global.dialog.showModal?.(); }
    else saveBlob(new Blob([result.bytes], { type: 'application/pdf' }), result.name);
  }
  async function exportPdf(ids, options = {}) {
    const numbers = pageNumbers(ids);
    const result = await buildPdf(ids, options);
    const articles = numbers.map(n => global.LexiOffline.getArticle(n));
    const name = (articles.length === 1 ? safeName(articles[0].title_zh || articles[0].title) : '词境精读合集（' + numbers.length + '篇）') + '.pdf';
    const full = Object.assign({}, result, { name });
    presentPdf(full, options);
    return full;
  }
  function openLast() {
    if (!lastPdf) return;
    const url = URL.createObjectURL(new Blob([lastPdf.bytes], { type: 'application/pdf' }));
    const win = window.open(url, '_blank');
    if (!win) saveBlob(new Blob([lastPdf.bytes], { type: 'application/pdf' }), lastPdf.name);
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  }
  function bindUi() {
    document.addEventListener('click', event => {
      const button = event.target.closest && event.target.closest('[data-pdf-action]');
      if (!button) return;
      const action = button.dataset.pdfAction;
      if (action === 'share') shareLast();
      else if (action === 'download') { if (lastPdf) { saveBlob(new Blob([lastPdf.bytes], { type: 'application/pdf' }), lastPdf.name); if (global.speak) global.speak('已开始下载 PDF。'); } }
      else if (action === 'open') openLast();
    });
  }
  if (typeof document !== "undefined") bindUi();

  global.LexiPdf = {
    exportPdf, buildPdf, presentPdf, exportDialog: exportPdf,
    lastExport: () => lastPdf,
    _debug: { wrapEnglishRuns, wrapChineseParts, wrapPlainWords, wrapPlainCJK, layoutEnglish, layoutChinese, pageNumbers },
  };
})(typeof window !== "undefined" ? window : globalThis);

"use strict";
/* 词境 · 离线版：文章手写笔记层
 * - iPad：Apple Pencil / 手指直接在文章上写字；可切「手指写」开关（关掉后手指滚动、Pencil 仍写）。
 * - 工具：钢笔（黑/红/蓝/绿）、荧光笔、整笔橡皮、撤销/重做、清空；笔迹按「文章 + 阅读模式」持久化在 IndexedDB。
 * - 墨迹锚定在「标题 / 英文段落 / 中文段落」上（归一化坐标），滚动、切换模式、重新打开都能对齐；导出 PDF 时按同一锚点映射。
 * - 笔迹平滑/压感轮廓用 perfect-freehand（MIT，tldraw 出品）；交互参考 Xournal++ / Rnote 的笔、荧光笔、橡皮、撤销模型。
 */
(function (global) {
  const DB_NAME = "lexiread-notes", STORE_NAME = "layers";
  const FALLBACK_KEY = "lexiread-notes-fallback-v1";
  const MODES = ["en", "zh", "dual"];
  const FINGER_KEY = "lexiread-ink-finger";
  const PEN_GUARD_MS = 120; // Pencil 抬笔后极短时间内也忽略新触摸（已按下的掌托已在 ignoredTouches 里，不受此限制）
  const PEN_COLORS = ["#1d2a22", "#c0392b", "#2457c5", "#2f7d4f"];
  const HIGHLIGHT_COLOR = "#ffd43b";
  const PEN_SIZES = { "2": 2.2, "3.5": 3.6, "5": 5.4 };
  const HIGH_SIZES = { "2": 10, "3.5": 16, "5": 24 };

  /* ---------------- storage: IndexedDB（失败退回 localStorage） ---------------- */
  let dbPromise = null;
  function openDb() {
    if (!("indexedDB" in global)) return Promise.reject(new Error("no indexedDB"));
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("indexedDB error"));
      }).catch(error => { dbPromise = null; throw error; });
    }
    return dbPromise;
  }
  function fallbackRead() {
    try { return JSON.parse(global.localStorage.getItem(FALLBACK_KEY) || "{}"); } catch (error) { return {}; }
  }
  function fallbackWrite(data) {
    try { global.localStorage.setItem(FALLBACK_KEY, JSON.stringify(data)); } catch (error) { /* quota */ }
  }
  async function storageGet(key) {
    try {
      const db = await openDb();
      return await new Promise((resolve, reject) => {
        const request = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error);
      });
    } catch (error) { return fallbackRead()[key] || null; }
  }
  async function storageSet(key, value) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } catch (error) { const all = fallbackRead(); all[key] = value; fallbackWrite(all); }
  }
  async function storageDelete(key) {
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (error) { const all = fallbackRead(); delete all[key]; fallbackWrite(all); }
  }

  /* ---------------- state ---------------- */
  const state = {
    article: null, mode: "en", key: null, mounted: false,
    strokes: [], undo: [], redo: [],
    noteMode: false, tool: "pen", color: PEN_COLORS[0], sizeKey: "3.5",
    fingerDraw: global.localStorage.getItem(FINGER_KEY) !== "0",
    userToggledFinger: false, touches: new Map(), ignoredTouches: new Set(),
    penDown: false, lastPenTime: 0,
    scroll: { active: false, primaryId: null, lastY: 0, lastT: 0, velocity: 0, pending: 0, raf: 0 },
    momentum: { raf: 0, v: 0 },
    regions: [], drawing: null, erasing: null, live: null, eraserPos: null,
    canvas: null, ctx: null, dpr: 1, toolbar: null, toggle: null,
    saveChain: Promise.resolve(), dirty: false, hinted: false, raf: 0,
    scrollHandler: null, resizeHandler: null,
  };

  function nowId() { return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7); }
  function currentSize() {
    const map = state.tool === "highlighter" ? HIGH_SIZES : PEN_SIZES;
    return map[state.sizeKey] || map["3.5"];
  }
  function currentColor() { return state.tool === "highlighter" ? HIGHLIGHT_COLOR : state.color; }
  function pressureOf(event) {
    if (event.pointerType === "pen" && event.pressure > 0) return Math.max(0.1, Math.min(1, event.pressure));
    if (event.pointerType === "touch" && event.pressure > 0) return Math.max(0.1, Math.min(1, event.pressure));
    return 0.5;
  }
  function toast(message) {
    if (typeof global.speak === "function") global.speak(message);
  }

  /* ---------------- regions & mapping ---------------- */
  function collectRegions() {
    const regions = [];
    const add = (element, kind, index) => {
      if (!element || !element.getClientRects().length) return;
      const rect = element.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      regions.push({
        kind, index,
        left: rect.left + global.scrollX, top: rect.top + global.scrollY,
        width: rect.width, height: rect.height,
      });
    };
    add(document.querySelector(".read-title"), "title", 0);
    document.querySelectorAll(".read-copy .pair").forEach((pair, index) => {
      for (const child of pair.children) {
        if (child.classList.contains("en")) add(child, "en", index);
        else if (child.classList.contains("zh")) add(child, "zh", index);
      }
    });
    state.regions = regions;
  }
  function regionFor(anchor) {
    if (!anchor) return null;
    return state.regions.find(region => region.kind === anchor.kind && region.index === anchor.index) || null;
  }
  function chooseAnchor(pointsDoc) {
    if (!state.regions.length || !pointsDoc.length) return null;
    let best = null, bestInside = -1, bestDist = Infinity;
    const cx = pointsDoc.reduce((sum, p) => sum + p[0], 0) / pointsDoc.length;
    const cy = pointsDoc.reduce((sum, p) => sum + p[1], 0) / pointsDoc.length;
    for (const region of state.regions) {
      let inside = 0;
      for (const [x, y] of pointsDoc) {
        if (x >= region.left - 20 && x <= region.left + region.width + 20 &&
            y >= region.top - 14 && y <= region.top + region.height + 14) inside++;
      }
      const dx = Math.max(region.left - cx, 0, cx - (region.left + region.width));
      const dy = Math.max(region.top - cy, 0, cy - (region.top + region.height));
      const distance = Math.hypot(dx, dy);
      if (inside > bestInside || (inside === bestInside && distance < bestDist)) {
        best = region; bestInside = inside; bestDist = distance;
      }
    }
    return best;
  }
  function strokePointsViewport(stroke, scrollY) {
    const region = regionFor(stroke.anchor);
    if (!region || !Array.isArray(stroke.points)) return null;
    const points = [];
    for (const point of stroke.points) {
      const nx = Number(point[0]) || 0, ny = Number(point[1]) || 0;
      const pressure = typeof point[2] === "number" ? point[2] : 0.5;
      points.push([region.left + nx * region.width, region.top + ny * region.height - scrollY, pressure]);
    }
    return points;
  }

  /* ---------------- drawing ---------------- */
  function paintStroke(ctx, points, tool, color, size) {
    if (!points || !points.length || !global.PerfectFreehand) return;
    const outline = global.PerfectFreehand.getStroke(points, {
      size, thinning: tool === "highlighter" ? 0.12 : 0.55,
      smoothing: 0.55, streamline: 0.5,
      simulatePressure: !points.some(p => Math.abs(p[2] - 0.5) > 0.03), last: true,
    });
    if (!outline || outline.length < 3) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < outline.length; i++) ctx.lineTo(outline[i][0], outline[i][1]);
    ctx.closePath();
    if (tool === "highlighter") { ctx.globalAlpha = 0.35; ctx.globalCompositeOperation = "multiply"; }
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
  function redraw() {
    if (!state.canvas || !state.ctx) return;
    const ctx = state.ctx, dpr = state.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, state.canvas.width, state.canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const scrollY = global.scrollY;
    for (const stroke of state.strokes) {
      const points = strokePointsViewport(stroke, scrollY);
      if (points) paintStroke(ctx, points, stroke.tool, stroke.color, stroke.size || 3);
    }
    if (state.live) paintStroke(ctx, state.live.points, state.live.tool, state.live.color, state.live.size);
    if (state.eraserPos && state.erasing) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(state.eraserPos[0], state.eraserPos[1], 16, 0, Math.PI * 2);
      ctx.strokeStyle = "#c0392b";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.restore();
    }
  }
  function scheduleRedraw() {
    if (state.raf) return;
    state.raf = global.requestAnimationFrame(() => { state.raf = 0; redraw(); });
  }
  function resizeCanvas() {
    if (!state.canvas) return;
    state.dpr = Math.min(global.devicePixelRatio || 1, 2);
    state.canvas.width = Math.round(global.innerWidth * state.dpr);
    state.canvas.height = Math.round(global.innerHeight * state.dpr);
    state.canvas.style.width = global.innerWidth + "px";
    state.canvas.style.height = global.innerHeight + "px";
    scheduleRedraw();
  }

  /* ---------------- persistence ---------------- */
  function persist() {
    if (!state.key) return state.saveChain;
    state.dirty = true;
    const key = state.key, strokes = state.strokes.slice();
    state.saveChain = state.saveChain
      .then(() => storageSet(key, { strokes, updated: Date.now() }))
      .then(() => { if (state.key === key) state.dirty = false; })
      .catch(() => {});
    return state.saveChain;
  }
  async function flush() {
    if (state.dirty) persist();
    await state.saveChain.catch(() => {});
  }
  async function loadCurrent() {
    const key = state.key;
    const record = await storageGet(key);
    if (!state.mounted || state.key !== key) return;
    state.strokes = Array.isArray(record && record.strokes) ? record.strokes : [];
    state.undo = []; state.redo = [];
    updateToolbar();
    redraw();
  }
  async function exportLayers(ids) {
    await flush();
    const numbers = (Array.isArray(ids) ? ids : [ids]).map(Number).filter(Number.isInteger);
    const keys = [];
    for (const id of numbers) for (const mode of MODES) keys.push(id + ":" + mode);
    const records = await Promise.all(keys.map(key => storageGet(key)));
    const out = {};
    keys.forEach((key, index) => {
      const record = records[index];
      const strokes = record && Array.isArray(record.strokes) ? record.strokes : [];
      if (strokes.length) out[key] = strokes;
      if (state.key === key && state.strokes.length) out[key] = state.strokes;
    });
    return out;
  }
  async function clearAllNotes() {
    await state.saveChain.catch(() => {});
    state.saveChain = Promise.resolve();
    state.dirty = false;
    try {
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (error) { fallbackWrite({}); }
    try { global.localStorage.removeItem(FALLBACK_KEY); } catch (error) { /* ignore */ }
    state.strokes = []; state.undo = []; state.redo = [];
    updateToolbar(); redraw();
  }

  /* ---------------- mutations ---------------- */
  function commit(next, options = {}) {
    if (options.undo !== false) {
      state.undo.push(state.strokes);
      if (state.undo.length > 40) state.undo.shift();
      state.redo = [];
    }
    state.strokes = next;
    updateToolbar();
    persist();
    redraw();
  }
  function undo() {
    if (!state.undo.length) return;
    state.redo.push(state.strokes);
    state.strokes = state.undo.pop();
    updateToolbar(); persist(); redraw();
  }
  function redo() {
    if (!state.redo.length) return;
    state.undo.push(state.strokes);
    state.strokes = state.redo.pop();
    updateToolbar(); persist(); redraw();
  }
  function clearLayer() {
    if (!state.strokes.length) return;
    if (!global.confirm("清空当前这一页（模式）的手写笔记？")) return;
    commit([]);
    toast("已清空本页笔记。");
  }

  /* ---------------- anchor & stroke finalize ---------------- */
  function finishStroke() {
    const drawing = state.drawing;
    state.drawing = null;
    state.live = null;
    if (!drawing || !drawing.points.length) { scheduleRedraw(); return; }
    const pointsDoc = drawing.points.map(([x, y]) => [x + global.scrollX, y + global.scrollY]);
    const anchor = chooseAnchor(pointsDoc);
    if (!anchor || anchor.width <= 0 || anchor.height <= 0) { scheduleRedraw(); return; }
    const points = drawing.points.map(([x, y, pressure], index) => {
      const [docX, docY] = pointsDoc[index];
      return [(docX - anchor.left) / anchor.width, (docY - anchor.top) / anchor.height, pressure];
    });
    const stroke = {
      id: nowId(), tool: drawing.tool, color: drawing.color, size: drawing.size,
      anchor: { kind: anchor.kind, index: anchor.index }, points,
    };
    state.strokes = state.strokes.concat([stroke]);
    state.undo.push(state.strokes.slice(0, -1));
    if (state.undo.length > 40) state.undo.shift();
    state.redo = [];
    updateToolbar(); persist(); scheduleRedraw();
  }

  function eraseAt(x, y) {
    if (!state.erasing) return;
    const scrollY = global.scrollY;
    const touches = stroke => {
      const points = strokePointsViewport(stroke, scrollY);
      if (!points) return false;
      const radius = Math.max(15, (stroke.size || 3) * 1.8);
      if (points.length === 1) return Math.hypot(points[0][0] - x, points[0][1] - y) <= radius;
      for (let i = 1; i < points.length; i++) {
        const [px, py] = points[i - 1], [qx, qy] = points[i];
        const dx = qx - px, dy = qy - py;
        const length2 = dx * dx + dy * dy;
        let t = length2 ? ((x - px) * dx + (y - py) * dy) / length2 : 0;
        t = Math.max(0, Math.min(1, t));
        if (Math.hypot(px + t * dx - x, py + t * dy - y) <= radius) return true;
      }
      return false;
    };
    const kept = state.strokes.filter(stroke => !touches(stroke));
    if (kept.length !== state.strokes.length) {
      state.strokes = kept;
      state.erasing.changed = true;
      persist(); scheduleRedraw();
    }
  }
  function finishErase() {
    const erasing = state.erasing;
    state.erasing = null;
    state.eraserPos = null;
    if (erasing && erasing.changed) {
      state.undo.push(erasing.before);
      if (state.undo.length > 40) state.undo.shift();
      state.redo = [];
      updateToolbar(); persist();
    }
    scheduleRedraw();
  }

  /* ---------------- pointer events ----------------
   * 重要：画布在笔记模式下始终 touch-action:none（Safari 里 touch-action:pan-y 也会把 Apple Pencil 的拖动
   * 当成滚动手势，导致「Pencil 只会上下拖、不写字」）。滚动由我们自己实现：
   *   - Apple Pencil / 鼠标 / 触控板：写字（或橡皮）；
   *   - 手指写 开：单指写字；双指滑动（第二根手指落下时取消当前笔画并滚动）；
   *   - 手指写 关：手指=滑动（单指/双指均可）；Pencil 仍写字；
   *   - 防掌托：Pencil 正在写或刚写完 450ms 内，忽略触摸；Pencil 落下时取消正在进行的触摸笔画/滚动。
   */
  function canvasPoint(event) {
    const rect = state.canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }
  function stopMomentum() {
    if (state.momentum.raf) global.cancelAnimationFrame(state.momentum.raf);
    state.momentum.raf = 0; state.momentum.v = 0;
  }
  function stopScrollLoop() {
    if (state.scroll.raf) global.cancelAnimationFrame(state.scroll.raf);
    state.scroll.raf = 0; state.scroll.pending = 0;
  }
  function queueScroll(dy) {
    state.scroll.pending += dy;
    if (state.scroll.raf) return;
    state.scroll.raf = global.requestAnimationFrame(() => {
      state.scroll.raf = 0;
      const delta = state.scroll.pending;
      state.scroll.pending = 0;
      if (Math.abs(delta) > 0.2) global.scrollBy(0, -delta);
    });
  }
  function beginMomentum(velocity) {
    stopMomentum();
    if (Math.abs(velocity) < 0.06) return;
    let v = velocity, last = performance.now();
    const step = now => {
      const dt = Math.min(40, Math.max(1, now - last));
      last = now;
      const before = global.scrollY;
      global.scrollBy(0, -v * dt);
      if (global.scrollY === before || Math.abs(v) < 0.02) { state.momentum.raf = 0; return; }
      v *= Math.pow(0.94, dt / 16);
      state.momentum.raf = global.requestAnimationFrame(step);
    };
    state.momentum.raf = global.requestAnimationFrame(step);
  }
  function beginTouchScroll(primaryId) {
    stopMomentum(); stopScrollLoop();
    state.scroll.active = true;
    state.scroll.primaryId = primaryId;
    const touch = state.touches.get(primaryId);
    state.scroll.lastY = touch ? touch.y : 0;
    state.scroll.lastT = performance.now();
    state.scroll.velocity = 0;
    state.eraserPos = null;
  }
  function touchScrollMove(pointerId, y) {
    if (!state.scroll.active || pointerId !== state.scroll.primaryId) return;
    const now = performance.now();
    const dy = y - state.scroll.lastY;
    const dt = Math.max(1, now - state.scroll.lastT);
    state.scroll.lastY = y; state.scroll.lastT = now;
    state.scroll.velocity = state.scroll.velocity * 0.65 + (dy / dt) * 0.35;
    queueScroll(dy);
  }
  function touchScrollEnd(pointerId) {
    if (!state.scroll.active || pointerId !== state.scroll.primaryId) return;
    let nextId = null;
    for (const id of state.touches.keys()) { if (id !== pointerId) { nextId = id; break; } }
    if (nextId !== null) {
      state.scroll.primaryId = nextId;
      const touch = state.touches.get(nextId);
      state.scroll.lastY = touch ? touch.y : state.scroll.lastY;
      state.scroll.lastT = performance.now();
      state.scroll.velocity = 0;
      return;
    }
    state.scroll.active = false;
    state.scroll.primaryId = null;
    const velocity = state.scroll.velocity;
    state.scroll.velocity = 0;
    if (Math.abs(velocity) > 0.06) beginMomentum(velocity);
  }
  function beginStroke(event, x, y) {
    state.drawing = {
      pointerId: event.pointerId, tool: state.tool, color: currentColor(), size: currentSize(),
      points: [[x, y, pressureOf(event)]],
      startX: x, startY: y, startT: performance.now(), moved: false,
    };
    state.live = { tool: state.tool, color: currentColor(), size: currentSize(), points: state.drawing.points };
    try { state.canvas.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
    scheduleRedraw();
  }
  function beginErase(event, x, y) {
    state.erasing = {
      pointerId: event.pointerId, before: state.strokes.slice(), changed: false,
      startX: x, startY: y, startT: performance.now(), moved: false,
    };
    state.eraserPos = [x, y];
    try { state.canvas.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
    eraseAt(x, y);
    scheduleRedraw();
  }
  function cancelStroke() {
    state.drawing = null; state.live = null;
    scheduleRedraw();
  }
  function cancelErase() {
    const erasing = state.erasing;
    if (!erasing) return;
    state.erasing = null; state.eraserPos = null;
    if (erasing.changed) { state.strokes = erasing.before; persist(); }
    scheduleRedraw();
  }
  function resetTouchState() {
    state.touches.clear();
    state.ignoredTouches.clear();
    state.scroll.active = false;
    state.scroll.primaryId = null;
    state.scroll.velocity = 0;
    stopScrollLoop(); stopMomentum();
  }
  // 笔记模式下轻点重点词 → 仍弹出释义（画布盖在正文上，用 elementsFromPoint 找到下面的 .term 再触发原版点击）
  function openWordAt(clientX, clientY) {
    let term = null;
    try {
      const stack = document.elementsFromPoint(clientX, clientY) || [];
      for (const element of stack) {
        const candidate = element.closest && element.closest(".term");
        if (candidate) { term = candidate; break; }
      }
    } catch (error) { term = null; }
    if (!term) return false;
    try { term.click(); } catch (error) { return false; }
    return true;
  }
  function onPointerDown(event) {
    if (!state.noteMode || !state.canvas) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    const type = event.pointerType;
    const now = performance.now();
    if (type === "touch") {
      // 防掌托：Pencil 正在写或刚抬笔的极短时间内忽略新触摸
      if (state.penDown || now - state.lastPenTime < PEN_GUARD_MS) {
        state.ignoredTouches.add(event.pointerId);
        return;
      }
      const [x, y] = canvasPoint(event);
      state.touches.set(event.pointerId, {
        x, y, lastY: y, lastT: now, startX: x, startY: y, startT: now, moved: false,
      });
      if (state.fingerDraw) {
        // 单指写字；第二根手指落下 → 取消当前笔画并改为双指滑动
        if (state.touches.size === 1 && !state.scroll.active && !state.drawing && !state.erasing) {
          stopMomentum();
          if (state.tool === "eraser") beginErase(event, x, y); else beginStroke(event, x, y);
          return;
        }
        if (state.drawing) cancelStroke();
        if (state.erasing) cancelErase();
        if (!state.scroll.active) {
          const first = state.touches.keys().next().value;
          beginTouchScroll(first);
        }
        return;
      }
      // 手指写关闭：手指=滑动（Pencil / 鼠标写字）
      if (!state.scroll.active) beginTouchScroll(event.pointerId);
      return;
    }
    // Pencil / 鼠标 / 触控板：写字（或橡皮）
    stopMomentum();
    if (state.drawing) cancelStroke();
    if (state.erasing) cancelErase();
    if (state.scroll.active) {
      state.scroll.active = false; state.scroll.primaryId = null; state.scroll.velocity = 0;
      stopScrollLoop();
    }
    for (const id of state.touches.keys()) state.ignoredTouches.add(id);
    if (type === "pen") {
      state.penDown = true;
      state.lastPenTime = now;
      if (state.fingerDraw && !state.userToggledFinger) {
        // 检测到 Pencil：自动切成「Pencil 写字、手指滑动」，更符合记笔记习惯
        state.fingerDraw = false;
        applyCanvasMode();
        toast("检测到 Apple Pencil：已切换为「Pencil 写字、手指滑动」；要手指写字可点「✋ 手指写」。");
      }
    }
    const [x, y] = canvasPoint(event);
    if (state.tool === "eraser") beginErase(event, x, y); else beginStroke(event, x, y);
  }
  function onPointerMove(event) {
    if (state.drawing && state.drawing.pointerId === event.pointerId) {
      event.preventDefault();
      const points = state.drawing.points;
      const samples = (typeof event.getCoalescedEvents === "function") ? event.getCoalescedEvents() : [];
      const list = samples && samples.length ? samples : [event];
      let changed = false;
      for (const sample of list) {
        const [x, y] = canvasPoint(sample);
        const last = points[points.length - 1];
        const pressure = pressureOf(sample);
        if (Math.hypot(x - last[0], y - last[1]) >= 1.1 || Math.abs(pressure - last[2]) > 0.1) {
          points.push([x, y, pressure]);
          changed = true;
        }
      }
      if (!state.drawing.moved) {
        const [mx, my] = canvasPoint(event);
        if (Math.hypot(mx - state.drawing.startX, my - state.drawing.startY) > 6) state.drawing.moved = true;
      }
      if (changed) scheduleRedraw();
      return;
    }
    if (state.erasing && state.erasing.pointerId === event.pointerId) {
      event.preventDefault();
      const [x, y] = canvasPoint(event);
      if (!state.erasing.moved && Math.hypot(x - state.erasing.startX, y - state.erasing.startY) > 6) state.erasing.moved = true;
      state.eraserPos = [x, y];
      eraseAt(x, y);
      scheduleRedraw();
      return;
    }
    if (event.pointerType === "touch") {
      if (state.ignoredTouches.has(event.pointerId)) { event.preventDefault(); return; }
      const touch = state.touches.get(event.pointerId);
      if (!touch) return;
      event.preventDefault();
      const [x, y] = canvasPoint(event);
      const now = performance.now();
      touch.x = x; touch.y = y; touch.lastY = y; touch.lastT = now;
      if (!touch.moved && Math.hypot(x - touch.startX, y - touch.startY) > 8) touch.moved = true;
      if (state.scroll.active) touchScrollMove(event.pointerId, y);
    }
  }
  function onPointerUp(event) {
    const pointerId = event.pointerId;
    if (state.drawing && state.drawing.pointerId === pointerId) {
      const drawing = state.drawing;
      const isTap = !drawing.moved && (performance.now() - drawing.startT) < 450;
      if (event.type !== "pointercancel" && !isTap) {
        const [x, y] = canvasPoint(event);
        const points = state.drawing.points;
        const last = points[points.length - 1];
        if (Math.hypot(x - last[0], y - last[1]) >= 0.4) points.push([x, y, pressureOf(event)]);
      }
      if (isTap && openWordAt(event.clientX, event.clientY)) {
        cancelStroke();
      } else if (isTap && event.pointerType === "touch") {
        cancelStroke(); // 手指轻点空白不落点
      } else {
        finishStroke();
      }
    } else if (state.erasing && state.erasing.pointerId === pointerId) {
      const erasing = state.erasing;
      const isTap = !erasing.moved && (performance.now() - erasing.startT) < 450;
      if (isTap && openWordAt(event.clientX, event.clientY)) cancelErase();
      else finishErase();
    } else if (state.ignoredTouches.has(pointerId)) {
      state.ignoredTouches.delete(pointerId);
    }
    if (event.pointerType === "touch" && state.touches.has(pointerId)) {
      const touch = state.touches.get(pointerId);
      const single = state.touches.size === 1;
      const isTap = single && touch && !touch.moved && (performance.now() - touch.startT) < 450;
      state.touches.delete(pointerId);
      if (event.type === "pointercancel") state.scroll.velocity = 0;
      if (isTap && !state.fingerDraw) state.scroll.velocity = 0;
      touchScrollEnd(pointerId);
      if (isTap && !state.fingerDraw) openWordAt(event.clientX, event.clientY);
    }
    if (event.pointerType === "pen") {
      state.penDown = false;
      state.lastPenTime = performance.now();
    }
  }

  /* ---------------- toolbar UI ---------------- */
  function updateToolbar() {
    if (!state.toggle) return;
    state.toggle.setAttribute("aria-pressed", String(state.noteMode));
    state.toggle.classList.toggle("active", state.noteMode);
    if (!state.toolbar) return;
    state.toolbar.hidden = !state.noteMode;
    state.toolbar.querySelectorAll("[data-ink-tool]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.inkTool === state.tool));
    });
    state.toolbar.querySelectorAll("[data-ink-color]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.inkColor === state.color));
    });
    state.toolbar.querySelectorAll("[data-ink-size]").forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.inkSize === state.sizeKey));
    });
    const finger = state.toolbar.querySelector('[data-ink-action="finger"]');
    if (finger) finger.setAttribute("aria-pressed", String(state.fingerDraw));
    const undoBtn = state.toolbar.querySelector('[data-ink-action="undo"]');
    const redoBtn = state.toolbar.querySelector('[data-ink-action="redo"]');
    if (undoBtn) undoBtn.disabled = !state.undo.length;
    if (redoBtn) redoBtn.disabled = !state.redo.length;
  }
  function applyCanvasMode() {
    if (!state.canvas) return;
    state.canvas.classList.toggle("active", state.noteMode);
    // 始终为 none：否则 Safari 会把 Apple Pencil 的拖动也当成滚动手势（手指滚动由我们自己的 pointer 逻辑实现）
    state.canvas.style.touchAction = "none";
    if (typeof document !== "undefined") document.body.classList.toggle("ink-mode", state.noteMode);
    updateToolbar();
  }
  function setNoteMode(on) {
    state.noteMode = !!on;
    document.body.classList.toggle("ink-mode", state.noteMode);
    if (!state.noteMode) {
      resetTouchState();
      if (state.drawing) cancelStroke();
      if (state.erasing) cancelErase();
      state.penDown = false;
    }
    applyCanvasMode();
    if (state.noteMode) {
      collectRegions();
      scheduleRedraw();
      if (!state.hinted) {
        state.hinted = true;
        toast("手写模式：Pencil/单指写，双指滑动（关「✋ 手指写」可单指滑动）；轻点重点词看释义；点「完成」退出。");
      }
    }
  }
  function toolbarHtml() {
    const colors = PEN_COLORS.map(color =>
      `<button class="ink-swatch" data-ink-color="${color}" style="--c:${color}" aria-label="笔色 ${color}" aria-pressed="false"></button>`).join("");
    return `<div class="ink-group" aria-label="工具">
        <button class="ink-btn" data-ink-tool="pen" aria-pressed="true">✎ 笔</button>
        <button class="ink-btn" data-ink-tool="highlighter" aria-pressed="false">▍荧光</button>
        <button class="ink-btn" data-ink-tool="eraser" aria-pressed="false">◻ 橡皮</button>
      </div>
      <div class="ink-group" aria-label="颜色">${colors}
        <button class="ink-size" data-ink-size="2" aria-pressed="false">细</button>
        <button class="ink-size" data-ink-size="3.5" aria-pressed="true">中</button>
        <button class="ink-size" data-ink-size="5" aria-pressed="false">粗</button>
      </div>
      <div class="ink-group" aria-label="操作">
        <button class="ink-btn" data-ink-action="undo" aria-label="撤销">↶</button>
        <button class="ink-btn" data-ink-action="redo" aria-label="重做">↷</button>
        <button class="ink-btn" data-ink-action="clear">清空</button>
        <button class="ink-btn" data-ink-action="finger" aria-pressed="true" title="开：单指写字、双指滑动；关：手指滑动、Apple Pencil/鼠标写字">✋ 手指写</button>
        <button class="ink-btn" data-ink-action="export">导出</button>
        <button class="ink-btn ink-done" data-ink-action="done">完成</button>
      </div>`;
  }
  function onToolbarClick(event) {
    const button = event.target.closest("button");
    if (!button || !state.toolbar || !state.toolbar.contains(button)) return;
    const dataset = button.dataset;
    if (dataset.inkTool) {
      state.tool = dataset.inkTool;
      applyCanvasMode();
      return;
    }
    if (dataset.inkColor) {
      state.color = dataset.inkColor;
      if (state.tool === "eraser") state.tool = "pen";
      applyCanvasMode();
      return;
    }
    if (dataset.inkSize) {
      state.sizeKey = dataset.inkSize;
      applyCanvasMode();
      return;
    }
    const action = dataset.inkAction;
    if (action === "undo") undo();
    else if (action === "redo") redo();
    else if (action === "clear") clearLayer();
    else if (action === "finger") {
      state.fingerDraw = !state.fingerDraw;
      state.userToggledFinger = true;
      resetTouchState();
      if (state.drawing) cancelStroke();
      if (state.erasing) cancelErase();
      state.penDown = false;
      try { global.localStorage.setItem(FINGER_KEY, state.fingerDraw ? "1" : "0"); } catch (error) { /* ignore */ }
      applyCanvasMode();
      toast(state.fingerDraw ? "手指写：单指写、双指滑动；要单指滑动请关掉它。" : "手指=滑动；Apple Pencil 仍可写（鼠标也可写）。");
    } else if (action === "export") {
      if (typeof global.showExport === "function" && state.article) global.showExport([state.article.id]);
    } else if (action === "done") setNoteMode(false);
  }

  /* ---------------- mount / unmount ---------------- */
  function teardown(keepMode) {
    if (state.canvas) {
      state.canvas.removeEventListener("pointerdown", onPointerDown);
      state.canvas.removeEventListener("pointermove", onPointerMove);
      state.canvas.removeEventListener("pointerup", onPointerUp);
      state.canvas.removeEventListener("pointercancel", onPointerUp);
      state.canvas.remove();
    }
    if (state.toolbar) state.toolbar.remove();
    if (state.toggle) state.toggle.remove();
    if (state.scrollHandler) global.removeEventListener("scroll", state.scrollHandler);
    if (state.resizeHandler) global.removeEventListener("resize", state.resizeHandler);
    if (state.resizeHandler) global.removeEventListener("orientationchange", state.resizeHandler);
    if (state.dirty) persist();
    resetTouchState();
    state.penDown = false;
    state.lastPenTime = 0;
    state.userToggledFinger = false;
    state.canvas = null; state.ctx = null; state.toolbar = null; state.toggle = null;
    state.scrollHandler = null; state.resizeHandler = null;
    state.drawing = null; state.erasing = null; state.live = null; state.eraserPos = null;
    state.strokes = []; state.undo = []; state.redo = []; state.regions = [];
    state.mounted = false;
    state.article = null; state.key = null;
    if (!keepMode) state.noteMode = false;
    if (!keepMode && typeof document !== "undefined") document.body.classList.remove("ink-mode");
    if (state.raf) { global.cancelAnimationFrame(state.raf); state.raf = 0; }
  }
  function mount(article, mode) {
    if (!article || !document.querySelector(".read-copy")) return;
    teardown(true);
    state.article = { id: article.id, title: article.title, title_zh: article.title_zh };
    state.mode = mode;
    state.key = article.id + ":" + mode;
    state.mounted = true;
    state.dirty = false;

    const canvas = document.createElement("canvas");
    canvas.className = "ink-canvas";
    canvas.setAttribute("aria-label", "手写笔记图层");
    document.body.appendChild(canvas);
    state.canvas = canvas;
    state.ctx = canvas.getContext("2d");
    resizeCanvas();
    canvas.addEventListener("pointerdown", onPointerDown, { passive: false });
    canvas.addEventListener("pointermove", onPointerMove, { passive: false });
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);

    const toolbar = document.createElement("div");
    toolbar.className = "ink-toolbar";
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "手写笔记工具");
    toolbar.innerHTML = toolbarHtml();
    toolbar.hidden = true;
    document.body.appendChild(toolbar);
    state.toolbar = toolbar;
    toolbar.addEventListener("click", onToolbarClick);

    const readbar = document.querySelector(".readbar");
    if (readbar) {
      const toggle = document.createElement("button");
      toggle.className = "pill ink-toggle";
      toggle.id = "ink-toggle";
      toggle.type = "button";
      toggle.setAttribute("aria-pressed", String(state.noteMode));
      toggle.textContent = "✎ 笔记";
      toggle.addEventListener("click", () => setNoteMode(!state.noteMode));
      readbar.appendChild(toggle);
      state.toggle = toggle;
    }

    state.scrollHandler = () => {
      if (state.mounted && (state.noteMode || state.strokes.length || state.live)) scheduleRedraw();
    };
    state.resizeHandler = () => {
      if (!state.mounted) return;
      resizeCanvas();
      collectRegions();
      scheduleRedraw();
    };
    global.addEventListener("scroll", state.scrollHandler, { passive: true });
    global.addEventListener("resize", state.resizeHandler);
    global.addEventListener("orientationchange", state.resizeHandler);

    collectRegions();
    applyCanvasMode();
    updateToolbar();
    redraw();
    loadCurrent();
  }
  function keepCurrentLayerSave() {
    if (state.key && state.dirty) persist();
  }
  function unmount() {
    if (state.key && state.dirty) persist();
    teardown(false);
  }

  // 向浏览器申请持久化存储（主屏幕 PWA 下更不容易被回收；仍建议导出 PDF 备份）
  try {
    if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.persist === "function") {
      navigator.storage.persist().catch(() => {});
    }
  } catch (error) { /* ignore */ }

  global.LexiNotes = {
    mount, unmount, toggle: () => setNoteMode(!state.noteMode), exportLayers, clearAllNotes, flush,
    clearCurrentLayer: clearLayer,
    _debug: { state, collectRegions, exportLayers },
  };
})(typeof window !== "undefined" ? window : globalThis);

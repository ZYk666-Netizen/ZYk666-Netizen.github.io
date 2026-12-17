"use strict";
/* 词境 · 离线版：拦截 /api/* 走本地数据层；注册 Service Worker；提供打印/存 PDF。 */
(function () {
  const realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      const raw = typeof input === "string" ? input : (input && input.url) || "";
      const url = new URL(raw, location.origin);
      if (url.origin === location.origin && url.pathname.startsWith("/api/")) {
        const method = String((init && init.method) || "GET").toUpperCase();
        const body = init && init.body !== undefined && init.body !== null ? String(init.body) : undefined;
        return window.LexiOffline.handle(method, url.pathname + url.search, body).then(({ status, data }) =>
          new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } }));
      }
    } catch (error) { /* fall through to real fetch */ }
    return realFetch(input, init);
  };

  window.LexiOffline.print = function (ids, bold) {
    const numbers = String(ids).split(",").map(Number).filter(n => Number.isInteger(n));
    const { html } = window.LexiOffline.buildPrint(numbers, Boolean(bold));
    let style = document.getElementById("lp-print-style");
    if (!style) {
      style = document.createElement("style");
      style.id = "lp-print-style";
      style.textContent = window.LexiOffline.PRINT_CSS;
      document.head.appendChild(style);
    }
    let root = document.getElementById("print-root");
    if (root) root.remove();
    root = document.createElement("div");
    root.id = "print-root";
    root.innerHTML = html;
    document.body.appendChild(root);
    const cleanup = () => {
      const node = document.getElementById("print-root");
      if (node) node.remove();
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);
    setTimeout(() => { window.print(); }, 300);
  };

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => { /* 本地 file:// 或 http 环境忽略 */ });
    });
  }
})();

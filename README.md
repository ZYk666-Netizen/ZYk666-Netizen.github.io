# 词境 · LexiRead（离线版网站）

- 线上地址：https://zyk666-netizen.github.io/
- 这是「词境」的离线 PWA：整站（文章、词库、PDF 组件与字体）缓存在本机浏览器，断网可用；阅读记录/待强化/导入内容保存在本机。
- 支持在文章上手写笔记（Apple Pencil / 手指；笔、荧光笔、橡皮、撤销、清空，按「文章 + 阅读模式」保存），导出的 PDF 会带上手写笔记。
- 导出 PDF 为浏览器内真 PDF（pdf-lib + 嵌入字体子集，两页 A4/篇，版式对齐电脑版 reportlab）；iPad 上用系统分享面板存到「文件」。
- 开源组件：perfect-freehand（MIT，tldraw）、pdf-lib（MIT）、@pdf-lib/fontkit（MIT，已打 1 行补丁修复子集化 `loca` 偶数对齐 bug）、fontTools（MIT，构建期字体子集化）。手写交互参考 Xournal++（GPL-2.0）与 Rnote（GPL-3.0）的笔/荧光笔/橡皮/撤销模型。
- 数据快照：2026-12-17T17:34:25（116 篇文章，1822 个词，版本 20261217-173425）。
- 电脑原版不在此仓库、未做改动；电脑端更新后，重新运行 `build_pwa.py --push` 即可更新本站。

生成：2026-12-17 17:34

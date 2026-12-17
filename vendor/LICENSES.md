# vendor 第三方组件与许可证

| 文件 | 组件 | 版本 | 许可证 | 来源 |
|---|---|---|---|---|
| `pdf-lib.min.js` | pdf-lib | 1.17.1 | MIT | https://github.com/Hopding/pdf-lib （许可证见 `LICENSE-pdf-lib.md`） |
| `fontkit.umd.min.js` | @pdf-lib/fontkit | 1.1.1 | MIT | https://github.com/Hopding/fontkit |
| `perfect-freehand.js` | perfect-freehand | 1.2.2 | MIT | https://github.com/steveruizok/perfect-freehand （许可证见 `LICENSE-perfect-freehand.txt`；由 CJS 包成 UMD，全局名 `PerfectFreehand`） |

## 对 fontkit 的本地补丁（必须保留）

`@pdf-lib/fontkit` 1.1.1 的 `TTFSubset._addGlyph` 把字形数据直接拼接、未把奇数长度的字形补成偶数；当子集 `glyf` 不超过 64KB 时 PDF 用短 `loca`（位置除以 2），后续字形会错位 1 字节，显示成空白（PDF 里文本仍可复制/搜索）。

参考：https://github.com/Hopding/pdf-lib/issues/494 、https://tool-lab.jp/know-how/pdf-lib-japanese-subset/

已在 `fontkit.umd.min.js` 插入一行（`TTFSubset._addGlyph` 内、`return this.glyf.push(o),...` 之前）：

```js
if(o.length%2){var _o=new b(o.length+1);_o.fill(0);o.copy(_o);o=_o;}
```

**以后若升级/重新下载 fontkit，必须重新打这个补丁**，并跑 `test/pdf_test.js` + `test/inspect_pdf.py` 验证中文加粗是否完整（标题区深色像素应与原版 reportlab 一致：452）。

## 为什么选这些

详见 `文档\词境离线网站\开源调研与实现说明.md`：Xournal++/Rnote/FineNotes/Trilium 等 GPL/AGPL 项目只用于交互与架构参考，未复制其代码；tldraw 许可证非 OSI，未嵌入；只用 MIT 的 perfect-freehand（墨迹几何）+ pdf-lib/fontkit（PDF）。

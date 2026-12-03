# 四级精读 · CET-4 Reader

一个**英语四级真题精读工具**。左边英文右边中文，点单个词就出卡片（音标 / 词性 / 释义 / 是否四级高频），生词自动进本机生词本。电脑端和手机端是两套完全独立的程序，不联网同步、不共用存储。

仓库里只有**引擎和词典**，题库自己准备（用内置的 PDF 导入功能生成，或者按 `docs/题库格式.md` 写）。

---

## 一、两端分别是什么

|  | 电脑端 | 手机端 |
|---|---|---|
| 形态 | Python 起本地服务（只听 `127.0.0.1`），浏览器打开应用窗口 | PWA / WebView，浏览器直接开，可加到主屏 |
| 依赖 | Python 3.9+、PyMuPDF（其余为标准库） | 无，纯静态 |
| 数据 | 浏览器 localStorage（独立 profile 目录） | 本机 WebView 存储 |
| 同步 | 无 | 无 |

两端共用 `web/` 那一份前端，区别只是电脑端多了 `desktop/server.py` 提供的 PDF 解析 / OCR / 翻译代理接口。

## 二、内置了什么

- **精读界面**：中英对照 / 纯英文、分栏、A−A＋、校验原文、逐句翻译。
- **点词卡**：17,117 词条离线词典 + 3,430 条词形还原（来自开源项目 [ECDICT](https://github.com/skywind3000/ECDICT)，MIT）；标出四级高频词；带发音链接、例句。
- **生词本**：每条记录原文所在句子和文章标题，方便回看语境。
- **PDF 导入**：文字层直接抽；扫描件走本机 OCR（电脑端用 `Windows.Media.Ocr`，手机端用 Tesseract，都不联网）。
- **选词填空**：点空号 → 点词库里的词填入；支持粘贴答案自动解析（`26-30 NIFEH 31-35 ALKJC` 这种格式）。
- **校验原文**：用本机题库逐词比对，勾选后手动应用，绝不自动改你的文本。
- **逐句翻译**：三个 Google 公共端点轮询，单句失败按 0.6s / 1.8s 退避重试；可选回落到你自己配的 DeepSeek。
- **数据本地**：文档、生词、译文缓存只存当前设备；外发只有你主动点「翻译 / 查词 / 联网识别」时的那一段文本。
- **缓存封顶** 3000 条译文，超出丢最旧，避免撑爆 localStorage。

## 三、跑起来

### 电脑端

```bash
pip install pymupdf
python desktop/server.py          # 默认 127.0.0.1:8765
```

Windows 上双击 `桌面端启动.bat` 也行。

### 手机端

`web/` 是纯静态目录，丢到任意静态服务器或直接用浏览器开 `web/index.html`；想要「像 App 一样」就 Chrome 菜单 →「添加到主屏幕」。

## 四、题库怎么来

仓库**不带真题原文**（版权原因）。两条路：

1. **导入**：打开界面 → 导入 → 选 PDF。有文字层的直接抽；扫描件会逐页走本机 OCR。识别结果先进「文本预览」让你校对，确认后再入库。
2. **手写 JSON**：格式见 `docs/题库格式.md`，一篇 paper 包含 4 个 section（选词填空 / 长篇阅读 / 仔细阅读一 / 仔细阅读二）。

数据结构就三处：

```
web/data.js                  window.CET4_DATA = {"papers": [...]}
desktop/data/papers.json     {"papers": [...]}
desktop/data/answers.json    选词填空标准答案（可选）
```

## 五、目录结构

```
web/                      两端共用的前端
├─ index.html   style.css   app.js
├─ data.js                 题库（默认空，自己填）
├─ dict.js                 离线词典（ECDICT 构建）
├─ answers.js              选词填空答案
├─ lib/pdf.min.js          本地 pdf.js
└─ sw.js manifest.webmanifest icon-*.png

desktop/                  电脑端 Python 部分
├─ server.py              本地服务 + /api/pdf /api/ocr /api/verify /api/proxy
├─ pdftext.py             文字层判断、Windows OCR、清洗、切句
├─ trans.py               翻译（多端点轮询 + 退避）
├─ data/                  papers.json / answers.json
└─ tools/ocr_win.ps1      Windows.Media.Ocr 封装
```

## 六、实现细节

- 译文缓存封顶 3000 条，LRU 淘汰。
- 题库文本二次清洗：去掉 OCR 残留的烂标点、页眉页脚、`7 10 by:` 之类垃圾、`leam→learn` 这类形近错字。
- 拍照识别前先做「灰度 + 自动色阶 + 自动裁边」再交给 OCR，识别率明显提高。
- 校验前会先做 token 预估并弹确认框（只有走大模型时才弹；本机题库比对不消耗额度）。

## 七、License

MIT。词典数据来自 ECDICT（MIT），版权归原作者。

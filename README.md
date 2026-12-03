# para-reader · 双语平行阅读器

把一篇原文和译文并排放，点词出卡片，生词自动进本机生词本——适合任何语言对的自学精读。内置一张 CET-4 高频词标记表，可以用自己的词表替换。

两端（桌面端 + Web/PWA）共用同一份前端，所有数据都留在本机，不需要账号，也不会上传到任何服务器。

> 最初为一套英语四级真题精读而写，现在词表与题库都可替换，定位是通用的双语精读器。

---

## 一、能做什么

- **平行阅读**：原文 / 译文并排或上下对照，也可以切成纯原文；分栏、A−A＋字号、逐句对齐。
- **点词卡**：点任意单词弹出音标、词性、释义、分级标记；生词一键进本机生词本。
- **生词本**：每条记录原文所在句子和文章标题，导出 TXT 或整段复制，方便回看语境。
- **PDF / 拍照导入**：有文字层的直接抽；扫描件走本机 OCR（桌面端 `Windows.Media.Ocr`，手机端 Tesseract），都不联网。
- **逐句翻译**：免费公共端点轮询（有道 → 谷歌 → MyMemory），失败按 0.6s / 1.8s 退避重试；也可选配自己的 DeepSeek 兜底。
- **原文校验**：拿本机参考库逐词比对，列出差异，勾选后手动应用，绝不自动改你的文本。
- **本地优先**：文章、生词、译文缓存只存当前设备的浏览器存储；只有你主动点「翻译 / 查词 / 联网识别」时，那一段文本才会发给对应的第三方服务。译文缓存封顶 3000 条，超出丢最旧。

## 二、两端分别是什么

|  | 电脑端 | 手机端 |
|---|---|---|
| 形态 | Python 起本地服务（只听 `127.0.0.1`），浏览器开应用窗口 | PWA / WebView，浏览器直接开，可加到主屏 |
| 依赖 | Python 3.9+、PyMuPDF（其余为标准库） | 无，纯静态 |
| 额外能力 | PDF 解析、本机 OCR、翻译代理、大模型转发 | 前端全部功能 + Tesseract 离线 OCR |
| 数据 | 浏览器 localStorage（独立 profile） | 本机 WebView / 浏览器存储 |
| 同步 | 无 | 无 |

两端共用 `web/` 那一份前端，区别只是电脑端多了 `desktop/server.py` 提供的 `/api/pdf`、`/api/ocr`、`/api/verify`、`/api/trans`、`/api/llm` 接口。

## 三、跑起来

### 电脑端

```bash
pip install pymupdf
python desktop/server.py          # 默认 127.0.0.1:8765
```

Windows 上双击 `桌面端启动.bat` 也行（会自动补装 PyMuPDF，然后开一个应用窗口）。

### 手机端 / 纯静态

`web/` 是纯静态目录，丢到任意静态服务器，或直接用浏览器打开 `web/index.html`；想要「像 App 一样」就 Chrome 菜单 →「添加到主屏幕」。

## 四、内置词表与「高频」标记

- `desktop/data/dict.json`：57,117 条词条。
- `desktop/data/lemma.json`：43,430 条词形还原（`went → go` 这种）。
- 数据来自开源项目 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT）。
- 前端实际加载的是 `web/dict.js`（由上面两个 JSON 编译出来的 `window.CET4_DICT` / `window.CET4_LEMMA`，全局名沿用旧版以兼容）。

词条是定长数组，**第 6 个字段就是「高频」标记**：

```json
["abandon", "əˈbændən", "vt.", "放弃，抛弃；离弃", "cet4", 1]
```

| 位置 | 字段 | 说明 |
|---|---|---|
| 0 | `word` | 词条，小写 |
| 1 | `phonetic` | 音标，可空串 |
| 2 | `pos` | 词性，可空串 |
| 3 | `def` | 释义 |
| 4 | `tag` | 分级标签：`other` / `gk` / `cet4` / `cet6` / `ky` / `zk`，只影响卡片上的小标签 |
| 5 | `high` | `1` = 高频词，卡片和生词本会打「高频」标记；`0` = 普通词 |

也就是说，**控制「高频」高亮的是第 6 列**，想标自己的重点词，把它改成 `1` 就行。

## 五、换词表

1. 准备自己的词表，写成上面那种 6 字段数组的 JSON 数组，存到 `desktop/data/dict.json`（词形还原可选，格式是 `{"变形": "原形"}`，存 `desktop/data/lemma.json`）。
2. 编译给前端：

   ```bash
   python tools/build_dict.py
   # 也可以指定路径：
   # python tools/build_dict.py my_dict.json my_lemma.json web/dict.js
   ```

3. 刷新页面。`tools/build_dict.py` 只用标准库，会顺手去掉脏行、把 `word` 转小写、把 `high` 归一成 0/1。

词典缺失或格式不对只会导致「本地没有这个词」，界面会提示改用联网查词，不会崩。

## 六、示例文章

`web/data.example.json` 里放了一篇自写的 200 词英文短文《The Quiet Power of Walking》（外加结构示例），公共领域、可随意改。

```bash
python tools/load_example.py     # 装进 web/data.js + desktop/data/papers.json
python tools/load_example.py --clear   # 清空回空库
```

装好后刷新页面，「文章」里就会出现「示例 · 散步的安静力量」，点进去点「逐句翻译」即可看到双语对照（译文不预置，避免和你的分句错位）。

也可以直接手写 / 粘贴：

```
web/data.js                  window.CET4_DATA = {"papers": [...]};
desktop/data/papers.json     {"papers": [...]}
```

结构见 `docs/题库格式.md`：一篇 paper 由若干 section 组成，`kind` 支持 `cloze`（选词填空）、`long`（段落匹配）、`careful`（普通文章），普通精读用 `careful` 即可，译文交给「逐句翻译」。纯文本的话，直接在「导入」页粘贴原文保存更快。

## 七、目录结构

```
web/                        两端共用的前端（纯静态）
├─ index.html  style.css  app.js
├─ data.js                  文章库（随仓库带一篇示例）
├─ data.example.json        示例文章
├─ dict.js                  离线词典（由 desktop/data/*.json 编译）
├─ answers.js               选词填空答案（默认空）
├─ lib/pdf.min.js           本地 pdf.js
└─ sw.js  manifest.webmanifest  icon-*.png

desktop/                    电脑端 Python 部分
├─ server.py                本地服务 + /api/pdf /api/ocr /api/verify /api/proxy
├─ pdftext.py               文字层判断、Windows OCR、清洗、切句
├─ trans.py                 翻译（多端点轮询 + 退避）
├─ data/                    dict.json / lemma.json / papers.json / answers.json
└─ tools/ocr_win.ps1        Windows.Media.Ocr 封装

tools/                      词表与示例的构建脚本（只用标准库）
├─ build_dict.py            JSON 词表 → web/dict.js
└─ load_example.py          装载 / 清空示例文章
```

## 八、实现细节

- 服务只监听 `127.0.0.1`；前端每 15 秒 ping 一次，窗口关掉 60 秒后自动退出。
- 译文缓存封顶 3000 条，LRU 淘汰。
- 文本二次清洗：去掉 OCR 残留的烂标点、页眉页脚、`7 10 by:` 之类垃圾、`leam→learn` 这类形近错字。
- 拍照识别前先做灰度 + 自动色阶 + 自动裁边再交给 OCR。
- 校验前先做 token 预估并弹确认（只有走大模型时才弹；本机参考库比对不消耗额度）。
- 代理接口只放行白名单域名（翻译 / 词典 / DeepSeek）。

## 九、License

MIT。词典数据来自 ECDICT（MIT），版权归原作者。

## 相关项目

同系列的独立小工具，每个都能单独用：

| 项目 | 干什么 |
| --- | --- |
| [lemma-lookup](https://github.com/MJJ01282007/lemma-lookup) | 英文查词与词形还原，内置 4.3 万条词形表 |
| [doc-text-kit](https://github.com/MJJ01282007/doc-text-kit) | PDF/图片取字：文本层解析 + Windows OCR + 清洗 + 批量 |
| [text-verify](https://github.com/MJJ01282007/text-verify) | OCR/转录结果与原文逐词比对，标出漏/多/错/拆合 |

本项目的定位：双语平行阅读器：逐句对齐、查词、测试（桌面 + 网页）。

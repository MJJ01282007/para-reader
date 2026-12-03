# -*- coding: utf-8 -*-
"""PDF 文本提取：文字层优先，乱码/无文字层时走 OCR；含清洗、段落合并、文章切分、句子切分。"""
import os
import re
import subprocess
import tempfile

try:
    import pymupdf as fitz          # PyMuPDF 1.24+ 的正式名字
except ImportError:                 # 老版本回退
    import fitz

TOOLS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tools")
OCR_PS1 = os.path.join(TOOLS, "ocr_win.ps1")

FOOTER_PAT = re.compile(
    r"光速考研|第\s*\d+\s*页|共\s*\d+\s*页|淘宝|微信|二维码|温馨提示|扫描|公众号|真题\s*\d|"
    r"^\s*\d{4}\s*年\s*\d{1,2}\s*月.*真题\s*第?\s*\d*\s*套?\s*$")
CJK_PAT = re.compile(r"[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\u0400-\u04ff]")
PASSAGE_PAT = re.compile(r"Passage\s+(One|Two|Three)\b", re.I)
QNUM_PAT = re.compile(r"^\s*\d{1,2}\s*[.．、]\s*([A-D]\s*[)）]|[A-Z])")
OPT_PAT = re.compile(r"^\s*[A-D]\s*[)）]\s")
QBASED = re.compile(r"^\s*Questions?\s+\d{1,2}\s*(?:to|and|—|-|~)\s*\d{1,2}\s+are\s+based\s+on\s+the\s+following\s+passage\.?\s*",
                    re.I)


def letters_ratio(s):
    if not s:
        return 0.0
    good = sum(1 for c in s if c.isascii() and (c.isalnum() or c in " .,;:'\"()?!-/&%$"))
    return good / len(s)


_WSET = None


def word_set():
    """内置词典词表，用于判断文字层是不是「乱码」——乱码页的词典命中率明显偏低。"""
    global _WSET
    if _WSET is None:
        _WSET = set()
        db = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "dict.db")
        try:
            import sqlite3
            con = sqlite3.connect(db)
            _WSET = {r[0] for r in con.execute("SELECT w FROM dict")}
            con.close()
        except Exception:
            _WSET = set()
    return _WSET


def dict_hit(t):
    toks = re.findall(r"[A-Za-z][A-Za-z']{0,20}", t or "")
    if len(toks) < 8:
        return 1.0
    w = word_set()
    if not w:
        return 1.0
    return sum(1 for x in toks if x.lower() in w or len(x) <= 2) / len(toks)


def nonascii_ratio(t):
    if not t:
        return 0.0
    return sum(1 for c in t if ord(c) > 127) / len(t)


def needs_ocr(raw):
    return (len((raw or "").strip()) < 40 or letters_ratio(raw) < 0.70
            or dict_hit(raw) < 0.88 or nonascii_ratio(raw) > 0.03)


def clean_line(t):
    t = t.replace("\u00a0", " ").replace("\r", "")
    t = re.sub(r"[ \t]{2,}", " ", t).strip()
    return t


def join_paragraphs(lines):
    """把 OCR/文本层行合并成段落：连字符断词、行尾直接拼接。"""
    out = []
    for ln in lines:
        ln = clean_line(ln)
        if not ln:
            continue
        if out and out[-1].endswith("-") and re.match(r"^[a-z]", ln):
            out[-1] = out[-1][:-1] + ln
        elif out and not out[-1].endswith((".", "?", "!", ":", ";")) and not PASSAGE_PAT.search(out[-1]):
            out[-1] = out[-1] + " " + ln
        else:
            out.append(ln)
    return out


NOISE_PATS = [
    re.compile(r"\b\d{1,3}\s+\d{1,3}\s+by\s*[:：]?", re.I),      # "7 10 by:" —— 页脚编号
    re.compile(r"\b(?:19|20)\d{2}\s+[A-Za-z]{0,4}\s*\d{1,3}\b"),  # "2021 47" / "2021 h 47"
    re.compile(r"\bby\s*[:：]\s*光速考研", re.I),
    re.compile(r"光速考研|淘宝店铺|微信公众号"),
]


def strip_cjk_noise(t):
    """去掉混进英文正文的中文注释/乱码（保留英文与常规标点）。"""
    t = re.sub(r"[（(]\s*[A-Za-z]{0,3}[^A-Za-z)）]{0,12}[)）]", "", t)  # (Zi&) 这类注释乱码
    t = CJK_PAT.sub("", t)
    for p in NOISE_PATS:
        t = p.sub(" ", t)
    t = re.sub(r"\s{2,}", " ", t)
    return t.strip()


# ------------------------------------------------------------------ OCR
def ocr_image(png_path, lang="en-US", timeout=120):
    """调用 Windows 自带 OCR（离线）。返回行列表；失败抛 RuntimeError。"""
    if not os.path.exists(OCR_PS1):
        raise RuntimeError("缺少 OCR 脚本 tools/ocr_win.ps1")
    out = png_path + ".tsv"
    try:
        p = subprocess.run(
            ["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
             OCR_PS1, png_path, out, lang],
            capture_output=True, timeout=timeout,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except subprocess.TimeoutExpired:
        raise RuntimeError("OCR 超时（单页 %ds）" % timeout)
    if not os.path.exists(out):
        msg = (p.stderr or b"").decode("utf-8", "replace")[:200]
        raise RuntimeError("系统 OCR 不可用：%s" % (msg or "未知原因，可在设置里改用 OCR API"))
    lines = []
    with open(out, encoding="utf-8") as f:
        for ln in f:
            parts = ln.rstrip("\n").split("\t")
            if len(parts) >= 5 and parts[4].strip():
                lines.append((float(parts[1]), float(parts[0]), parts[4].strip()))
    lines.sort()
    try:
        os.remove(out)
    except OSError:
        pass
    return lines


def ocr_api(png_path, cfg):
    """可选：外部 OCR API（返回 {text} 的通用接口）。"""
    import base64
    import json
    import urllib.request
    url = cfg.get("ocr_api_url") or ""
    if not url:
        raise RuntimeError("未配置 OCR API 地址")
    with open(png_path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode()
    payload = json.dumps({"image": b64}).encode()
    headers = {"Content-Type": "application/json"}
    if cfg.get("ocr_api_key"):
        headers["Authorization"] = "Bearer " + cfg["ocr_api_key"]
    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=int(cfg.get("timeout") or 90)) as r:
        data = json.loads(r.read().decode("utf-8", "replace"))
    text = data.get("text") or data.get("result") or ""
    if not text:
        raise RuntimeError("OCR API 返回为空")
    return [(i * 20.0, 0.0, ln) for i, ln in enumerate(text.splitlines())]


# ------------------------------------------------------------------ 抽取
def extract_pdf(path, cfg=None, progress=None, cancel=None):
    """返回 [{index, paragraphs:[...], text, source:'layer'|'ocr'}]"""
    cfg = cfg or {}
    provider = cfg.get("ocr_provider", "windows")
    doc = fitz.open(path)
    pages = []
    tmpdir = tempfile.mkdtemp(prefix="cet4ocr_")
    try:
        for i in range(len(doc)):
            if cancel is not None and cancel.is_set():
                break
            if progress:
                progress(i, len(doc), "解析第 %d/%d 页" % (i + 1, len(doc)))
            page = doc[i]
            raw = page.get_text("text") or ""
            need_ocr = needs_ocr(raw)
            paras, src = [], "layer"
            if need_ocr and provider != "off":
                src = "ocr"
                png = os.path.join(tmpdir, "p%03d.png" % i)
                page.get_pixmap(dpi=200).save(png)
                try:
                    lines = ocr_api(png, cfg) if provider == "api" else ocr_image(png)
                    paras = join_paragraphs([t for _, _, t in lines])
                except RuntimeError as e:
                    paras = [clean_line(x) for x in raw.splitlines() if x.strip()]
                    src = "layer-fallback:%s" % e
                finally:
                    if cfg.get("auto_delete_pdf", True):
                        try:
                            os.remove(png)
                        except OSError:
                            pass
            else:
                paras = [clean_line(b[4]) for b in page.get_text("blocks")]
            paragraphs = []
            for p in paras:
                if not p or FOOTER_PAT.search(p) and len(p) < 120:
                    continue
                p2 = strip_cjk_noise(p)
                if len(p2) < 2:
                    continue
                paragraphs.append(p2)
            pages.append({"index": i, "source": src, "paragraphs": paragraphs,
                          "text": " ".join(paragraphs)})
    finally:
        doc.close()
        try:
            for f in os.listdir(tmpdir):
                os.remove(os.path.join(tmpdir, f))
            os.rmdir(tmpdir)
        except OSError:
            pass
    return pages


def detect_passages(pages):
    """在整份文档的文字流里定位阅读文章（Passage One/Two），返回 [{name,text}]"""
    flow = []
    for p in pages:
        for para in p["paragraphs"]:
            flow.append(para)
            flow.append("")          # 段落分隔
    marks = []
    for i, t in enumerate(flow):
        m = PASSAGE_PAT.search(t)
        if not m:
            continue
        rest = t[m.end():].strip(" ,.·:;'\"”’")
        marks.append((i, m.group(1), rest))
    out = []
    for k, (i, name, inline) in enumerate(marks):
        end_i = marks[k + 1][0] if k + 1 < len(marks) else len(flow)
        inline = QBASED.sub("", inline or "").strip()
        body = [inline] if len(inline) > 25 else []
        for j in range(i + 1, end_i):
            t = flow[j]
            if not t:
                continue
            if QNUM_PAT.match(t) or OPT_PAT.match(t):
                break
            if re.match(r"^Questions?\s+\d+\s*(to|-|—|~)", t, re.I):
                continue
            if re.match(r"^(Section\s+[ABC]|Part\s+[IVX]+)\b", t):
                continue
            if t.lower().startswith("directions:"):
                continue
            t = QBASED.sub("", t).strip()
            if len(t) > 3:
                body.append(t)
        text = " ".join(body)
        text = re.sub(r"\s{2,}", " ", text).strip()
        if len(text) > 200:
            out.append({"name": "Passage " + name, "text": text})
    return out


# ------------------------------------------------------------------ 句子
ABBR = {"mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "inc", "ltd", "co",
        "e.g", "i.e", "no", "fig", "al", "cf", "approx", "dept", "est", "u.s", "u.k",
        "a.m", "p.m", "ph.d", "b.c", "a.d", "jan", "feb", "mar", "apr", "jun", "jul",
        "aug", "sep", "sept", "oct", "nov", "dec"}


def split_sentences(text):
    """按句号/问号/感叹号切句，避开缩写与小数点。"""
    text = re.sub(r"\s+", " ", (text or "").strip())
    if not text:
        return []
    out, buf = [], ""
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        buf += c
        if c in ".?!":
            j = i
            while j + 1 < n and text[j + 1] in "\"'”’)":
                j += 1
                buf += text[j]
            tail = text[j + 1:j + 2]
            if c == ".":
                word = re.search(r"([A-Za-z][A-Za-z.']*)$", buf[:-1])
                w = (word.group(1).lower() if word else "")
                if w in ABBR or re.fullmatch(r"[A-Z]", buf[:-1].strip() or "x"):
                    i = j + 1
                    continue
                if len(word.group(1) if word else "") == 1 and word and word.group(1).isupper():
                    i = j + 1
                    continue
            if tail and not (tail.isspace() or tail in "\"'”’("):
                i = j + 1
                continue
            out.append(buf.strip())
            buf = ""
            i = j + 1
            continue
        i += 1
    if buf.strip():
        out.append(buf.strip())
    return [s for s in out if s]

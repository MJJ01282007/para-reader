# -*- coding: utf-8 -*-
"""v8 服务端：批量句子翻译（有道单请求多句 + 缓存 + 退避重试 + 谷歌兜底）。

设计要点：
- 有道 aidemo 一次可吃多句，用 "\\n" 分隔，返回的译文保留同样的换行 → 一次请求翻 10 句，
  请求数从 45 降到 4~5，直接绕开它的按分钟限流。
- 拆出来的条数必须和送进去的一致，否则退回逐句，保证「一句英文对一句中文」不串行。
- 结果写内存缓存 + 临时目录磁盘缓存，重复文章或重复句子不再发请求。
"""
import hashlib
import io
import json
import os
import re
import tempfile
import time
import urllib.parse
import urllib.request

UA = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/124.0 Safari/537.36",
    "Accept": "*/*",
    "Referer": "https://fanyi.youdao.com/",
}

BATCH_MAX_CHARS = 1500
BATCH_MAX_ITEMS = 10
GAP = 1.15                      # 两次有道请求之间至少隔这么久
_last = [0.0]
CACHE = {}
CACHE_PATH = os.path.join(tempfile.gettempdir(), "c4reader_trans_cache.json")


def _load_cache():
    try:
        if os.path.exists(CACHE_PATH) and os.path.getsize(CACHE_PATH) < 8 << 20:
            CACHE.update(json.load(io.open(CACHE_PATH, encoding="utf-8")))
    except Exception:
        pass


def _save_cache():
    try:
        if len(CACHE) > 4000:                     # 别让它无限长
            for k in list(CACHE)[:1000]:
                CACHE.pop(k, None)
        io.open(CACHE_PATH, "w", encoding="utf-8").write(json.dumps(CACHE, ensure_ascii=False))
    except Exception:
        pass


def _key(t):
    return hashlib.md5(t.encode("utf-8")).hexdigest()[:16]


def _gap():
    wait = GAP - (time.time() - _last[0])
    if wait > 0:
        time.sleep(wait)
    _last[0] = time.time()


def _http(url, timeout=20):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout).read()


def yd_batch(texts, tries=3):
    """一次请求翻译多句（用换行分隔），返回与 texts 等长的列表；对不齐就返回 None"""
    joined = "\n".join(texts)
    if len(joined) > 1800:
        return None
    url = ("https://aidemo.youdao.com/trans?q=" + urllib.parse.quote(joined)
           + "&from=en&to=zh-CHS")
    for k in range(tries):
        _gap()
        try:
            j = json.loads(_http(url).decode("utf-8", "replace"))
        except Exception:
            time.sleep(1.5 * (k + 1))
            continue
        code = str(j.get("errorCode") or "0")
        if code in ("411", "108"):
            time.sleep(8 * (k + 1))              # 限流：等一会儿再试
            continue
        if code != "0":
            return None
        tr = j.get("translation")
        txt = "".join(tr) if isinstance(tr, list) else (tr or "")
        if not txt.strip():
            return None
        parts = [p.strip() for p in txt.split("\n")]
        parts = [p for p in parts if p]
        if len(parts) == len(texts):
            return parts
        return None
    return None


def gtx(text, tries=2):
    url = ("https://translate.googleapis.com/translate_a/single?client=gtx"
           "&sl=en&tl=zh-CN&dt=t&q=" + urllib.parse.quote(text))
    for k in range(tries):
        try:
            j = json.loads(_http(url, 15).decode("utf-8", "replace"))
            out = "".join(seg[0] for seg in j[0] if seg and seg[0])
            if out.strip():
                return out.strip()
        except Exception:
            time.sleep(1.0 * (k + 1))
    return None


def translate_texts(texts):
    """对外主函数：返回与 texts 对齐的译文列表（失败位为 None）"""
    out = [None] * len(texts)
    pending = []
    for i, t in enumerate(texts):
        t = (t or "").strip()
        if not t:
            out[i] = ""
            continue
        hit = CACHE.get(_key(t))
        if hit:
            out[i] = hit
        else:
            pending.append((i, t))
    if not pending:
        return out

    # 先按字符数和条数切批
    batch, size = [], 0
    batches = []
    for i, t in pending:
        if batch and (size + len(t) > BATCH_MAX_CHARS or len(batch) >= BATCH_MAX_ITEMS):
            batches.append(batch)
            batch, size = [], 0
        batch.append((i, t))
        size += len(t) + 1
    if batch:
        batches.append(batch)

    for b in batches:
        ys = yd_batch([t for _, t in b])
        if ys:
            for (i, t), zh in zip(b, ys):
                out[i] = zh
                CACHE[_key(t)] = zh
            continue
        # 整批不成 → 逐句，单句再失败才走谷歌
        for i, t in b:
            one = yd_batch([t], tries=2)
            if one:
                out[i] = one[0]
                CACHE[_key(t)] = one[0]
                continue
            g = gtx(t)
            if g:
                out[i] = g
                CACHE[_key(t)] = g
    _save_cache()
    return out


_load_cache()

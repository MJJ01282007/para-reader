# -*- coding: utf-8 -*-
"""把 JSON 词表编译成前端加载的 web/dict.js。

用法:
    python tools/build_dict.py [dict.json] [lemma.json] [输出 dict.js]

默认读 desktop/data/dict.json + desktop/data/lemma.json，写 web/dict.js。

dict.json 结构（数组，每条 6 个字段，顺序固定）:
    [word, phonetic, pos, def, tag, high]
        word      词条本身（小写）
        phonetic  音标，可空串
        pos       词性，可空串
        def       中文释义
        tag       分级标签: other / gk / cet4 / cet6 / ky / zk
        high      1 = 高频词（界面打「高频」标记），0 = 普通词

lemma.json 结构: {"变形": "原形", ...}
"""
import io
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load(path, default):
    try:
        with io.open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def main():
    args = sys.argv[1:]
    dict_path = args[0] if len(args) > 0 else os.path.join(ROOT, "desktop", "data", "dict.json")
    lemma_path = args[1] if len(args) > 1 else os.path.join(ROOT, "desktop", "data", "lemma.json")
    out_path = args[2] if len(args) > 2 else os.path.join(ROOT, "web", "dict.js")

    rows = load(dict_path, None)
    if rows is None:
        raise SystemExit("找不到词表: " + dict_path)
    lemma = load(lemma_path, {})

    # 只保留 6 字段，防止脏数据把前端打挂
    clean = []
    for r in rows:
        if not isinstance(r, list) or not r or not r[0]:
            continue
        r = list(r[:6]) + [""] * max(0, 6 - len(r))
        r[0] = str(r[0]).lower()
        r[5] = 1 if r[5] in (1, "1", True) else 0
        clean.append(r)
    clean.sort(key=lambda x: x[0])

    body = json.dumps(clean, ensure_ascii=False, separators=(",", ":"))
    lemma_body = json.dumps(lemma, ensure_ascii=False, separators=(",", ":"),
                            sort_keys=True)
    with io.open(out_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("window.CET4_DICT=" + body + ";\n")
        f.write("window.CET4_LEMMA=" + lemma_body + ";\n")
    print("wrote %s: %d entries, %d lemmas" % (out_path, len(clean), len(lemma)))


if __name__ == "__main__":
    main()

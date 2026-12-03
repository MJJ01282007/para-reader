# -*- coding: utf-8 -*-
"""把 web/data.example.json 装进两端的数据入口。

    python tools/load_example.py           # 装入示例文章
    python tools/load_example.py --clear   # 清空，回到空库

会写：
    web/data.js             window.CET4_DATA = {...};
    desktop/data/papers.json {"papers": [...]}
"""
import io
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "web", "data.example.json")
WEB_DATA = os.path.join(ROOT, "web", "data.js")
DESK_PAPERS = os.path.join(ROOT, "desktop", "data", "papers.json")


def main():
    clear = "--clear" in sys.argv[1:]
    if clear:
        data = {"papers": []}
    else:
        with io.open(SRC, encoding="utf-8") as f:
            data = json.load(f)
    with io.open(WEB_DATA, "w", encoding="utf-8", newline="\n") as f:
        f.write("window.CET4_DATA=" + json.dumps(data, ensure_ascii=False,
                                                 separators=(",", ":")) + ";\n")
    with io.open(DESK_PAPERS, "w", encoding="utf-8", newline="\n") as f:
        f.write(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    print("%s: %d 篇" % ("清空" if clear else "已装入", len(data["papers"])))


if __name__ == "__main__":
    main()

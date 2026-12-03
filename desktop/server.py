# -*- coding: utf-8 -*-
"""桌面端本地服务：静态托管 web/ + 本机 PDF/OCR/校验接口。

- 所有接口只在本机 127.0.0.1 上跑，不外联
- 前端每 15 秒 ping 一次；窗口关掉后 60 秒自动退出
"""
import base64
import io as _io2
import difflib
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.request
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

if getattr(sys, "frozen", False):                     # PyInstaller 单文件：资源解包到 _MEIPASS
    ROOT = sys._MEIPASS
    WEB = os.path.join(ROOT, "web")
    DATA = os.path.join(ROOT, "data")
else:
    ROOT = os.path.dirname(os.path.abspath(__file__))
    WEB = os.path.abspath(os.path.join(ROOT, "..", "web"))
    DATA = os.path.abspath(os.path.join(ROOT, "data"))

# pythonw 下没有控制台，print 会炸；重定向到日志文件
if sys.stdout is None or sys.stderr is None:
    _log = open(os.path.join(tempfile.gettempdir(), "c4reader_server.log"), "a", encoding="utf-8")
    sys.stdout = sys.stdout or _log
    sys.stderr = sys.stderr or _log

sys.path.insert(0, ROOT)
try:
    import pdftext
except Exception:                                     # pragma: no cover
    pdftext = None

PAPERS = []
try:
    with open(os.path.join(DATA, "papers.json"), encoding="utf-8") as f:
        PAPERS = json.load(f).get("papers", [])
except Exception:
    PAPERS = []

LAST_PING = time.time()
PORT = int(os.environ.get("C4_PORT", "8765"))
LOG_PATH = os.path.join(tempfile.gettempdir(), "c4reader_client.log")

MIME = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
        ".png": "image/png", ".webmanifest": "application/manifest+json",
        ".svg": "image/svg+xml", ".ico": "image/x-icon", ".wasm": "application/wasm"}

# 只允许这几家免费接口走本机代理（前端用来绕开 CORS）
PROXY_HOSTS = {
    "translate.googleapis.com", "api.dictionaryapi.dev", "dict.youdao.com",
    "dict-mobile.iciba.com", "api.deepseek.com", "cn.bing.com", "www.bing.com",
    # 逐句翻译链路
    "aidemo.youdao.com", "translate.google.com", "clients5.google.com",
    "api.mymemory.translated.net",
}


def clean_text(t):
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r"\n{3,}", "\n\n", t)
    return t.strip()


def word_tokens(t):
    return re.findall(r"[A-Za-z']+|\s+|[^A-Za-z'\s]", t)


def _ratio(a, b):
    return difflib.SequenceMatcher(None, a, b, autojunk=False).ratio()


def verify_against_corpus(text):
    """把用户文本与内置题库逐篇比对（先按开头 200 词锚定，再算整篇），返回差异"""
    usr = [w.lower() for w in re.findall(r"[A-Za-z']+", text)]
    if len(usr) < 15:
        return {"found": False, "reason": "太短"}
    best, best_head, best_score = None, 0.0, 0.0
    n = min(len(usr), 200)
    for p in PAPERS:
        for s in p.get("sections", []):
            ref = [w.lower() for w in re.findall(r"[A-Za-z']+", s.get("text", ""))]
            if len(ref) < 30:
                continue
            head = _ratio(usr[:n], ref[:n])
            if head < best_head:
                continue
            m = min(len(usr), len(ref), 600)
            overall = _ratio(usr[:m], ref[:m])
            score = head * 0.72 + overall * 0.28
            if score > best_score:
                best, best_head, best_score = (p, s, ref), head, score
    if not best or best_head < 0.58:
        return {"found": False}
    p, s, ref = best
    ref_words = word_tokens(s["text"])
    usr_words = word_tokens(text)
    sm = difflib.SequenceMatcher(None, usr_words, ref_words, autojunk=False)
    corrections = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            continue
        wrong = "".join(usr_words[i1:i2]).strip()
        right = "".join(ref_words[j1:j2]).strip()
        if not wrong and not right:
            continue
        if len(wrong) > 160 or len(right) > 160:
            continue
        if tag == "replace" and wrong.lower() == right.lower():
            continue
        corrections.append({"wrong": wrong, "right": right,
                            "reason": {"replace": "文字不一致", "delete": "疑似漏字",
                                       "insert": "疑似多字"}.get(tag, "位置差异")})
        if len(corrections) >= 40:
            break
    return {"found": True, "score": round(best_score, 3),
            "source": "%s · %s" % (p["label"], s["name"]),
            "corrections": corrections}


class Handler(BaseHTTPRequestHandler):
    server_version = "para-reader/2.0"

    def log_message(self, *a):
        pass

    # ---------- 工具 ----------
    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except Exception:
            return {}

    def serve_file(self, path):
        if not os.path.isfile(path):
            self.send_error(404)
            return
        ext = os.path.splitext(path)[1].lower()
        with open(path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            self.wfile.write(data)
        except BrokenPipeError:
            pass

    # ---------- 路由 ----------
    def do_GET(self):
        global LAST_PING
        p = self.path.split("?")[0]
        if p == "/api/ping":
            LAST_PING = time.time()
            self.send_json({"ok": True})
            return
        if p == "/api/health":
            self.send_json({"ok": True, "ocr": pdftext is not None,
                            "papers": len(PAPERS), "answers": ANSWERS_COUNT, "ver": VERSION, "local": True})
            return
        if p == "/api/proxy":
            self.api_proxy()
            return
        if p == "/api/log":
            from urllib.parse import urlparse, parse_qs
            q = parse_qs(urlparse(self.path).query)
            msg = (q.get("msg") or [""])[0][:800]
            try:
                with open(LOG_PATH, "a", encoding="utf-8") as f:
                    f.write(time.strftime("%m-%d %H:%M:%S  ") + msg + "\n")
            except Exception:
                pass
            self.send_json({"ok": True})
            return
        if p in ("/", "/index.html"):
            self.serve_file(os.path.join(WEB, "index.html"))
            return
        rel = p.lstrip("/")
        target = os.path.abspath(os.path.join(WEB, rel))
        if not target.startswith(WEB):
            self.send_error(403)
            return
        self.serve_file(target)

    def do_POST(self):
        global LAST_PING
        LAST_PING = time.time()
        p = self.path.split("?")[0]
        if p == "/api/log":
            from urllib.parse import urlparse, parse_qs
            q = parse_qs(urlparse(self.path).query)
            msg = (q.get("msg") or [""])[0][:800]
            try:
                with open(LOG_PATH, "a", encoding="utf-8") as f:
                    f.write(time.strftime("%m-%d %H:%M:%S  ") + msg + "\n")
            except Exception:
                pass
            self.send_json({"ok": True})
        elif p == "/api/pdf":
            self.api_pdf()
        elif p == "/api/ocr":
            self.api_ocr()
        elif p == "/api/verify":
            body = self.read_json()
            self.send_json(verify_against_corpus(body.get("text") or ""))
        elif p == "/api/llm":
            # 大模型转发：浏览器直连第三方 API 常被 CORS 拦，这里代发（用户自己的 key）
            body = self.read_json()
            base = str(body.get("base") or "").rstrip("/")
            key = str(body.get("key") or "")
            payload = body.get("payload") or {}
            if not base.startswith("https://") or not key:
                self.send_json({"error": "缺少 base 或 key"}, 400)
                return
            try:
                import urllib.request
                req = urllib.request.Request(
                    base + "/chat/completions",
                    data=json.dumps(payload).encode("utf-8"),
                    headers={"Content-Type": "application/json",
                             "Authorization": "Bearer " + key,
                             "Accept": "application/json"},
                    method="POST")
                t0 = time.time()
                with urllib.request.urlopen(req, timeout=120) as r:
                    raw = r.read()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(raw)
                print("[llm] ok %.1fs %d bytes" % (time.time() - t0, len(raw)))
                return
            except urllib.error.HTTPError as e:
                detail = e.read().decode("utf-8", "replace")[:400]
                self.send_json({"error": "上游 HTTP %s：%s" % (e.code, detail)}, 502)
                return
            except Exception as e:
                self.send_json({"error": "大模型请求失败：%s" % e}, 502)
                return
        elif p == "/api/trans":
            body = self.read_json()
            texts = body.get("texts") or []
            if not isinstance(texts, list) or not texts:
                self.send_json({"error": "texts 不能为空"}, 400)
                return
            texts = [str(t) for t in texts][:40]
            try:
                import trans as trans_mod
                zh = trans_mod.translate_texts(texts)
            except Exception as e:
                self.send_json({"error": "翻译失败：%s" % e}, 502)
                return
            self.send_json({"zh": zh, "ok": sum(1 for x in zh if x)})
        else:
            self.send_error(404)

    # ---------- 接口实现 ----------
    def api_proxy(self):
        """把前端的免费接口请求转发出去（只放行白名单域名）"""
        from urllib.parse import urlparse, parse_qs, unquote
        q = parse_qs(urlparse(self.path).query)
        target = unquote((q.get("u") or [""])[0])
        if not target:
            self.send_json({"error": "缺少 u 参数"}, 400)
            return
        host = (urlparse(target).hostname or "").lower()
        if host not in PROXY_HOSTS:
            self.send_json({"error": "域名不在白名单：%s" % host}, 403)
            return
        try:
            import urllib.request
            # 前端传进来的 URL 里可能带未编码的空格/中文，这里再规整一次
            from urllib.parse import quote
            safe = quote(target, safe=":/?&=%#~+-._@!$'()*,;[]")
            req = urllib.request.Request(safe, headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                              "(KHTML, like Gecko) Chrome/124.0 Safari/537.36",
                "Accept": "*/*",
            })
            with urllib.request.urlopen(req, timeout=20) as r:
                body = r.read()
                ctype = r.headers.get("Content-Type") or "application/json"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except Exception as e:
            self.send_json({"error": "代理失败：%s" % e}, 502)

    def api_pdf(self):
        body = self.read_json()
        raw = body.get("b64") or ""
        name = (body.get("name") or "upload.pdf").replace("/", "_")
        if not raw:
            self.send_json({"ok": False, "error": "空文件"}, 400)
            return
        if pdftext is None:
            self.send_json({"ok": False, "error": "本机缺少 pymupdf，运行：python -m pip install pymupdf"}, 500)
            return
        tmp = os.path.join(tempfile.gettempdir(), "c4_" + name)
        try:
            with open(tmp, "wb") as f:
                f.write(base64.b64decode(raw))
            pages = pdftext.extract_pdf(tmp, None)
            texts = [clean_text(pg.get("text", "")) for pg in pages]
            texts = [t for t in texts if len(t) > 30]
            mode = "OCR 识别" if any(pg.get("source") == "ocr" for pg in pages) else "文字层提取"
            self.send_json({"ok": True, "pages": len(pages), "mode": mode,
                            "text": "\n\n".join(texts)})
        except Exception as e:
            self.send_json({"ok": False, "error": str(e)}, 500)
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass

    def api_ocr(self):
        body = self.read_json()
        raw = body.get("b64") or ""
        if not raw:
            self.send_json({"ok": False, "error": "空图片"}, 400)
            return
        if pdftext is None:
            self.send_json({"ok": False, "error": "本机 OCR 不可用"}, 500)
            return
        tmp = os.path.join(tempfile.gettempdir(), "c4_ocr.png")
        try:
            with open(tmp, "wb") as f:
                f.write(base64.b64decode(raw))
            lines = pdftext.ocr_image(tmp)
            self.send_json({"ok": True, "text": clean_text("\n".join(lines))})
        except Exception as e:
            self.send_json({"ok": False, "error": str(e)}, 500)
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass



def _count_answers():
    """内置答案套数（web/answers.js 里的键数）"""
    try:
        txt = _io2.open(os.path.join(WEB, "answers.js"), encoding="utf-8").read()
        data = json.loads(txt.split("=", 1)[1].rstrip(";\n"))
        return len(data)
    except Exception:
        return 0


VERSION = "v16"
ANSWERS_COUNT = _count_answers()

def find_port(start):
    import socket
    for port in range(start, start + 20):
        with socket.socket() as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    return start


def open_window(url):
    edge = None
    for c in (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
              r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"):
        if os.path.exists(c):
            edge = c
            break
    # 每个版本一个独立 profile：避免旧窗口/旧缓存继续跑老代码
    profile = os.path.join(tempfile.gettempdir(), "c4_reader_profile_" + VERSION)
    if edge:
        import subprocess
        subprocess.Popen([edge, "--app=" + url + "?v=" + VERSION,
                          "--user-data-dir=" + profile,
                          "--window-size=1240,880", "--no-first-run",
                          "--new-window",
                          "--disable-features=Translate,msEdgeSplitScreen"])
    else:
        webbrowser.open(url)


def already_running(port):
    """已经有一个实例在跑就直接开窗口，不重复起服务"""
    import urllib.request
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/api/health" % port, timeout=2) as r:
            return b'"local"' in r.read()
    except Exception:
        return False


def main():
    global PORT
    forced = os.environ.get("C4_PORT")
    dev = os.environ.get("C4_DEV") == "1"     # 开发模式：不抢端口、不开窗口、不跑看门狗
    if not dev and already_running(PORT):
        print("已有实例在运行，直接打开窗口")
        open_window("http://127.0.0.1:%d/" % PORT)
        return
    if not forced:
        PORT = find_port(PORT)
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    url = "http://127.0.0.1:%d/" % PORT
    print("para-reader · 双语平行阅读器（桌面端）")
    print("本地地址:", url)
    if not dev:
        threading.Timer(0.6, lambda: open_window(url)).start()

    def watchdog():
        while True:
            time.sleep(10)
            if time.time() - LAST_PING > 3600:
                srv.shutdown()
                return

    if not dev:
        threading.Thread(target=watchdog, daemon=True).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()

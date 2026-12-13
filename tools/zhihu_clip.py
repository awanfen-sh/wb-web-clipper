#!/usr/bin/env python3
"""
知乎文章/回答 -> Markdown -> 剪贴板（桌面端辅助工具）

用途：当 Obsidian 插件在手机上被知乎安全验证页 / IP 风控拦住时，
在电脑上用真实 Chrome 打开链接（会执行验证页 JS），抓取正文，
转成不含网址的纯文字 Markdown 写入剪贴板；再到 Obsidian 命令面板
执行「剪藏网页文章（从剪贴板）」，走纯文字剪藏生成笔记。

用法：
    python tools/zhihu_clip.py "https://www.zhihu.com/question/.../answer/..."
    python tools/zhihu_clip.py            # 从剪贴板读取链接
    python tools/zhihu_clip.py <url> --no-copy   # 只打印，不写剪贴板
    python tools/zhihu_clip.py <url> --headed    # 显示浏览器窗口（需人工登录/滑块时）
    python tools/zhihu_clip.py <url> --export-cookie  # 导出 z_c0 登录票据到剪贴板（粘进插件设置）
    python tools/zhihu_clip.py <url> --persist-profile  # 用持久化会话，验证一次后长期复用

--export-cookie：抓到正文后不把正文写剪贴板，而是把浏览器会话中的账号登录票据
    z_c0 写入剪贴板（形如 z_c0=2|1:0|10:...），可直接粘进 Obsidian 插件的
    「知乎 z_c0」设置。z_c0 不绑设备指纹，手机端纯 HTTP 即可剪藏（无需执行 JS）。
    未登录时回退导出旧 __zse_ck（绑定指纹，跨设备可能失效）。
--persist-profile：用 launch_persistent_context 把验证后的会话存在本地目录，
    下次运行免于重复安全验证；目录默认 ~/.wb-web-clipper/zhihu-profile。

依赖：
    pip install playwright        # 只装 Python 包，复用系统已装 Chrome，不下载浏览器
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from html import unescape
from pathlib import Path
from typing import Any

ANSWER_RE = re.compile(r"/answer/(\d{6,22})")
PIN_RE = re.compile(r"/pin/(\d{6,22})")
QUESTION_RE = re.compile(r"/question/(\d{6,22})")
ARTICLE_RE = re.compile(r"/p/(\d{6,22})")
URL_RE = re.compile(r"https?://[^\s，。；）]+")


def find_chrome(override: str = "") -> str | None:
    """定位系统已安装的 Chrome/Edge（不下载浏览器）"""
    if override:
        return override if Path(override).exists() else None
    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        str(Path.home() / "AppData/Local/Google/Chrome/Application/chrome.exe"),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
    ]
    for p in candidates:
        if Path(p).exists():
            return p
    return None


def strip_html(html: str) -> str:
    """把正文 HTML 转成纯文本 Markdown（去掉所有链接，避免被插件当成 URL 抓取）"""
    if not html:
        return ""
    text = html
    text = re.sub(r"<(script|style)\b[^>]*>.*?</\1>", "", text, flags=re.S | re.I)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"</p\s*>", "\n\n", text, flags=re.I)
    text = re.sub(r"<h[1-6][^>]*>(.*?)</h[1-6]>", lambda m: "\n\n" + m.group(1) + "\n\n", text, flags=re.S | re.I)
    text = re.sub(r"<li[^>]*>", "\n- ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = unescape(text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    lines = [line.strip() for line in text.split("\n")]
    text = "\n".join(lines).strip()
    # 关键：去掉所有 http(s) 链接，否则插件 isPlainTextClip 会因含网址而走抓取通道
    text = URL_RE.sub("", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


ENTITY_BUCKETS = ("answers", "articles", "pins", "questions")


def walk_find(obj: Any, key: str, target_id: str, buckets: tuple[str, ...] = ENTITY_BUCKETS) -> Any:
    """在 SSR JSON 里按回答/文章/想法/问题 ID 递归查找目标实体"""
    if isinstance(obj, dict):
        entities = obj.get("entities")
        for container in (entities, obj):
            if isinstance(container, dict):
                for bucket in buckets:
                    node = container.get(bucket)
                    if isinstance(node, dict) and target_id in node:
                        return node[target_id]
        if key in obj and str(obj.get("id", "")) == target_id:
            return obj
        for v in obj.values():
            found = walk_find(v, key, target_id, buckets)
            if found is not None:
                return found
    elif isinstance(obj, list):
        for v in obj:
            found = walk_find(v, key, target_id, buckets)
            if found is not None:
                return found
    return None


def _entity_content(ent: dict, data: dict, kind: str) -> str:
    """按实体类型取正文 HTML（输出不能含网址，故想法里的图片段跳过）"""
    content = ent.get("content")
    if isinstance(content, list):
        return "".join(
            str(item.get("content") or "")
            for item in content
            if isinstance(item, dict) and item.get("type") == "text"
        )
    if isinstance(content, str) and content.strip():
        return content
    if kind == "question":
        # 纯问题页 detail 常为空：拼问题详情 + 页面可见回答
        parts: list[str] = []
        detail = ent.get("detail")
        if isinstance(detail, str) and detail.strip():
            parts.append(detail)
        entities = data.get("entities") or (data.get("initialState") or {}).get("entities") or {}
        answers = entities.get("answers") or {}
        for a in answers.values():
            if not isinstance(a, dict):
                continue
            html = a.get("content")
            if not isinstance(html, str) or not html.strip():
                continue
            author = a.get("author")
            name = author.get("name", "知乎用户") if isinstance(author, dict) else "知乎用户"
            parts.append(f"<p>回答：{name}</p>" + html)
        return "".join(parts)
    return str(ent.get("content_html") or ent.get("detail") or "")


def parse_ssr(html: str, target_id: str, kind: str = "") -> dict | None:
    """从 js-initialData / __NEXT_DATA__ 中解析目标实体"""
    patterns = [
        r'<script[^>]+id="js-initialData"[^>]*>(.*?)</script>',
        r'<script[^>]+id="__NEXT_DATA__"[^>]*>(.*?)</script>',
    ]
    for pat in patterns:
        m = re.search(pat, html, flags=re.S | re.I)
        if not m:
            continue
        try:
            data = json.loads(unescape(m.group(1)).strip())
        except (ValueError, TypeError):
            continue
        ent = walk_find(data, "content", target_id)
        if not isinstance(ent, dict):
            continue
        content = _entity_content(ent, data, kind)
        if not content:
            continue
        question = ent.get("question") or {}
        title = ent.get("title") or (question.get("title") if isinstance(question, dict) else "") or ""
        entities = data.get("entities") or (data.get("initialState") or {}).get("entities") or {}
        author_obj = ent.get("author") or {}
        # 想法的 author 是 users 表里的 key 字符串，需查名字
        if isinstance(author_obj, str):
            author_obj = (entities.get("users") or {}).get(author_obj) or {}
        author = author_obj.get("name", "") if isinstance(author_obj, dict) else ""
        if not title:
            # 想法没有标题：取正文首句（≤40 字），避免整段正文塞进文件名
            plain = strip_html(content)
            first = plain.splitlines()[0].strip() if plain.strip() else ""
            title = (first[:40] if first else "") or "知乎内容"
        created = ent.get("createdTime") or ent.get("created") or ent.get("created_time") or 0
        return {
            "title": str(title).strip(),
            "author": str(author).strip(),
            "content": str(content),
            "created": created,
            "source": "js-initialData",
        }
    return None


def parse_dom(page: "Any", target_id: str) -> dict | None:
    """从 DOM 的 RichText 容器提取正文（验证通过后页面已渲染）"""
    containers = page.locator(".RichContent-inner, .RichText, .Post-RichTextContainer, article")
    best_text = ""
    count = containers.count()
    for i in range(count):
        try:
            txt = containers.nth(i).inner_text(timeout=2000)
        except Exception:
            continue
        if txt and len(txt) > len(best_text):
            best_text = txt
    if len(best_text) < 60:
        return None
    title = ""
    try:
        title = page.locator("h1.Post-Title, h1.QuestionHeader-title, h1").first.inner_text(timeout=2000)
    except Exception:
        pass
    if not title:
        title = best_text.strip().splitlines()[0][:60] if best_text.strip() else "知乎内容"
    author = ""
    try:
        author = page.locator(".AuthorInfo-name, .UserLink-link").first.inner_text(timeout=2000)
    except Exception:
        pass
    return {
        "title": title.strip(),
        "author": author.strip(),
        "content": "<p>" + best_text.replace("\n\n", "</p><p>") + "</p>",
        "created": 0,
        "source": "DOM",
    }


def extract_zc0(context: "Any") -> tuple:
    """从浏览器会话取账号登录票据 z_c0（优先），未登录时回退旧 __zse_ck。

    返回 (cookie_header, label)。z_c0 不绑设备指纹，可跨设备复用；
    __zse_ck 绑定生成端指纹，仅在用户未登录时作为兜底。
    """
    try:
        cookies = context.cookies()
    except Exception:
        return "", ""
    for name, label in (("z_c0", "z_c0"), ("__zse_ck", "__zse_ck")):
        for c in cookies:
            try:
                if c.get("name") == name and c.get("value"):
                    return name + "=" + c["value"], label
            except Exception:
                continue
    return "", ""


def page_diag(page: "Any") -> str:
    try:
        title = page.title()
    except Exception:
        title = "?"
    try:
        html = page.content()
    except Exception:
        html = ""
    return (
        f"title={title!r} html={len(html)} "
        f"安全验证={'安全验证' in html} "
        f"RichText={page.locator('.RichText, .RichContent-inner').count()}"
    )


def _ps_write(text: str) -> bool:
    """Windows: 用临时文件 + PowerShell Set-Clipboard，彻底避开 stdin 编码问题"""
    import os
    import subprocess
    import tempfile

    fd, path = tempfile.mkstemp(prefix="wbclip-", suffix=".txt")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        ps = "Set-Clipboard -Value (Get-Content -LiteralPath '%s' -Raw -Encoding UTF8)" % path
        r = subprocess.run(
            ["powershell", "-NoProfile", "-Command", ps],
            capture_output=True, timeout=15,
        )
        return r.returncode == 0
    except Exception:
        return False
    finally:
        try:
            os.unlink(path)
        except Exception:
            pass


def _ps_read() -> str:
    import subprocess

    try:
        r = subprocess.run(
            ["powershell", "-NoProfile", "-Command", "Get-Clipboard -Raw"],
            capture_output=True, timeout=15,
        )
        if r.returncode != 0:
            return ""
        for enc in ("utf-8", "gbk", "mbcs"):
            try:
                return r.stdout.decode(enc).strip()
            except Exception:
                continue
    except Exception:
        pass
    return ""


def _tk_clipboard(action: str, text: str = "") -> str | bool:
    """可选通道：标准库 tkinter（部分精简 Python 没有此模块）"""
    try:
        import tkinter as tk

        root = tk.Tk()
        root.withdraw()
        try:
            if action == "write":
                root.clipboard_clear()
                root.clipboard_append(text)
                root.update()
                return True
            value = root.clipboard_get()
            return value if isinstance(value, str) else ""
        finally:
            root.destroy()
    except Exception:
        return "" if action == "read" else False


def read_clipboard() -> str:
    # Windows 优先 PowerShell（tkinter 在精简 Python 里常缺失）
    if sys.platform == "win32":
        value = _ps_read()
        if value:
            return value
    result = _tk_clipboard("read")
    if isinstance(result, str) and result.strip():
        return result.strip()
    try:
        import pyperclip  # type: ignore

        return pyperclip.paste().strip()
    except Exception:
        return ""


def write_clipboard(text: str) -> bool:
    # Windows 优先 PowerShell（tkinter 在精简 Python 里常缺失）
    if sys.platform == "win32" and _ps_write(text):
        return True
    if _tk_clipboard("write", text) is True:
        return True
    try:
        import pyperclip  # type: ignore

        pyperclip.copy(text)
        return True
    except Exception:
        return False


def main() -> int:
    ap = argparse.ArgumentParser(description="知乎文章/回答 -> Markdown -> 剪贴板")
    ap.add_argument("url", nargs="?", help="知乎链接；省略则从剪贴板读取")
    ap.add_argument("--no-copy", action="store_true", help="只打印到终端，不写入剪贴板")
    ap.add_argument("--headed", action="store_true", help="显示浏览器窗口（需人工登录/滑块时用）")
    ap.add_argument("--chrome", default="", help="手动指定 Chrome/Edge 可执行文件路径")
    ap.add_argument("--wait", type=int, default=25, help="等待验证页自动完成的最长秒数（默认 25）")
    ap.add_argument("--export-cookie", action="store_true", help="导出 z_c0 登录票据到剪贴板（用于插件设置 / 手机剪藏）")
    ap.add_argument("--persist-profile", action="store_true", help="用持久化会话目录，验证一次后长期复用")
    ap.add_argument("--profile-dir", default="", help="持久化会话目录（配合 --persist-profile，默认 ~/.wb-web-clipper/zhihu-profile）")
    args = ap.parse_args()

    url = args.url or read_clipboard()
    if not url or not URL_RE.search(url):
        print("没有可用的知乎链接。用法：python tools/zhihu_clip.py <url>", file=sys.stderr)
        return 2
    m = URL_RE.search(url)
    url = m.group(0)

    target_id = ""
    kind = ""
    am = ANSWER_RE.search(url)
    pm = PIN_RE.search(url)
    qm = QUESTION_RE.search(url)
    cm = ARTICLE_RE.search(url)
    if am:
        target_id, kind = am.group(1), "answer"
    elif pm:
        target_id, kind = pm.group(1), "pin"
    elif qm:
        target_id, kind = qm.group(1), "question"
    elif cm:
        target_id, kind = cm.group(1), "article"
    if not target_id:
        print("无法从链接中提取回答/文章/想法/问题 ID", file=sys.stderr)
        return 2

    chrome = find_chrome(args.chrome)
    if not chrome:
        print("未找到系统 Chrome/Edge。请安装 Chrome 后用 --chrome <path> 指定路径。", file=sys.stderr)
        return 2

    try:
        from playwright.sync_api import sync_playwright  # type: ignore
    except ImportError:
        print(
            "缺少依赖 playwright，请先运行：\n"
            "    python -m pip install playwright -i https://mirrors.aliyun.com/pypi/simple/\n"
            "（清华镜像无此包；本脚本复用系统已安装的 Chrome，不需要 playwright install chromium）",
            file=sys.stderr,
        )
        return 2

    ua = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    )
    print(f"[1/4] 启动系统浏览器：{chrome}", file=sys.stderr)
    print(f"[2/4] 打开链接：{url}", file=sys.stderr)

    with sync_playwright() as pw:
        browser = None
        context = None
        if args.persist_profile:
            profile_dir = args.profile_dir or str(Path.home() / ".wb-web-clipper" / "zhihu-profile")
            Path(profile_dir).mkdir(parents=True, exist_ok=True)
            print(f"[会话] 持久化目录：{profile_dir}（验证一次后长期复用）", file=sys.stderr)
            context = pw.chromium.launch_persistent_context(
                user_data_dir=profile_dir,
                executable_path=chrome,
                headless=not args.headed,
                viewport={"width": 1366, "height": 900},
                user_agent=ua,
                args=["--disable-blink-features=AutomationControlled"],
            )
        else:
            browser = pw.chromium.launch(
                executable_path=chrome,
                headless=not args.headed,
                args=["--disable-blink-features=AutomationControlled"],
            )
            context = browser.new_context(
                viewport={"width": 1366, "height": 900},
                user_agent=ua,
            )
        try:
            context.add_init_script(
                "Object.defineProperty(navigator,'webdriver',{get:()=>undefined});"
            )
            pages = context.pages
            page = pages[0] if pages else context.new_page()
            try:
                page.goto(url, timeout=60000, wait_until="domcontentloaded")
            except Exception as e:
                print(f"[警告] 页面加载异常：{e}", file=sys.stderr)

            print("[3/4] 等待安全验证页执行 JS（最多 %d 秒）..." % args.wait, file=sys.stderr)
            data = None
            deadline = time.time() + args.wait
            while time.time() < deadline:
                try:
                    html = page.content()
                except Exception:
                    html = ""
                data = parse_ssr(html, target_id, kind)
                if data:
                    break
                data = parse_dom(page, target_id)
                if data:
                    break
                time.sleep(2)

            if not data:
                print(f"[4/4] 未拿到正文。诊断：{page_diag(page)}", file=sys.stderr)
                print(
                    "可能原因：当前 IP 被知乎风控（40362）、需要登录、或验证页需人工操作。"
                    "可试 --headed 显示窗口手动完成验证；或换网络后重试。",
                    file=sys.stderr,
                )
                return 1

            print(f"[4/4] 抓取成功（来源：{data['source']}）", file=sys.stderr)

            if args.export_cookie:
                cookie_header, label = extract_zc0(context)
                if not cookie_header:
                    print(
                        "[警告] 未从浏览器会话中找到 z_c0 或 __zse_ck。请先在浏览器登录知乎，"
                        "并确认能正常打开这篇回答后重试。",
                        file=sys.stderr,
                    )
                    return 1
                if label == "__zse_ck":
                    print(
                        "[提示] 浏览器未登录，已回退导出 __zse_ck（绑定设备指纹，跨设备可能失效）。"
                        "建议先在浏览器登录知乎后重新导出 z_c0。",
                        file=sys.stderr,
                    )
                if not args.no_copy:
                    ok = write_clipboard(cookie_header)
                    if ok:
                        print("[完成] 已把 " + cookie_header[:16] + "... 写入剪贴板。", file=sys.stderr)
                        print("       到 Obsidian 设置 →「知乎 z_c0」粘贴保存，手机端即可直接剪藏知乎。", file=sys.stderr)
                    else:
                        print("[警告] 剪贴板写入失败，请手动复制下方输出。", file=sys.stderr)
                print("=" * 40)
                print(cookie_header)
                return 0

            markdown = strip_html(data["content"])
            if len(markdown) < 60:
                print("正文过短，可能不完整，已停止。", file=sys.stderr)
                return 1

            header = data["title"] or "知乎内容"
            if data["author"]:
                header += f"\n作者：{data['author']}"
            output = f"{header}\n\n{markdown}\n"

            if not args.no_copy:
                ok = write_clipboard(output)
                if ok:
                    print("[完成] 已写入剪贴板。到 Obsidian 命令面板执行「剪藏网页文章（从剪贴板）」。", file=sys.stderr)
                else:
                    print("[警告] 剪贴板写入失败，请手动复制下方输出。", file=sys.stderr)
            print("=" * 40)
            print(output)
            return 0
        finally:
            # 持久化 context 需要先关 context；普通模式 browser.close() 会连带 context
            if context is not None and args.persist_profile:
                try:
                    context.close()
                except Exception:
                    pass
            if browser is not None:
                browser.close()


if __name__ == "__main__":
    sys.exit(main())

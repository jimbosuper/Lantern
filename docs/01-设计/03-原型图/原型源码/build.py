"""build.py —— 把 原型源码/ 拼成 index.html，并做交付前自检。

用法：
    python3 docs/01-设计/03-原型图/原型源码/build.py

拼装顺序：base.css → data.js → ui.js → pages/*.part
输出：docs/01-设计/03-原型图/index.html（不许手改，改源码）
自检：只有一个 html、没有禁止词、令牌之外无裸色值、七屏齐全
"""
import base64
import glob
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(os.path.dirname(HERE), "index.html")
PAGES = sorted(glob.glob(os.path.join(HERE, "pages", "*.part")))

SHELL_HEAD = """<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lantern 全栈博客 · 功能演示原型</title>
<style>
{css}
</style>
</head>
<body>
<div class="app" data-device="desktop">

  <div class="proto-bar">
    <div class="proto-brand"><span class="proto-j" aria-hidden="true">J</span>Lantern 全栈博客 · 功能演示</div>
    <nav class="proto-tabs" aria-label="原型页面切换">
      <button type="button" class="proto-tab is-active" data-target="home" aria-pressed="true">首页</button>
      <button type="button" class="proto-tab" data-target="notes" aria-pressed="false">笔记目录</button>
      <button type="button" class="proto-tab" data-target="workflow" aria-pressed="false">工作流目录</button>
      <button type="button" class="proto-tab" data-target="note" aria-pressed="false">笔记正文</button>
      <button type="button" class="proto-tab" data-target="projects" aria-pressed="false">全栈项目</button>
      <button type="button" class="proto-tab" data-target="resources" aria-pressed="false">优质资源</button>
      <button type="button" class="proto-tab" data-target="methods" aria-pressed="false">学习方法</button>
    </nav>
    <div class="proto-states" role="group" aria-label="四态切换">
      <button type="button" data-target="home" data-state="normal" class="is-active" aria-pressed="true">正常</button>
      <button type="button" data-target="notes" data-state="empty" aria-pressed="false" style="display:none">空</button>
      <button type="button" data-target="notes" data-state="loading" aria-pressed="false" style="display:none">加载</button>
      <button type="button" data-target="workflow" data-state="error" aria-pressed="false" style="display:none">错误</button>
    </div>
    <div class="proto-device" role="group" aria-label="预览宽度">
      <button type="button" data-device="desktop" class="is-active" aria-pressed="true">桌面 1920</button>
      <button type="button" data-device="tablet" aria-pressed="false">平板 768</button>
      <button type="button" data-device="mobile" aria-pressed="false">手机 390</button>
    </div>
  </div>

  <div class="stage">
    <div class="frame" id="frame">
"""

SHELL_TAIL = """    </div>
  </div>
</div>

<div class="search-layer" id="search-layer">
  <div class="search-panel" role="dialog" aria-modal="true" aria-label="搜索">
    <div class="search-input">
      <input id="search-input" type="search" placeholder="搜方向、章节、篇名" aria-label="搜索笔记">
      <kbd>Esc</kbd>
    </div>
    <div class="search-results" id="search-results"></div>
  </div>
</div>

<script>
{script}
</script>
</body>
</html>
"""

FORBIDDEN = ["示意操作", "示意链接", "未实现"]


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def inline_images(text):
    """assets/ 变成 <img src="data:...">；未引用的图片不内联。"""
    assets = os.path.join(os.path.dirname(HERE), "assets")
    if not os.path.isdir(assets):
        return text

    def repl(match):
        rel = match.group(1)
        path = os.path.normpath(os.path.join(os.path.dirname(HERE), rel))
        if not os.path.isfile(path):
            return match.group(0)
        ext = os.path.splitext(path)[1].lower().lstrip(".")
        mime = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
                "svg": "image/svg+xml", "webp": "image/webp", "gif": "image/gif"}.get(ext, "image/png")
        with open(path, "rb") as f:
            payload = base64.b64encode(f.read()).decode("ascii")
        return '<img src="data:%s;base64,%s"' % (mime, payload)

    return re.sub(r'<img\s+src="([^"]+)"', repl, text)


def build():
    css = read(os.path.join(HERE, "base.css"))
    data = read(os.path.join(HERE, "data.js"))
    ui = read(os.path.join(HERE, "ui.js"))

    pages = []
    for path in PAGES:
        pages.append(inline_images(read(path)))

    script = "\n".join([data, ui])
    html = SHELL_HEAD.format(css=css) + "\n".join(pages) + SHELL_TAIL.format(script=script)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(html)
    return html


def check(html):
    problems = []

    if len(glob.glob(os.path.join(os.path.dirname(HERE), "*.html"))) != 1:
        problems.append("原型目录里的 html 不止 1 个")

    for word in FORBIDDEN:
        if word in html:
            problems.append("出现禁止词：" + word)

    # :root 与 [data-theme=dark] 之外不应有裸色值
    stripped = re.sub(r":root \{.*?\}", "", html, flags=re.S)
    stripped = re.sub(r'\[data-theme="dark"\] \{.*?\}', "", stripped, flags=re.S)
    stray = re.findall(r"#[0-9a-fA-F]{3,8}", stripped)
    if stray:
        problems.append(":root / 深色令牌之外出现色值：" + ", ".join(sorted(set(stray))[:6]))

    if '<script type="module"' in html or re.search(r'<script\s+src=', html):
        problems.append("有外部脚本，file:// 下会被拦")

    states = re.findall(r'data-screen="(\w+)"', html)
    if len(states) < 7:
        problems.append("屏数不足 7：实际 %d" % len(states))

    if 'data-state="normal"' not in html:
        problems.append("缺四态结构")

    expected = ["home", "notes", "workflow", "note", "projects", "resources", "methods"]
    for screen in expected:
        if 'data-screen="%s"' % screen not in html:
            problems.append("缺屏：" + screen)

    return problems


def main():
    html = build()
    problems = check(html)
    rel = os.path.relpath(OUT)
    print("build  →", rel, "（%d 字节）" % os.path.getsize(OUT))
    if problems:
        print("自检失败：")
        for p in problems:
            print("  -", p)
        sys.exit(1)
    print("自检通过：1 个 html / 无禁止词 / 无裸色值 / 无外部脚本 / 屏数 ≥ 7")


if __name__ == "__main__":
    main()

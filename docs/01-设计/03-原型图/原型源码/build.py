"""build.py —— 把 原型源码/ 拼成 index.html，并做交付前自检。

用法：
    python3 docs/01-设计/03-原型图/原型源码/build.py

拼装顺序：base.css → data.js → ui.js → pages/*.part
输出：docs/01-设计/03-原型图/index.html（不许手改，改源码）
自检四项硬指标（workflow v2.2.1 要求，见 design-workflow 4.4.1）：
    1. 每屏四态齐
    2. 工具条四个 chip 常驻（不按屏隐藏）
    3. 没有第二套导航（工具条里没有页面列表）
    4. 没有 ?state= 入口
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
    <div class="proto-states" role="group" aria-label="四态切换">
      <button type="button" data-state="normal" class="is-active" aria-pressed="true">正常</button>
      <button type="button" data-state="error" aria-pressed="false">错误</button>
      <button type="button" data-state="loading" aria-pressed="false">加载</button>
      <button type="button" data-state="empty" aria-pressed="false">空</button>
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
SCREENS = ["home", "notes", "workflow", "note", "projects", "resources", "methods"]
STATES = ["normal", "empty", "loading", "error"]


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

    # ① 每屏四态齐：每个 data-screen 内都有状态面板，且 ui.js 里 7 屏 × 3 非正常态都有文案
    for screen in SCREENS:
        if 'data-screen="%s"' % screen not in html:
            problems.append("缺屏：" + screen)
            continue
        if not re.search(r'<section class="screen[^"]*" data-screen="%s"' % screen, html):
            problems.append("屏结构不完整：" + screen)
            continue
        if '<div class="state-panel" data-states="normal,empty,loading,error"></div>' not in html:
            problems.append("缺状态面板：%s" % screen)

    for screen in SCREENS:
        block = re.search(r"\n      %s: \{(.*?)\n      \}," % screen, html, flags=re.S)
        if not block:
            problems.append("四态文案缺屏：" + screen)
            continue
        for state in ["empty", "loading", "error"]:
            if not re.search(r"\n        %s: \[" % state, block.group(1)):
                problems.append("四态文案缺态：%s.%s" % (screen, state))

    # ② 四个 chip 常驻：不许挂在 chip 上 display:none 或 hidden
    chip_block = re.search(r'<div class="proto-states".*?</div>', html, flags=re.S)
    if not chip_block:
        problems.append("找不到四态工具条")
    else:
        chips = re.findall(r"<button[^>]*data-state=", chip_block.group(0))
        if len(chips) != 4:
            problems.append("四态 chip 不是 4 个：实际 %d 个" % len(chips))
        if "display:none" in chip_block.group(0).replace(" ", "") or "hidden" in chip_block.group(0):
            problems.append("四态 chip 被按屏隐藏，必须常驻可见")

    # ③ 没有第二套导航：工具条里不许有页面标签
    if '<nav class="proto-tabs"' in html or "proto-tabs" in html or 'data-target="home"' in html:
        problems.append("工具条里还有页面列表，切屏应只走产品导航")

    # ④ 没有 ?state= 入口
    if "?state=" in html:
        problems.append("仍存在 ?state= 四态入口，四态只由 chip 切")

    # 其余形态检查
    if len(glob.glob(os.path.join(os.path.dirname(HERE), "*.html"))) != 1:
        problems.append("原型目录里的 html 不止 1 个")

    for word in FORBIDDEN:
        if word in html:
            problems.append("出现禁止词：" + word)

    stripped = re.sub(r":root \{.*?\}", "", html, flags=re.S)
    stripped = re.sub(r'\[data-theme="dark"\] \{.*?\}', "", stripped, flags=re.S)
    stray = re.findall(r"#[0-9a-fA-F]{3,8}", stripped)
    if stray:
        problems.append(":root / 深色令牌之外出现色值：" + ", ".join(sorted(set(stray))[:6]))

    if '<script type="module"' in html or re.search(r'<script\s+src=', html):
        problems.append("有外部脚本，file:// 下会被拦")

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
    print(
        "自检通过：%d 屏 × 4 态 / 工具条 4 chip 常驻 / 无第二套导航 / 无 ?state="
        % len(SCREENS)
    )


if __name__ == "__main__":
    main()

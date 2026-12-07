/**
 * ui.js —— 渲染页面 + 交互（下拉 / 弹窗 / toast / 主题 / 搜索 / 四态）。
 *
 * 规矩：数据只来自 window.DB（data.js），这里只负责画和响应；
 *      整片包 IIFE，查询限定在当前屏内。
 */
(function (window, document) {
  "use strict";

  var DB = window.DB;
  var app = document.querySelector(".app");
  var frame = document.getElementById("frame");
  var screens = Array.prototype.slice.call(document.querySelectorAll(".screen"));
  var tabs = Array.prototype.slice.call(document.querySelectorAll(".proto-tab"));
  var devices = Array.prototype.slice.call(document.querySelectorAll("[data-device]"));
  var stateButtons = Array.prototype.slice.call(document.querySelectorAll(".proto-states button"));

  var STATES = {
    home: ["normal"],
    notes: ["normal", "empty", "loading"],
    workflow: ["normal", "error"],
    note: ["normal", "loading", "error"],
    projects: ["normal", "empty"],
    resources: ["normal"],
    methods: ["normal"],
  };

  /* ---------------- 小工具 ---------------- */

  function esc(text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  }

  function el(html) {
    var box = document.createElement("div");
    box.innerHTML = html.trim();
    return box.firstElementChild;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function notesOf(chapter) {
    var notes = (chapter.notes || []).slice();
    (chapter.groups || []).forEach(function (group) {
      notes = notes.concat(group.notes || []);
    });
    return notes;
  }

  function toast(message) {
    var node = $("toast");
    if (!node) {
      node = el('<div id="toast" class="toast" role="status" aria-live="polite"></div>');
      document.body.appendChild(node);
    }
    node.textContent = message;
    node.classList.add("is-on");
    window.clearTimeout(toast.timer);
    toast.timer = window.setTimeout(function () {
      node.classList.remove("is-on");
    }, 2200);
  }

  /* ---------------- 首页 ---------------- */

  function renderHome() {
    var grid = $("home-cards");
    if (!grid) return;
    grid.innerHTML = DB.directions
      .map(function (dir) {
        return (
          '<a class="dir-card" href="#/notes/" data-dir="' +
          esc(dir.name) +
          '">' +
          '<span class="dir-icon" aria-hidden="true">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/></svg>' +
          "</span>" +
          "<h3>" +
          esc(dir.name.replace(/^\d\d-/, "")) +
          "</h3>" +
          '<p class="dir-desc">' +
          esc(dir.desc) +
          "</p>" +
          "</a>"
        );
      })
      .join("")
      .concat(
        '<a class="dir-card" href="#/resources/" data-go="resources"><span class="dir-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4V4.5z"/></svg></span><h3>优质资源</h3><p class="dir-meta">4 类 · 按规则收</p></a>' +
          '<a class="dir-card" href="#/methods/" data-go="methods"><span class="dir-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3 9.5L12 5l9 4.5-9 4.5-9-4.5z"/><path d="M6.5 11.5V16c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5v-4.5"/></svg></span><h3>学习方法</h3><p class="dir-meta">8 个认知模型</p></a>',
      );
  }

  /* ---------------- 侧栏 ---------------- */

  function renderNotesSidebar() {
    var box = $("notes-sidebar-list");
    if (!box) return;
    box.innerHTML =
      '<li><a class="side-item is-active" href="#/notes/" aria-current="page">00-内容导读</a></li>' +
      DB.directions
        .map(function (dir) {
          var chapters = dir.chapters
            .map(function (chapter) {
              var notes = notesOf(chapter);
              return (
                "<li>" +
                '<a class="side-item" href="#/note/"><span class="side-text">' +
                esc(chapter.name) +
                "</span><span class=\"chev\" aria-hidden=\"true\">›</span></a>" +
                (notes.length
                  ? "<ul>" +
                    notes
                      .slice(0, 8)
                      .map(function (note) {
                        return '<li><a class="side-item" href="#/note/">' + esc(note) + "</a></li>";
                      })
                      .join("") +
                    (notes.length > 8
                      ? '<li><span class="side-note">其余 ' + (notes.length - 8) + " 篇 …</span></li>"
                      : "") +
                    "</ul>"
                  : "") +
                "</li>"
              );
            })
            .join("");
          return (
            "<li>" +
            '<a class="side-item" href="#/notes/"><span class="side-text">' +
            esc(dir.name) +
            '</span><span class="chev" aria-hidden="true">›</span></a>' +
            "<ul>" +
            chapters +
            "</ul></li>"
          );
        })
        .join("");
  }

  function renderWorkflowSidebar() {
    var box = $("workflow-sidebar-list");
    if (!box) return;
    box.innerHTML = DB.workflow
      .map(function (doc, index) {
        return (
          '<li><a class="side-item' +
          (index === 0 ? " is-active" : "") +
          '" href="#/workflow/"' +
          (index === 0 ? ' aria-current="page"' : "") +
          ">" +
          esc(doc.title) +
          '<span class="chev" aria-hidden="true">›</span></a></li>'
        );
      })
      .join("");
  }

  function renderNoteSidebar() {
    var box = $("note-sidebar-list");
    if (!box) return;
    box.innerHTML =
      '<li><a class="side-item" href="#/notes/">00-内容导读</a></li>' +
      '<li><a class="side-item" href="#/notes/">00-计算机基础</a></li>' +
      '<li><a class="side-item is-open" href="#/notes/"><span class="side-text">05-后端</span><span class="chev">⌄</span></a>' +
      '<ul><li><a class="side-item is-open" href="#/notes/"><span class="side-text">01-Java</span><span class="chev">⌄</span></a>' +
      '<ul><li><a class="side-item is-open" href="#/notes/"><span class="side-text">05-Java常用框架</span><span class="chev">⌄</span></a>' +
      '<ul><li><a class="side-item is-active" href="#/note/" aria-current="page">02-SpringBoot应用框架</a></li>' +
      '<li><span class="side-note">其余 5 篇 …</span></li></ul></li></ul></li></ul></li>';
  }

  /* ---------------- 笔记目录 ---------------- */

  function renderNotes() {
    var overview = $("notes-overview");
    var detail = $("notes-detail");
    if (!overview || !detail) return;

    var totalPages = DB.directions.reduce(function (sum, dir) {
      return sum + dir.pages;
    }, 0);
    var totalChapters = DB.directions.reduce(function (sum, dir) {
      return sum + dir.chapters.length;
    }, 0);

    overview.innerHTML =
      '<table class="data"><caption class="sr-only">全栈笔记方向总览</caption>' +
      "<thead><tr><th scope=\"col\">方向</th><th scope=\"col\" class=\"num\">篇数</th><th scope=\"col\" class=\"num\">章节</th><th scope=\"col\">覆盖</th></tr></thead><tbody>" +
      DB.directions
        .map(function (dir) {
          return (
            "<tr><td>" +
            esc(dir.name) +
            '</td><td class="num">' +
            dir.pages +
            '</td><td class="num">' +
            dir.chapters.length +
            "</td><td>" +
            (dir.chapters.length
              ? "01–" + String(dir.chapters.length).padStart(2, "0")
              : "—") +
            "</td></tr>"
          );
        })
        .join("") +
      '<tr class="total"><td>合计</td><td class="num">' +
      totalPages +
      '</td><td class="num">' +
      totalChapters +
      "</td><td>" +
      DB.directions.length +
      " 个方向 · " +
      totalChapters +
      " 章</td></tr></tbody></table>";

    detail.innerHTML = DB.directions
      .slice(0, 3)
      .map(function (dir) {
        var rows = dir.chapters
          .map(function (chapter) {
            var notes = notesOf(chapter);
            var cell =
              notes.length
                ? notes
                    .map(function (note) {
                      return '<a href="#/note/">' + esc(note) + "</a>";
                    })
                    .join('<span class="sep"> · </span>')
                : '<span class="dash">—</span>';
            if (chapter.groups && chapter.groups.length) {
              cell =
                '<div class="subtoc">' +
                chapter.groups
                  .map(function (group) {
                    return "<span>" + esc(group.name) + " <i>(" + group.notes.length + ")</i></span>";
                  })
                  .join("") +
                "</div>";
            }
            return (
              "<tr><td>" +
              esc(chapter.name) +
              '</td><td class="num">' +
              notes.length +
              "</td><td>" +
              cell +
              "</td></tr>"
            );
          })
          .join("");

        return (
          '<section class="detail-block"><div class="detail-head"><h3>' +
          esc(dir.name) +
          "</h3><span>" +
          dir.pages +
          " 篇 · " +
          dir.chapters.length +
          ' 章</span></div><div class="table-wrap"><table class="data">' +
          '<caption class="sr-only">' +
          esc(dir.name) +
          ' 明细</caption><thead><tr><th scope="col">章节</th><th scope="col" class="num">篇数</th><th scope="col">篇目</th></tr></thead><tbody>' +
          rows +
          "</tbody></table></div></section>"
        );
      })
      .join("") +
      '<p class="more-note">… 其余 ' +
      (DB.directions.length - 3) +
      " 个方向明细从略 …</p>";
  }

  /* ---------------- 工作流目录 ---------------- */

  function renderWorkflowTable() {
    var box = $("workflow-table");
    if (!box) return;
    box.innerHTML =
      '<table class="data"><caption class="sr-only">Agent 工作流文档清单</caption>' +
      '<thead><tr><th scope="col" class="num">#</th><th scope="col">文档</th><th scope="col">装到哪</th><th scope="col">讲什么</th></tr></thead><tbody>' +
      DB.workflow
        .map(function (doc) {
          return (
            '<tr><td class="num">' +
            doc.n +
            '</td><td><a href="#/workflow/">' +
            esc(doc.title) +
            "</a></td><td><code>" +
            esc(doc.where) +
            "</code></td><td>" +
            esc(doc.what) +
            "</td></tr>"
          );
        })
        .join("") +
      "</tbody></table>";
  }

  /* ---------------- 全栈项目 ---------------- */

  function renderProjects() {
    var box = $("project-list");
    if (!box) return;
    box.innerHTML =
      DB.projects
        .map(function (project) {
          return (
            '<a class="project-row" href="#/projects/">' +
            "<span class=\"project-name\">" +
            esc(project.name) +
            '</span><span class="project-state">' +
            esc(project.state) +
            "</span><span class=\"project-desc\">" +
            esc(project.desc) +
            "</span></a>"
          );
        })
        .join("") +
      DB.projectPlaceholders
        .map(function (name) {
          return '<div class="project-row is-placeholder"><span class="project-name">' + esc(name) + '</span><span class="project-state">未开始</span><span class="project-desc">占位，等目录建出来</span></div>';
        })
        .join("");
  }

  /* ---------------- 优质资源 / 学习方法 ---------------- */

  function renderResources() {
    var box = $("resource-table");
    if (!box) return;
    box.innerHTML =
      '<table class="data"><caption class="sr-only">优质资源分类与收录标准</caption>' +
      '<thead><tr><th scope="col">分类</th><th scope="col">收什么</th><th scope="col">不收什么</th></tr></thead><tbody>' +
      DB.resources
        .map(function (row) {
          return "<tr><td>" + esc(row.name) + "</td><td>" + esc(row.take) + "</td><td>" + esc(row.skip) + "</td></tr>";
        })
        .join("") +
      "</tbody></table>";
  }

  function renderMethods() {
    var box = $("method-table");
    if (!box) return;
    box.innerHTML =
      '<table class="data"><caption class="sr-only">学习方法清单</caption>' +
      '<thead><tr><th scope="col" class="num">#</th><th scope="col">方法</th><th scope="col">回答的问题</th></tr></thead><tbody>' +
      DB.methods
        .map(function (row) {
          return (
            '<tr><td class="num">' +
            esc(row.n) +
            '</td><td><a href="#/methods/">' +
            esc(row.name) +
            "</a></td><td>" +
            esc(row.q) +
            "</td></tr>"
          );
        })
        .join("") +
      "</tbody></table>";
  }

  /* ---------------- 屏切换 / 四态 / 宽度 ---------------- */

  var currentState = "normal";

  function screenOf(id) {
    return screens.filter(function (item) {
      return item.getAttribute("data-screen") === id;
    })[0];
  }

  function setState(state) {
    currentState = state;
    // 只作用于当前屏：其他屏的面板不该被点亮（它们被 hidden 藏着，
    // 打开会让切回来时带着上一条链的态）
    document.querySelectorAll(".state-panel").forEach(function (panel) {
      var screen = panel.closest(".screen");
      var isActive = screen.classList.contains("is-active");
      var body = screen.querySelector(".screen-body");

      if (!isActive) {
        panel.classList.remove("is-on");
        if (body) body.classList.remove("is-hidden");
        return;
      }

      // 非正常态：正文让位给状态面板；正常态反过来
      panel.classList.toggle("is-on", state !== "normal");
      if (body) body.classList.toggle("is-hidden", state !== "normal");

      // 每屏自带一份四态内容，按当前态渲染
      if (state !== "normal" && panel.getAttribute("data-rendered") !== state) {
        panel.innerHTML = buildStatePanel(screen.getAttribute("data-screen"), state);
        panel.setAttribute("data-rendered", state);
      }
    });
    stateButtons.forEach(function (button) {
      var on = button.getAttribute("data-state") === state;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-pressed", on ? "true" : "false");
    });
    if (state !== "normal") frame.scrollTop = 0;
  }

  stateButtons.forEach(function (button) {
    button.addEventListener("click", function () {
      setState(button.getAttribute("data-state"));
    });
  });

  /** 每屏 × 每态的具体内容；文案按页面写，不共用同一句 */
  function buildStatePanel(id, state) {
    var config = {
      home: {
        empty: ["首页没有可展示的方向",
          "方向是按磁盘目录生成的，一个都没读到，说明同步没有跑或者源库是空的。",
          ["去笔记目录看结构|#/notes/", "看工作流规范|#/workflow/"]],
        loading: ["正在加载首页", "首次进入要等构建产物就绪，方向卡片与首页正文会一起出现。", []],
        error: ["首页加载失败", "方向卡片的数据没能读出来，页面只剩框架。刷新能恢复就说明是构建产物没就绪。",
          ["重试|#/", "先读笔记|#/notes/"]],
      },
      notes: {
        empty: ["这个方向还没有笔记",
          "你点进来的方向下暂时没有 Markdown 文件，所以这里是空的——不是加载失败。目录按磁盘生成，源库里建了文件，这里就会自己出现。",
          ["看其他方向|#/notes/", "去读一篇现成的|#/note/"]],
        loading: ["正在读取目录", "总览表与逐方向明细一起生成，通常不到一秒。", []],
        error: ["目录读取失败", "扫描磁盘时出错，总览表和明细表都拿不到数据。常见原因是源库里有一个不可读的目录。",
          ["重试|#/notes/", "先读一篇笔记|#/note/"]],
      },
      workflow: {
        empty: ["工作流文档还没同步进来",
          "目录为空，因为构建时没找到 fullstack-workflow 的 backup-docs。份数是固定的 7 份，空了就说明同步产物没提交。",
          ["去笔记目录|#/notes/", "看全栈项目|#/projects/"]],
        loading: ["正在载入工作流文档", "7 份文档随构建一起生成，通常一次就到。", []],
        error: ["工作流文档没有同步进来",
          "目录为空，因为构建时没找到 backup-docs。本机先跑同步再构建；线上检查 blog/src/workflow 是否已提交。",
          ["重试|#/workflow/", "先读笔记|#/notes/"]],
      },
      note: {
        empty: ["这篇笔记是空的",
          "文件存在，但正文为空或只有 frontmatter。源库里补上正文，下一次同步就会带过来。",
          ["换一篇读|#/notes/", "看目录结构|#/notes/"]],
        loading: ["正在渲染正文和图表", "Mermaid 在构建期生成，这里表示它还没就绪，其余正文可以照常读。", []],
        error: ["图表渲染失败",
          "第 3 行缺少结束节点 end。正文其余部分正常，把这段错误信息复制给作者即可。",
          ["重试|#/note/", "换一篇读|#/notes/"]],
      },
      projects: {
        empty: ["还没有项目走过完整交付链",
          "这一栏只放真正走完三阶段的项目——有 PRD、原型、架构、技术方案、实现记录、测试报告与三份阶段审查。宁可空着，也不拿半成品凑数。",
          ["看交付规范|#/workflow/", "先读笔记|#/notes/"]],
        loading: ["正在载入项目列表", "项目清单来自 docs/ 的镜像，构建时生成。", []],
        error: ["项目列表加载失败", "docs/ 的镜像没能生成，页面拿不到项目行。先在本机跑一次 sync:project。",
          ["重试|#/projects/", "看交付规范|#/workflow/"]],
      },
      resources: {
        empty: ["还没有登记任何资源",
          "分类与收录规则已经定好，条目按类分批收。没有条目时，这里不摆空表。",
          ["先读笔记|#/notes/", "看学习方法|#/methods/"]],
        loading: ["正在载入资源表", "分类是固定的四行，条目按批补充。", []],
        error: ["资源表加载失败", "分类数据没能读出来。刷新恢复就说明是构建产物没就绪。",
          ["重试|#/resources/", "先读笔记|#/notes/"]],
      },
      methods: {
        empty: ["学习方法正文还没写",
          "8 个认知模型的目录与入口已经建好，正文按篇补。现在点进来的这一篇还没有内容。",
          ["回方法列表|#/methods/", "先读笔记|#/notes/"]],
        loading: ["正在载入方法清单", "8 个模型是固定清单，随构建生成。", []],
        error: ["方法清单加载失败", "清单没能读出来，刷新能恢复就说明是构建产物没就绪。",
          ["重试|#/methods/", "先读笔记|#/notes/"]],
      },
    };

    var item = config[id] && config[id][state];
    if (!item) return "";
    var title = item[0], desc = item[1], actions = item[2] || [];

    var icon = '';
    if (state === "loading") {
      icon = '<div class="skeleton-line w60"></div><div class="skeleton-line w80"></div><div class="skeleton-line w40"></div>';
    }

    var actionsHtml = actions.length
      ? '<div class="state-actions">' +
        actions
          .map(function (pair, index) {
            var parts = pair.split("|");
            var cls = index === 0 ? "btn btn-primary" : "btn btn-secondary";
            return '<a class="' + cls + '" href="' + parts[1] + '">' + parts[0] + "</a>";
          })
          .join("") +
        "</div>"
      : "";

    var slow = state === "loading"
      ? '<p class="slow-hint">超过 15 秒还没出来，说明构建产物没就绪。</p>'
      : "";

    return (
      '<div class="state-note"><div class="state-card state-' + state + '">' +
      "<h2>" + title + "</h2>" +
      "<p>" + desc + "</p>" +
      slow + icon + actionsHtml +
      "</div></div>"
    );
  }

  function setDevice(device) {
    app.setAttribute("data-device", device);
    devices.forEach(function (button) {
      var on = button.getAttribute("data-device") === device;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-pressed", on ? "true" : "false");
    });
    frame.scrollTop = 0;
  }

  devices.forEach(function (button) {
    button.addEventListener("click", function () {
      setDevice(button.getAttribute("data-device"));
    });
  });

  /* ---------------- 切屏 ---------------- */

  function show(id) {
    screens.forEach(function (screen) {
      var on = screen.getAttribute("data-screen") === id;
      screen.classList.toggle("is-active", on);
      if (on) screen.removeAttribute("hidden");
      else screen.setAttribute("hidden", "");
    });
    setState(currentState);
    frame.scrollTop = 0;
  }

  /* ---------------- 主题 ---------------- */

  function setTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    document.querySelectorAll(".nav-theme").forEach(function (button) {
      button.setAttribute("aria-pressed", theme === "dark" ? "true" : "false");
      button.setAttribute("aria-label", theme === "dark" ? "切换到浅色" : "切换到深色");
    });
  }

  document.addEventListener("click", function (event) {
    if (!event.target.closest(".nav-theme")) return;
    setTheme(document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark");
    toast(document.documentElement.getAttribute("data-theme") === "dark" ? "已切到深色" : "已切到浅色");
  });

  /* ---------------- 搜索 ---------------- */

  var layer = $("search-layer");
  var input = $("search-input");
  var results = $("search-results");
  var INDEX = [];

  function buildIndex() {
    DB.directions.forEach(function (dir) {
      INDEX.push({ text: dir.name, kind: "方向" });
      dir.chapters.forEach(function (chapter) {
        INDEX.push({ text: chapter.name, kind: "章节 · " + dir.name });
        notesOf(chapter).forEach(function (note) {
          INDEX.push({ text: note, kind: "篇 · " + dir.name + " · " + chapter.name });
        });
      });
    });
    DB.nav.forEach(function (item) {
      INDEX.push({ text: item.text, kind: "栏目" });
    });
    DB.methods.forEach(function (item) {
      INDEX.push({ text: item.name, kind: "学习方法" });
    });
  }

  function renderResults(keyword) {
    if (!results) return;
    var list = keyword
      ? INDEX.filter(function (item) {
          return item.text.indexOf(keyword) !== -1;
        }).slice(0, 12)
      : INDEX.slice(0, 8);
    results.innerHTML = list.length
      ? list
          .map(function (item) {
            return (
              '<a class="search-item" href="#/note/">' +
              esc(item.text) +
              "<small>" +
              esc(item.kind) +
              "</small></a>"
            );
          })
          .join("")
      : '<p class="search-empty">没有匹配。试试方向名，或篇名里的词。</p>';
  }

  function openSearch() {
    if (!layer) return;
    layer.classList.add("is-open");
    if (input) {
      input.value = "";
      renderResults("");
      input.focus();
    }
  }

  function closeSearch() {
    if (layer) layer.classList.remove("is-open");
  }

  document.addEventListener("click", function (event) {
    if (event.target.closest(".nav-search")) {
      event.preventDefault();
      openSearch();
    } else if (event.target === layer) {
      closeSearch();
    }
  });

  document.addEventListener("keydown", function (event) {
    if ((event.metaKey || event.ctrlKey) && event.key === "k") {
      event.preventDefault();
      openSearch();
    }
    if (event.key === "Escape") closeSearch();
  });

  if (input) {
    input.addEventListener("input", function () {
      renderResults(input.value.trim());
    });
  }

  /* ---------------- 侧栏展开 ---------------- */

  document.addEventListener("click", function (event) {
    var item = event.target.closest(".side-item");
    if (!item) return;
    var li = item.parentElement;
    if (!li || !li.querySelector("ul")) return;
    event.preventDefault();
    li.classList.toggle("is-open");
    item.classList.toggle("is-open", li.classList.contains("is-open"));
    var chev = item.querySelector(".chev");
    if (chev) chev.textContent = li.classList.contains("is-open") ? "⌄" : "›";
  });

  /* ---------------- 路由 ---------------- */

  var ROUTES = {
    "#/": "home",
    "#/notes/": "notes",
    "#/workflow/": "workflow",
    "#/note/": "note",
    "#/projects/": "projects",
    "#/resources/": "resources",
    "#/methods/": "methods",
  };

  window.addEventListener("hashchange", function () {
    var id = ROUTES[window.location.hash || "#/"];
    if (id) show(id);
  });

  /* ---------------- 初始化 ---------------- */

  renderHome();
  renderNotesSidebar();
  renderWorkflowSidebar();
  renderNoteSidebar();
  renderNotes();
  renderWorkflowTable();
  renderProjects();
  renderResources();
  renderMethods();
  buildIndex();
  setTheme("light");
  var initial = ROUTES[window.location.hash || "#/"] || "home";
  show(initial);
  renderResults("");
})(window, document);

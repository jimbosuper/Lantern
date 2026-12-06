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

  function show(id) {
    screens.forEach(function (screen) {
      var on = screen.getAttribute("data-screen") === id;
      screen.classList.toggle("is-active", on);
      if (on) screen.removeAttribute("hidden");
      else screen.setAttribute("hidden", "");
    });
    tabs.forEach(function (tab) {
      var on = tab.getAttribute("data-target") === id;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-pressed", on ? "true" : "false");
    });
    stateButtons.forEach(function (button) {
      var on = button.getAttribute("data-target") === id;
      button.hidden = !on;
      button.style.display = on ? "" : "none";
      var isNormal = button.getAttribute("data-state") === "normal";
      button.classList.toggle("is-active", on && isNormal);
      button.setAttribute("aria-pressed", on && isNormal ? "true" : "false");
    });
    setState(id, "normal");
    frame.scrollTop = 0;
  }

  function setState(id, state) {
    var screen = screens.filter(function (item) {
      return item.getAttribute("data-screen") === id;
    })[0];
    if (!screen) return;
    screen.setAttribute("data-view", state);
    stateButtons.forEach(function (button) {
      if (button.getAttribute("data-target") !== id) return;
      var on = button.getAttribute("data-state") === state;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  tabs.forEach(function (tab) {
    tab.addEventListener("click", function () {
      show(tab.getAttribute("data-target"));
    });
  });

  stateButtons.forEach(function (button) {
    button.addEventListener("click", function () {
      setState(button.getAttribute("data-target"), button.getAttribute("data-state"));
    });
  });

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

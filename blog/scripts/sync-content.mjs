/**
 * 从两个源仓库同步站点内容：
 *   全栈笔记     fullstack-notes    -> src/notes/     （README.md 变成 /notes/ 首页）
 *   Agent 工作流  fullstack-workflow -> src/workflow/  （backup-docs 的 README + 01–06）
 *   模板副本     fullstack-workflow/skills/fullstack-workflow/references -> docs/99-模板文档/
 *
 * 同步是单向的：两个源仓库是唯一事实源，src/notes 与 src/workflow 都是生成产物，
 * 在站点里手改会被下一次同步覆盖。改内容去改源仓库。
 *
 * 用法：
 *   npm run sync                                  # 笔记 + 工作流 + 模板副本
 *   WORKFLOW_ONLY=1 npm run sync:workflow         # 只同步工作流与模板副本（笔记内容冻结时用）
 *   NOTES_SRC=/path/to/fullstack-notes WORKFLOW_SRC=/path/to/fullstack-workflow npm run sync
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const blogDir = fileURLToPath(new URL("..", import.meta.url));
const repoDir = path.resolve(blogDir, "..");

const NOTES_SRC =
  process.env.NOTES_SRC || path.join(repoDir, "..", "fullstack-notes");
const WORKFLOW_SRC =
  process.env.WORKFLOW_SRC || path.join(repoDir, "..", "fullstack-workflow");

const DEST_NOTES = path.join(blogDir, "src/notes");
const DEST_WORKFLOW = path.join(blogDir, "src/workflow");
const DEST_WORKFLOW_PUBLIC = path.join(blogDir, "src/.vuepress/public/workflow");
const DEST_TEMPLATES = path.join(repoDir, "docs/99-模板文档");
const TEMPLATE_SRC = path.join(
  WORKFLOW_SRC,
  "skills/fullstack-workflow/references",
);

/** 路径里的 + 会被 VuePress 转义成 _，导致目录页链接 404，统一改名 */
const RENAMES = [["C++", "Cpp"]];

const SKIP_DIRS = new Set([".git", ".openchamber", "node_modules"]);
const SKIP_FILES = new Set([".DS_Store"]);

/**
 * 默认两条都跑；WORKFLOW_ONLY=1 时只同步 Agent 工作流与模板副本。
 *
 * 为什么要有这个开关：fullstack-notes 正在大改，站点这边要先把笔记内容冻在当前版，
 * 只跟进 fullstack-workflow。等笔记定稿了去掉 WORKFLOW_ONLY 再整体同步一次。
 */
const workflowOnly = process.env.WORKFLOW_ONLY === "1";

const read = (file) => fs.readFileSync(file, "utf8");
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
};
const renameName = (name) =>
  RENAMES.reduce((acc, [from, to]) => acc.split(from).join(to), name);

/* ---------------- 复制 ---------------- */

function copyTree(srcDir, destDir, { rename = true, skipFiles = SKIP_FILES } = {}) {
  fs.mkdirSync(destDir, { recursive: true });

  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (skipFiles.has(entry.name)) continue;

    const src = path.join(srcDir, entry.name);
    const name = rename ? renameName(entry.name) : entry.name;

    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      copyTree(src, path.join(destDir, name), { rename, skipFiles });
    } else {
      fs.copyFileSync(src, path.join(destDir, name));
    }
  }
}

/* ---------------- 正文修补 ---------------- */

/** 软件工程那 9 篇标题带 NN- 序号，页面标题会变成「01-软件工程图典」 */
const stripHeadingNumber = (text) =>
  text.replace(/^# ([0-9]{2})-(?!\d)(.+)$/m, "# $2");

/**
 * Vue 会把 {{ }} 当插值。源库有 10 行在行内代码里写 ${{ github.sha }}，
 * 渲染时抛 TypeError 并让整页内容残缺，包一层 <span v-pre> 跳过编译。
 */
function protectMustache(text) {
  const lines = text.split("\n");
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line.includes("{{")) continue;

    lines[i] = line.replace(/`[^`\n]*`/g, (span) =>
      span.includes("{{") ? `<span v-pre>${span}</span>` : span,
    );
  }
  return lines.join("\n");
}

/* ---------------- frontmatter ---------------- */

/**
 * 源库正文里有两类链接/图片路径会让 Markdown 解析不到：
 *   1. 路径里带空格（`./assets/01-Golang Web框架与路由/xxx.svg`），CommonMark 会在空格处截断，
 *      页面直接把 `![...](...)` 原样显示；空格要编码成 %20。
 *   2. 路径里写 `C++`，但 copyTree 已把目录改成 `Cpp`，目标不存在；目标里的 C++ 跟着改名。
 * 只改围栏外的本地目标，围栏内的示例不动。
 */
function fixLocalLinks(text) {
  const lines = text.split("\n");
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(`{3,})/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !/\]\(/.test(line)) continue;

    lines[i] = line.replace(
      /(!?\[[^\]]*\]\()([^)\n]+)(\))/g,
      (m, pre, target, post) => {
        if (/^(?:[a-z]+:|#|<)/i.test(target)) return m;
        const fixed = renameName(target.trim()).replace(/ /g, "%20");
        return `${pre}${fixed}${post}`;
      },
    );
  }
  return lines.join("\n");
}

function withFrontmatter(text, extra) {
  const lines = Object.entries(extra).map(
    ([key, value]) => `${key}: ${JSON.stringify(value)}`,
  );

  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---", 4);
    if (end !== -1) {
      const head = text.slice(0, end);
      const rest = text.slice(end);
      const missing = lines.filter(
        (line) => !new RegExp(`^${line.split(":")[0]}:`, "m").test(head),
      );
      return missing.length ? `${head}\n${missing.join("\n")}${rest}` : text;
    }
  }
  return `---\n${lines.join("\n")}\n---\n\n${text}`;
}

const h1Of = (text) => {
  const line = text.split("\n").find((l) => l.startsWith("# "));
  return line ? line.slice(2).trim() : null;
};

/**
 * 裸尖括号占位符（<版本>、<短名>、<SHA> …）会让 Vue 当成 HTML 标签，
 * 整页报「Element is missing end tag」，构建直接挂。包成行内代码即可。
 *
 * 只处理围栏之外的正文：围栏可能是 ``` 也可能是 ````（模板里套模板），
 * 所以按开启时那串反引号的长度配对关闭，不能见 ``` 就当边界。
 */
function protectPlaceholder(text) {
  const lines = text.split("\n");
  let fence = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const open = /^\s*(`{3,})/.exec(line);

    if (fence) {
      // 只有反引号数不少于开启长度的行才算关闭
      if (open && open[1].length >= fence.length && line.trim().replace(/`/g, "") === "") {
        fence = null;
      }
      continue;
    }
    if (open) {
      fence = open[1];
      continue;
    }
    if (!line.includes("<")) continue;

    // 按行内代码分段：反引号包住的部分原样保留，只处理正文段
    lines[i] = line
      .split(/(`[^`\n]*`)/)
      .map((seg) =>
        seg.startsWith("`") && seg.endsWith("`") && seg.length >= 2
          ? seg
          : seg.replace(/<(?!\/)([^<>\s]{1,40})>/g, "`<$1>`"),
      )
      .join("");
  }
  return lines.join("\n");
}

/* ---------------- 目标一：全栈笔记 ---------------- */

function syncNotes() {
  fs.rmSync(DEST_NOTES, { recursive: true, force: true });
  // 源库 README 单独处理（写成 README.md 保持与源库一致），这里跳过原文件；
  // 学习笔记撰写逻辑.md 是源库写作规范（README「维护说明」里引用），不是对外篇目，不发布。
  copyTree(NOTES_SRC, DEST_NOTES, {
    skipFiles: new Set([...SKIP_FILES, "README.md", "学习笔记撰写逻辑.md"]),
  });

  // README.md 用 permalink 落到 00-内容导读.html：
  // 不写 permalink 的话它会占住 /notes/，和自动生成的 index.md 撞路径，构建报 duplicate ID
  const readmeSrc = path.join(NOTES_SRC, "README.md");
  if (fs.existsSync(readmeSrc)) {
    const text = read(readmeSrc)
      .replace(/^# 全栈笔记$/m, "# 全栈笔记导读")
      .split("C++")
      .join("Cpp")
      // 源库里的相对目录链接改成站内路径
      .replace(
        /\*\*\[([0-9]{2}-[^\]]+)\]\(([0-9]{2}-[^\s)]+\/)\)\*\*/g,
        (m, label, dir) => `**[${label}](/notes/${dir})**`,
      );
    write(
      path.join(DEST_NOTES, "README.md"),
      withFrontmatter(text, {
        title: "00-内容导读",
        permalink: "/notes/00-内容导读.html",
        category: "导读",
      }),
    );
  }

  let touched = 0;
  const walk = (dir, section) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const rel = path.relative(DEST_NOTES, file);
      const top = rel.split(path.sep)[0];

      if (entry.isDirectory()) {
        walk(file, section || top);
        continue;
      }
      if (!entry.name.endsWith(".md") || entry.name === "index.md") continue;

      let text = read(file);
      const before = text;
      text = stripHeadingNumber(text);
      text = protectMustache(text);
      text = fixLocalLinks(text);
      text = withFrontmatter(text, {
        title: h1Of(text) || entry.name.replace(/\.md$/, ""),
        category: section || top,
      });

      if (text !== before) {
        write(file, text);
        touched++;
      }
    }
  };
  walk(DEST_NOTES, "");

  console.log(
    `notes    ${path.relative(repoDir, NOTES_SRC)} -> blog/src/notes  ` +
      `（${countMd(DEST_NOTES)} 篇，改写 ${touched} 个）`,
  );
}

/* ---------------- 目标二：Agent 工作流 ---------------- */

/**
 * Agent 工作流按源仓库 backup-docs 的原始 7 份文件发布。
 * 侧边栏顺序 = 00-内容导读（README）+ 01…06，与 README 里的「装什么」表格一一对应。
 */
const WORKFLOW_DOCS = [
  {
    file: "README.md",
    title: "00-内容导读",
    permalink: "/workflow/00-内容导读.html",
    summary: "装什么、怎么让 AI 装、装完怎么用",
    target: "读完就懂",
  },
  {
    file: "01-全局AGENTS模板.md",
    title: "01-全局AGENTS模板",
    summary: "行为底线、任务分级、四道门",
    target: "`~/.config/opencode/AGENTS.md`",
  },
  {
    file: "02-subagent模版.md",
    title: "02-subagent模板",
    summary: "1 个主 agent + 7 个角色，各自的系统提示词",
    target: "拆成 8 个文件进 `~/.config/opencode/agents/`",
  },
  {
    file: "03-skill与mcp模板.md",
    title: "03-skill与mcp模板",
    summary: "每角色用哪个 skill、连哪个 MCP",
    target: "按表装配",
  },
  {
    file: "04-项目AGENTS模板.md",
    title: "04-项目AGENTS模板",
    summary: "项目特有的事实与命令",
    target: "每个项目复制成 `AGENTS.md`",
  },
  {
    file: "05-docs文档模板.md",
    title: "05-docs文档模板",
    summary: "`docs/` 下每份文档写哪几节",
    target: "不装，查用",
  },
  {
    file: "06-项目目录模板.md",
    title: "06-项目目录模板",
    summary: "目录怎么建、怎么裁剪",
    target: "不装，查用",
  },
];

/** /workflow/ 首页：和 /notes/ 一样先给目录，不直接跳内容 */
const buildWorkflowHome = () =>
  [
    "---",
    "title: Agent 工作流目录",
    "---",
    "",
    "# Agent 工作流目录",
    "",
    "**一套 AI SDLC（AI 软件开发生命周期）研发流程规范。** 它把产品、设计、架构、开发、测试、审查、运维七个角色写成可执行的岗位规则，用**三个阶段、四道门（六个固定停点，外加阶段 2 每个开发波次一次试看）**把人和 AI 的分工钉死，并把本地环境、阿里云 ECS、本地 GitLab、CI/CD 与飞书机器人纳入同一张交付总图。",
    "",
    "**AI SDLC 软件研发流程总图（交互版）**",
    "",
    '<div class="project-embed embed-sdlc">',
    '  <iframe src="/workflow/ai-sdlc.html" title="AI SDLC 软件研发流程" loading="lazy"></iframe>',
    "</div>",
    "",
    "下表是全部 7 份文档，点标题进正文；左侧边栏是同一套顺序。",
    "",
    "| # | 文档 | 装到哪 | 讲什么 |",
    "| --: | --- | --- | --- |",
    ...WORKFLOW_DOCS.map((doc, i) => {
      const link = doc.permalink || `/workflow/${doc.file.replace(/\.md$/, "")}.html`;
      return `| ${i} | [${doc.title}](${link}) | ${doc.target} | ${doc.summary} |`;
    }),
    "",
    "**1–3 是全局的，装一次；4 每个项目装一次；5、6 查用。**",
    "",
  ].join("\n");

function syncWorkflow() {
  const docsSrc = path.join(WORKFLOW_SRC, "backup-docs");

  for (const dir of [DEST_WORKFLOW, DEST_TEMPLATES]) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.mkdirSync(DEST_WORKFLOW, { recursive: true });
  fs.mkdirSync(DEST_TEMPLATES, { recursive: true });

  let pages = 0;
  for (const doc of WORKFLOW_DOCS) {
    const src = path.join(docsSrc, doc.file);
    if (!fs.existsSync(src)) {
      console.log(`  ! 缺失 ${doc.file}，跳过`);
      continue;
    }

    const name = doc.name || doc.file;
    let text = read(src);
    if (doc.file === "README.md") {
      text = text
        // 站内页面标题用中文名，不用仓库名
        .replace(/^# fullstack-workflow$/m, "# Agent 工作流")
        // 站点上不需要「备份 / 活版本在哪」这类仓库内说明，换成一句给读者的定位
        .replace(
          /^> \*\*这是备份[^\n]*\n(?:>[^\n]*\n)+/m,
          "> 这套规范是 v2.3.0 定稿版：7 份文档 + 1 份交互总图，装好 OpenChamber 之后整套丢给 AI 就能配好并开工。\n",
        )
        // 图片写成 ./assets/…，Vite 才按相对资源处理
        .replace(/\]\(assets\//g, "](./assets/")
        // 交互总图内嵌在目录页 /workflow/；00-内容导读只保留静态总图，引用指到目录页
        .replace(
          "可交互版本见 [AI SDLC软件研发流程.html](AI SDLC软件研发流程.html)。",
          "可交互版本见 [Agent 工作流目录](/workflow/)。",
        )
        .replace(
          "| 先看全景 | 上面的总图，或 [AI SDLC软件研发流程.html](AI SDLC软件研发流程.html) 的交互版 |",
          "| 先看全景 | 上面的总图，或 [Agent 工作流目录](/workflow/) 顶部的交互总图 |",
        )
        // 源仓库里的安装路径换成站点里能点的链接
        .replace(
          /[`]*\[\`?fullstack-workflow\/\`?\]\(\.\/fullstack-workflow\/\)[`]*/g,
          "本目录的 01–06",
        );
    }

    // 站点读者不需要「这是备份 / 活版本在哪」这类仓库内说明。
    // 它们可能出现在文件最开头（H1 之前），也可能在 H1 之后，两处都去掉。
    text = text.replace(/^> \*\*这是备份[\s\S]*?(?=\n[^>\n]|\n#)/m, "");
    text = text.replace(/^(# [^\n]+\n\n)> \*\*这是备份[\s\S]*?(?=\n[^>\n]|\n$)/m, "$1");

    // 工作流正文里大量 <版本>、<短名> 这类占位符，不包成代码 Vue 会把整页编译挂掉
    text = protectPlaceholder(text);
    // 去掉说明块后常留下多余空行；frontmatter 与 H1 之间也不例外
    text = text.replace(/\n{3,}/g, "\n\n");

    // README 用 permalink 落到 00-内容导读，避免和首页 index.md 抢 /workflow/
    const fm = { title: doc.title };
    if (doc.permalink) fm.permalink = doc.permalink;
    text = withFrontmatter(text, fm);
    // frontmatter 之后再压一次：frontmatter 与 H1 之间只留一个空行
    text = text.replace(/^(---\n[\s\S]*?\n---\n)\n{2,}/, "$1\n");

    write(path.join(DEST_WORKFLOW, name), text);
    pages++;
  }

  write(path.join(DEST_WORKFLOW, "index.md"), buildWorkflowHome());

  // 工作流静态资源：交互总图放到 public（重命名为 ASCII 路径）
  const workflowPublicFiles = [["AI SDLC软件研发流程.html", "ai-sdlc.html"]];
  fs.rmSync(DEST_WORKFLOW_PUBLIC, { recursive: true, force: true });
  let workflowPublic = 0;
  for (const [from, to] of workflowPublicFiles) {
    const src = path.join(WORKFLOW_SRC, from);
    if (!fs.existsSync(src)) {
      console.log(`  ! 缺失 ${from}，跳过`);
      continue;
    }
    const dest = path.join(DEST_WORKFLOW_PUBLIC, to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    workflowPublic++;
  }

  // README 里的静态总图走 Markdown 相对路径，跟页面一起放在 src/workflow/assets/
  const overviewSrc = path.join(WORKFLOW_SRC, "assets/ai-sdlc-overview.png");
  if (fs.existsSync(overviewSrc)) {
    const dest = path.join(DEST_WORKFLOW, "assets/ai-sdlc-overview.png");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(overviewSrc, dest);
  } else {
    console.log("  ! 缺失 assets/ai-sdlc-overview.png，跳过");
  }

  // 项目内副本：工作流 v2.0.0 的目录规范 + 提问协议 + 8 份产物模板
  let templates = 0;
  if (fs.existsSync(TEMPLATE_SRC)) {
    for (const file of ["project-layout.md", "questioning.md"]) {
      const src = path.join(TEMPLATE_SRC, file);
      if (!fs.existsSync(src)) {
        console.log(`  ! 缺失 ${file}，跳过`);
        continue;
      }
      write(path.join(DEST_TEMPLATES, file), read(src));
      templates++;
    }

    const tplDir = path.join(TEMPLATE_SRC, "doc-templates");
    for (const file of fs.readdirSync(tplDir).sort()) {
      if (!file.endsWith(".md")) continue;
      write(path.join(DEST_TEMPLATES, "doc-templates", file), read(path.join(tplDir, file)));
      templates++;
    }
  } else {
    console.log(`  ! 模板源不存在：${path.relative(repoDir, TEMPLATE_SRC)}，跳过`);
  }

  console.log(
    (workflowOnly ? "（仅工作流）" : "") +
    `workflow ${path.relative(repoDir, WORKFLOW_SRC)}/backup-docs -> ` +
      `blog/src/workflow（${pages} 页 + 目录首页）`,
  );
  console.log(
    `workflow-public -> blog/src/.vuepress/public/workflow（${workflowPublic} 个：交互总图）`,
  );
  console.log(
    `templates ${path.relative(repoDir, TEMPLATE_SRC)} -> ` +
      `docs/99-模板文档（${templates} 份：2 份规范 + 8 份产物模板）`,
  );
}

/* ---------------- 校验 ---------------- */

function countMd(dir) {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.endsWith(".md") && entry.name !== "index.md") n++;
    }
  };
  walk(dir);
  return n;
}

function check() {
  const problems = [];

  const scan = (root) => {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const file = path.join(root, entry.name);
      if (entry.isDirectory()) {
        scan(file);
        continue;
      }
      if (!entry.name.endsWith(".md")) continue;

      const rel = path.relative(repoDir, file);
      let inFence = false;

      for (const line of read(file).split("\n")) {
        if (/^\s*```/.test(line)) {
          inFence = !inFence;
          continue;
        }
        if (inFence) continue;

        // 去掉行内代码，代码里写的示例路径不算真引用
        const text = line.replace(/`[^`\n]*`/g, (span) =>
          span.replace(/[^\s]+\.[a-z]+/gi, ""),
        );

        const exists = (p) => fs.existsSync(path.resolve(path.dirname(file), p));
        for (const m of text.matchAll(/\]\(([^)\s]+\.md)(#[^)]*)?\)/g)) {
          if (/^https?:/.test(m[1])) continue;
          if (!exists(decodeURIComponent(m[1]))) {
            problems.push(`断链 ${rel} -> ${m[1]}`);
          }
        }
        for (const m of text.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)) {
          if (/^https?:|^data:/.test(m[1])) continue;
          if (!exists(decodeURIComponent(m[1]))) {
            problems.push(`缺图 ${rel} -> ${m[1]}`);
          }
        }
      }
    }
  };
  scan(path.join(blogDir, "src"));

  if (problems.length) {
    console.log(`\n校验：${problems.length} 个问题`);
    console.log(problems.slice(0, 30).join("\n"));
  } else {
    console.log("\n校验：无断链、无缺图");
  }
  return problems.length;
}

if (!workflowOnly) syncNotes();
syncWorkflow();
process.exitCode = check() ? 1 : 0;

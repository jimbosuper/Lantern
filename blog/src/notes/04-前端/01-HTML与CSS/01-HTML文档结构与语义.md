---
title: "HTML文档结构与语义"
category: "04-前端"
---

# HTML文档结构与语义

> 本篇介绍 HTML 文档骨架、语义化标签、表单与无障碍基础，给出可验证的页面结构写法。
>
> 学习后能独立编写符合语义的网页结构，正确使用标题层级、表单标签与元信息，并通过基础检查验收。

## 一、概述

![HTML文档结构与语义技术全景](./assets/01-HTML文档结构与语义/01-技术全景.svg)

HTML 负责页面内容与语义结构。语义化让浏览器、搜索引擎和辅助技术理解页面层级与交互，也是样式与脚本稳定的基础。

### 1.1 文档结构

![文档结构](./assets/01-HTML文档结构与语义/02-文档结构.svg)

核心判断：**先写正确的语义标签，再用 CSS 和 JavaScript 增强，不要用 div 堆出所有结构。**

### 1.2 语义标签职责

| 标签 | 用途 | 注意 |
|---|---|---|
| `header` | 页面或区块头部 | 可多次出现 |
| `nav` | 主要导航链接 | 配合 `aria-label` 区分多个导航 |
| `main` | 页面主体 | 每页只出现一次 |
| `article` | 独立完整内容 | 可独立分发 |
| `section` | 有主题的分组 | 应有标题 |
| `aside` | 补充内容 | 非核心信息 |
| `footer` | 页脚信息 | 页面或区块 |
| `button` | 动作触发 | 不要用 div 模拟按钮 |

## 二、环境配置

无需专门环境，任意现代浏览器即可验证。推荐准备：

- 代码编辑器 + 浏览器开发者工具；
- 本地静态服务器：`python3 -m http.server 8080`；
- 校验工具：W3C Validator 或编辑器 HTML 检查。

## 三、快速开始：最小语义页面

```html
<!DOCTYPE html>                                    <!-- 声明标准模式 -->
<html lang="zh-CN">                                <!-- 页面语言，读屏用于发音 -->
<head>
  <meta charset="UTF-8">                           <!-- 字符编码，避免中文乱码 -->
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>商品详情</title>                           <!-- 浏览器标签与搜索结果标题 -->
</head>
<body>
  <header>
    <h1>商品详情</h1>                              <!-- 页面主标题，每页一个 h1 -->
  </header>
  <main>
    <article>
      <h2>经典款 T 恤</h2>                         <!-- 区块标题，层级不跳级 -->
      <p>100% 棉，支持 7 天无理由退货。</p>
      <button type="button">加入购物车</button>       <!-- 动作使用 button -->
    </article>
  </main>
  <footer>
    <p>© 2026 示例商城</p>
  </footer>
</body>
</html>
```

## 四、核心知识

### 4.1 标题层级与内容大纲

- 页面只有一个 `h1`，其余按 `h2`、`h3` 顺序下钻；
- 不用空标题或为了样式选级别；
- 每个 `section` 应有可识别标题，可配合 `aria-labelledby`；
- 标题结构可被浏览器大纲与读屏快速导航。

### 4.2 列表、链接与图片

```html
<nav aria-label="主导航">
  <ul>
    <li><a href="/">首页</a></li>                  <!-- 跳转使用 a + href -->
    <li><a href="/orders" aria-current="page">订单</a></li>
  </ul>
</nav>

<figure>
  <img src="/tshirt.webp" alt="白色经典款 T 恤正面图" width="640" height="480">
  <figcaption>商品正面展示</figcaption>              <!-- 图片说明 -->
</figure>
```

- 有信息图片写具体 `alt`，纯装饰图 `alt=""`；
- 链接文案说明目的地，不写“点击这里”；
- 图片提供宽高减少布局偏移；
- 外部链接新窗口打开时提示用户。

### 4.3 表单与标签

```html
<form action="/orders" method="post" novalidate>
  <label for="phone">手机号 *</label>            <!-- label 通过 for 关联输入框 -->
  <input id="phone" name="phone" type="tel"
         required autocomplete="tel"
         aria-describedby="phone-help">
  <p id="phone-help">用于接收订单通知</p>           <!-- 帮助文本与输入框关联 -->

  <fieldset>                                     <!-- 一组相关选项 -->
    <legend>配送方式</legend>
    <label><input type="radio" name="delivery" value="express" checked> 快递</label>
    <label><input type="radio" name="delivery" value="pickup"> 自提</label>
  </fieldset>

  <button type="submit">提交订单</button>
</form>
```

- 每个输入必须有可访问标签，不用 placeholder 代替 label；
- `type` 正确选择 email、tel、number、date；
- 客户端校验不能替代服务端校验；
- 错误提示与输入框关联并通过读屏播报。

### 4.4 元信息与资源

| 元信息 | 作用 |
|---|---|
| `meta charset` | 编码声明 |
| `meta viewport` | 移动端布局视口 |
| `title` | 页面标题 |
| `meta description` | 搜索结果摘要 |
| `link rel="canonical"` | 规范 URL 去重 |
| `link rel="icon"` | 站点图标 |

## 五、工程实践

### 5.1 常见错误排查

| 现象 | 常见原因 | 检查 |
|---|---|---|
| 中文乱码 | 缺少 UTF-8 声明或文件编码不符 | `meta charset` 与编辑器编码 |
| 手机端缩放异常 | 缺少 viewport | 检查 meta |
| 点击 div 无键盘响应 | 未用语义元素 | 换成 button/a 或补角色与键盘事件 |
| 读屏不读标签 | input 无 id 或 label 不匹配 | DevTools Accessibility 检查 |
| 标题层级混乱 | 跳级或为了字号选 h 标签 | 按内容结构重排并样式化 |

### 5.2 上线检查清单

- [ ] 有 DOCTYPE 与 `lang`；
- [ ] `head` 包含 charset、viewport、title；
- [ ] 页面只有一个 main 与一个 h1；
- [ ] 标题层级连续，section 有标题；
- [ ] 图片有 alt，按钮与链接使用正确标签；
- [ ] 表单标签、帮助文本与错误关联；
- [ ] 键盘可访问全部交互元素；
- [ ] HTML 校验无严重错误。

## 六、完整案例：商品详情页语义重构

![HTML文档结构与语义案例执行流程](./assets/01-HTML文档结构与语义/03-案例执行流程.svg)

**背景**：原页面全部用 div 和 span，点击用 onclick，读屏无法区分标题、图片与按钮。

**改造步骤**：

1. 建立 header/main/article/footer 骨架；
2. 商品标题改为 h1，规格与评价为 h2/h3；
3. 加购按钮改为 `<button type="button">`；
4. 商品图改用 figure + img，补充 alt 与宽高；
5. 规格选择使用 fieldset/legend 与 radio；
6. 接入 Lighthouse 与 axe 检查，修复标签与对比问题。

**结果**：键盘可完成选择与加购，读屏结构清晰，布局偏移与 Lighthouse 语义得分改善。

**结论**：HTML 文档结构决定可访问性与可维护性；先使用正确语义元素，再叠加样式与脚本，才能构建稳定页面。

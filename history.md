> **说明**：本文是「网页剪藏助手」的完整技术文档与历史更新记录（原 README.md，2026-12-12 拆分）。日常安装与使用请看 [README.md](README.md)，3 分钟上手与场景用法请看 [使用手册.md](使用手册.md)。

# 网页剪藏助手 · WB Web Clipper

版本：**v1.0.19**（本文为历史记录，当前版本以 [README.md](README.md) 为准）

一个把网页文章剪藏为 Markdown 笔记的 Obsidian 插件。分享入口接受**任意 http(s) 网址或长段正文文字**：头条走移动端接口，知乎走页面 SSR，其余站点走通用正文提取（含微信公众号）。输出格式对齐 Obsidian 官方 [Web Clipper](https://obsidian.md/clipper) 的 Article 模板：属性 + 干净正文 + 图片，离线可读、可编辑、可双链。

## 网络使用、隐私与捐赠声明

上架 Obsidian 社区目录所需披露（依据官方 Developer policies）：

- **网络使用**：剪藏时会向你提供的网址发起 HTTP(S) 请求抓取正文与图片。具体远程服务：今日头条移动端接口（`m.toutiao.com`）、知乎网页（用于解析 SSR 数据）、微信公众号文章页（`mp.weixin.qq.com`）、以及你输入的任意其它网址；开启图片下载时，会从文章所在 CDN（如 `mmbiz.qpic.cn`、`toutiaoimg.com`）下载原图。
- **Cookie 与敏感数据**：知乎登录票据 `z_c0` 为**可选**，仅在设置中手动填入或主动执行「获取 Cookie」命令时读取，用于通过知乎验证（等同于账号登录态，请勿外泄）。票据只保存在本设备的 Obsidian 插件设置中，**不上传、不发送到任何第三方服务器**；随设置发往知乎 API 仅用于读取你指定链接的正文。
- **本地文件访问**：只在当前 Obsidian 库内新建/修改笔记与图片附件（写入你配置的保存目录和 Obsidian 附件目录），不访问库外的文件。
- **无遥测、无广告**：插件不含客户端遥测、统计上报、联网广告，也不自动安装/更新自身或依赖。
- **捐赠**：设置面板最上方「支持作者」仅展示一张随插件打包的本地收款码图片（`donate.png`），不含任何支付接口、跳转或上报；是否捐赠完全由用户决定，不影响任何功能。

---

## 一、需求背景

参考 Obsidian Web Clipper，在安卓平台上把头条 App / 知乎里看到的好文章，一键收进 Obsidian 知识库。约束与目标：

| 需求项 | 实现方式 |
| --- | --- |
| 不新建 App，只写 Obsidian 插件 | 纯 Obsidian 插件（TypeScript），零新增应用、零第三方 API Key |
| 自建正文解析 | 头条走移动端 JSON 接口；知乎走页面 SSR 内嵌 JSON；自研 HTML→Markdown 转换器，无 WebView 依赖 |
| 指定知识库目录内新建笔记 | 设置「保存目录」（可从库根写多级路径，如 `归档/网页剪藏/文章`），不存在自动创建；同名文件自动加 `(1)(2)` 后缀；可选在目录名后追加 `-YYYY-MM` |
| 标题作为文件名 | 优先用文章标题；末尾标点自动去掉；超过 50 字符按码点截断 |
| 无标题用正文第一句话 | 取正文首句作为标题 |
| 图片 | 默认保留外链；可开启原样下载（不压缩）到「Obsidian 附件目录 / 保存目录」，多图再建笔记名子目录 |
| 排版保留原有样式 | 段落、标题层级、加粗/斜体、有序/无序列表、引用、分隔线、表格 |

---

## 二、关键技术决策

### 2.1 头条：移动端 JSON 接口

头条 PC 文章页 `www.toutiao.com/article/{id}/` 带 `byted_acrawler` 反爬，需执行 JS 生成签名 Cookie。突破口是移动端接口 `https://m.toutiao.com/i{articleId}/info/`，直接返回 `data.title`、`data.content`（正文 HTML）、`data.media_user`（作者与认证）、`data.publish_time`。微头条正文在 `data.thread.thread_base.rich_content / content`。info 无正文时兜底解析文章页 `RENDER_DATA`。

短链 `/is/{code}/` 自动跟随后响应对象不暴露最终 URL，改从落地页 HTML 的 canonical / og:url 提取文章 ID（`article/{id}` 或微头条 `w/{id}`）。

### 2.2 知乎：页面 SSR 数据，而非 API

知乎 `/api/v4/*` 接口大多要求登录且风控严格（403 / unhuman）；但网页本身是服务端渲染的，正文与元数据在：

```
<script id="js-initialData">{...}</script>
  └─ initialState.entities.answers[answerId]   // 回答：content(HTML) / author.name / createdTime / question.title
  └─ initialState.entities.articles[articleId] // 专栏文章：title / content / author / createdTime
```

因此插件只请求网页 HTML 并解析这段 JSON，无需登录。SSR 每个问题页只带前 3 条回答，目标 ID 不在其中时不会冒用其他回答的正文；未登录页面返回的若只是摘要，正文末尾会标注提示。

`https://www.zhihu.com/answer/{id}` 这类裸回答链接会由知乎 302 跳转到规范的问题链接。插件先预热站点会话取 Cookie，裸链接首跳不跟随重定向以读取 `Location`（拿不到则从页面 canonical 补问题 ID），移动端／桌面 UA 交替重试，并以规范链接作为 `source`。关键改进：**任意响应的正文都先解析再决定是否跟随跳转**——浏览器里「重定向前就能看到正文」时，302 响应的 body 也可直接用于剪藏。若首跳返回的是 `zse-ck` JS 质询页（浏览器执行脚本设置 Cookie 后才显示正文），插件会在本地沙箱里执行知乎自带的校验脚本，算出 `__zse_ck` Cookie 后重试，无需登录。**关键：知乎用 403 返回质询页，而 Obsidian 的 `requestUrl` 默认在 4xx 时抛异常且异常不含响应体；必须传 `throw: false` 才能读到 403 body 并解出 Cookie，否则真机上只会报 `Request failed, status 403`。**未登录状态知乎会弹出登录遮罩，但正文通常仍嵌在页面 SSR / DOM 中，遮罩本身不是抓取失败的根因。若多次重试仍被风控（403 / unhuman），给出明确提示，可换网络重试。

### 2.3 其他网站：通用正文提取

分享入口不再按域名白名单拦截：只要文本里有 http(s) 链接（或 60 字以上的中文正文）就能进入剪藏流程。抓取层按域名分流（知乎 / 头条走专用通道），其余网站用通用规则：og/meta 元数据取标题、作者、时间、规范链接，按常见正文容器（`<article>`、`#js_content`、`#content`、`.post-content`、`.rich_media_content` 等）定位正文，再兜底选 `<p>` 最多且文字最长的 `<div>`。因此新增分享网站通常不需要改代码；纯脚本动态渲染的页面仍可能无法抓取。微信公众号「图片页」是特例：正文文字只在 `<meta name="description">`，插图只在 `picture_page_info_list[].cdn_url`，v0.0.36 起这两处会一起提取，避免只保存文字丢插图；v0.0.37 起按页面渲染容器先后还原原文顺序，不固定把图片放前或放后。

### 2.4 输出格式

基于 `obsidian.md/clipper` 的 Article 模板字段，按实际使用调整（v0.0.4 起不写入 `description`、新增 `created`；v0.0.5 起 `author` 追加认证信息；v0.0.7 起默认时间格式单空格）：

```yaml
---
author: 经济观察报， 认证：《经济观察报》官方账号 头条精选作者
published: 2026-04-08 09:30
created: 2026-12-03 14:05
source: https://www.toutiao.com/article/7714684962892644864/
---
```

- `category` / `tags` **已移除**（v0.0.18 起不再出现在 frontmatter 与设置面板；旧配置中残留的值会被忽略）
- `published` / `created` 按「时间格式」设置输出（北京时间，默认 `YYYY-MM-DD HH:mm`，单空格）
- 支持占位符 `YYYY` / `MM` / `DD` / `ddd`（中文周几）/ `HH` / `mm` / `ss`
- `author` 无认证时仅作者名；有认证时追加「， 认证：xxx」
- `source` 是原文链接；正文不重复 `# 标题`，文末不重复原文链接

---

## 三、功能清单

### 3.1 支持的链接

头条：

- `https://www.toutiao.com/article/{id}/`、`https://www.toutiao.com/i{id}/`
- `https://m.toutiao.com/group/{id}/`、`https://m.toutiao.com/i{id}/info/`、微头条 `https://www.toutiao.com/w/{id}/`
- `https://m.toutiao.com/is/{shortCode}/?share_token=...`（短链自动跟随）
- 纯 `{id}` 数字、带标题文案的分享文本（标题与链接可紧连无空格）

知乎：

- `https://www.zhihu.com/question/{qid}/answer/{aid}`（回答，含分享文本中的链接）
- `https://www.zhihu.com/answer/{aid}`
- `https://www.zhihu.com/question/{qid}`（纯问题页：剪藏问题 + 页面初始可见回答列表，会标注总数与可见条数）
- `https://www.zhihu.com/p/{articleId}`、`https://zhuanlan.zhihu.com/p/{articleId}`（专栏文章）
- `https://www.zhihu.com/pin/{pinId}`（想法）

其他任意网页：

- `https://mp.weixin.qq.com/s/...`（微信公众号）及任何能提供服务端渲染正文的网址
- 分享文本中的链接（标题与链接可紧连、可带中文标点）

> 分享入口只判断「有没有网址或较长正文」，不再逐站加白名单；抓取层按域名分流，未知站点走通用正文提取。纯正文文字（如在浏览器里选中正文后分享）直接写成笔记，不发网络请求。

### 3.2 HTML → Markdown

零依赖纯字符串转换器，保留：段落、标题 `h1~h6`、加粗/斜体/行内代码、有序/无序列表（含三层嵌套）、引用、分隔线、图片外链、链接、表格、HTML 实体解码。

### 3.3 触发入口（均为显式操作）

1. **左侧边栏 ribbon 按钮「网页剪藏助手: 下载当前笔记中的图片」（v0.0.18 起，桌面与安卓均显示）**：打开一篇 Markdown 笔记后点击，**先弹出确认框**（v0.0.19），写明笔记名与图片清单、默认全选；图片列表最上方是「全部下载」选择项（v0.0.20 起改为复选框，勾选=全选、取消=全不选），可逐张勾选，弹窗按钮只有「下载」「取消」；确认后才下载并替换链接（保存到 Obsidian 附件目录 / 本插件保存目录；单图直接存且文件名无序号，多图再建笔记名同名子目录并按 -1/-2 命名）。指定网址剪藏改由命令面板入口承担
2. **安卓分享菜单**：头条 / 知乎 App → 分享 → Obsidian → 点击菜单项，直接进入剪藏流程。v0.0.21 起可开启「隐藏分享菜单」，识别到文章时**直接执行普通剪藏、菜单不出现**，省掉一次点击：
   - **保存到Obsidian笔记** — 普通剪藏，图片保留外链
   - **保存到Obsidian笔记（下载图片）** — 剪藏同时强制下载正文图片到本地
   - 参考 Share to Save：`MutationObserver` 监听 Obsidian 手机端分享弹窗 DOM（`body > .menu`，含 `title / options / danger` 三段），未开启隐藏时无条件注入菜单项，识别放到点击后处理；开启隐藏时识别成功即隐藏菜单并自动执行普通项，识别失败仍显示菜单
   - **注意**：只能省掉 Obsidian 内部这一步点击；系统分享面板里选择 Obsidian 那一步属于 Android 系统行为，插件无法跳过
3. **命令面板 / 快捷键**
   - `剪藏网页文章（输入链接）` — 弹窗粘贴链接（原 ribbon 按钮入口移至此）
   - `剪藏网页文章（从剪贴板）` — 直接读取剪贴板
   - `剪藏网页文章（从当前笔记）` — 打开含链接的笔记后运行此命令
   - `网页剪藏助手: 下载当前笔记中的图片` — 下载当前笔记中的网络图片到本地（与 ribbon 按钮同一功能，均先弹确认框）
   - `知乎：获取 Cookie（电脑端，用于手机剪藏）` — 桌面端读取登录票据 z_c0 写入设置（回退 __zse_ck）
4. **`obsidian://` 协议**：`obsidian://toutiao-clip?url={URL编码后的链接}`（协议名保持兼容未改）
5. **图片长按菜单「下载此图片」（v0.0.23 新增，v0.0.24 重写，桌面右键 / 安卓长按通用）**：在笔记里长按/右键一张图片，若该图是 http(s) 网络图，弹出菜单中会出现「下载此图片」；点击后只下载这一张到「Obsidian 附件目录 / 本插件保存目录」并把笔记里对应的链接替换为本地路径（文件名即笔记名，无序号），其余图片不动。本地图片（库内附件、`data:`、`app://`、`blob:`）不出现该项。实现上用 `contextmenu` 捕获图片 src + 包装官方 `Menu.showAtMouseEvent` / `showAtPosition` 并用 `Menu.addItem()` 加项，不再依赖内部菜单 DOM；若 Obsidian 升级后仍失效，改用入口 1 / 命令面板的整篇下载

> **不做自动剪藏**：插件已移除 `vault.on('create')` / `vault.on('modify')` 监听，打开 Obsidian 或同步笔记不会再反复弹失败通知。

### 3.4 设置项

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| 保存目录 | `剪藏` | 从库根目录开始写的路径，支持多级，例如 `归档/网页剪藏/文章`；留空为库根；自动逐级创建 |
| 保存目录附带月份 | 关闭 | 开启后实际保存目录追加 `-YYYY-MM`（如 `剪藏-2026-12`），按剪藏当天计算，格式固定 |
| 时间格式 | `YYYY-MM-DD HH:mm` | `published` / `created` 的格式（单空格）；支持 `YYYY` `MM` `DD` `ddd` `HH` `mm` `ss` |
| 隐藏分享菜单 | 关闭 | 开启后，分享文章到 Obsidian 时**直接执行「保存到Obsidian笔记」并隐藏内部菜单**，省掉一次点击；识别不出文章链接时仍显示菜单供手动选择。关闭时保持原状 |
| 保存笔记图片到本地 | 关闭 | **仅在「隐藏分享菜单」开启时可用**（关闭时置灰并清空）。勾选后自动剪藏会同时把正文图片原样下载到「Obsidian 附件目录 / 保存目录」（多图再建笔记名子目录；单图文件名为 `{笔记名}.ext` 无序号、多图为 `{笔记名}-1.ext`、`-2.ext`…，按 Content-Type 推断后缀）。手动模式的「（下载图片）」菜单项不受此设置影响 |
| 笔记文件名最大长度 | 50 | 笔记文件名的最大字符数（不含扩展名），范围 10~120，中文/英文/数字/空格各按 1 字符计。超长截断。合法字符集为**中文 / 英文 / 数字 / 空格 / `-` / `_` / `.` / `,` / `，`**，其余字符直接删除（不折叠为逗号），首尾只保留中英文数字。正文图片名用**完整笔记名**：**单张图无序号**（`{笔记名}.ext`），**多张图**才加 `-{数字序号}`（`-1`、`-2`…），遇到同名文件继续加数值、不覆盖现有文件（序号可不连续），仅当整段逼近系统单文件名字节上限（约 235 字节）时才截短主体，保证与笔记名一致。图片保存在「Obsidian 附件目录 / 保存目录」，多图再建笔记名子目录。旧字段 `maxImageNameLength`（v0.0.26）与旧默认 30 自动迁移/提升 |
| 剪藏后打开笔记 | 开启 | 剪藏完成后自动把新笔记打开为当前笔记 |
| 写入 frontmatter | 开启 | 官方模板风格属性（author / published / created / source） |
| 正文添加标题行 | 关闭 | 开启则加 `# 标题` |
| 文末附原文链接 | 关闭 | 官方模板在 `source` 属性中保留 |
| 成功通知 | 开启 | 右上角提示 |
| 支持作者 | — | 设置面板最上方的「显示收款码」按钮，展示随插件包分发的微信收款码（纯展示，不涉及任何支付接口、不上传数据）。微信内长按二维码识别即可 |

---

## 四、安装方法

### 4.1 手机端（安卓 Obsidian）

备份包只有一个版本：

- `wb-web-clipper-v0.0.25.zip` — 标准 deflate 压缩（**不含 `__pycache__` / `*.pyc` 等 Python 缓存**）
- `wb-web-clipper-v0.0.26.zip` — 标准 deflate 压缩（**不含 `__pycache__` / `*.pyc` 等 Python 缓存**）
- `wb-web-clipper-v0.0.35.zip` — 标准 deflate 压缩（**不含 `__pycache__` / `*.pyc` 等 Python 缓存**）
- `wb-web-clipper-v0.0.36.zip` — 标准 deflate 压缩（**不含 `__pycache__` / `*.pyc` 等 Python 缓存**）
- `wb-web-clipper-v1.0.7.zip` — 标准 deflate 压缩（当前版本；**不含 `__pycache__` / `*.pyc` 等 Python 缓存**）

该包显式包含目录条目并设置 UTF-8 标志，每个条目的 DOS 时间戳写入源文件的本地修改时间（v0.0.38 起；此前版本未写 `date_time`，Windows 资源管理器会显示 1899/12/30 8:00，仅是压缩包元数据问题，不影响插件功能），解压后得到 `wb-web-clipper/` 目录（内含 `main.js`、`manifest.json`、`styles.css` 以及开发用的 `src/`、`tools/`、`README.md` 等；**不含 `tests/` 测试目录**，插件运行与安装均不需要测试文件）。旧版本 `toutiao-clipper-v*` 备份包保留作历史回滚，不建议使用；Store 不压缩包已取消。

1. 解压后，把 `main.js`、`manifest.json`、`styles.css` 复制到：
   ```
   <你的库目录>/.obsidian/plugins/wb-web-clipper/
   ```
   - 旧的 `toutiao-clipper/` 目录可保留但建议停用，避免两个插件同时响应分享
   - 目录不存在就手动新建 `wb-web-clipper` 文件夹
2. 打开 Obsidian → 设置 → 社区插件 → 打开「社区插件」
3. 在「已安装插件」中找到 **网页剪藏助手** → 开启
4. 在插件设置里确认「保存目录」（默认 `剪藏`）

> 安卓版需在「设置 → 关于 → 开发者模式」允许加载社区插件；列表不刷新时重启 Obsidian。

### 4.2 桌面端

复制上述三个文件到 vault 的 `.obsidian/plugins/wb-web-clipper/`，重启 Obsidian 后启用。

### 4.3 从源码构建（可选）

```bash
cd wb-web-clipper
npm install
npm run build    # 生成 main.js
npm test         # 236 项测试
```

---

## 五、使用方法

### 5.0 指定网址一键剪藏（命令面板，桌面 / 安卓通用）

1. 命令面板运行 **剪藏网页文章（输入链接）**
2. 在弹窗中粘贴目标网址（如 `https://www.zhihu.com/question/284310973/answer/2102178846015500440`），也接受头条分享文本或长段正文
3. 点「剪藏」或按回车 → 插件抓取正文、生成 Markdown 笔记并保存到「保存目录」，按设置自动打开新笔记

> 左侧边栏按钮在 v0.0.18 起已改为「下载当前笔记中的图片」；输入网址剪藏统一走命令面板。

### 5.1 手机端主路径

1. 在头条 / 知乎 App 里点「分享」→ 目标选 **Obsidian**（这一步是系统分享面板，插件无法跳过）
2. **自动模式（v0.0.21）**：先在设置里开启「隐藏分享菜单」，则识别到文章链接时**不再显示菜单**，直接按「保存到Obsidian笔记」剪藏；若同时勾选「保存笔记图片到本地」，则自动下载正文图片。识别不出文章（如普通文字）时仍显示菜单，可改用「插入文本至文件」
3. **手动模式（默认）**：在分享对话框点 **保存到Obsidian笔记**；若要连图片一起下载，点 **保存到Obsidian笔记（下载图片）**
4. 插件抓取正文 → 生成 Markdown → 保存到「保存目录」（开启「附带月份」时为 `剪藏-2026-12` 这类目录），右上角提示「已剪藏：xxx」即完成

### 5.2 备用路径

- 分享对话框未出现上述菜单项时：选「插入文本至文件」存成笔记，再打开该笔记运行「剪藏网页文章（从当前笔记）」
- 命令面板运行「剪藏网页文章（输入链接）」，粘贴头条 / 知乎链接或分享文本
- 复制链接后运行「剪藏网页文章（从剪贴板）」
- 或从支持打开 URL 的 App 访问 `obsidian://toutiao-clip?url=...`

### 5.2b 下载当前笔记中的图片（v0.0.18 新增，v0.0.19 增加确认环节，v0.0.20 调整确认框，v0.0.26 可改文件名）

打开一篇含网络图片的 Markdown 笔记，点左侧边栏按钮或运行命令 `网页剪藏助手: 下载当前笔记中的图片`：

1. 弹出确认框，顶部写明**当前笔记名称**和检测到的网络图片数量（本地图片不需要下载，不列出）
2. 图片列表**最上方是「全部下载」选择项（复选框）**：勾选它→勾选所有图片，取消它→取消所有图片勾选；下面每张图片一行、各自带复选框，**默认全部勾选**。逐张改动时「全部下载」状态同步更新。每行左侧显示该图**缩略图**（v0.0.25 新增，懒加载；防盗链/加载失败时降级为图标，不影响勾选与下载）；**每行不再显示「N. 图片 N」序号文字（v1.0.5），只保留缩略图和文件名输入框**
   - **文件名可手工修改**（v0.0.26）：每行缩略图下方是文件名输入框（用可换行的文本域，长文件名自动换行），预填**当前会生成的名字**（`{笔记名}-{unique}`，不含扩展名）；扩展名由下载内容自动推断，无需填写。若改名后与库内已有文件**或本次其它图片**重名，自动追加 `-{unique}`，仍冲突则依次追加 `-2`、`-3`。留空或改回默认值则沿用原文件名。图片名主体用**完整笔记名**（默认模板 `{笔记名}-{unique}`），不再按笔记名的字符上限二次截断；只有当整段逼近系统单文件名字节上限（约 235 字节）时才截短主体并保留唯一码，从而与笔记名一致（v0.0.35）
3. 弹窗按钮只有两个：**「下载」**和**「取消」**。点「下载」才真正下载并替换链接；点「取消」直接关闭，什么都不改。一张都不勾选时点「下载」只提示、不下载
4. 图片保存到「Obsidian 附件目录 / 保存目录」（只勾选一张时直接存、文件名为笔记名无序号；多张时建笔记名同名子目录并按 -1/-2 命名），笔记里的远程链接替换为本地链接，右上角提示下载张数；未勾选的图片保持原外链

### 5.2c 长按图片「下载此图片」（v0.0.23 新增，v0.0.24 重写菜单挂载）

在笔记里**长按（安卓）/ 右键（桌面）**任意一张图片：

- 若图片是 **http(s) 网络图**，弹出菜单中会多出一项 **「下载此图片」**；点击后只下载这一张到「Obsidian 附件目录 / 保存目录」（文件名为笔记名，无序号），并把笔记里对应的链接替换为本地路径，其它图片不受影响
- 若图片是**本地资源**（库内附件、`data:`、`app://`、`blob:`），菜单不会出现该项
- 无确认弹窗，点即下载；下载失败时保留原外链并提示

> v0.0.24 起改为包装 Obsidian 官方 `Menu` 的 `showAtMouseEvent` / `showAtPosition`，用 `Menu.addItem()` 加项，不再依赖内部菜单 DOM（`body > .menu` / `data-section`），解决「长按后菜单项不出现」的问题（对齐 `Sergei-Korneev/obsidian-local-images-plus` 的实现）。若仍不出现，改用 5.2b 的整篇下载（命令面板 / 侧边栏按钮）。

### 5.2d 只剪藏网页中被复制的片段（v0.0.28 新增，v0.0.29 修正短句，v0.0.30 精确到字符）

在网页上**选中一部分正文（可以含图片）复制**，再把**页面链接**分享/剪藏到 Obsidian：插件抓取整篇网页，同时读取剪贴板文字做比对；若剪贴板内容属于网页正文的一部分，笔记**只保留这一段**，夹在其中的图片随原文一起保留，否则照常保存整篇。

- 用法：先在浏览器里选中想要的文字 → 复制，再按平时的方式把**页面链接**分享到 Obsidian（或运行「输入链接」命令）
- 定位只用剪贴板**纯文本**，不读取剪贴板 HTML / 图片 —— 安卓绕过移动端富剪贴板限制
- **v0.0.30 修正**：复制段落**中间半句话**（既不是句首也不是句尾）时，此前按句/段单元切片会把整段都留下；现在按归一化字符位置精确切片，笔记只保留被复制的那几个字，前后同段文字裁掉，中间的链接/加粗标记与图片完整保留
- **v0.0.29 修正**：只复制「一句话」（4~15 字）也能定位。此前 16 字阈值会把短句全部判为过短、保存整篇；现在可精确到句，开头/中间/结尾的句子都能裁
- **v0.0.29 安卓修正**：开启「隐藏分享菜单」后剪藏由菜单监听触发、非用户手势，`readText()` 会被 WebView 拒绝；现在回退 Capacitor 原生剪贴板读取（`src/clipboard.ts`），读不到才保留整篇
- 匹配失败、剪贴板为空或过短（**少于 4 个有效字符**）、系统拒绝读取、剪贴板里只有网址时，一律保存整篇，不会截坏笔记
- 图片下载策略跟随「保存笔记图片到本地」设置；未开启时保留 http(s) 外链
- 注意：分享的必须是**页面链接**；若直接分享选中的文字，会走纯文字剪藏（该路径没有图片）

### 5.3 知乎被安全验证拦截：填一次 z_c0，手机直接剪藏（v1.0.7 推荐）

现象：插件提示 `title=安全验证 / zse=无 / scripts=heifetz+react`。根因是知乎把风控升级为**必须执行页面 JS 的「安全验证」SPA**，而手机插件的 `requestUrl` / `fetch` 只拿 HTML、不执行脚本。

**关键结论（2026-12-12 实测 + 参考开源插件印证）**：用账号登录票据 `z_c0` 直接请求知乎 JSON API（`api/v4/answers/{id}`），**在安卓原生层即可拿到正文、不执行 JS、不受安全验证 SPA 影响**。`z_c0` 是账号登录态、不绑设备指纹，可跨设备复用。旧的 `__zse_ck` 是设备指纹签名，绑定生成端浏览器，导入安卓易被判「指纹不匹配」——v1.0.7 起 **z_c0 为首选通道**，旧 __zse_ck 逻辑保留为降级。

获取 z_c0（三选一）：

1. **电脑 Obsidian 命令（最省事）**：命令面板运行 `知乎：获取 Cookie（电脑端，用于手机剪藏）`。需先在「设置 → 核心插件」启用「网页浏览器 Web viewer」。在弹开的浏览器里**登录知乎**，插件会从真实 WebView 会话读取 `z_c0` 并**自动填入设置**（未登录时回退 `__zse_ck`）。借助 `@electron/remote`，仅桌面端可用。
   - 命令一执行就弹「正在获取…」；内部 API 报错或等待超时都会弹可读的失败原因，最长等待约 1 分钟。
   - 设置面板「知乎 z_c0」项也有「获取 Cookie」按钮（与命令共用逻辑），值以**多行输入框**展示，获取后自动回填。
   - **手机端**：获取按钮仅电脑端可用；需在电脑获取后把值复制到手机端设置项。支持粘贴**整段 Cookie**，插件会自动挑出 `z_c0`。
2. **桌面工具导出**：先按 5.4 装好 playwright，然后
   ```bash
   python tools/zhihu_clip.py "<知乎链接>" --export-cookie
   ```
   脚本会把 `z_c0=2|1:0|10:...` 写入剪贴板（未登录时回退 `__zse_ck` 并提示），到 Obsidian「设置 → 网页剪藏助手 → 知乎 z_c0」粘贴保存。
3. **手动填入**：浏览器登录知乎后，F12 → Application → Cookies → `www.zhihu.com` → 复制 `z_c0` 的值，粘进设置项（裸值、`z_c0=...`、整段 Cookie 均可）。

设置好后：手机端剪藏知乎会**优先用 z_c0 走 JSON API 通道**直接取正文；失败则降级旧通道。`z_c0` 等同于账号登录态，属敏感信息，**请勿外泄**；只保存在你自己的 Obsidian 配置里，不联网上传。登录过期后重新获取一次即可。

### 5.4 桌面端真实 Chrome 抓取正文（兜底，v0.0.11 新增）

若不想配置 Cookie、或某篇文章仍抓不到，可用电脑真实 Chrome 直接抓正文到剪贴板：

1. 双击 `tools/install.bat`（首次一次）安装 playwright —— 只装 Python 包，**复用系统已装 Chrome/Edge，不下载浏览器**。脚本优先用阿里云镜像（实测约 10 秒装完 43MB），失败再切 pypi 官方源；清华镜像无此包。手动装：`python -m pip install playwright -i https://mirrors.aliyun.com/pypi/simple/`
2. 在项目根目录运行：
   ```bash
   python tools/zhihu_clip.py "https://www.zhihu.com/question/.../answer/..."
   ```
   - 需要人工登录 / 滑块：`--headed`；找不到浏览器：`--chrome "<路径>"`
   - 省略链接从剪贴板读取；`--no-copy` 只打印不写剪贴板
   - `--persist-profile` 用持久化会话目录（默认 `~/.wb-web-clipper/zhihu-profile`），验证一次后长期复用；可用 `--profile-dir` 指定目录
3. 脚本用真实 Chrome 执行验证页 JS，抓到正文转成**不含网址的纯文字**写入剪贴板（Windows 走 PowerShell `Set-Clipboard`，中文无乱码）
4. 到 Obsidian 命令面板运行「剪藏网页文章（从剪贴板）」→ 走纯文字剪藏（第一行作标题）

> 为什么输出不带网址：`isPlainTextClip()` 要求文本不含 http(s) 链接才会走纯文字剪藏，否则会被当成网址再次抓取。
> 实测（2026-12-04，Windows）：同一条链接，插件内置通道报安全验证 / 40362 失败，而本工具用真实 Chrome 从 `js-initialData` 抓到 2575 字正文，写入剪贴板后 `isPlainTextClip()` 判定为 `true`。若电脑网络极端情况下仍失败，试 `--headed` 手动完成验证。

---

## 六、项目结构

```
wb-web-clipper/
├── main.js              # 构建产物（插件入口，安装必需）
├── manifest.json        # 插件清单（版本 v1.0.7，name=网页剪藏助手，author=wan_fen@163.com，W.F.，安装必需）
├── LICENSE              # MIT 许可证（社区上架必需）
├── versions.json        # 插件版本 → 最低 Obsidian 版本映射（社区上架用）
├── styles.css           # 样式（安装必需）
├── main.ts              # 插件入口源码：ribbon（下载当前笔记图片）、命令、协议 handler、分享菜单入口
├── src/
│   ├── types.ts         # 数据结构定义
│   ├── parser.ts        # 头条/知乎链接解析、分享文本识别
│   ├── fetcher.ts       # 头条抓取入口（按域名分流）
│   ├── zhihu.ts         # 知乎 SSR 页面解析通道（自定义 Cookie 优先 / 重定向 / zse-ck / UA 重试）
│   ├── zhihu-cookie.ts  # 桌面端借助内置 Web viewer 自动获取知乎 Cookie（v0.0.12 新增）
│   ├── generic.ts       # 通用网页正文提取（任意网址兜底）
│   ├── converter.ts     # HTML → Markdown 转换器
│   ├── filename.ts      # 文件名规则 + 唯一路径生成
│   ├── clipper.ts       # frontmatter 生成 + 笔记写入 + 图片保存调度
│   ├── images.ts        # 图片原样下载到「附件目录/保存目录」+ 下载当前笔记图片
│   ├── settings.ts      # 设置面板 + 保存目录/月份解析（resolveSaveFolder）
│   ├── share-menu.ts    # 安卓分享菜单注入器（普通 / 下载图片 两项）
│   ├── clipboard.ts     # 剪贴板纯文本读取（标准 API + Capacitor 原生回退）
│   ├── clipboard-match.ts # 剪贴板片段定位与裁剪（字符级边界，保留图片与行内标记）
│   ├── donate-modal.ts  # 「支持作者」收款码弹窗（app:// 资源地址，离线可用，v0.0.33 新增）
├── donate.png           # 微信收款码图片（随包分发，设置面板「支持作者」展示）
├── tests/               # 仅在源码仓库，正式 zip 不含（安装/运行不需要）
│   └── run.mjs          # 229 项核心逻辑测试
├── tools/               # 桌面端辅助工具（安卓端不需要）
│   ├── zhihu_clip.py    # 真实 Chrome 抓知乎正文 → Markdown → 剪贴板；--export-cookie 导出 Cookie；--persist-profile 持久化会话
│   └── install.bat      # 一键安装 playwright（复用系统 Chrome，不下载浏览器）
├── esbuild.config.mjs   # 构建配置
├── tsconfig.json        # TypeScript 配置
├── package.json         # 依赖与脚本
├── package-lock.json    # 依赖锁定
└── README.md            # 本文档
```

---

## 七、验证结果

- `npm run build`：通过，产物 `main.js` 约 80.9KB（以实际构建为准）
- `npm test`：258 项全部通过（v1.0.7 新增：z_c0 提取/整段 Cookie 挑出/API 通道端到端/失效降级 9 项并改写 4 项文案断言；v1.0.6 新增：微信图片 /640 缩略图归一化到 /0 原图（外链+下载兜底）、description 话题标签 \x26 转义还原为干净 #标签；v1.0.5 改写：弹窗每行不再显示「N. 图片 N」序号标签、仅保留缩略图与可编辑文件名；v1.0.4 新增：含空格路径用 <> 包裹避免 Markdown 链接截断的两个真实微头条回归；改写旧「不做 %20 转码」断言；v1.0.3 新增：附件目录+保存目录路径规则、单图无序号命名与冲突递增、多级目录/月份拼接与弹窗单图预填；改写旧附件目录回退与单图 -1 断言；v1.0.2 新增：合法字符集白名单/非合法字符直接删除/首尾只留中英文数字/图片名数字序号与冲突递增/弹窗不显示网络链接；改写旧「符号折叠为中文逗号」与图片唯一码断言；v1.0.1 新增：设置面板捐赠入口第一行、zhuanlan 长 ID 文章保留原域名抓取、SSR 实体键不匹配时按页面标题兜底、成对符号直接删除与批量改名断言；v1.0.0 仅做 CSS 类名前缀与上架合规整理，测试断言同步改名、测试集不变；v0.0.38 未改插件代码、仅重打包修正时间戳，测试集不变；v0.0.37 新增：微信图片页按 DOM 容器先后决定图片/文字顺序、文字块在前、无标记保守兜底；v0.0.36 新增：微信图片页 `picture_page_info_list` 顶层插图提取、`\x26amp;` 解码、http→https、排除水印/头像/封面、插图可被下载流程识别；v0.0.35 新增：微信 meta description 正文兜底、图片名=完整笔记名不再二次截断、笔记链接与实际文件名一致、书名号符号折叠；改写默认长度 30→50 与图片名截断旧断言；v0.0.34 新增：`getWebContentsId` 遇 dom-ready 时机错误轮询重试、非时机错误不重试、持续时机错误最终就绪不误判；v0.0.33 新增：收款码 app:// 资源路径生成、自定义 configDir 与无 adapter 回退、弹窗展示图片与 src 指向 donate.png、设置面板「支持作者」按钮点击弹窗；v0.0.32 新增：设置面板获取按钮与多行 Cookie、点击回填、失败提示标出 Cookie 状态并给出对应引导；v0.0.31 新增：Cookie 命令即时提示、内部抛错弹可读提示且不改设置；v0.0.30 新增：段落中间非句首非句尾片段精确到字符、跨链接/图片的标记完整保留、加粗内部切片不产生残缺标记；v0.0.29 新增：4~15 字短句裁剪开头/中间/结尾、同行多句只保留命中句、短句跨图片块保留、剪贴板只有网址不定位、Capacitor 原生读取回退与双失败降级；v0.0.28 新增：剪贴板片段定位与裁剪、图片块保留、无关文本/短文本不裁剪、Markdown 标记归一化、读不到剪贴板时降级；v0.0.27 新增：笔记名删网址/邮箱、符号折叠为中文逗号、首尾去符号、数字空格保留、图片名复用同规则且唯一码豁免、长度设置统一默认 30 与旧字段迁移；改写 5 项旧标点断言；v0.0.26 新增：长度钳制/截断保留唯一码/默认名预填/冲突追加 unique 与 -2/-3/nameOverrides 传递与截断/弹窗输入框预填与改名传递；v0.0.25 新增：弹窗缩略图渲染/懒加载/失败降级；v0.0.24 新增/改写：正文前空行、图片文件名去 emoji、链接不转码、Menu API 注入/本地图/showAtPosition/卸载恢复；v0.0.23 新增：图片长按菜单 URL 判定、网络图注入/点击回调、本地图与非图片不注入、卸载清理、单张按 URL 下载与链接替换、查询串差异匹配、main 接线；v0.0.21 新增：隐藏分享菜单自动剪藏/菜单隐藏、识别失败保留菜单、设置实时读取、图片开关联动条件、设置面板联动；v0.0.20 改写「全部下载」为列表顶部选择项的断言、按钮仅两个；v0.0.19 新增：图片确认弹窗笔记名展示、默认全选、全选/全不选切换、取消/空选不下载、仅下载勾选图片、重复 URL 精确替换；v0.0.18 新增：保存目录多级路径与 -YYYY-MM 后缀、category/tags 移除、图片设置项隐藏、下载当前笔记图片、分享菜单双入口传参、ribbon 改为下载图片；此前累计：`&times;` 实体解码、问题页回答归属过滤、纯问题页链接识别与 SSR 聚合、pin 端到端、Cookie 裸值补前缀、自定义 Cookie 通道不带 sec-ch-ua-platform、失效回落、zse-ck 质询求解、302 首跳正文直取、SSR 递归解析、DOM 兜底、WebView fetch 通道、纯文字剪藏等）
- 头条端到端冒烟：头条图文 / 微头条 / 认证信息 / 多图后缀均已实测通过（详见历史条目）
- 知乎通道验证：
  - 回答、专栏文章、`/pin/{id}` 想法与纯 `/question/{qid}` 问题页链接识别、分享文本抽取正确（想法、问题页均已从真实页面端到端验证）
  - `js-initialData` 中正文、标题、作者、发布时间正确提取并转 Markdown
  - 目标 ID 不在 SSR 数据中时不冒用其他回答；经典 `entities.answers` 取不到时，按 ID 递归搜索整份 SSR（含 `__NEXT_DATA__` / `window.__INITIAL_STATE__`）
  - 结构化数据缺失时，从目标回答附近的 `RichText` 容器兜底提取正文（登录弹窗只是前端遮罩，不是正文容器）
  - 302 首跳 body 已有正文时直接采用；`canonical` / `Location` 用于补全规范链接
  - `zse-ck` 质询页可解析 token/脚本并在本地求解 Cookie，重试后拿到正文
  - 403 / unhuman 页面给出知乎专属提示，不再误报头条错误

---

## 八、已知限制

- **知乎受网络风控影响**：插件已能本地求解 `zse-ck` JS 质询 Cookie，但知乎仍可能拦截数据中心/IP 风险较高的网络（403 / unhuman / 请求存在异常）。此时请在浏览器确认原文可访问，换手机热点等网络后重试；`/api/v4/*` 需登录，不作为抓取通道
- 知乎每个问题页 SSR 只带前 3 条回答，分享的回答若不在其中会提示未获取到正文；未登录页面只返回摘要时，笔记中会标注「仅返回部分正文」
- 通用通道只解析服务端渲染的正文；纯脚本动态渲染或需登录的网页可能抓不到正文，会给出明确提示
- 头条短链依赖用户设备网络跟随跳转；被风控（444）时可改用浏览器地址栏中的长链
- 微头条已支持（正文取 `thread.thread_base`）；纯视频、专栏、直播页不支持
- 头条 / 知乎接口或页面结构改版时，解析规则需同步调整
- 插件不做自动剪藏，只有点击菜单或运行命令才会处理
- 分享菜单注入依赖 Obsidian 手机端内部 DOM，版本升级后可能失效；失效时用「插入文本至文件」+「从当前笔记」命令兜底
- 「下载此图片」长按菜单项同样依赖 Obsidian 内部菜单 DOM（`contextmenu` + `body > .menu`），版本升级后可能失效；失效时改用命令面板「下载当前笔记中的图片」整篇下载
- 图片默认保留外链；需要本地保存时用分享菜单「（下载图片）」、「下载当前笔记中的图片」命令或长按单张图的「下载此图片」，原样下载到「Obsidian 附件目录 / 保存目录」，多图再建笔记名同名子目录。开启「隐藏分享菜单」后，也可勾选「保存笔记图片到本地」让自动剪藏同时下载图片（该开关仅在隐藏菜单开启时可用）
- 「隐藏分享菜单」只能跳过 Obsidian 内部菜单；Android 系统分享面板中选择 Obsidian 的那一步无法由插件跳过。依赖 Obsidian 内部 DOM，版本升级后可能失效，失效时退回手动点击菜单
- 文件名按「笔记文件名最大长度」（默认 60）+ 180 字节硬上限双重约束，先到者生效；中英混排时英文单词可能被按码点切断；超长以 `...` 收尾并补全未闭合的成对符号。网址/邮箱删除，半角禁用标点直删，成对符号（书名号、括号、引号等）首尾保留，叹号等非成对符号首尾删、中间留；详见「十一、文件名规则设计说明」

---

## 九、版本与增量变更记录

按时间倒序记录，最新在最上方；历史条目保留，不覆盖、不删改。

- **v1.0.19**（2026-12-22）：**成对符号首尾保留 + 截断以 ... 收尾并补全符号 + 长度说明澄清**。
  - 改动文件：`src/filename.ts`、`src/settings.ts`、`tests/run.mjs`、`README.md`、`使用手册.md`、`history.md`（本文）、`manifest.json`、`package.json`、`package-lock.json`、`versions.json`。
  - 引号首尾保留（`src/filename.ts`）：中文弯引号 `“”‘’`、全角直引号 `＂＇` 加入 `PAIRED_SYMBOLS`，与书名号/括号/直角引号一样首尾保留；补上中文尖括号 `〈〉`（原不在白名单被误删）。叹号等非成对符号维持首尾删、中间留。原文单边符号保持原样，不主动补齐。
  - 截断规则（`src/filename.ts`）：超长截断改为以**半角 `...` 收尾**，`closingSuffixFor()` 扫描未闭合的成对符号并按嵌套逆序补全（如 `《（标题…》` → `《（标题...）》`）；字符上限（默认 60）与 UTF-8 字节硬上限（180）都按「主体 + ... + 闭合符」总量计算，迭代收敛保证不越界。未超长时行为不变，只做首尾清理。
  - 长度说明（`src/settings.ts`、`README.md`、`使用手册.md`）：设置与文档明确「字符上限 + 180 字节硬上限先到者生效」；180 字节 = 60 个中文字的 UTF-8 编码长度，保护的是跨平台同步工具的 255 字节文件名限制（不是 Windows 260 字符路径限制）；纯英文可达 120 字。
  - 文档：三处过时说明（"禁用标点改全角"/"成对符号直接删除"/"默认 50"）全部更新为现行规则。
  - 验证：`npm test` **306 项全通过**（原 305 + 新增 1 项：截断 ... 收尾与嵌套符号补全）；`npm run build` 通过。
  - 约定：本版按用户逐条确认的方案实施；提交与发布须等用户实测后另行明确指令。

- **v1.0.18**（2026-12-22）：**坚果云同步兼容 + 符号规则细化 + 视频链接保留**。
  - 改动文件：`src/filename.ts`、`src/settings.ts`、`src/fetcher.ts`、`src/converter.ts`、`tests/run.mjs`、`README.md`、`使用手册.md`、`history.md`（本文）、`manifest.json`、`package.json`、`package-lock.json`、`versions.json`。
  - 坚果云同步兼容（`src/filename.ts`）：半角禁用符号（`\ / : * ? " < > |` 等）从「转全角」改为**直接删除**；`trimUnpairedEdges()` 把首尾空白也纳入剔除（坚果云禁止文件名以空格/句点结尾）。实测「十几个聚合搜索，还有 2GB/s 的 IDM ！」→「十几个聚合搜索，还有 2GBs 的 IDM」，无禁用符号、无尾随空格。
  - 符号规则细化（`src/filename.ts`）：中文弯引号 `“”‘’` 加入白名单（中间保留）；引号（含全角 ＂＇）从成对符号集合移出，首尾会被剔除；`！？` 首尾剔除、中间保留。补句时用含符号的原始标题拼接，使第一句末尾叹号在补句后变中间符号而保留。实测微头条「笑不活了！银行柜员让我去公证处开"我爸是我爸"…」文件名保留中间叹号与引号。
  - 微头条话题链接（`src/fetcher.ts`）：`deriveTitle()` 识别开头的 `[#话题#](url)` 链接并剥掉 markdown 语法、取话题文字作标题，避免笔记名残留 `［＃`。实测「身体会说话！」。
  - 视频播放链接（`src/converter.ts`）：`inline()` 在剥标签前把 `<iframe data-src>` / `<video src>` / `<embed>` 提取成 `[▶ 播放视频](链接)`，`&amp;` 解码；不再让视频入口随标签一起丢失。实测微信文章 4 个视频链接全部保留。
  - 默认长度（`src/filename.ts`、`src/settings.ts`）：`DEFAULT_FILENAME_LENGTH` 与 `DEFAULT_SETTINGS.maxFilenameLength` 从 50 改为 60（60 汉字约 180 字节，正好贴合字节硬上限，无需放宽）。
  - 文档：README / 使用手册 / history 版本头与 zip 名同步 v1.0.18。
  - 验证：`npm run build` 通过（含 tsc）；`npm test` **305 项全通过**（原 301 + 新增 4 项：视频链接、坚果云安全、叹号引号首尾/中间、话题链接标题）。
  - 约定：本版按用户确认的方案实施；提交与发布须等用户实测后另行明确指令。

- **v1.0.17**（2026-12-19）：**剪贴板锚点门槛 + 文件名规则 + 图片弹窗体验**。
  - 改动文件：`src/clipboard-match.ts`、`src/clipper.ts`、`main.ts`、`src/filename.ts`、`src/images.ts`、`styles.css`、`tests/run.mjs`、`README.md`、`使用手册.md`、`history.md`（本文）、`manifest.json`、`package.json`、`package-lock.json`、`versions.json`。
  - 剪贴板锚点（`src/clipboard-match.ts`）：最小长度从 4 字改为「≥5 个中文字或 ≥5 个英文单词」，低于则不裁剪、保留全文，避免只复制一两个词把整篇裁成几个字。`narrowMarkdownByClipboard` 前置 `isAnchorLongEnough()` 判定。
  - 剪裁来源提示（`src/clipper.ts`、`main.ts`）：`buildNoteContent` 新增 `narrowed` 参数，裁剪笔记顶部写 `> [!info] 内容来自剪裁` callout；`notifySuccess` 新增 `narrowed` 参数，通知加「（剪裁片段）」。
  - 文件名首尾符号（`src/filename.ts`）：`trimUnpairedEdges()` 循环剔除首尾非成对符号（。！？，、；：…—～等、空白、ASCII 标点），成对符号（（）《》「」『』【】［］＜＞＂＇）按类型保留、不校验实际配对。
  - 短文件名补句（`src/filename.ts`）：`leadingSentences()` 取正文前若干句；清洗后的文件名 <5 码点时用正文句子补全（core ≥5 字、跳过与当前名重复的句子）。
  - 弹窗布局（`styles.css`）：`.wbwc-image-row` 改为 `align-items:center; flex-wrap:nowrap; gap:8px`，文件名输入框从占满整行改为紧贴缩略图右侧（`flex:1 1 auto`），复选框垂直居中。
  - 下载提示（`src/images.ts`、`main.ts`）：`saveImages`/`downloadImagesInNote` 新增可选 `onProgress(done,total,failedNames)`，每张图处理完（成功或失败都计入 done）回调；`performImageDownload` 逐张更新进度通知，结束后 hide 常驻进度条并另弹结果通知（带默认超时自动消失），失败时列出失败图片名并说明原外链保留。
  - 文档：README / 使用手册 / history 版本头与 zip 名同步 v1.0.17。
  - 验证：`npm run build` 通过（含 tsc）；`npm test` **301 项全通过**（原 292 + 新增 9 项：锚点门槛、剪裁来源、首尾符号、短名补句、进度回调、失败汇总等）。
  - 约定：本版按用户确认的方案实施；提交与发布须等用户实测后另行明确指令。

- **v1.0.16**（2026-12-18）：**社区审核 Error 清零 + 小视频文案兜底 + 输入框背景可辨识**。
  - 改动文件：`main.ts`、`src/zhihu.ts`、`src/fetcher.ts`、`styles.css`、`tests/run.mjs`、`README.md`、`使用手册.md`、`history.md`（本文）、`manifest.json`、`package.json`、`package-lock.json`、`versions.json`。
  - 社区审核：`main.ts` 文件名输入框自动增高由 `.style.height` 直接赋值改为 Obsidian 的 `setCssStyles()`（动态高度场景）；`src/zhihu.ts` 验证 iframe 的静态样式移到 `styles.css` 的 `.wbwc-zhihu-verify-iframe` 类（去掉 `style.cssText` 与 `!important` 代码内写法）。两者清零 `obsidianmd/no-static-styles-assignment` 报错，不影响功能；测试桩元素补 `setCssStyles`/`classList`。
  - 小视频兜底（`src/fetcher.ts`）：头条小视频正文只是播放器空壳（「视频加载中...」），真正的文案在 `title`。新增 `isVideoShell()`（正文去空白 ≤20 字且 title ≥30 字并明显更长才命中，保守不误伤正常短文章）与 `titleFirstSentence()`；命中时把 title 全文作为正文、标题取首句（截 60 字）、话题标签原样保留。`fetchArticle` 接入，普通图文/微头条路径不变。
  - 弹窗输入框（`styles.css`）：删除 `.wbwc-image-name-input` 的 `background: var(--background-primary)` 覆盖，回落 Obsidian 原生输入框背景（`--background-secondary`），与设置里输入框一致，用户一眼看出可编辑。
  - 文档：README / 使用手册 / history 版本头与 zip 名同步 v1.0.16；history 增补本条；使用手册补充「小视频剪藏会保存文案」的说明。
  - 验证：`npm run build` 通过（含 tsc 类型检查）；`npm test` **295 项全通过**（原 292 + 新增 3 项：isVideoShell 判定、titleFirstSentence、小视频端到端）；社区红线扫描 `.style` 直接赋值归零。
  - 约定：本版经用户逐条确认后实施，提交与发布按明确指令执行。

- **v1.0.15**（2026-12-18）：**补全用户文档 + 文件名规则重定义 + 图片下载弹窗体验优化**。
  - 改动文件：`src/filename.ts`、`src/images.ts`、`main.ts`、`styles.css`、`tests/run.mjs`、`README.md`、`使用手册.md`、`history.md`（本文）、`manifest.json`、`package.json`、`package-lock.json`、`versions.json`。
  - 文件名规则重定义（`sanitizeName`）：① Windows/Obsidian 不允许的半角标点（`/ \ : * ? " < > | # ^ [ ] % & + = ( ) ' ! ~ ; $ `）统一替换为全角等价字符，**不再删除**，尽量保住原文标题样子（如 `《深度解析》GPT-4o：颠覆性突破？` 原样保留）；② 白名单扩为「汉字/英文/数字/空格/安全标点（含全角）」，`@` 保留，emoji 与 ★/→ 等装饰符号删除；③ 首尾只删空白与 ASCII 标点（`.` `-` `_` `,` `@`），**全角标点保留**（书名号/问号可留在首尾）；④ 新增 **180 字节硬上限**（`NOTE_NAME_MAX_BYTES`，与 50 字符上限取先到者，防深层 Windows 路径超限），字符/字节截断均按码点边界；⑤ Windows 保留设备名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）自动加 `_` 前缀（放在首尾清理之后）。图片名复用同一规则但传 `MAX_SAFE_INTEGER` 跳过 180 字节限制，仍由 `truncateImageStem` 按 235 字节处理；`clampFilenameLength(MAX_SAFE_INTEGER)` 改为返回原值（不再误回退默认 50），修复图片主体二次截断隐患。
  - 图片下载弹窗（`main.ts` / `styles.css`）：① 文件名输入框由 `rows=1` 改为 `rows=2` + `min-height:2.8em` + `field-sizing:content`，并注册 `input` 事件随内容自动增高（有 JS 兜底），长名一眼看全；拦截 `Enter` 防止文件名混入换行；② 缩略图可点击，新增 `ImagePreviewModal` 弹出大图（同一 URL、防盗链失败给温和文案、点图或 Esc 关闭），不影响勾选与下载；③ 点「下载」立刻弹「正在下载 N 张图片，请稍候…」，结束后用 `Notice.setMessage()` 原地更新为成功/失败张数，图多图大不再像卡死。
  - 文档（上半版已做）：README「它能做什么」补充「个人主页类 SPA 也能存」与「解析失败也留内容」两条；英文简介同步；「已知限制」补充纯脚本页面兜底。使用手册「支持的网站」补充个人主页 SPA 栏目；「出问题了怎么办」新增「自动解析失败」标记说明；「限制」新增兜底笔记名条目。本版下半版进一步同步：README 设置表与图片本地化条目、使用手册场景 C（缩略图放大/多行改名/下载进度）、设置表与限制中的新命名规则。
  - 验证：`npm run build`（含 tsc 类型检查）通过；`npm test` **292 项全通过**（原 288 + 新增 4 项：全角替换/emoji 删除/180 字节上限/保留名、缩略图点击放大、下载进度提示；并更新 7 处旧命名断言）。
  - 说明：本版功能已就绪，待用户明确指令后再提交与发布。

- **v1.0.14**（2026-12-16）：**头条图片原图 + 剪贴板一次性消费 + 文件名顿号合法化 + SPA 辅助栏目补全 + 解析失败温和兜底**（本版正式发布）。
  - 改动文件：`src/converter.ts`、`src/images.ts`、`src/clipboard.ts`、`src/clipper.ts`、`main.ts`、`src/filename.ts`、`src/generic.ts`、`src/types.ts`、`tests/run.mjs`、`manifest.json`、`package.json`、`package-lock.json`、`versions.json`、`README.md`、`使用手册.md`、`history.md`（本文）。
  - 头条图片：`converter.ts` 新增 `toutiaoOriginalImageUrl()`，把 `p*-sign.toutiaoimg.com` 的 `~tplv-shrink/tt-post:W:H` 缩放模板换成 `~tplv-obj.image` 原图模板，保留签名 query；`images.ts` 下载改为候选逐个尝试，原图优先、失败自动回退原 URL，避免裂图。微信 `/0` 原图逻辑不变。
  - 剪贴板一次性消费：`clipboard.ts` 新增 `writeClipboardText()`（Capacitor 原生 `Clipboard.write` 优先、`navigator.writeText` 兜底）；`clipToVault()` 回传 `narrowed` 标志，仅当确实把全文裁成片段时，在**移动端**写空串清空剪贴板，桌面端/未裁剪/写入失败均不动，防止二次分享重复用旧片段裁剪。
  - 文件名：`filename.ts` 合法字符集加入顿号「、」，笔记名与图片名共用规则，均保留顿号。
  - SPA 辅助栏目（中科大式个人主页）：`generic.ts` 在原「论文数组」兜底之外，新增对打包 JS 里模板字符串/对象字面量的通用提取——`ck`（个人信息：姓名/邮箱/单位，中英文合并 + 主页链接）、`dk`（教学：中英文课程名）、`fk`（公告：中文优先的双语文本）、`PS`（栏目名做小标题 + 博士学位论文标题）、`sk`（合作者主页）、`ik`（关键词）。栏目名取自 `PS` 的中文标签，找不到时用通用 fallback，不影响其它站点。真实中科大主页验证：由 11227 字提升到 15058 字，7 个栏目全部提取。
  - 解析失败温和兜底：`types.ts` 的 `ParsedArticle` 新增可选 `parseFailed` / `parseError`；`clipToVault()` 捕获 `fetchArticle()` 异常后不再弹错误，改用 `articleFromPlainText()` 保存分享的原始文本 + 链接，并在笔记顶部写入 `[!warning] 自动解析失败` 标记（便于统计哪些页面需改进）；`ClipResult` 回传 `parseFailed`，`finishClip()` 据此让 `notifySuccess()` 显示温和文案「已保存原始内容：…（正文自动解析失败，已保留文本与链接）」，不再使用「网页剪藏失败」错误弹窗。
  - 文档变更：README / 使用手册 / history 版本头与 zip 名同步 v1.0.14，第九节新增本条，版本文件升 v1.0.14。
  - 验证：`npm run build` 通过；`npm test` **288 项全通过**（原 271 + 新增 17 项：头条 URL 归一化/候选回退、写剪贴板三路径、移动端清空/不清空、顿号保留、SPA 辅助栏目 9 项、兜底标记 2 项、温和通知 3 项）；另用真实中科大 bundle 端到端验证通过。
  - 发布：版本保持 v1.0.14（未发布前沿用同一版本号）；新建 tag `1.0.14`，上传 `main.js`、`manifest.json`、`styles.css` 与 `wb-web-clipper-v1.0.14.zip`。
  - 约定：后续无明确指令的修改，默认自动升最小版本号（patch+1）。

- **v1.0.13**（2026-12-15）：**捐赠收款码换新 + 长按保存到相册 + 文案更新**。
  - 改动文件：`src/donate-image-data.ts`、`src/donate-modal.ts`、`styles.css`、`tests/run.mjs`、`manifest.json`、`package.json`、`package-lock.json`、`versions.json`、`README.md`、`使用手册.md`、`history.md`（本文）。
  - 收款码：内嵌 base64 换成用户新提供的 742x758 JPEG（约 211KB，base64 210KB）；仍为 data URI，桌面/安卓离线可用，不依赖外部文件。
  - 文案：弹窗图片上方改为「如果这款插件对你有帮助，欢迎扫码支持。」与「长按图片保存到相册。微信扫描二维码即可识别。」两行。
  - 长按保存：收款码图片绑定移动端 `touchstart` 长按（550ms）与桌面 `contextmenu` 右键，触发保存到系统下载目录（安卓图库通常可扫描到）。文件名 `WB收款码_YYYYMMDD-HHmmss.jpg` 精确到秒，避免覆盖已有文件；保存后屏幕正中弹出 `.wbwc-center-toast` 提示，2.5 秒自动消失。安卓端受 Obsidian 沙箱限制，无法直接写入公共 Pictures 目录，采用 `<a download>` 走系统下载管理器，图库可见。
  - 文档变更：README / 使用手册 / history 版本头与 zip 名同步 v1.0.13，第九节新增本条，版本文件升 v1.0.13。
  - 验证：`npm run build` 通过；`npm test` **257 项全通过**（新增 3 项：弹窗新文案、唯一文件名、data URI 解码为 JPEG）。
  - 说明：本版先本地构建打包交用户实测，收到明确指令后才提交并发布 Release；新建 tag `1.0.13`，上传 `main.js`、`manifest.json`、`styles.css` 与 `wb-web-clipper-v1.0.13.zip`。
  - 知乎专栏文章实测：用用户提供的有效 `z_c0` 实测 `zhuanlan.zhihu.com/p/2091155355392807766` 与 `p/2115115011802656769`，文章 API 返回 `10003`/403、SSR 页返回 zse-ck 质询，当前架构无法在代码层修复，未改动。

- **v1.0.12**（2026-12-14）：**微头条正文段落空行修复**。
  - 改动文件：`src/fetcher.ts`、`tests/run.mjs`、`manifest.json`、`package.json`、`package-lock.json`、`versions.json`、`README.md`、`使用手册.md`、`history.md`（本文）。
  - 根因：微头条接口返回的 `content` 用**单个 `\n`** 分段、`rich_content` 用**单个 `<br>`** 分段（`2026-12-14` 实测 `https://www.toutiao.com/w/1884423426332684/` 共 9 段、双换行 0 个）；而 `plainTextToHtml()` 按 `\n{2,}` 分段、`inline()` 把 `<br>` 转成段内硬换行 `  \n`，最终 Markdown 段落间没有空行，读起来是一整块。
  - 修复：`fetcher.ts` 新增 `richTextToParagraphs()`，微头条分支在 `rich_content` 无 `<p>` 时按 `<br>` 切段、去空段后包成 `<p>`，复用 `htmlToMarkdown()` 现有段落规则产出段间 `\n\n`；已有 `<p>` 的内容原样返回避免二次嵌套；`plainTextToHtml()` 分段符改为 `/\n+/` 覆盖单换行兜底。不改 `converter.ts` 全局 `<br>` 规则，避免影响其它站点、列表与表格。
  - 文档变更：README / 使用手册 / history 版本头与 zip 名同步 v1.0.12，第九节新增本条，版本文件升 v1.0.12。
  - 验证：`npm run build` 通过；`npm test` **254 项全通过**（新增/改写 4 项微头条回归：单 `<br>` 9 段产空行、已有 `<p>` 不二次包裹、连续空 `<br>` 过滤、单 `\n` 纯文本兜底）。
  - 说明：Release 需新建 tag `1.0.12`，上传 `main.js`、`manifest.json`、`styles.css` 与 `wb-web-clipper-v1.0.12.zip`；社区后台点 `Check for new releases` 重新审核。

- **v1.0.11**（2026-12-13）：**补 `<pre>` 代码块支持 + 重建规范 lock**。
  - 改动文件：`src/converter.ts`、`tests/run.mjs`、`package-lock.json`、`manifest.json`、`package.json`、`versions.json`、`README.md`、`使用手册.md`、`history.md`（本文）。
  - `<pre>` 代码块：`converter.ts` 新增 `extractPreBlocks()`，在 `htmlToMarkdown()` 的行内转换之前把 `<pre>(<code class=language-*>)` 整块抽成占位符，解码实体、剥残余标签、保留原始缩进与换行，输出为 ``` 围栏（代码内含连续反引号时自动改用 `~~~~`；有 language class 则作为围栏语言）；末尾再把占位符原样放回，避免被 `inline()` 与空白折叠压平。此前只处理行内 `<code>`，技术博客的多行代码会被挤成一行、丢失缩进。
  - 依赖 lock：用官方源（`registry.npmjs.org`）在隔离目录重建 `package-lock.json`，39 个条目全部补齐 `resolved` / `integrity`（原 15 个条目缺这两个字段，是社区审核 `Source review dependency installation failed` 的本侧可疑成因）；无 `builtin-modules` 残留。
  - 文档变更：README / 使用手册 / history 版本头与 zip 名同步 v1.0.11，第九节新增本条，版本文件升 v1.0.11。
  - 验证：`npm run build` 通过；`npm test` **251 项全通过**（新增 5 项 `<pre>` 回归：多行缩进、language/实体/`br`、反引号围栏、无 `<code>` 包裹、inline 标记不被二次解析）。
  - 说明：Release 需新建 tag `1.0.11`，上传 `main.js`、`manifest.json`、`styles.css` 与 `wb-web-clipper-v1.0.11.zip`；社区后台点 `Check for new releases` 重新审核。

- **v1.0.10**（2026-12-13）：**社区自动审核合规修复**，移除旧 `__zse_ck` 求解通道，只保留 `z_c0` 登录票据与 SSR/API 兜底。
  - 改动文件：`manifest.json`、`main.ts`、`src/zhihu.ts`、`src/zhihu-cookie.ts`、`src/settings.ts`、`src/share-menu.ts`、`styles.css`、`tools/zhihu_clip.py`、`tests/run.mjs`、`package.json`、`package-lock.json`、`versions.json`、`README.md`、`使用手册.md`、`history.md`（本文）。
  - 审核 Error 修复：`manifest.author` 去掉邮箱，仅保留 `W.F.`；移除知乎 zse-ck 脚本求解（`new Function`/`eval`/`navigator` 指纹读取）及 `__zse_ck` Cookie 通道，改由 Obsidian `Platform` API 选择 UA；静态 style 写入改 CSS class（`.wbwc-url-input`、`.wbwc-cookie-input`、`.wbwc-share-menu-hidden`）；命令名去掉插件名前缀；移除未使用 `builtin-modules` 依赖。
  - Cookie 流程：`src/zhihu-cookie.ts`、`tools/zhihu_clip.py` 不再回退 `__zse_ck`，未登录时明确提示登录知乎后导出 `z_c0`；用户已填的旧值不再作为有效票据使用。
  - 文档变更：`README.md` 增加英文简介以满足社区目录英文描述要求，版本/包名同步 v1.0.10；`使用手册.md` 版本头同步；第九节新增本条；版本文件升 v1.0.10。
  - 验证：`npm run build` 通过；`npm test` **246 项全通过**（删除旧 zse 求解/自定义 Cookie 相关测试，新增 z_c0-only 规范化断言）。
  - 说明：Release 需新建 tag `1.0.10`，上传 `main.js`、`manifest.json`、`styles.css` 与 `wb-web-clipper-v1.0.10.zip`；社区后台点 `Check for new releases` 重新审核。

- **v1.0.9**（2026-12-13）：**社区上架合规微调**。
  - 改动文件：`manifest.json`、`main.ts`、`tests/run.mjs`、`README.md`、`使用手册.md`、`history.md`（本文）、版本文件。
  - 插件显示名：`manifest.name` 由中文「网页剪藏助手」改为英文 `WB Web Clipper`（符合社区「prefer English names / Basic Latin characters」建议；中文名保留在文档说明中，插件 id `wb-web-clipper` 不变）；ribbon 与命令名前缀同步改为 `WB Web Clipper: ...`。
  - 描述合规：`manifest.description` 结尾中文句号改为英文 `.`，去掉 `obsidian://` 特殊符号，改为「协议链接」；英文句点结尾符合官方要求。
  - GitHub 仓库 description 填英文：`Clip web pages to Markdown notes in Obsidian (Android & desktop)`。
  - 验证：`npm run build` 通过；`npm test` 257 项全通过（改写 2 项命令/ribbon 标题断言）。
  - 提醒：manifest 改动需重新发版；v1.0.9 Release 需替换三资产并上传精简插件包 `wb-web-clipper-v1.0.9.zip`。

- **v1.0.8**（2026-12-12）：**精简设置与文档、收款码内嵌、分发信息完善**。
  - 改动文件：`src/settings.ts`、`src/clipper.ts`、`src/donate-modal.ts`、`src/donate-image-data.ts`（新增）、`tests/run.mjs`、`README.md`（重写为精简版）、`使用手册.md`、`LICENSE`、`manifest.json`、`history.md`（本文，由原 README.md 更名）、版本文件。
  - 功能变更：删除「正文添加标题行」「文末附原文链接」两个设置项（默认关闭，原文链接仍在 frontmatter 的 `source`），笔记正文不再重复标题行/文末链接。
  - 收款码：由随包分发的 `donate.png` 改为 base64 内嵌进 `src/donate-image-data.ts`，弹窗直接用 data URI，去掉外部文件与 `getResourcePath()` 依赖；`donate.png` 从包中移除。
  - 文档：`README.md` 拆为「精简 README + history.md（原全文）」，`使用手册.md` 链接改指 history.md。
  - 分发：`manifest.authorUrl` 从占位改为 `https://github.com/awanfen-sh`；LICENSE 版权名逗号与 manifest 统一。
  - 验证：`npm run build` 通过（`main.js` 171.6KB，因内嵌收款码由 84KB 增至约 172KB）；`npm test` 257 项全通过（删 1 项标题行测试、改写 2 项收款码测试）。

- **v1.0.7**（2026-12-12）：**知乎改用账号登录票据 `z_c0` 通道，解决新版「安全验证 SPA」导致的剪藏失败（安卓端同样可用）**。
  - 需求：用户反馈 `question/303084067/answer/2114166835679700213` 剪藏失败，诊断为 `status=200 / title=安全验证 / zse=无 / scripts=heifetz+react`。参考开源插件 `zhihu-fetcher-plugin` 证实：用 `z_c0`（登录票据）直接打 JSON API 可在安卓端稳定取正文，而 `__zse_ck`（设备指纹签名）绑定生成端指纹，导入安卓必被判「指纹不匹配」。
  - 根因：知乎把风控从「zse-ck JS 质询（403 + 脚本求解）」升级为「安全验证 React SPA（200 + heifetz SDK，必须执行页面 JS）」；插件所有通道（自定义 Cookie / WebView fetch / srcdoc 执行脚本 / 本地算 ck / 结构化 API）在安卓端都过不了这道 SPA。
  - 修复：
    - `src/zhihu.ts`：新增 `extractZc0()`（从裸值 / `z_c0=...` / 整段 Cookie / `Cookie:` 前缀行挑出 z_c0，避开「数字开头即 __zse_ck」的误判坑）、改造 `normalizeZhihuCookie()` 优先返回 `z_c0=`；新增 `fetchZhihuArticleByZc0()`——原生 `requestUrl` 打 `/api/v4/answers/{id}?include=content,...`，`method: 'GET'` 大写（安卓原生层敏感）、`Cookie: z_c0=...`、Referer 指向问题页、不带平台指纹头，从 JSON `content` 转 Markdown；接入 `fetchZhihuArticle()` 为**最高优先级通道**，z_c0 失败则降级旧通道（本次**不删** `__zse_ck` 相关逻辑，待稳定后再移除）。
    - `src/settings.ts`：设置项改为 `z_c0`（保留字段名 `zhihuCookie`），输入框粘贴整段 Cookie 自动挑出 z_c0；「获取 Cookie」按钮与命令文案同步。
    - `src/zhihu-cookie.ts`：桌面端 Web viewer 会话改为优先读 `z_c0`（未登录回退旧 `__zse_ck`）；`main.ts` 提示文案同步。
    - `tools/zhihu_clip.py`：`--export-cookie` 改为优先导出 `z_c0`，未登录时回退 `__zse_ck` 并给出提示。
  - UA 结论：不新增 UaMode 下拉。`runtimeUa` 已取真实 `navigator.userAgent`，而 z_c0 是登录票据、不绑指纹，参考插件的 UA 切换是为伪造指纹绕过风控，对 z_c0 通道无必要。
  - 改动文件：`src/zhihu.ts`、`src/settings.ts`、`src/zhihu-cookie.ts`、`main.ts`、`tools/zhihu_clip.py`、`tests/run.mjs`、版本文件、README、使用手册。
  - 验证：`npm run build` 通过；`npm test` **258 项全通过**（新增 9 项：extractZc0 整段/裸值/Cookie 前缀/旧值不误挑、normalizeZhihuCookie 识别 z_c0、z_c0 API 端到端取正文、method 大写与头正确、整段 Cookie 命中、失效降级旧通道；改写 4 项文案断言）。
  - 已知限制：z_c0 等同账号登录态、需用户先在浏览器登录知乎导出，请勿外泄；旧笔记/旧 Cookie 不迁移，用户需重新填入 z_c0；仅覆盖 answer/article/pin 的 JSON API，纯问题页仍走 SSR。

- **v1.0.6**（2026-12-12）：**微信正文图片一律取原图（/640→/0）；修正 description 末尾话题标签的 `\x26` 转义乱码**。
  - 需求：① 安卓 pad 上剪藏微信文章后下载的图片发糊——实测正文 `<img src>` 是 `mmbiz.qpic.cn/.../640?wx_fmt=...`（宽限制 640 的缩略图），`data-w` 声明原图宽 2940，`/0` 实测 2940×1682、约 7.4 倍像素；② 文章末尾话题标签变成一长串 `\x26lt;a class=\x26quot;wx_topic_link...` 乱码。
  - 修复：
    - `src/converter.ts`：新增并导出 `wechatOriginalImageUrl()`——仅对 `mmbiz.qpic.cn` 域名、把路径末段的纯数字尺寸档（`/640`、`/132` 等）改成 `/0` 原图，保留 query，`/0` 与非微信域名不动；`inline()` 提取正文图片时统一调用，新剪藏的笔记外链即指向原图。
    - `src/images.ts`：`saveImages()` 下载前对 `img.url` 再兜底归一化一次（`fetchUrl`），旧笔记里已存的 `/640` 外链重下时也能拿到原图，三个下载入口统一生效。
    - `src/generic.ts`：`articleDescriptionFallback()` 先用已有 `decodeJsLiteral()` 把 `\x26`/`\x22` 等 JS 转义还原，再用正则把话题 `<a class="wx_topic_link">#标签</a>` 剥成纯文字，避免实体串混进笔记。文字格式重建按用户要求**不做**，仍是纯文本单行。
  - 改动文件：`src/converter.ts`、`src/images.ts`、`src/generic.ts`、`tests/run.mjs`、版本文件、README、使用手册。
  - 验证：`npm run build` 通过；`npm test` **249 项全通过**（新增 5 项：URL 归一化正向/边界、converter 正文 img 归一化、saveImages 下载请求为 /0、话题标签乱码还原）；用用户给的真实文章 HTML 实测，图片外链为 `/0` 原图、末尾为干净的 `#耳机科普 #个人感受 #鼎憬影纪`；`wb-web-clipper-v1.0.6.zip` 逐条校验时间戳、CRC、UTF-8 标志、顶层目录、版本、PNG 签名均通过，不含 `tests/` 与 Python 缓存。

- **v1.0.5**（2026-12-11）：**「下载当前笔记中的图片」弹窗不再显示「N. 图片 N」序号标签，每行只留可编辑文件名**。
  - 需求：弹窗里不用显示「1 图片 1」「2 图片 2」字样，显示可修改的图片文件名就够了（缩略图保留）。
  - 改动文件：
    - `main.ts`：`ImageDownloadModal` 删除每行说明文字节点（`${i + 1}. ${label}`）；缩略图 `alt` 仍用图片说明（缺省「图片 N」），用于加载失败兜底，不出现在弹窗可见文字中。
    - `tests/run.mjs`：改写 3 处依赖该标签的断言（列表展示、缩略图行、空 alt 场景）为「不显示序号说明文字、仅保留文件名输入框」，测试数仍为 **244 项**。
  - 文档变更：README 顶部版本、备份包名、项目结构版本、验证结果、5.2b 弹窗说明、第九节新增本条；使用手册版本头升 v1.0.5；版本文件升 v1.0.5。
  - 验证：`npm run build` 通过；`npm test` **244 项全通过**；`wb-web-clipper-v1.0.5.zip` 逐条校验时间戳、CRC、UTF-8 标志、顶层目录、版本、PNG 签名均通过，不含 `tests/` 与 Python 缓存。

- **v1.0.4**（2026-12-11）：**修复本地图片链接因文件名含空格被 Markdown 截断（图片裂开 / 路径只显示半截）**。
  - 问题：微头条文章的笔记名常含空格（如「…对照数据更安心 三张实用对照表…」），v1.0.3 下载图片后生成的 Markdown 链接为 `![](assets/剪藏/含空格路径/含空格文件名.jpg)`。CommonMark / Obsidian 的 `![](target)` 语法遇到**裸空格会截断 target**，导致：①多图下载后链接里文件名只显示空格前的半截，看起来「图片名没有使用笔记名」；②长按「下载此图片」后图片路径解析失败、图片裂开，看起来「图片链接被删除了」。
  - 修复：`src/images.ts` 的 `saveImages()` 生成链接时对**含空格的本地路径用 `<...>` 包裹**（`![](<assets/剪藏/完整路径.jpg>)`），磁盘文件名保持原样、不做 `%20`/`%xx` 转码；不含空格的路径写法不变。三个下载入口统一生效。
  - 改动文件：
    - `src/images.ts`：`saveImages()` 链接生成改为 `linkTarget = /\s/.test(path) ? \`<${path}>\` : path`。
    - `tests/run.mjs`：改写旧「不做 %20 转码」断言为「含空格路径用 <> 包裹」；新增两条真实微头条回归（长笔记名含空格+中文逗号的多图下载、长按单图下载），共 **244 项**。
  - 文档变更：README 顶部版本、备份包名、项目结构版本、验证结果、第九节新增本条；使用手册版本头升 v1.0.4；版本文件升 v1.0.4。
  - 验证：`npm run build` 通过；`npm test` **244 项全通过**；`wb-web-clipper-v1.0.4.zip` 逐条校验时间戳、CRC、UTF-8 标志、顶层目录、版本、PNG 签名均通过，不含 `tests/` 与 Python 缓存。
  - 已知取舍：v1.0.3 及更早版本已写入笔记的含空格本地链接不会自动迁移，仍是旧的裸空格写法；如需修复，可重新执行「下载当前笔记中的图片」或对旧笔记手动加 `<>`。

- **v1.0.3**（2026-12-10）：**图片保存目录改为「Obsidian 附件目录 + 插件保存目录」、单图文件名去掉数字后缀**。
  - 需求：
    1. 图片保存路径改为「Obsidian 附件目录 + 插件保存目录（含月份、保留多级）」；多张图片时再追加一层笔记名子目录。Obsidian 附件目录未配置时以库根为图片根目录，不再回退当作插件保存目录。
    2. 保存目录那一层取插件的「保存目录」设置值，开启「保存目录附带月份」时跟随 `-YYYY-MM`。
    3. 三个下载入口（自动剪藏、「下载当前笔记中的图片」、长按「下载此图片」）统一按新规则保存。
    4. 单张图片的文件名不带数字后缀（即 `{笔记名}.ext`）；多张图仍按 `{笔记名}-1/-2…` 递增，重名不覆盖。
  - 改动文件：
    - `src/images.ts`：`getAttachmentFolder()` 未配置时返回空串（库根），不再回退插件保存目录；新增 `resolveImageFolder()` 按「附件目录 + 保存目录（含月份/多级）+（多图时）笔记名」拼目录；`saveImages()` 改用该函数并按下载张数切换单/多图命名；`truncateImageStem()` / `buildImageFilename()` / `defaultImageStem()` 支持空序号（单图无后缀）；`resolveImageStem()` 新增 `single` 参数，单图默认无序号、冲突才从 -1 起。
    - `main.ts`：确认弹窗单图预填改为笔记名本身（无 `-1`），说明文案补新路径规则。
    - `tests/run.mjs`：改写附件目录回退、单图 -1 后缀断言；新增多级目录/月份拼接、单图无序号与冲突、弹窗单图预填断言；共 **242 项**。
  - 文档变更：README 顶部版本、2.x 特性表、3.3 入口说明、3.4 设置表、5.2b/5.2c、六项目结构、七验证结果、八已知限制、4.1 包名；使用手册图片下载说明与故障排查；版本文件升 v1.0.3。
  - 验证：`npm run build` 通过（`main.js` 83,267 字节 / 81.3KB）；`npm test` **242 项全通过**；`wb-web-clipper-v1.0.3.zip` 共 33 条目 / 558,475 字节，逐条校验时间戳、CRC、UTF-8 标志、顶层目录、版本、PNG 签名均通过，不含 `tests/` 与 Python 缓存。
  - 已知取舍：旧版本已下载到本地的图片不迁移，仍在原附件路径；本次改动只影响新下载的图片。

- **v1.0.2**（2026-12-10）：**文件名合法字符集白名单、图片名改数字序号、弹窗不显示网络链接**。
  - 需求：
    1. 笔记名合法字符集改为「中文 / 英文 / 数字 / 空格 / `-` / `_` / `.` / `,` / `，`」；非合法字符直接删除（不再折叠为中文逗号），连续多个非合法字符也不留占位；空白折叠为单个空格；首尾只保留中英文数字，其余符号和空格全部去除；成对标点仍直接删除。
    2. 图片文件名不再用 `${notename}-${14位唯一码}`，改用数字序列 `${notename}-1`、`-2`…；遇到同名文件继续递增数值，不覆盖现有文件，序号可不连续。
    3. 「下载当前笔记中的图片」确认弹窗不再显示网络链接（去掉悬停 title，alt 为空时标签固定为「图片 N」），缩略图保留。
  - 改动文件：
    - `src/filename.ts`：`sanitizeName()` 改为合法字符集白名单（新增 `- _ . , ，`），非法字符直接删除、首尾只留中英文数字；截断后再清理一次首尾。
    - `src/images.ts`：`truncateImageStem()`/`buildImageFilename()`/`defaultImageStem()`/`resolveImageStem()` 序号替代唯一码；`buildImageFilename` 默认模板改为 `${notename}`，`${unique}` 变量输出序号、`${md5}` 仍基于 URL 稳定哈希；`defaultImageStem` 新增可选 index 参数用于弹窗逐张预填；`resolveImageStem` 从期望序号起递增找第一个可用名，不覆盖现有文件。
    - `main.ts`：弹窗去掉 `title=img.url`，label 只用 alt 或「图片 N」，预填序号，说明文案改「遇到同名文件会自动使用下一个序号，不覆盖已有文件」。
    - `src/settings.ts`：设置项描述同步新规则。
    - `tests/run.mjs`：改写旧「符号折叠为中文逗号」与图片唯一码断言，新增合法字符集/非法字符删除/首尾清理/数字序号冲突递增/弹窗不显示网络链接断言；共 **236 项**。
  - 文档变更：README 顶部版本、3.4 设置项表、捐赠位置描述、4.1 包名、六项目结构、七验证结果；使用手册文件名规则与图片名规则、故障排查；版本文件升 v1.0.2。
  - 验证：`npm run build` 通过（`main.js` 80.9KB）；`npm test` **236 项全通过**；打包 zip 逐条校验时间戳、CRC、UTF-8 标志、顶层目录、版本、PNG 签名，不含 `tests/` 与 Python 缓存。
  - 已知取舍：图片名不再含 URL 唯一码，同一图片在不同笔记中不再有跨笔记稳定名；序号按落盘时的占用情况递增，同一张图重新剪藏到不同笔记可能得到不同序号。

- **v1.0.1**（2026-12-09）：**三项修正：捐赠入口置顶、文件名成对符号直接删除、修复知乎专栏长 ID 文章保存失败**。
  - 需求：
    1. 捐赠入口（「支持作者」）移到设置面板最上方。
    2. 笔记文件名里的引号、书名号、括号等成对符号不再折叠为中文逗号，改为直接删除。
    3. 修复 `https://zhuanlan.zhihu.com/p/2102504244372938823?share_code=...` 无法保存为笔记。
  - 改动文件：
    - `src/settings.ts`：「支持作者」Setting 移到 `display()` 最前；设置项描述同步新符号规则。
    - `src/filename.ts`：新增 `PAIRED_PUNCTUATION`（直/弯单双引号、书名号、尖括号、方/圆/花括号等成对标点），在网址/邮箱删除后、其它符号折叠前统一删除；其余符号仍折叠为中文逗号。
    - `src/zhihu.ts`：`fetchZhihuArticle()` 对 `zhuanlan.zhihu.com/p/{id}` 保留原域名（不再改写成 `www.zhihu.com/p/{id}`，该地址对长 ID 实测 404），并用于 API 通道之外的 sourceUrl；`parseZhihuPage()` 的 article 分支在按 URL ID 找不到实体时，按页面 `<title>` 匹配 articles 字典里带正文的实体兜底（兼容 SSR 内部用短 content_id 的情况）。
    - `package.json` / `package-lock.json` / `manifest.json` / `versions.json`：版本升 1.0.1。
    - `tests/run.mjs`：新增 3 项（捐赠第一行、zhuanlan 兜底、zhuanlan 端到端域名），改写 3 项旧符号折叠断言；共 **235 项**。
  - 文档变更：README 顶部版本/包列表/项目结构/七验证数字/九本节；使用手册文件名规则与故障排查。
  - 根因说明：新版知乎专栏长 ID（19 位）只在 `zhuanlan.zhihu.com` 域名有效，旧逻辑强制改写成 `www.zhihu.com/p/{id}` 返回 404；且 SSR 实体键可能用短 `content_id` 而非 URL 长 ID，按 ID 精确查找会落空。
  - 验证：`npm run build` 通过（`main.js` 80.9KB）；`npm test` **235 项全通过**；带 `?share_code=` 的分享链接域名判断正确；真实文章经浏览器（WebFetch）可读全文，确认正文存在于 SSR/渲染页。
  - 已知限制：该类文章 `requestUrl` 原生通道拿到的是 zse-ck 质询页（403），需在真实 Obsidian WebView 中走 fetch/验证通道或填入有效知乎 Cookie；curl 等纯 HTTP 客户端无法直接取到 SSR。

- **v1.0.0**（2026-12-08）：**首个社区市场发布版本，补齐 Obsidian 官方上架要求**。功能与 v0.0.38 完全一致，仅做合规与工程化整理。
  - 需求：把插件发布到 GitHub 并在 Obsidian 社区目录可搜索、可安装。
  - 改动文件：
    - `LICENSE`（新增）：MIT 许可证，官方要求必须有。
    - `versions.json`（新增）：插件版本到最低 Obsidian 版本的映射，当前全部映射到 `1.4.0`。
    - `.gitignore`（新增）：排除 `node_modules/`、`tests/.build/`、历史版本 zip 与解压目录、临时验证文件。
    - `manifest.json`：`version` 1.0.0（SemVer，社区首发版本）；`description` 补充微信/通用网页与联网说明；`authorUrl` 暂填占位（需作者改为真实 GitHub 主页）。
    - `README.md`：顶部新增「网络使用、隐私与捐赠声明」段（远程服务清单、Cookie 仅本地存储、无遥测无广告、捐赠为本地图片无支付接口）——官方 Developer policies 要求披露网络使用与捐赠；顶部版本号、备份包列表、项目结构同步 v1.0.0。
    - `main.ts` / `src/donate-modal.ts` / `styles.css` / `tests/run.mjs`：CSS 类名前缀从 `tt-` 统一改为 `wbwc-`（插件 id 前缀，避免与其它插件冲突）；头条 URL 中的 `tplv-tt-` 后缀未改。
  - 文档变更：README 顶部声明、4.1 包列表、六项目结构、九本节；版本文件（manifest/package/package-lock/versions.json）同步 v1.0.0。
  - 验证：`npm run build` 通过（`main.js` 80.2KB）；`npm test` **232 项全通过**；`wb-web-clipper-v1.0.0.zip` 30 条目，逐条读回 `date_time` 与源文件本地修改时间一致，CRC / 顶层目录 / UTF-8 标志 / 目录属性 / 版本 / PNG 签名通过，不含 `tests/` 与 Python 缓存。
  - 待人工处理：`authorUrl` 填真实 GitHub 主页、建仓推送、创建 Release、community.obsidian.md 提交（见交付说明）。

- **v0.0.38**（2026-12-08）：**修正安装包内文件日期显示为 1899/12/30 8:00**。
  - 需求：用户解压 `wb-web-clipper-v0.0.37.zip` 后发现所有文件修改日期都是 1899/12/30 8:00，要求给出原因并修正。
  - 根因：打包时显式创建了 `ZipInfo` 并设置 `create_system` / `external_attr` / UTF-8 标志，但**没有设置 `date_time`**。`zipfile.ZipInfo` 默认是 `1980-01-01 00:00`，DOS 字段写成日期 `0x0021`、时间 `0x0000`，Windows 资源管理器将其显示为 1899/12/30 8:00。这是压缩包元数据问题，与 UTF-8 标志补丁无关，也不影响插件功能。
  - 改动文件：打包流程（本次为内联 Python `zipfile`）：为每个文件条目写入 `time.localtime(os.path.getmtime(src))[:6]`，顶层目录条目写入源目录修改时间；保留显式目录项、`external_attr`、`create_system=3` 与中央目录/本地头 UTF-8 标志 `0x800`。插件代码与测试代码均未改动。
  - 文档变更：README 顶部版本、4.1 备份包列表与日期说明、4.3 测试数、七验证结果、九本节；版本文件同步 v0.0.38。
  - 验证：重新 `npm run build` 通过（`main.js` 80.1KB）；`npm test` **232 项全通过**；`wb-web-clipper-v0.0.38.zip` 30 条目，逐条读回 `date_time` 与源文件本地修改时间一致，CRC / 顶层目录 / UTF-8 标志 / 目录属性 / 版本 / PNG 签名通过，不含 `tests/` 与 Python 缓存。
  - 使用提示：旧包 v0.0.37 及之前的文件日期显示异常，仅影响资源管理器排序/观感；请改用 v0.0.38 包安装，插件功能与 v0.0.37 完全相同。

- **v0.0.37**（2026-12-08）：**微信图片页插图按原文顺序放置，不再固定前置/后置**。
  - 需求：v0.0.36 虽然取到了插图，但统一把图片拼在文字末尾；用户要求图片位置按原文排，而不是写死在某一端。
  - 根因：微信图片页的图片块与文字块是两个独立字段，数据里没有顺序信息。v0.0.36 的 `articleDescriptionFallback()` 固定 `textHtml + imageHtml`，容器有正文但缺图时也固定追加到末尾。
  - 改动文件：
    - `src/generic.ts`：新增 `picturePageImagesFirst()`——按 DOM 标记 `class="img_swiper_area"` 与 `id="js_base_container"` 的实际先后判断原文顺序；`articleDescriptionFallback()` 接受 `imagesFirst`，据此拼接 `imageHtml + textHtml` 或 `textHtml + imageHtml`；容器有正文但缺图时同样按该顺序前置/追加。找不到标记时返回 `false`，保持原兜底，不猜顺序。正文里已有 `<img>` 的网页仍由 `htmlToMarkdown()` 按原 HTML 顺序转换，路径未改。
    - `tests/run.mjs`：新增 2 项（文字块在前则图片在后、无标记保守兜底），改写图片页测试断言图片在文字之前；共 **232 项**。真实文章实测：图片块在前，笔记中两张插图位于正文文字之前。
  - 文档变更：README 顶部版本、2.3 通用通道说明、备份包列表、项目结构、七验证结果、九本节；版本文件同步 v0.0.37。
  - 验证：`npm run build` 通过（`main.js` 80.1KB）；`npm test` **232 项全通过**；`wb-web-clipper-v0.0.37.zip` 排除 `tests/` 与 Python 缓存，CRC / 目录条目 / UTF-8 标志 / 版本 / PNG 签名通过。
  - 使用提示：原文若是普通图文页（图片穿插在段落之间），插件一直按 HTML 原顺序保留；本条目只修正“图片页”这种图片与文字分家、没有 `<img>` 的特殊结构。

- **v0.0.36**（2026-12-08）：**修复微信公众号「图片页」只存文字、插图丢失**。
  - 需求：用户剪藏 `https://mp.weixin.qq.com/s/WPYXZiM9GbXD6lDAuRUAmQ` 后，笔记正文保存成功，但两张正文插图（上海市院校段位图、上海夜景图）都没了。
  - 根因：该文属于微信「图片页」：服务端 HTML 里**没有 `<div id="js_content">`**（`js_content` 只出现在 JS 代码引用中），正文文字只在 `<meta name="description">`；更关键的是，**两张插图不在任何 `<img>` 标签里**，而是内嵌 JS 数据 `window.cgiDataNew.picture_page_info_list[].cdn_url`。v0.0.35 的 description 兜底只恢复了文字，所以笔记有字无图。图片 URL 中 `&` 被写成 `\x26amp;`，直接拼进 Markdown 会带上错误参数。
  - 改动文件：
    - `src/generic.ts`：新增 `sliceJsArrayAfter()` / `topLevelJsObjects()` / `topLevelCdnUrl()` / `decodeJsLiteral()` / `extractPicturePageImages()`——括号/字符串感知地截取 `picture_page_info_list` 数组，只取每个顶层对象的 `cdn_url`，避开 `watermark_info` / `share_cover` / 作者头像；解码 `\x26` / `\x22` / `\n` 等 JS 转义并把 `&amp;` 还原为 `&`，`http://mmbiz.qpic.cn` 统一为 https。`articleDescriptionFallback()` 接受图片列表，把图片以 `![正文图片 N](url)` 追加到兜底正文；若正文容器有文字但图片页插图没进正文，也把插图补到末尾，不改写已有排版。微信图片页识别按 `mp.weixin.qq.com` 域名限定，不影响其它站点。
    - `tests/run.mjs`：新增 1 项（图片页两张插图、JS 转义解码、http→https、排除水印/封面/头像、恰好 2 张可被 `findNoteImages()` 识别）；共 **230 项**。另用用户给的真实 HTML 实测，提取出 2 张原始 `mmbiz.qpic.cn` 图片链接并验证可下载。
  - 文档变更：README 顶部版本、2.3 通用通道说明、备份包列表、项目结构、七验证结果、九本节；使用手册场景 A 补充微信图片页说明；版本文件同步 v0.0.36。
  - 验证：`npm run build` 通过（`main.js` 80.0KB）；`npm test` **230 项全通过**；`wb-web-clipper-v0.0.36.zip` 排除 `tests/` 与 Python 缓存，CRC / 目录条目 / UTF-8 标志 / 版本 / PNG 签名通过。
  - 使用提示：安卓端如需稳定预览微信插图，仍建议选「保存到Obsidian笔记（下载图片）」或在设置里开启「保存图片到本地」；外链预览受微信 Referer 防盗链影响，本地附件不受影响（详见 v0.0.35 条目）。

- **v0.0.35**（2026-12-08）：**微信文章正文兜底 + 图片名与笔记名一致 + 文件名长度默认 50**。
  - 需求：① 部分微信文章无法保存成笔记；② 安卓端正文里链接图片无法预览（"此图片来自微信公众平台，未经允许不可引用"）但能保存到本地，分析原因；③ 图片名与笔记内附件链接文件名不一致、图片名被截断后加唯一码，修复；④ 图片名长度只要不超系统限制即可，笔记文件名长度默认改为 50 中文字符。
  - 问题①根因：该文（`/s/WPYXZiM9GbXD6lDAuRUAmQ`）服务端 HTML **没有 `<div id="js_content">` 正文容器**（`js_content` 只在 JS 引用里出现），完整正文只存在于 `<meta name="description">`（约 415 字，换行写成字面量 `\x0a`）。`pickContentHtml()` 选择器与通用 div 兜底都取不到 → 误报"未抓取到正文"。
  - 问题②结论（**分析，非 bug，未改代码**）：微信 CDN（`mmbiz.qpic.cn`）对图片做 **Referer 防盗链**——笔记正文里的 `![](外链)` 由 Obsidian 的 WebView 直接请求，Referer 不是 `mp.weixin.qq.com`，被微信替换成"未经允许不可引用"的提示图；而插件下载用的是 `requestUrl()`（原生 HTTP 层，不带浏览器 Referer），微信放行，所以**能存到本地**。图片下载到本地后链接改为本地路径，即可正常预览。这也是"保存图片到本地"功能存在的意义。
  - 问题③④根因：图片名主体用 `${notename}-${unique}`，但 `truncateImageStem()` 先对已被 `buildFilename()` 截到 30 字的笔记名**再为唯一码预留 15 字、二次截断到 15 字**，导致"笔记名 30 字、图片名只有 15 字"不一致。
  - 改动文件：
    - `src/generic.ts`：新增 `articleDescriptionFallback()`——容器未命中时用 meta description 兜底，把 `\x0a`/`\n` 字面量还原为换行、分段包成 `<p>` 交给统一转换器；仅在容器结果为空时启用，避免影响 description 只是摘要的文章。
    - `src/images.ts`：重写 `truncateImageStem()`——主体用**完整笔记名**，仅当 UTF-8 字节逼近 `OS_FILENAME_MAX_BYTES=235` 才截短，始终保留 `-${unique}`；`buildImageFilename()`/`defaultImageStem()` 的 `maxLength` 参数不再二次截断主体；冲突重建同样按字节上限；新增不依赖 `Buffer` 的 `utf8ByteLength()`/`utf8ByteSize()`（安卓可用）。图片名与 `replacements` 里写入笔记的路径始终同源，保证一致。
    - `src/filename.ts`：`DEFAULT_FILENAME_LENGTH` 30 → **50**（仅约束笔记名）。
    - `src/settings.ts`：默认值 30 → 50，设置项改名「笔记文件名最大长度」并更新说明；迁移逻辑把旧默认 30 提升到 50，用户自定义值保留。
    - `tests/run.mjs`：新增 4 项（微信 meta 兜底含 `\x0a` 还原与分段、完整笔记名主体、符号折叠、笔记链接==实际文件名）；改写默认长度与图片名截断的旧断言。共 **229 项**。
  - 文档变更：README 顶部版本、功能表、设置表、5.2 图片名说明、项目结构、七验证结果、九本节；使用手册设置表与文件名说明；版本文件同步 v0.0.35。
  - 验证：`npm run build` 通过（`main.js` 78.2KB）；`npm test` **229 项全通过**；`wb-web-clipper-v0.0.35.zip` 排除 `tests/` 与 Python 缓存，CRC / 目录条目 / UTF-8 标志 / 版本 / PNG 签名通过。
  - 使用提示：安卓端想让正文图片稳定预览，请在剪藏时开启「保存图片到本地」（或分享菜单选「（下载图片）」），图片落盘后不再走微信 CDN 防盗链。

- **v0.0.34**（2026-12-07）：**修复「网页浏览器已登录知乎，仍获取 Cookie 失败」**。
  - 现象：设置面板点「获取 Cookie」提示 `读取网页浏览器会话 ID 失败：The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.`
  - 根因：`getWebContentsId()` 在 `<webview>` 刚插入 DOM、尚未触发 `dom-ready` 时调用会抛错；旧代码捕获后直接放弃，把「时机未到」误判为「能力缺失」。
  - 改动文件：
    - `src/zhihu-cookie.ts`：对含 `dom-ready` / `attached to the DOM` 的**时机错误轮询重试**（每 100ms，最长 60s），成功后立即取 ID；其它错误仍立即返回。超时提示改为「等待网页浏览器就绪超时…」而非直接让用户用桌面工具。
    - `tests/run.mjs`：新增 3 项（时机错误重试后拿 Cookie、非时机错误不重试、持续时机错误最终就绪不误判）；直接测试 `zhihu-cookie` 模块，临时注入 window mock 并在结束后恢复，避免污染其它测试。
  - 文档变更：README 七验证结果、九本节；版本文件同步 v0.0.34。
  - 验证：`npm run build` 通过（`main.js` 77.5KB）；`npm test` **225 项全通过**；`wb-web-clipper-v0.0.34.zip` 排除 `tests/` 与 Python 缓存，CRC / 目录条目 / UTF-8 标志通过。
  - 使用提示：命令执行后会新开/复用知乎标签页并等待 WebView 就绪，最长约 1 分钟；期间若弹出验证页，手动完成后等待即可。

- **v0.0.33**（2026-12-07）：**增加「支持作者」捐赠入口，收款方式为微信收款码**。
  - 需求：评估并增加捐赠功能，收款方式为微信收款码。确认方案：收款码图片随插件包分发（离线可用，不依赖图床），入口仅放在设置面板，不新增命令、不干扰剪藏主流程。
  - 合规说明：仅展示静态二维码图片，插件不调用微信支付接口、不收集支付信息、不上传任何数据。
  - 改动文件：
    - `src/donate-modal.ts`（新增）：`DonateModal` 弹窗 + `donateImageSrc()`；用 `app.vault.adapter.getResourcePath()` 生成 `<configDir>/plugins/wb-web-clipper/donate.png` 的 `app://` 地址，桌面/安卓通用，无 adapter 时回退相对路径。
    - `src/settings.ts`：设置面板底部新增「支持作者」设置行与「显示收款码」按钮，点击弹出 `DonateModal`；不新增任何设置项。
    - `styles.css`：`.tt-donate-qr` / `.tt-donate-qr-img` 样式，二维码居中、宽度自适应（≤320px / 80vw）、高度 ≤60vh。
    - `tests/run.mjs`：新增 2 项（资源路径生成与回退、弹窗展示图片与 src）；设置面板测试补「支持作者」按钮断言。测试桩补 Modal 类。
    - `donate.png`：微信收款码图片（放插件根目录，随包分发）。
  - 文档变更：README 3.4 设置项表加「支持作者」行、六项目结构加新文件、七验证结果、九本节；版本文件同步 v0.0.33。
  - 验证：`npm run build` 通过（`main.js` 77.2KB）；`npm test` **222 项全通过**；`wb-web-clipper-v0.0.33.zip` 30 条目（约 220KB），含 `donate.png`，排除 `tests/` 与 Python 缓存，CRC / 目录条目 / UTF-8 标志 / 版本 / 图片 PNG 签名均校验通过。
  - 使用方式：设置面板最底部「支持作者」→「显示收款码」；微信内长按二维码识别。更换收款码只需替换 `donate.png` 后重新打包，无需改代码。

- **v0.0.32**（2026-12-07）：**设置面板增加「获取 Cookie」按钮、Cookie 多行显示，并改进手机端失败诊断**。
  - 需求：① 插件设置里加获取 Cookie 按钮，Cookie 改成多行显示；② 知乎 APP 分享保存笔记出错——诊断 `title=安全验证 / ck=005_(requestUrl)`，浏览器打开正常。
  - 判断：`ck=005_(requestUrl)` 表示插件本地算出的 Cookie 服务端不认；`status=200` 说明网络通，根因是**手机端没有设置有效的自定义 Cookie**，旧提示「换一个网络」误导用户。
  - 改动文件：
    - `main.ts`：把命令里的获取逻辑抽成公开方法 `fetchZhihuCookie()`，命令与设置按钮共用；成功写入设置并返回 Cookie 值供界面回填。
    - `src/settings.ts`：Cookie 设置项拆成「获取 Cookie」按钮（Cta）+ 多行输入框（TextAreaComponent，5 行）；按钮点击后把获取到的值回填到输入框，解决「设置面板不自动刷新」的问题。
    - `src/zhihu.ts`：失败诊断新增 `自定义Cookie=已填/未填`；未填时引导填入电脑端导出的 __zse_ck 并说明换网络通常无效，已填时引导重新获取。
    - `tests/run.mjs`：扩展 Obsidian stub 支持 addButton/addTextArea/Platform 按需注入；新增 3 项断言（按钮+多行+回填、未填/已填两种诊断引导）。
  - 文档变更：顶部版本、4.1 包名、5.3 命令说明、六、七、九、本条目；使用手册场景 D；版本文件同步。
  - 验证：`npm run build` 通过；`npm test` **220 项全通过**。

- **v0.0.31**（2026-12-07）：**获取知乎 Cookie 命令加即时提示与异常兜底，不再静默无提示**。
  - 问题：命令回调没有 try/catch，内部 `openUrl()` / `getWebContentsId()` / `fromId()` 任一处因 Obsidian 版本差异抛错，Promise 静默 reject，UI 不弹任何提示；另外内部轮询最长 60 秒，期间没有任何“正在获取”反馈，用户以为命令没执行。
  - 改动文件：
    - `main.ts`：命令一执行先弹「正在获取知乎 Cookie…」；`try/catch` 包住获取与保存，异常时打印控制台并弹可读失败提示（含错误原因与桌面工具导出方案），且不改动已有设置。
    - `src/zhihu-cookie.ts`：`openUrl()`、`getWebContentsId()`、`fromId()` 三处加 try/catch，返回可读的 `ok:false` 结果，不再向外抛异常。
    - `tests/run.mjs`：Cookie stub 支持可控抛错；新增 2 项断言（先弹即时提示、抛错时弹失败提示且不抛不改设置）；既有命令测试补充提示断言。
  - 文档变更：顶部版本、4.1 包名、5.3 命令说明、六、七、九、本条目；版本文件同步。
  - 验证：`npm run build` 通过（`main.js` 74.4KB）；`npm test` **218 项全通过**；`wb-web-clipper-v0.0.31.zip` 排除 `tests/` 与 Python 缓存，CRC / 目录条目 / UTF-8 标志通过。

- **v0.0.30**（2026-12-07）：**修正复制段落中间片段却保存整段的问题**。
  - 问题：v0.0.29 按中文句末标点把正文切成「句/段单元」，再按单元边界切片。用户复制的是段落中间非句首、非句尾的一段文字时，命中单元就是整段，笔记仍保存整段。
  - 改动文件：
    - `src/clipboard-match.ts`：归一化时逐字符记录原文位置及所属行内标记区间（链接、加粗/斜体/删除线/代码）；命中后直接按字符边界切原文，优先整段归一化文本直接命中，失败才用首尾锚点降级；只有标记起止都落在片段内才扩展边界，避免残缺 Markdown。
    - `tests/run.mjs`：新增 3 项断言（段落中间半句精确裁剪、片段跨链接与图片时标记完整、加粗内部切片不留半个标记）。
  - 文档变更：顶部版本、4.1 包名、5.2d 修正说明、六、项目结构与测试数、七、验证结果、九、本条目；版本文件同步。
  - 验证：`npm run build` 通过（`main.js` 73.2KB）；`npm test` **217 项全通过**；`wb-web-clipper-v0.0.30.zip` 排除 `tests/` 与 Python 缓存，CRC / 目录条目 / UTF-8 标志通过。

- **v0.0.29**（2026-12-07）：**修正安卓复制一句话仍保存整篇的问题**。
  - 问题：v0.0.28 的片段裁剪有 `normClip.length < 16` 阈值，用户只复制「一句话」（实测 4~15 字）全部被判为过短，笔记保存了整篇；同时「隐藏分享菜单」自动剪藏由 MutationObserver 触发、非用户手势，安卓 WebView 会拒绝 `navigator.clipboard.readText()`，同样降级为整篇。
  - 改动文件：
    - `src/clipboard-match.ts`：阈值降到 4 字；建立原文字符位置索引，按空行块 + 中文句末标点切分可裁剪单元；用首尾锚点定位后**直接切片原文**（保留图片与 Markdown 标记），增加覆盖率与「必须比原文短」校验防误裁剪。
    - 新增 `src/clipboard.ts`：`readClipboardText()` 标准 API 优先、失败回退 Capacitor 原生 `Clipboard.read()`（安卓非用户手势可用）；`isUrlOnlyClipboard()` 过滤只有网址的剪贴板内容。
    - `main.ts`：`runClip()` 改用上述模块，去掉原先直接 `navigator.clipboard.readText()` 的单点读取。
    - `tests/run.mjs`：新增 6 项断言（4~15 字短句开头/中间/结尾裁剪、同行多句只保留命中句、短句跨图片块保留、网址剪贴板不定位、Capacitor 回退、双失败降级）。
  - 文档变更：顶部版本、4.1 包名、5.2d 修正说明、六、项目结构、七、验证结果、九、本条目；版本文件同步。
  - 验证：`npm run build` 通过（`main.js` 72.9KB）；`npm test` **214 项全通过**。
  - 待真机确认：Capacitor 原生剪贴板是否随 Obsidian 安卓版打包；若未打包仍会走「读不到 → 保留整篇」降级，不影响原有剪藏。

- **v0.0.28**（2026-12-07）：**复制网页片段后剪藏，只保留网页正文中对应的部分**。
  - 需求：用户先复制网页的一部分（文字 + 图片），再分享到 Obsidian；把剪贴板内容与抓取到的网页正文比对，属于其中一部分就只保留该部分，否则保留整篇。
  - 方案取舍：不用剪贴板 HTML（安卓 `read()` 受限），改为只读 `readText()` 拿纯文本做定位锚点，从网页抓取到的 Markdown 里截取片段 —— 图片天然随原文保留。
  - 改动文件：
    - 新增 `src/clipboard-match.ts`：`narrowMarkdownByClipboard()`，归一化去掉 Markdown 标记与空白，用首/尾锚点在网页正文中定位，按 Markdown 块边界扩展以保留中间图片；文本过短、匹配不上、裁剪结果不完整时返回原文。
    - `src/clipper.ts`：`clipToVault()` 新增第 6 参 `clipboardText`，抓取后、下载图片前裁剪。
    - `main.ts`：`runClip()` 在用户手势栈内 `readText()`，读不到传空串；自动剪藏（非用户手势）读不到时自然降级为整篇。
    - `tests/run.mjs`：新增 7 项断言（中间段落裁剪、跨段图片保留、无关文本与短文本不裁剪、标记归一化、剪贴板文本传递与读取失败降级）。
  - 文档变更：顶部版本、4.1 包名、5.2d 新章节、六、项目结构、七、验证结果、九、本条目；版本文件同步。
  - 验证：`npm run build` 通过（`main.js` 71.7KB）；`npm test` **208 项全通过**。
  - 待真机确认：安卓 `readText()` 在分享菜单点击时的权限表现；读不到时按设计保留整篇，不影响原有剪藏。

- **v0.0.27**（2026-12-07）：**笔记名与图片名统一清洗规则；长度设置合并为「文件名最大长度」默认 30**。
  - 需求：① 笔记名不要网址、不要邮箱；② 只要中文、英文、中文逗号（用户确认数字与空格也保留）；③ 开头末尾不要符号；④ 多个连续或单独的符号替换为一个中文逗号；⑤ 笔记名默认长度 30 中文字符，原「图片文件名最大长度」设置改为统一的「文件名最大长度」；⑥ 图片名规则与笔记名一致。
  - 用户拍板：数字+空格保留；图片名末尾 `-{unique}` 后缀豁免；一个设置同时控制笔记名和图片名（默认 30、范围 10~120）；网址/邮箱整段删除不留逗号。
  - 改动文件：
    - `src/filename.ts`：新增 `sanitizeName()`（删 http(s)/www 网址与邮箱整段、只留 `\p{Script=Han}`/英文/数字/空格/中文逗号、其它符号折叠为一个中文逗号、首尾去符号、按码点截断）、`clampFilenameLength()`（默认 30、范围 10~120）、`DEFAULT_FILENAME_LENGTH=30`；`buildFilename()` 增加第 3 参 maxLength 并共用清洗规则。
    - `src/clipper.ts`：`buildFilename()` 传入 `settings.maxFilenameLength`。
    - `src/images.ts`：`sanitizeFilenamePart()` 复用 `sanitizeName()`；`truncateImageStem()` 先剥离并豁免末尾 `-${uid}` 后缀再清洗主体；长度统一用 `clampFilenameLength`；`resolveImageStem()` 改名比对用原始输入（避免连字符被折叠后误判）；兼容旧字段 `maxImageNameLength`。
    - `src/settings.ts`：`maxImageNameLength` → `maxFilenameLength`（默认 30），设置面板改名「文件名最大长度」，迁移兼容旧字段。
    - `main.ts`：弹窗传入 `maxFilenameLength ?? 30`。
    - `tests/run.mjs`：改写 5 项旧标点断言为新规则；新增网址/邮箱删除、符号折叠、首尾去符号、数字空格保留、图片名复用规则与唯一码豁免、长度设置默认 30/旧字段迁移/自定义长度等断言。
  - 文档变更：顶部版本、4.1 包名、五、设置表、5.2b 用法、六、项目结构、七、验证结果、九、本条目；版本文件同步。
  - 验证：`npm run build` 通过（`main.js` 70.5KB）；`npm test` **201 项全通过**；`wb-web-clipper-v0.0.27.zip` 排除 `tests/` 与 `__pycache__`，CRC / 目录条目 / UTF-8 标志通过。

- **v0.0.26**（2026-12-05）：**图片文件名可手工修改与冲突自动加唯一码；新增文件名最大长度设置**。
  - 需求：① 「下载当前笔记中的图片」弹窗里每张图的文件名可手工修改，改名后若冲突再追加 `-{unique}`；② 保存的文件名最大长度可设置（用户补充：文件名太长允许换行显示）。
  - 用户拍板：输入框预填**当前生成的名字**（`{笔记名}-{unique}`）；两项都做。
  - 改动文件：
    - `src/settings.ts`：新增 `maxImageNameLength`（默认 80，范围 10~120）字段/默认值/迁移/设置面板文本框；`migrateLegacySettings` 把非法值收敛到 80。
    - `src/images.ts`：新增 `clampImageNameLength()`、`truncateImageStem()`（超长截断但保留 `-{unique}` 后缀）、`defaultImageStem()`、`resolveImageStem()`（未改名沿用默认；改名冲突追加 `-${unique}`，再冲突依次 `-2`/`-3`，跨图片用小写集合去重）；`buildImageFilename()` 增加第 5 参 `maxLength`；`saveImages()` 增加第 6 参 `nameOverrides`（key 为图片序号）、`downloadImagesInNote()` 增加第 5 参同名透传。
    - `main.ts`：`ImageDownloadModal` 每行加 `textarea` 文件名输入框（可换行、预填默认名），提交时按图片序号传名字映射；「下载当前笔记中的图片」调用处传入设置的长度与改名映射。
    - `styles.css`：`.tt-image-row` 允许换行，新增 `.tt-image-name-input` 样式（占满整行、可纵向拉伸）。
    - `tests/run.mjs`：新增长度钳制、截断保唯一码、默认名预填、冲突追加 unique/-2/-3、nameOverrides 传递与截断、弹窗输入框预填与改名传递等断言；修正长按测试里 `makeImageDoc()` 返回值的既有笔误（`a.doc` → `a`）。
  - 文档变更：顶部版本、4.1 包名、五、设置表、5.2b 用法、六、项目结构、七、验证结果、九、本条目；版本文件同步。
  - 验证：`npm run build` 通过（`main.js` 70.1KB）；`npm test` **197 项全通过**；`wb-web-clipper-v0.0.26.zip` 排除 `tests/` 与 `__pycache__`，CRC / 目录条目 / UTF-8 标志通过。

- **v0.0.25**（2026-12-05）：**图片下载确认弹窗加缩略图；正式包排除 Python 缓存**。
  - 需求：① 评估并清除打包里的 `__pycache__`；② 弹窗每张图片列表项生成缩略图，参考 GitHub。
  - 实现：
    - `main.ts`：`ImageDownloadModal` 每行左侧加 `<img class="tt-image-thumb-img" src=原图URL loading="lazy">`；`error` 事件降级为 🖼 占位元素。参考 `jagajaga/obsidian-file-media-gallery` 直接让 WebView 加载外部 URL 的做法，插件本身不额外发请求；缩略图纯展示，勾选与下载逻辑不变。
    - `styles.css`：新增 `.tt-image-thumb` / `.tt-image-thumb-img` / `.tt-image-thumb-fallback` 样式（40×40、`object-fit: cover`）。
    - 打包：显式排除 `__pycache__` 目录与 `*.pyc`，并删除磁盘上的 `tools/__pycache__/`（Python 字节码缓存，与插件运行无关，绑定本机 Python 版本）。
  - 改动文件：`main.ts`、`styles.css`、`tests/run.mjs`、`README.md`、`使用手册.md`、版本文件。
  - 验证：`npm run build` 通过；`npm test` **188 项全通过**（新增缩略图渲染、懒加载、失败降级不影响勾选 1 项）；`wb-web-clipper-v0.0.25.zip` 排除 `tests/` 与 `__pycache__`，CRC / 目录条目 / UTF-8 标志通过。
  - 限制：部分 CDN 防盗链会让缩略图加载失败（已降级为图标），不影响下载功能。

- **v0.0.24**（2026-12-05）：**修正笔记格式与图片文件名/链接，并重写长按图片菜单解决「菜单项没出现」**。
  - 需求：① 保存的笔记正文之前插入一个空行；② 图片文件名不要保留表情等特殊符号；③ 笔记里的图片链接不要百分号转码；④ 长按图片后「下载此图片」菜单项没出现，参考 `local images plus` 重做。
  - 实现：
    - `src/clipper.ts`：`buildNoteContent()` 在 frontmatter / `# 标题` 与正文之间固定插入一个空行（两种设置组合都验证）。
    - `src/images.ts`：新增 `sanitizeFilenamePart()`，用 Unicode 属性正则只保留字母/数字/点/下划线/连字符/空格，笔记名里的 emoji（如 `家常调料作用对照表🥢`）不再进入图片文件名；链接直接拼准确文件名，去掉原来的 `%20` 编码；`originalName()` 同步清理；顺带修复 `downloadImageByUrl()` 把字符位置当图片序号传入 `saveImages()` 的 bug（改为 `findIndex` 序号）。
    - `src/image-context-menu.ts`：改为参考 `Sergei-Korneev/obsidian-local-images-plus` 的做法——`contextmenu` 捕获图片 src 后，包装 `Menu.prototype.showAtMouseEvent` / `showAtPosition`，在菜单显示前用官方 `Menu.addItem()` 注入「下载此图片」；不再依赖 `body > .menu` DOM 注入；`stop()` 恢复原型。
  - 改动文件：`src/clipper.ts`、`src/images.ts`、`src/image-context-menu.ts`、`tests/run.mjs`、`README.md`、`使用手册.md`、版本文件。
  - 验证：`npm run build` 通过（`main.js` 67.2KB）；`npm test` **187 项全通过**（新增 5 项：正文空行 ×2、emoji 文件名、链接无转码、移动端 showAtPosition；改写 4 项：Menu API 注入/本地图/非图片/卸载恢复）；`wb-web-clipper-v0.0.24.zip` 28 条目，CRC、目录条目、UTF-8 标志通过，无 `tests/`。
  - 已知限制：包装 `Menu.prototype` 属非公开集成点，Obsidian 升级后需回归；仍未做安卓真机长按验证（无设备）。

- **v0.0.23**（2026-12-04）：**新增「长按图片 → 下载此图片」——只对网络图生效，点一下把这张图存到本地并替换链接**。
  - 需求：笔记里长按图片，若图片是网络图（非本地），弹出菜单增加「下载此图片」项，点击下载该图到本地。
  - 实现：`src/image-context-menu.ts`（新增）——`contextmenu` 捕获阶段（桌面右键 / 安卓长按都会触发）从 `event.target` 取 `<img>` 的 src，仅 http(s) 视为网络图（本地 `data:` / `app://` / `blob:` / vault 相对路径不注入）；用 `MutationObserver` 监听 `body > .menu`，菜单出现时注入 `.menu-item.tappable`「下载此图片」，点击后关闭菜单并回调 URL。参考 `nomarcub/obsidian-copy-url-in-preview`（Image Context Menus）的 contextmenu 捕获思路，沿用项目已验证的 DOM 注入方式，不依赖未公开 `Menu.forEvent`。
  - `src/images.ts`：新增 `downloadImageByUrl()`——用 `sameImageUrl()`（去查询串/尾斜杠/解码后匹配）把长按拿到的 src 对应到笔记里的图片，只下载这一张并替换其链接，其余不动；复用 `saveImages()` 的下载与写回逻辑。
  - `main.ts`：onload 注册注入器（桌面与安卓通用）、onunload 停止；回调走 `downloadTappedImage()`，成功提示「已下载此图片到本地」，失败保留原外链。
  - 改动文件：`src/image-context-menu.ts`（新增）、`src/images.ts`、`main.ts`、`tests/run.mjs`、`README.md`、`使用手册.md`、版本文件。
  - 验证：`npm run build` 通过（`main.js` 约 67.3KB）；`npm test` **182 项全通过**（新增 10 项：URL 判定、网络图注入/点击回调、本地图/非图片不注入、卸载清理、单张按 URL 下载与链接替换、查询串差异匹配、无匹配不写回、main 接线）；`wb-web-clipper-v0.0.23.zip` 排除 `tests/`，CRC / 目录条目 / UTF-8 标志校验通过。
  - 限制：依赖 Obsidian 内部菜单 DOM，升级后可能失效，届时用命令面板整篇下载兜底；**未做真机长按验证**（无安卓设备）。

- **v0.0.22**（2026-12-04）：**插件清单作者署名改为 `wan_fen@163.com，W.F.`**（原占位值 `Senior Developer`）。
  - 改动文件：`manifest.json`（`author` 字段）、`package.json` / `package-lock.json` / `README.md`（仅版本号与项目结构说明，无插件代码变更）。
  - 附带：新增面向使用者的 `使用手册.md`（3 分钟上手 / 场景用法 / 设置速查 / 排障 / 命令速查），README 继续作为技术文档与更新记录。
  - 验证：`npm run build` 通过、`npm test` **172 项全通过**（未改代码，结果应与 v0.0.21 一致）；`wb-web-clipper-v0.0.22.zip` 排除 `tests/`，CRC / 目录条目 / UTF-8 标志校验通过。

- **v0.0.21**（2026-12-04）：**新增「隐藏分享菜单」——分享文章到 Obsidian 时自动剪藏、省掉一次点击**。
  - 可行性结论：Android 系统分享面板（选 Obsidian 那一步）属系统行为，插件无法跳过；Obsidian 内部的 4 项菜单可用现有 `MutationObserver` 机制隐藏并自动执行普通项。
  - 需求确认（用户拍板）：新增「隐藏分享菜单」设置默认关闭；勾选后「保存笔记图片到本地」选项才可用，取消则禁用；后者默认不勾选；自动执行固定用普通项。
  - 改动文件：
    - `src/settings.ts`：新增 `hideShareMenu` 字段/默认值/迁移（默认 false、缺字段补 false）；把原隐藏的 `saveImages` 设置项显示为「保存笔记图片到本地」，随 `hideShareMenu` 置灰/启用，关闭隐藏菜单时清空残留值。
    - `src/clipper.ts`：新增并导出 `shouldDownloadImages(settings, downloadImages)`——仅 `hideShareMenu && saveImages` 时图片设置才生效，分享菜单「（下载图片）」强制项始终生效；`clipToVault()` 改用它。
    - `src/share-menu.ts`：注入器接收 settings 引用（实时读取，切换开关无需重建）；开启隐藏且识别到文章时先隐藏菜单、关闭菜单、直接触发普通剪藏回调；识别失败保留菜单与注入按钮。
    - `main.ts`：构造注入器时传入 `this.settings`。
    - `tests/run.mjs`：新增 6 项断言（自动执行+菜单隐藏、识别失败兜底、设置实时读取、生效条件、默认与迁移、面板联动），现有注入测试改为传 settings。
  - 文档变更：顶部版本、3.3 入口、3.4 设置表、4.1 包名、5.1 用法、六、项目结构、七、验证结果、八、已知限制、九、本条目；版本文件同步。
  - 验证：`npm run build` 通过（`main.js` 约 64.0KB）；`npm test` **172 项全通过**（净增 6 项）；`wb-web-clipper-v0.0.21.zip` 排除 `tests/`，CRC / 目录条目 / UTF-8 标志校验通过。

- **v0.0.20**（2026-12-04）：**调整图片下载确认框：「全部下载」改为列表顶部选择项**。
  - 需求：「全部下载」是选择项，放在图片列表最上方；勾选它则勾选所有图片，取消它则取消所有图片勾选；弹窗按键只保留「下载」「取消」两个。
  - 改动文件：
    - `main.ts`：`ImageDownloadModal` 删除原「全部下载」按钮，改为列表首行复选框 `tt-image-select-all`（默认勾选），`change` 事件联动所有图片复选框；逐张勾选/取消时反向同步该选项状态；按钮行只剩「下载」「取消」。
    - `styles.css`：新增 `.tt-image-select-all` 样式（加粗、下边框分隔）。
    - `tests/run.mjs`：测试 helper 区分「全部下载」选项与图片行；断言选项位于列表最上方、勾选/取消联动全选/全不选、反向同步、按钮仅两个；原按钮切换测试改写。
  - 文档变更：顶部版本、3.3 入口、4.1 包名、5.2b 用法、六、项目结构、七、验证结果、九、本条目；版本文件同步。
  - 验证：`npm run build` 通过（`main.js` 约 62.5KB）；`npm test` **166 项全通过**（断言改写、数量不变）；`wb-web-clipper-v0.0.20.zip` 排除 `tests/`，CRC / 目录条目 / UTF-8 标志校验通过。

- **v0.0.19**（2026-12-04）：**「下载当前笔记中的图片」增加确认环节**。
  - 需求：写明当前笔记名称；可勾选下载哪些图片，默认全部勾选；点「全部下载」全部勾选，再点全部取消；确认后才下载，取消则不下载。
  - 改动文件：
    - `main.ts`：新增 `ImageDownloadModal`——标题、当前笔记名、图片清单（按 alt / 文件名显示，悬停显示完整 URL）、默认全选、「全部下载」按钮在全选/全不选间切换、「下载」/「取消」按钮；`downloadCurrentNoteImages()` 改为读笔记列图片后先弹确认框，确认后走 `performImageDownload()` 按勾选索引下载。
    - `src/images.ts`：新增 `findNoteImages()` 统一提取网络图片（含出现位置，忽略本地图片）；`saveImages()` / `downloadImagesInNote()` 新增可选 `selectedIndexes`，按原始位置重建文本，避免重复 URL 误替换未勾选的那张。
    - `styles.css`：新增图片清单滚动区与按钮行样式。
    - `tests/run.mjs`：新增 9 项断言（笔记名展示、默认全选、全部下载切换、取消/空选不下载、仅下载勾选、重复 URL 精确替换等），更新 main stub 的 Modal / 图片模块模拟。
  - 文档变更：顶部版本、3.3 入口、4.1 包名、5.2b 用法、六、项目结构、七、验证结果、九、本条目；版本文件同步。
  - 验证：`npm run build` 通过（`main.js` 约 62.3KB）；`npm test` **166 项全通过**（净增 9 项）；`wb-web-clipper-v0.0.19.zip` 排除 `tests/`，CRC / 目录条目 / UTF-8 标志校验通过。

- **v0.0.18**（2026-12-04）：**插件设定调整 + 分享菜单/图片下载命令**。用户明确需求逐条落实，插件名改为「网页剪藏助手」，全量文案「剪裁」→「剪藏」。
  - 用户已确认的四个决策：① 目录附带月份「仅开关、固定 YYYY-MM」；② category / tags **彻底删除**；③ ribbon 按钮**确认替换**为下载当前笔记图片（输入网址改走命令面板）；④ 图片保存到 **Obsidian 附件目录**。
  - 改动文件：
    - `manifest.json`：name → 网页剪藏助手，description 文案改剪藏，version → 0.0.18。
    - `src/settings.ts`：删除 `category` / `tags` 字段与设置项、删除设置面板顶部说明段；新增 `folderWithMonth` 开关（默认 false）与 `resolveSaveFolder()`（按北京时间追加 `-YYYY-MM`）；设置面板「保存目录」说明改为从库根起始的多级路径示例；隐藏「保存正文图片到本地」设置项（`saveImages` 字段与下载逻辑保留）。
    - `src/clipper.ts`：frontmatter 不再输出 category / tags；保存目录统一走 `resolveSaveFolder()`，支持多级路径逐级创建；`clipToVault()` 新增 `downloadImages` 参数（分享菜单「（下载图片）」强制开启）；通知文案「已剪藏」。
    - `src/images.ts`：新增 `downloadImagesInNote()`——读取当前笔记、下载网络图片到附件目录、替换链接写回，返回成功张数。
    - `src/share-menu.ts`：菜单项改为「保存到Obsidian笔记」与「保存到Obsidian笔记（下载图片）」，回调新增 `downloadImages` 布尔参数。
    - `main.ts`：ribbon 图标改为 `image-down`、标题「网页剪藏助手: 下载当前笔记中的图片」，点击调用下载逻辑；新增命令 `download-current-note-images`；分享菜单回调传 `downloadImages`；全部用户可见文案改剪藏；输入网址保留在命令面板入口。
    - `src/parser.ts`（注释）、`src/fetcher.ts`（默认标题「网页剪藏」）、`tools/zhihu_clip.py` 与 `tools/install.bat`（文案与入口指引改为命令面板）。
    - `tests/run.mjs`：删除 category/tags 旧断言、新增月份目录/双菜单传参/下载当前笔记图片/ribbon 替换等断言；版本文件与本文档同步。
  - 文档变更：顶部版本、2.4 输出格式、3.1 链接、3.3 入口、3.4 设置表、4.1 包名、5.0~5.4 用法、六、项目结构、七、验证结果、九、本条目、十、规范（版本/打包沿用）。
  - 验证：`npm run build` 通过（`main.js` 约 60.1KB）；`npm test` **157 项全通过**（v0.0.18 净增 9 项）；打包 `wb-web-clipper-v0.0.18.zip` 排除 `tests/`，CRC / 目录条目 / UTF-8 标志校验通过。

- **v0.0.17**（2026-12-04）：**打包精简版本**——正式 zip 不再包含 `tests/` 目录及 `tests/run.mjs`（约 78KB），不影响插件功能。源码仓库中的 `tests/` 保留，`npm test` 仍可正常运行。
  - 背景：用户检查 `wb-web-clipper-v0.0.16.zip` 发现包内有 `tests/`，询问能否删除。确认插件运行时只加载 `main.js` / `manifest.json` / `styles.css`，测试文件仅开发期需要。
  - 改动文件：`manifest.json`、`package.json`、`package-lock.json`、`README.md`（仅版本号/包名/文档与打包规范，无插件代码变更）。
  - 文档变更：4.1 备份包名与包内容说明、六、manifest 版本、九、版本记录追加本条目、十、增量维护规范第 3 条补充「正式包排除 `tests/`」；顶部版本行同步。
  - 验证：`npm run build` 通过（`main.js` 60998 字节，与 v0.0.16 一致）；`npm test` **148 项全通过**（未改插件代码）。`wb-web-clipper-v0.0.17.zip` 约 114KB / 26 条目（v0.0.16 为 134130 字节 / 28 条目），CRC/解压校验通过，显式目录条目与 UTF-8 标志齐备，条目清单不含 `tests/`。打包时发现 Python `zipfile` 对纯 ASCII 文件名会在写入时清零 UTF-8 标志，已在写完后按中央目录逐项补回 0x800 标志。

- **v0.0.16**（2026-12-04）：**代码审查与清理版本**——修复 1 个确凿 bug、2 处隐患，清除死代码与冗余数据，不改变用户可见的剪藏行为。
  - 背景：对全部源码（main.ts + 11 个模块 + 测试 + 桌面工具）做系统审查，逐项核实引用关系，只改确认无副作用的问题。
  - 修复的 bug 与隐患：
    1. `src/converter.ts` 实体表键名 `_times` 多写了一个下划线，导致 `&times;` 无法解码、原样进入笔记（实测 `3 &times; 4` 输出为 `3 &times; 4`）。改为 `times`，并补回归测试。
    2. `src/zhihu-cookie.ts` 的 `finally` 无条件 `leaf.detach()`：等待新标签超时后若复用了用户已有的网页浏览器标签，会把用户正在看的页面一起关掉。改为只关闭本次新开的标签。
    3. 纯问题页的 `entities.answers` 偶尔混入推荐流里其它问题的回答，现按回答的 `question.id` 归属过滤（无归属字段时保留以兼容 SSR 变体）。
    4. `src/zhihu.ts` 结构化 API 通道的 `sourceUrl` 原本写入 API 地址（`api/v4/...`，用户打不开），改为对应知乎原文页面。
    5. 输入弹窗同时设 `width:100%` 与 `flex:1`，长链接可能把「剪藏」按钮挤出弹窗；改为 `flex:1 + min-width:0`。
    6. 标题截断 `text.slice(0,60)` 按 UTF-16 码元切，可能把 emoji 代理对切成半个字符；改为按码点截断。
  - 清理的冗余：`ParsedArticle.html` 字段全项目无读取点（生产与测试均未消费），连同问题页为它构造的 HTML 一并删除；无功能使用且设置面板也不显示的 `autoClipSharedNote` 字段；导出但无调用的 `canAutoFetchZhihuCookie()`；`WebviewLike` 未使用的事件监听类型声明；`buildFrontmatter()` 未使用的 `title` 参数；`fetcher.ts` 错位的 JSDoc；未使用的 `catch (e)` 绑定。
  - 桌面工具对齐：`tools/zhihu_clip.py` 此前只识别 answer / `/p/` 文章，现补齐 `/pin/` 与 `/question/`：pin 拼 `content` 数组文字段（图片段跳过，保证输出不含网址、能走纯文字剪藏）、作者从 users 查名、标题取正文首句；问题页拼问题详情与可见回答。已用真实网络验证三种类型的解析。
  - 验证：`npm run build` 通过（`main.js` 59.6KB / 60998 字节）；`npm test` **148 项全通过**（新增 `&times;` 解码断言、问题页回答归属过滤断言）。**真实网络端到端**：回答 2475 字、想法 189 字、问题页 202 字，均无占位 SVG、字段已精简；桌面工具解析三种类型分别为 2441 / 111 / 275 字且不含 http 链接。备份包 `wb-web-clipper-v0.0.16.zip` 经 CRC/解压校验。

- **v0.0.15**（2026-12-04）：新增知乎**纯问题页** `/question/{qid}` 支持，并顺手清理懒加载占位图。
  - 背景：用户给出 `https://www.zhihu.com/question/660710248`（Chrome 可正常打开），插件报「无法识别知乎链接」。这是第四种知乎链接形态——只有问题 ID、没有 `/answer/{aid}`，此前 `extractZhihuTarget()` 只认回答/文章/想法。
  - 实测该页 SSR（带已配置的有效 `__zse_ck`）：`entities.questions[qid]` 有 `title` / `detail`（本例为空）/ `answerCount=1435` / `created` / `author`；`entities.answers` 只带页面初始加载可见的 **2 条**回答（非全部，`contentNeedTruncated` 逐条标注）。问题详情为空时若只存问题标题会得到空笔记，故设计为剪藏「问题 + 可见回答列表」，并在正文标注总数与可见条数。
  - 改动文件：`src/parser.ts`（`ZhihuTarget.kind` 增加 `"question"`；`extractZhihuTarget()` 末尾新增 `/question/(\d{6,22})` 规则，放在回答规则之后保证优先级）、`src/zhihu.ts`（`parseZhihuPage()` 新增 question 分支：问题详情 + 可见回答按序拼 Markdown，逐条解析作者/`contentNeedTruncated`，标题取问题 title、作者取提问者、时间取 `created`；`canonical` 改为问题页 URL；`fetchZhihuArticleViaApi()` 对 question 直接跳过，避免误发 `/api/v4/articles/{qid}`）、`src/converter.ts`（`inline()` 处理图片时丢弃 `src="data:image/svg+xml..."` 懒加载占位图，并优先采用 `data-original` / `data-actualsrc` 原图，解决知乎 `<noscript>` 真实图 + 占位 SVG 造成的重复/垃圾图片——该修复对所有内容类型生效）、`tests/run.mjs`（新增 4 项）。
  - 文档变更：3.1 支持的链接补全「纯问题页」「想法」两类；六、项目结构测试数 143→147；七、验证结果更新 `main.js` 字节数与测试数、知乎通道验证补问题页；九、版本记录追加本条目；顶部版本 / 4.1 备份包名 / 六、manifest 版本同步。
  - 验证：`npm run build` 通过（`main.js` 59.6KB / 60987 字节）；`npm test` **147 项全通过**（新增：纯问题页识别与带 `/answer/` 链接的优先级、SSR 聚合解析含总数/截断标注、端到端抓取且请求 URL 为问题页、占位 SVG 与原图过滤）。**真实网络端到端**：用已配置 Cookie 经插件 `fetchZhihuArticle()` 抓该问题页，拿到「有哪些女主让你觉得真是「人间尤物」？」+ 2 条回答 + 真实原图，作者「陳同学又帅了」、时间 1720076066；同一 Cookie 抓原回答链接仍得 2475 字且无占位 SVG。备份包 `wb-web-clipper-v0.0.15.zip` 经 CRC/解压校验。
  - 说明：纯问题页只能拿到知乎 SSR 首屏可见的少数回答，无法拿到全部 1435 条（需登录态分页 API）；正文已明确标注，避免误认为全文。`saveImages` 只从 Markdown 提取图片，过滤占位图后不会尝试下载 `data:` URL。

- **v0.0.14**（2026-12-04）：新增知乎「想法」（pin）链接支持——此前 `/pin/{id}` 报「无法识别知乎链接」。
  - 背景：用户给出 `https://www.zhihu.com/pin/2105831528521544302`（Chrome 可正常打开），插件的 `extractZhihuTarget()` 只识别回答/文章，直接报错。实测该页 SSR 与回答结构不同：正文在 `entities.pins[id].content`（数组：text 项 HTML + image 项 URL 混排），作者是 users 的 key（字符串），时间 `created`（Unix 秒）。
  - 改动：`src/parser.ts` 的 `ZhihuTarget.kind` 增加 `"pin"`，`extractZhihuTarget()` 在 `/p/` 之前匹配 `/pin/(\d{6,22})`；`src/zhihu.ts` 的 `parseZhihuPage()` 新增 pin 分支（按 content 数组顺序拼 Markdown，图片转 `![](url)`，标题取正文首句最长 40 字，作者从 `entities.users` 解析），`canonical` 与 API 路径同步支持 pin，其余通道（自定义 Cookie / WebView fetch / 默认重试）自动复用。
  - 验证：`npm run build` 通过（`main.js` 58.0KB）；`npm test` **143 项全通过**（新增 3 项：pin 链接识别、pin SSR 图文解析、pin 端到端使用 `/pin/` 规范地址）。**真实网络端到端**：用已配置 Cookie 经插件 `fetchZhihuArticle()` 抓取该链接，成功拿到「一个单位最大的悲哀…」正文 189 字 + 图片，作者「花非花 雾非雾」，时间 1794849375。备份包 `wb-web-clipper-v0.0.14.zip` 经 CRC/解压校验。
  - 说明：想法没有独立标题，笔记标题取正文首句（≤40 字）；图片按原图 URL 输出外链（`saveImages` 开启时仍会下载到本地）。

- **v0.0.13**（2026-12-04）：修复 v0.0.12 中「Cookie 已填仍报安全验证」的核心 bug。
  - 根因：自定义 Cookie 通道沿用 `zhihuHeaders()` 的整套浏览器头，其中 `sec-ch-ua-platform`（插件硬编码 `"Windows"`/`"Android"`）与 `__zse_ck` 内编码的生成端平台指纹不一致，知乎服务端据此判定指纹冲突，直接返回安全验证页（status=200、html≈22120、无正文）。实测二分定位：带该头 → 验证页；去掉 → 桌面/安卓 UA 均拿到 2441 字正文。这解释了为什么 Cookie 本身有效、纯 HTTP 最小头能成功，而插件带上它却失败。
  - 修复：`src/zhihu.ts` 的 `zhihuHeaders()` 增加 `omitPlatform` 参数，`requestZhihu()` 透传；自定义 Cookie 通道调用时传 `true`（仅该通道省略此头，默认通道行为不变）。同时修复 `normalizeZhihuCookie()`：真机导出的裸 `__zse_ck` 值含多个 `=`（如 `005_xxx=yyy=...`），旧逻辑仅凭 `=` 就误判为完整 Cookie 头、不加键名，现改为「数字开头视为裸值补 `__zse_ck=`」。
  - 验证：`npm run build` 通过（`main.js` 57.0KB）；`npm test` **140 项全通过**（新增 2 项：裸值含 `=` 补前缀、自定义 Cookie 通道不带 `sec-ch-ua-platform`）。**真实网络端到端**：用用户提供的 261 字符 `005_` Cookie（填进设置里的同一条），修复后经插件 `fetchZhihuArticle()` 实际发出请求，成功拿到「人性到底有多复杂？」**2475 字正文**。备份包 `wb-web-clipper-v0.0.13.zip` 经 CRC/解压校验。
  - 说明：此修复对已有 Cookie 用户即时生效——无需重新导出 Cookie，升级后直接剪藏即可；v0.0.12 已导出的 Cookie 继续可用。

- **v0.0.12**（2026-12-04）：三方案齐上，让「电脑取一次 Cookie → 手机直接剪藏知乎」成为主路径，摆脱手机上过不了安全验证的卡点。
  - 调研依据：GitHub 上多个成熟项目印证——`aginxbrowser` 实测文档（只需 `__zse_ck` 一个 cookie、SSR 提取、约一年有效、曾误判为 IP 问题）、`zimya/zhihu_obsidian`（Obsidian 插件用内置 Web viewer + `@electron/remote` 读真实 cookie 并自动刷新）、`DIYgod/RSSHub`（配 cookie 走纯 HTTP、否则 Playwright 的分层）、`nameme0jerry/omni-clipper`（隔离持久化 profile 复用会话）。
  - 方案一 · Cookie 设置项 + 优先通道：`src/settings.ts` 新增 `zhihuCookie` 字段、设置面板输入框、迁移时补空值；`src/zhihu.ts` 新增 `normalizeZhihuCookie()`（裸值补 `__zse_ck=`）与 `fetchZhihuWithCustomCookie()`——自定义 Cookie 优先用 `requestUrl` 带 Cookie 直抓 SSR，命中即返回，失败回落默认通道；`src/fetcher.ts` / `src/clipper.ts` 把 `settings.zhihuCookie` 传到抓取层。
  - 方案二 · 桌面端自动获取：新增 `src/zhihu-cookie.ts`，借 Obsidian 内置核心插件 Web viewer 打开知乎页，用 `@electron/remote` 从 WebView 会话轮询读取 `__zse_ck` 并写回设置；`main.ts` 新增命令「知乎：获取 Cookie（电脑端，用于手机剪藏）」。全部路径做能力探测，移动端 / 内部 API 缺失时给可读提示，不抛异常。
  - 方案三 · 桌面工具增强：`tools/zhihu_clip.py` 新增 `--export-cookie`（把真实 Chrome 验证后的 `__zse_ck` 写入剪贴板，供插件设置）、`--persist-profile` / `--profile-dir`（`launch_persistent_context` 持久化会话，验证一次长期复用）。
  - 文档：五、新增 5.3「一次获取 Cookie 手机直接剪藏」、原 5.3 改写为 5.4「桌面真实 Chrome 抓取」；六、项目结构新增 `src/zhihu-cookie.ts` 与工具参数说明；4.1 备份包名、顶部版本同步。
  - 验证：`npm run build` 通过（`main.js` 57.0KB）；`npm test` **138 项全通过**（新增 7 项：Cookie 默认值/迁移、normalize 三种情况、自定义 Cookie 直抓并带 Cookie、失效回落默认通道、命令注册与写入设置）。桌面工具实测：`--export-cookie` 常规模式与 `--persist-profile` 持久化模式均端到端抓到正文并导出有效 `005_` Cookie（261 字符）；`python -m py_compile` 通过。备份包 `wb-web-clipper-v0.0.12.zip` 经 CRC/解压校验。
  - 已知限制：桌面端自动获取依赖 Obsidian 内部 API（`@electron/remote` + Web viewer 核心插件），Obsidian 升级可能失效，届时用桌面工具 `--export-cookie` 或手动填入兜底；Cookie 属敏感信息，仅本地保存不上传，约一年有效、失效需重新获取。

- **v0.0.11**（2026-12-04）：新增桌面端 Chrome 抓取工具，作为知乎安全验证 / IP 风控的兜底。
  - 用户反馈：左侧边栏按钮输入知乎链接 `question/284310973/answer/2102178846015500440` 后提示「知乎拒绝了当前网络访问（页面无正文数据；诊断：status=200/html=22120/id=无/SSR=有/RichText=无/title=安全验证/zse=无/scripts=heifetz vendor + react；ck=005_(requestUrl)）」。
  - 诊断结论：`ck=005_` 说明 zse-ck 求解已成功，卡点不是 Cookie / IP 风控，而是**知乎安全验证 React SPA 必须执行 JS**——`requestUrl` 与纯 `fetch` 都只拿 HTML 不执行脚本，所以永远停在验证页。本机实测：数据中心 IP 连 Chrome 无头模式访问该链接也直接返回 `40362`，确认是 IP 级风控叠加，非插件代码问题。搜索确认业界同类方案（dsh-zhihu-reader，2026-10）也需用 playwright-core 驱动本机 Chrome 才能过验证。
  - 用户选择：做「电脑端 Chrome 抓取通道 + 独立脚本 + 剪贴板」，不动插件核心（安卓端行为不变）。
  - 改动文件：新增 `tools/zhihu_clip.py`（Playwright 启动系统 Chrome/Edge，执行验证页 JS，从 `js-initialData` SSR 或 DOM RichText 提取正文，转 Markdown 写入剪贴板；输出**不含网址**以符合 `isPlainTextClip()`；`--headed` 支持人工登录/滑块）；新增 `tools/install.bat`（一键 pip 装 playwright，复用系统 Chrome，不下载浏览器）；版本文件与 README。
  - 文档：五、新增 5.3「知乎被安全验证 / IP 风控拦住时」、六、项目结构加 tools/、4.1 备份包名、顶部版本同步更新；历史条目保留。
  - 验证：脚本 `python -m py_compile` 通过；缺依赖时提示清晰（已实测）；`npm run build` / `npm test` 不受影响（未改插件源码）；备份包 `wb-web-clipper-v0.0.11.zip` 已生成并经 CRC/解压校验。已知限制：本机 IP 被 40362 风控，无法在此环境实测抓取成功，需用户在未被风控的网络运行脚本验证。
  - 后续修复（2026-12-04，用户反馈 Windows 上插件仍报同一诊断，选择**不升版本、不打包**）：
    - 根因纠正：此前「本机 IP 被 40362 风控、真实 Chrome 也拿不到正文」的判断有误——用 `curl`/`requestUrl` 直连确实 40362，但 **Playwright 驱动真实 Chrome 执行验证页 JS 后成功抓到正文**（同一条 `question/284310973/answer/2102178846015500440` 链接，来源 `js-initialData`，正文 2575 字 / 中文 2087 字）。这证明桌面工具通道有效，是唯一能过知乎安全验证的路径。
    - `tools/zhihu_clip.py` 修复三处：①错误信息里提到的 `--chrome <path>` 参数此前未定义，现补上并让 `find_chrome(override)` 支持；②Windows 剪贴板从 tkinter 改为 **PowerShell `Set-Clipboard` + UTF-8 临时文件**（本机精简 Python 3.13 无 tkinter 模块，导致写入静默失败；实测中文读写正确）；③缺依赖提示的 pip 源改为阿里云镜像。
    - `tools/install.bat`：安装源顺序改为**阿里云优先**（实测 43MB 约 10 秒，pypi 官方源曾卡 11 分钟），失败再切官方源。
    - 5.3 文档同步实测结论与 `--chrome` / `--no-copy` 参数说明。
    - 端到端验证：`playwright 1.65.3` 用阿里云镜像装好（9 秒）；脚本抓取→写剪贴板→读回，插件 `isPlainTextClip()` 判定为 `true`、`isToutiaoShare()`/`isZhihuUrl()` 为 `false`，确认走纯文字剪藏。
- **v0.0.10**（2026-12-04）：补齐最初需求中的「左侧边栏按钮指定网址剪藏」入口。
  - 用户要求：写一个 Obsidian 插件，左侧边栏增加按钮，指定网址，点击按钮把网址内容保存为笔记；安卓端也要能用，但开发验证在电脑端完成。核对发现此前 v0.0.1~v0.0.9 虽已实现「输入链接弹窗」，却只有命令面板能触发，从未在左侧边栏放按钮——本版本补上该入口。
  - 改动文件：`main.ts`（`onload()` 中新增 `addRibbonIcon("clipboard-paste", "网页剪藏：输入网址", ...)`，点击打开既有 `UrlInputModal`；弹窗提示与 placeholder 改为通用网址）；`tests/run.mjs`（新增带 Plugin/Modal stub 的 DOM 级测试 3 项：ribbon 注册、点击弹窗、输入知乎链接提交后进入剪藏流程并保存笔记）；版本文件与 README。
  - 文档：顶部版本、3.3 由「三种入口」改「四种入口」并新增 ribbon 项、五、新增 5.0「指定网址一键剪藏」、4.1 备份包名、六、项目结构、七、验证结果同步更新；历史条目保留。
  - 验证：`npm run build` 通过（`main.js` 51.4KB / 52621 字节）；`npm test` 131 项全通过（新增 3 项 ribbon 测试）；备份包 `wb-web-clipper-v0.0.10.zip` 已生成并经 CRC/解压校验。ribbon 按钮为 Obsidian 标准 API，桌面与安卓均显示；复用既有 `runClip` 流程，头条/知乎/通用网址分流逻辑不变。
- **v0.0.9**（2026-12-03）：修复安卓分享菜单对知乎链接的误拦截。
  - 用户要求：分享知乎链接 `https://www.zhihu.com/answer/2111742364737990880` 时，提示「未从分享内容中识别到头条链接，请改用「插入文本至文件」或命令面板」，要求修复。
  - 根因：v0.0.8 已把命令入口和协议入口切到 `isSupportedShare()`，但漏改了分享菜单注入器 `src/share-menu.ts`——提取分享文本和点击校验两处仍调用 `isToutiaoShare()`，而该函数明确排除知乎链接，于是点击「保存分享网页」时被拦下。
  - 改动文件：`src/share-menu.ts`（两处改用 `isSupportedShare()`，提示文案改为「头条 / 知乎」）；`tests/run.mjs`（新增 DOM 级回归测试 3 项，用用户这条 `/answer/{id}` 链接验证菜单注入 → 点击 → 进入剪藏流程，并保留非链接文本的负例）；版本文件与 README。
  - 验证：`npm run build` 通过（`main.js` 30.5KB / 31183 字节）；`npm test` 105 项全通过（新增 3 项）；备份包 `wb-web-clipper-v0.0.9.zip` 已生成并经 CRC/解压校验。踩坑记录：新增受支持平台时，必须全量搜索旧判断函数的所有调用点，命令/协议/分享菜单三个入口要一起切换，否则只有安卓主路径失败。
  - 追加修复（用户要求本轮**不升版本**）：知乎裸回答链接 `https://www.zhihu.com/answer/2102178846015500440` 插件请求 403，但浏览器可打开并跳转到 `question/{qid}/answer/{aid}`；微信分享 `https://mp.weixin.qq.com/s/...` 在分享菜单被「未识别到头条／知乎链接」拦下。
  - 改动：`src/zhihu.ts` 改为多策略请求——预热站点取 Cookie、裸链接首跳不跟随重定向读取 `Location` 得到规范问题链接（或由页面 canonical 补 ID）、移动端/桌面 UA 交替重试，成功时 `source` 用最终规范链接；`src/parser.ts` 的 `isSupportedShare()` 改为「含任意 http(s) 网址」；新增 `src/generic.ts` 通用正文提取（og/meta + 常见正文容器 + `<p>` 兜底），`src/fetcher.ts` 按域名分流、未知站点走通用通道；`main.ts` / `src/share-menu.ts` 提示文案改为「网址链接」。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 36.3KB / 37203 字节）；`npm test` 111 项全通过（新增 6 项：微信分享菜单、通用提取、统一入口分流、知乎 302 Location、403 后带 Cookie 重试等）。同版本备份包 `wb-web-clipper-v0.0.9.zip` 已用新产物覆盖。
  - 再修复（用户要求**仍不升版本**）：(1) 设置 `category` / `tags` 默认改为空，`saveImages` 保持默认不勾选；(2) 知乎裸链 `https://www.zhihu.com/answer/2102178846015500440` 仍提示 403，但安卓浏览器（Quark / Via）能打开，且重定向之前就能看到正文。
  - 根因：知乎对纯 HTTP 请求返回 `zse-ck` JS 质询页（浏览器执行脚本写入 `__zse_ck` Cookie 后才放行），此前的 Cookie/UA 重试无法解；同时旧流程遇到 302 会丢掉首跳响应体，而该 body 里可能已有 SSR 正文。
  - 改动：`src/zhihu.ts` 新增质询页识别、本地沙箱求解 `__zse_ck`、先解析任意响应 body（含 302）再跟随跳转、`canonical` 严格匹配目标、SSR 实体支持数组/<title> 兜底、403+新 Cookie 同 URL 立即重试；`src/settings.ts` 默认值改为空并新增 `migrateLegacySettings()`，`main.ts` 调用迁移旧默认值（用户自定义值保留）；`src/filename.ts` 补上全角右括号 `）` 的末尾清理；`tests/run.mjs` 新增 8 项（默认值/迁移、质询解析与求解、302 首跳正文直取等）。
  - 文档：2.2 知乎通道、2.4 输出示例、3.4 设置表、七、验证结果、八、已知限制同步更新；版本号与备份包名不变。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 39.5KB / 40494 字节）；`npm test` 119 项全通过。注意：若设备网络本身被知乎风控（40362），本地解质询后仍可能失败，需换网络重试。
  - 继续修复（用户反馈仍未解决并附截图：未登录浏览器会弹登录界面，但正文在弹窗背后可见）：登录弹窗只是前端遮罩，不是正文缺失的原因；真实风险是知乎 SSR 结构改版后目标回答不在经典 `entities.answers` 中。
  - 改动：`src/zhihu.ts` 的 `extractZhihuInitialData()` 支持 `__NEXT_DATA__` / `window.__INITIAL_STATE__` 等其他脚本形式；新增按回答 ID 递归搜索整份 SSR 的兜底（仍严格匹配 ID，不冒用别条回答）；再新增 `extractZhihuAnswerFromDom()`，结构化数据缺失时从目标回答附近的 `RichText` 容器提正文并标注可能不完整；失败提示加入登录弹窗识别提示，便于回传错误原文定位。
  - 文档：2.2 知乎通道、七、验证结果同步更新（说明登录遮罩与正文的关系）。
  - 最终验证（不升版本）：`npm run build` 通过（`main.js` 41.8KB / 42824 字节）；`npm test` 122 项全通过（新增 3 项：嵌套 SSR 递归解析、`__INITIAL_STATE__` 赋值、DOM 兜底）。同版本备份包 `wb-web-clipper-v0.0.9.zip` 已用最终产物覆盖。
  - 再修复（用户反馈仍未解决，新链接 `https://www.zhihu.com/answer/2111464529959965131`，错误原文 `Request failed, status 403`；用户提示"深入思考"）：**根因锁定为 `requestUrl` 在 4xx 时默认抛异常且异常对象不含响应体**。此前用 curl 能拿到 403 质询页，但插件里 403 直接抛异常、`catch` 吞掉后退出，质询页从未被读到，本地求解 Cookie 的代码根本没机会执行。
  - 改动：`src/zhihu.ts` 的 `requestZhihu()` 传 `throw: false` 以读取 403 响应体；重试循环改为「先解析任意响应体 → 再解质询 → 再带 Cookie 重试」，同一 token 只求解一次避免死循环；`solveZseCookie()` 按当前请求 UA 计算环境指纹；错误提示区分「zse-ck 质询未通过」与「40362 IP 风控」；`tests/run.mjs` 新增 1 项模拟 Obsidian 真实抛异常行为的回归测试。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 42.1KB / 43118 字节）；`npm test` 123 项全通过。本地端到端实测：用求解出的 `005_` Cookie 请求后，403 从质询页变为纯 `40362` JSON，证明 Cookie 已被知乎接受、算法正确；本机仅因数据中心 IP 被风控而无法取回正文，用户设备网络应可通过。
  - 继续修复（用户反馈插件已到 40362，但 Via 浏览器同网址可正常访问）：说明 Cookie 已被接受、请求卡在「请求环境不像浏览器」这一层。
  - 改动：`src/zhihu.ts` 新增 `solveZseCookieInBrowser()`——优先在插件所在的真实 WebView 环境执行知乎校验脚本（此前用假 DOM 替身，浏览器指纹不匹配），用 Proxy 拦截 `window.window`/`self`/`top`/`globalThis`、`document.cookie`、`location.reload`，避免脚本刷新 Obsidian 或污染页面；Node/无 DOM 环境自动回退替身。请求头补齐 `Upgrade-Insecure-Requests`、`Sec-Fetch-*`、`sec-ch-ua-mobile/platform`（与 UA 一致）；`collectCookies()` 正确拆分合并成单头的多条 `Set-Cookie`（保住 `d_c0` / `_zap` 设备标识）；出现 40362 立即停止换 UA 重试，避免越试越被风控。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 44.2KB / 45272 字节）；`npm test` 123 项全通过。已排除移动端 `m.zhihu.com/answer/{id}`（纯 301 到首页，中间无正文）与 `api.zhihu.com` / `api/v4`（需登录）两条捷径。
  - 继续修复（用户反馈已不再 40362，但提示「页面无正文数据」，Via 浏览器同链接可完整显示正文）：已用独立抓取通道确认该回答正文确实存在于可获取的页面中，问题转为解析层。
  - 改动：`src/zhihu.ts` 的 `extractZhihuAnswerFromDom()` 改为两级扫描——先在目标 ID 附近找 `RichText`，ID 不在源码中时扫描全页所有 `RichText` 容器并取文本最长的那个（覆盖未登录页正文渲染但 ID 未内嵌的情况）；裸回答链接把规范 `question/{qid}/answer/{id}` 地址同时入队，避免首跳 302 空壳页或非官方 `followRedirects` 参数失效导致漏抓；解析失败的错误信息新增诊断特征（`status` / HTML 长度 / 是否含 ID / 是否有 SSR / 是否有 RichText / title），便于一次定位。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 44.7KB / 45730 字节）；`npm test` 124 项全通过（新增 ID 缺失时 DOM 兜底用例）。
  - **同版本再修：新增 WebView fetch 通道（关键）**：实测知乎响应头明确放行 `Access-Control-Allow-Origin: app://obsidian.md` 与 `Access-Control-Allow-Credentials: true`。`src/zhihu.ts` 现在优先用插件 WebView 自带的 `fetch(url, { credentials: "include" })` 请求知乎——与 Via/Quark 浏览器走同一套 Chromium 网络栈，不再受 `requestUrl` 通道的客户端指纹风控；拿到正文即返回，失败才回退到原有 Cookie + zse-ck 通道。两个错误分支都带上诊断信息（`status/html/ID/SSR/RichText/title`），便于一次反馈定位。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 46.2KB / 47281 字节）；`npm test` 125 项全通过（新增 WebView fetch 通道用例）。
  - **同版本再修：区分通道诊断 + 验证页 Cookie 重试**：用户回传诊断 `status=200 / title=安全验证 / SSR=有 / 无正文`，说明 fetch 已通但拿到的是知乎安全验证中间页（Via 浏览器会自动执行页面 JS 完成验证，而纯 fetch 不会执行 JS）。现已：① fetch 通道检测到 zse-ck 质询时本地求解 Cookie 并改用 `requestUrl` 携带重试（Chromium 禁止 fetch 手动设置 Cookie 头）；② 放宽验证脚本地址匹配（challenge/guard/security/captcha）；③ 诊断信息同时输出 fetch 与 requestUrl 两个通道的页面特征，含验证脚本地址与 SSR 键，便于一次反馈定位验证机制。
  - **同版本再修：验证页多通道兜底 + 纯文字剪藏**：用户回传诊断显示 fetch 通道为 `status=200 / title=安全验证 / scripts=heifetz vendor + react`，requestUrl 通道为 `403 / zse=有`。新增三条改进：① WebView fetch 先用首页预热会话 Cookie（`d_c0` / `_xsrf` / `_zap`），再抓正文；② 页面通道失败后改走结构化 API 通道（`fetch` + `x-zse-93` / `x-zse-96` 头，直接取 JSON 的 `content`）；③ zse-ck 求解改回「本地替身优先、真实 WebView 兜底」——本机实测替身算出的 `005_` Cookie 会被知乎接受。诊断新增 `initialState` 子键，便于一次定位验证页结构。
  - **同版本再修：长段正文文字兜底**：`src/parser.ts` 新增 `isPlainTextClip()`，无网址但有 60 字以上中文正文的分享内容也允许进入剪藏；`src/fetcher.ts` 的 `articleFromPlainText()` 直接生成笔记（不发网络请求）。知乎页面正文可读但链接被风控时，在浏览器里选中正文分享即可可靠剪藏。分享菜单提示同步改为「网址链接或正文文字」。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 48.4KB / 49596 字节）；`npm test` 126 项全通过（新增预热 fetch 断言与纯文字剪藏用例）。
  - **同版本再修：真 WebView 求解新版 zse-ck**：用户回传诊断仍为 `status=200 / title=安全验证 / scripts=heifetz vendor + react` 与 `status=403 / zse=有`。确认 2026 版 zse-ck 是 WASM + VMP 动态门禁：假 DOM 替身算出的 ck 会被服务端判异常；脚本还在 `WebAssembly.instantiate` 的 Promise 回调里才写 Cookie，同步读 `__g.ck` 常为空。改动文件：`src/zhihu.ts` 的 `runZseScriptInBrowser()` 改为真 WebView 指纹执行，补 `document.currentScript` / `data-assets-tracker-config` stub（缺了会在计算前掉进 catch 写入默认无效 ck），用独立 sandbox 暴露异步 `__g`，新增 `solveZseCookieAsync()` 轮询 Cookie 写入后再重试；两条重试分支都改用异步求解，诊断新增 `ck=xxxx(通道)`。错误提示优先引导「在浏览器选中正文后分享到 Obsidian（纯文字剪藏）」。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 49.8KB / 50945 字节）；`npm test` 127 项全通过（新增异步求解回退用例）。
  - **同版本再修：Cookie 与请求指纹一致性 + 验证页主动求解**：用户回传 `ck=005_(requestUrl)`，说明脚本求解成功但仍被拒——此前求解用硬编码 UA，而 WebView fetch 用真实 UA，指纹前后不一致；且 fetch 通道拿到安全验证 SPA（`zse=无`）时直接跳过求解，从来没有带 Cookie 重试的机会。改动：① 真机统一用 `navigator.userAgent` 作为请求头与 zse-ck 求解 UA（不再轮换硬编码 UA），Node 测试保留默认 UA；② 安全验证 SPA 主动用 `requestUrl` 探测同 URL 的 403 质询页并求解 ck；③ 求解后先用 WebView fetch 带 Cookie 头重试（与求解时的 Chromium 指纹一致），失败再退回 `requestUrl`。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 50.0KB / 51157 字节）；`npm test` 128 项全通过（新增「请求头使用 WebView 真实 UA」用例）。
  - **同版本再修：安全验证 SPA 脚本执行通道（实验性）**：用户新诊断显示两通道均为 `status=200 / title=安全验证 / zse=无`，且 `ck=005_`，说明 zse-ck 已通过、卡在知乎必须执行 JS 的安全验证页。新增 `passSecurityValidationViaIframe()`：把验证页塞进隐藏 iframe 的 `srcdoc`（不受 `X-Frame-Options` 限制），由 WebView 真正执行页面脚本并复用 zhihu.com Cookie jar；移除跳框代码避免把 Obsidian 页面导航走，验证脚本跑完后再用 WebView fetch 重试原文。仅尝试一次，避免多次等待拖慢失败提示。
  - 验证（不升版本）：`npm run build` 通过（`main.js` 51.2KB / 52408 字节）；`npm test` 128 项全通过。该通道依赖 Obsidian WebView 允许 `srcdoc` 内联脚本执行，属实验性；若真机仍失败，可靠兜底仍是浏览器选中正文后分享（纯文字剪藏）。

- **v0.0.8**（2026-12-03）：插件改名为「网页剪藏助手」，目录改为 `wb-web-clipper`，新增知乎回答/文章剪藏。
  - 用户要求：(1) 插件名称改为「网页剪藏助手」，目录名改为 `wb-web-clipper`，代码相应修改；(2) 修复保存知乎文章时报「头条剪藏失败：未获取到文章内容」——此前知乎链接被当成头条内容处理。
  - 改动文件：`manifest.json`（id/name/description 改名并升版本）、`package.json` / `package-lock.json`（包名与版本）、项目目录 `toutiao-clipper/` → `wb-web-clipper/`；新增 `src/zhihu.ts`（知乎页面 SSR 解析通道）；`src/parser.ts`（知乎链接识别、`isSupportedShare()`、排除知乎误入头条通道）；`src/fetcher.ts`（按域名分流到知乎/头条）；`main.ts` / `src/clipper.ts`（命令名与提示文案统一为「网页剪藏」）；`tests/run.mjs`（新增 11 项知乎测试）；README。
  - 文档：标题与版本、需求背景、关键技术决策（新增知乎 SSR 通道）、功能清单（头条+知乎链接、命令名）、安装路径、使用方法、项目结构、验证结果、已知限制同步更新；历史条目保留。
  - 验证：`npm run build` 通过（`main.js` 30.4KB）；`npm test` 102 项全通过（新增 11 项，含知乎端到端与 403 风控提示）；备份包 `wb-web-clipper-v0.0.8.zip` 已生成并经 CRC/解压校验。踩坑：知乎回答 ID 也是 16~22 位数字，会被头条「纯 ID」规则误识别，需先排除；知乎 `/api/v4/*` 接口普遍要求登录，改走页面 `js-initialData` SSR 数据。
- **v0.0.7**（2026-12-03）：新增打开笔记设置、时间格式与文件名/图片后缀修复。
  - 用户要求：(1) 增加「剪藏后打开笔记」设置；(2) 默认时间格式改为 `YYYY-MM-DD HH:mm`（单空格）；(3) 笔记名末尾标点去掉；(4) 修复多图文章保存的图片后缀变成 `image`（用户分享的「如何正确炸好一盘花生米」链接，图片 URL 以 `~tplv-tt-large.image` 结尾）。
  - 改动文件：`src/settings.ts`（新增 `openAfterClip` 开关、默认值改单空格）；`main.ts`（三个入口统一收尾 `finishClip()`，按设置打开新笔记；旧配置双空格时间格式自动迁移）；`src/clipper.ts`（时间格式兜底改单空格）；`src/filename.ts`（截断前后清理末尾中英文标点）；`src/images.ts`（剥离 `~tplv-*` 伪后缀，优先按响应 Content-Type 推断 jpg/png/webp 等）；`tests/run.mjs`（新增 6 项）；版本文件与 README。
  - 文档：顶部版本、2.2 输出示例与说明、3.4 设置表、4.1 备份包名、项目结构、七、验证结果、八、已知限制同步更新。
  - 验证：`npm run build` 通过（`main.js` 26.0KB）；`npm test` 91 项全通过（新增 6 项，含真实头条多图 URL 的 `.image` 后缀回归测试）；备份包 `toutiao-clipper-v0.0.7.zip` 已生成并经 CRC/解压校验。踩坑：头条图片 URL 里的 `.image` 是模板标记而非格式，必须以 Content-Type 为准，否则会存成 `.image` 文件。
- **v0.0.6**（2026-12-03）：设置项扩展与正文图片本地保存。
  - 用户要求：(1) 保存目录默认改为「剪藏」；(2) 新增时间格式设置（默认 `YYYY-MM-DD  HH:mm`，支持 `ddd` 等占位符）；(3) 新增正文图片保存开关（默认关闭保留网络外链，开启后下载到 Obsidian 附件目录；多图建笔记名同名子目录；文件名 `{notename}-{unique}.ext`；原样下载不压缩）。
  - 改动文件：`src/settings.ts`（接口与默认值新增 `timeFormat` / `saveImages`，面板新增输入框与开关）；`src/types.ts`（`ParsedArticle.publishedAt` 改为 Unix 秒）；`src/fetcher.ts`（`formatDateTime()` 支持 `YYYY MM DD ddd HH mm ss` 占位符）；`src/clipper.ts`（按设置格式化 published/created、按开关调度图片保存）；新增 `src/images.ts`（附件目录读取、稳定唯一文件名、原样下载、多图子目录、链接替换）；`tests/run.mjs`（新增 15 项）；`manifest.json` / `package.json` / `package-lock.json`（版本 0.0.6）。
  - 文档：顶部版本、2.2 输出示例、3.4 设置表、4.1 备份包名、项目结构、七、验证结果、八、已知限制同步更新。
  - 验证：`npm run build` 通过（`main.js` 25.6KB）；`npm test` 85 项全通过（新增 15 项）；备份包 `toutiao-clipper-v0.0.6.zip` 已生成并经解压校验。踩坑：`encodeURI()` 会把中文路径编码成 `%xx`，Obsidian 无法识别，改为只编码空格；时间占位符用单次正则替换，避免逐个 `replace` 互相污染。
- **v0.0.5**（2026-12-03）：作者字段追加头条认证信息。
  - 用户要求：文章能获取到时，若接口带认证信息，则 `author` 输出为「作者名， 认证：xxx」，示例：`经济观察报， 认证：《经济观察报》官方账号 头条精选作者`。
  - 改动文件：`src/types.ts`（新增 `ToutiaoUserAuthInfo`，`ToutiaoMediaUser` 与微头条 `user.info` 增加 `user_auth_info`）；`src/fetcher.ts`（新增 `readAuthText()` 兼容对象与 JSON 字符串两种接口结构，`auth_info` 为空时兜底 `other_auth`；新增 `buildAuthor()` 组装作者与认证，`fetchArticle()` 改用它）；`tests/run.mjs`（新增 6 项认证测试，含用户分享链接端到端验证）；`manifest.json` / `package.json` / `package-lock.json`（版本 0.0.5）。
  - 文档：顶部版本、2.2 输出示例与字段说明、4.1 备份包名、项目结构、七、验证结果（70 项 / 22.3KB）同步更新。
  - 验证：`npm run build` 通过（`main.js` 22.3KB）；`npm test` 70 项全通过（新增 6 项）；备份包 `toutiao-clipper-v0.0.5.zip` 已生成并经 Windows 解压校验。踩坑：`readAuthText()` 内不要用 `as typeof obj` 自引用断言，否则 tsc 报 `Property 'other_auth' does not exist on type 'never'`，改用显式类型别名 `AuthObj`。
- **v0.0.4**（2026-12-03）：调整 frontmatter 字段并升版本。
  - 用户要求：(1) 去除 `description` 字段；(2) `published` 显示准确日期和时间；(3) 新增 `created` 字段记录剪藏准确时间；(4) 版本更新到 0.0.4。
  - 改动文件：`src/clipper.ts`（删除 `description` 输出及 `firstSentence` 引用；`published` 直接输出完整时间字符串；新增 `created: <当前时间>`）；`src/fetcher.ts`（新增 `formatDateTime()`，统一输出北京时间 UTC+8 的 `YYYY-MM-DD HH:mm:ss`，`publishedAt` 由 ISO UTC 字符串改为该格式）；`tests/run.mjs`（新增 4 项 frontmatter 字段测试，端到端断言 `published` 格式）；`manifest.json` / `package.json` / `package-lock.json`（版本同步 0.0.4）。
  - 文档：顶部版本、2.2 输出示例与字段说明、4.1 备份包名、项目结构、七、验证结果（64 项 / 21.2KB）同步更新。
  - 验证：`npm run build` 通过（`main.js` 21.2KB）；`npm test` 64 项全通过（新增 4 项）；备份包 `toutiao-clipper-v0.0.4.zip` 已生成并经 Windows 解压校验。
- **v0.0.3**（2026-12-03）：新增安卓分享菜单「保存分享网页」入口；取消 Store 备份包。
  - 改动文件：新增 `src/share-menu.ts`（`MutationObserver` 监听手机端分享弹窗，识别到头条分享时注入菜单项，点击后关闭弹窗并将分享文本交给剪藏流程）；`main.ts`（移动端启动注入器、卸载时清理）；`tests/run.mjs`（新增 2 项带 `share_token` 的短链分享测试）
  - 文档：README 顶部版本、3.3 四种入口、4.1 仅保留 deflate 包、5.1 主路径、项目结构、验证数字、已知限制、维护规范（备份包改为单一 zip）；版本号同步 `manifest.json` / `package.json`
  - 验证：`npm run build` 通过；`npm test` 33 项全通过；zip 经 Windows 实际解压校验
  - 修复（同版本内增量，未升版本）：用户实测菜单仍未出现。对照 Share to Save 实际产物 `main.js` 定位两处根因——(1) 元素类型判断用了标准 `instanceof`，旧版 Obsidian 无法跨 window/realm，改成优先用 Obsidian 扩展的 `node.instanceOf(HTMLElement)`，标准 `instanceof` 兜底；(2) 原实现仅在标题区文本通过 `isToutiaoShare()` 时才注入按钮，标题文本被截短时会整项消失，改为**无条件注入菜单项**，分享文本多级兜底提取（标题项→标题区→弹窗全文），识别失败放到点击后提示。同时把匹配选择器从 `body > div.menu` 放宽为 `body > .menu`，并补一次启动时的存量弹窗扫描。仅重建 `main.js`（19KB），按要求未升版本、未打包。
  - 修复（同版本内增量，未升版本）：用户反馈打开 Obsidian 即弹出大量「头条剪藏失败」通知，且「标题+短链」分享无法解析。
    - 根因一：`vault.on('create')` / `vault.on('modify')` 自动监听在 Obsidian 打开/同步时对已有笔记反复触发。移除该自动剪藏入口及 `tryAutoClip()`，改为只在点击菜单/命令时显式处理；同步移除设置面板中失效的「自动剪藏分享笔记」开关，并把「从当前笔记」命令名简化。
    - 根因二：Obsidian `requestUrl` 自动跟随 302 后响应对象不暴露最终 URL（无 `url` 字段），原代码依赖 `resp.url` 提取 ID 导致「短链无法解析」。改为从跟随后的落地页 HTML 用 canonical / og:url 提取文章 ID（`src/parser.ts` 新增 `extractArticleIdFromHtml()`，`src/fetcher.ts` 重写 `resolveShortLink()`，保留 Location 手动跟随兜底）。
    - 文档：3.1 补充短链解析原理与「标题+短链」格式、3.3 改为三种显式入口并说明不再自动剪藏、设置表移除失效开关、5.2 备用路径、项目结构、验证数字（40 项）、已知限制同步更新。
    - 验证：`npm run build` 通过（`main.js` 18.4KB）；`npm test` 40 项全通过（新增 7 项：标题+短链识别、落地页 HTML 提取 ID 5 项）；端到端验证「标题+短链 → 提取 URL → 落地页 HTML 提取 ID → info 接口正文」链路通过。按要求未升版本、未打包。
  - 修复（同版本内增量，未升版本）：用户反馈设置里 category / tags 清空后剪藏失败，且浏览器能打开的链接在插件里「正文为空」。
    - 根因一：`buildFrontmatter()` 直接调用 `settings.category.trim()` / `settings.tags.split()`，旧配置升级或字段为 null/undefined 时抛 TypeError，导致整个剪藏流程中断。改为 `(settings.category ?? "").trim()` / `(settings.tags ?? "")` 空值容错。
    - 根因二：`fetchArticle()` 只从 info 接口的 `content` 字段取正文，该字段为空时直接抛错；但同一文章的正文在移动端文章页 `<script id="RENDER_DATA">` 的 `articleInfo.content` 中完整存在（实测确认）。新增多源兜底：`pickArticleHtml()` 依次尝试 `content / article_text / content_html / abstract`；info 无数据或正文仍为空时抓取 `m.toutiao.com/i{id}/` 页面 HTML，`extractArticleFromPage()` 解析 RENDER_DATA（URL 解码）→ `__INITIAL_STATE__` → 裸 `<p>` 段落三级回退，并连带恢复标题/作者/时间元数据。
    - 文档：项目结构与验证数字（53 项）同步更新；错误信息改为可操作提示（建议浏览器打开后复制长链重试）。
    - 验证：`npm run build` 通过（`main.js` 19.8KB）；`npm test` 53 项全通过（新增 13 项：设置空值容错 4 项、正文多源兜底 9 项）；端到端验证「info content 为空 → 文章页 RENDER_DATA 恢复标题/作者/正文 → Markdown」链路通过。按要求未升版本、未打包。
  - 修复（同版本内增量，未升版本）：用户分享微头条时提示「未抓取到正文：该内容可能是视频／微头条…」。
    - 根因：微头条（落地页 `/w/{id}/`，`biz_tag=微头条`）正文不在 info 接口顶层 `content`，而在 `data.thread.thread_base.rich_content`（带 `<br>`）/ `content`（纯文本）。原 `pickArticleHtml()` 只查顶层字段判为空，兜底又只抓 `m.toutiao.com/i{id}/` 图文页，仍无正文，于是误报。短链落地页 canonical 指向 `/w/{id}/`，原解析器也未显式支持该路径（此前靠页面里的长数字侥幸匹配）。
    - 改动文件：`src/types.ts`（新增 `ToutiaoThreadBase` 与 `thread` / `biz_tag` 字段）；`src/parser.ts`（`ID_PATTERNS` 与 canonical 正则纳入 `/w/{id}/`）；`src/fetcher.ts`（`pickArticleHtml()` 优先取 `thread.thread_base.rich_content`，纯文本 `content` 转义后转 `<p>` 段落；新增 `deriveTitle()` 对微头条取正文第一句；作者取 `thread_base.user.info.name`，时间取 `create_time`，来源链接改为 `/w/{id}/`，配图附在 Markdown 末尾）；`tests/run.mjs`（新增微头条 7 项测试，含真实分享文案端到端 stub 验证）。
    - 文档：七、验证结果（60 项、21.0KB、微头条端到端冒烟）、八、已知限制（微头条改为已支持）、项目结构与测试命令数字同步更新。
    - 验证：`npm run build` 通过（`main.js` 21.0KB）；`npm test` 60 项全通过（新增 7 项）；端到端验证「用户分享文案 → 短链 `/is/` → `/w/` 落地页 → info 嵌套正文 → Markdown」链路通过。按要求未升版本、未打包。
- **v0.0.2**（2026-12-03）：修复安卓系统分享未触发剪藏。
  - 改动文件：`src/parser.ts`（新增 `looksLikeShareText()` / `extractShareUrl()`，`isToutiaoShare()` 纳入口令特征）、`main.ts`（同时监听 `create` + `modify`、1.2 秒去抖 + 空内容最多重试 5 次、`handled` 去重、新增「从当前笔记」手动兜底命令）、`src/fetcher.ts`（短链自动跟随 + 失败时明确提示改用长链）
  - 文档：README 更新触发链路（3.3）、已知限制（八）、安装包名（4.1）；版本号同步 `manifest.json` / `package.json`
  - 验证：`npm run build` 通过；`npm test` 31 项全通过（较上版新增 4 项真实分享文本识别测试）
- **v0.0.1**（2026-12-03）：首个可用版本。实现头条链接解析、正文抓取、HTML→Markdown 转换、官方 Web Clipper 风格属性输出、三种触发入口、设置面板；并修复安卓 zip 解压异常（显式目录条目 + UTF-8 标志，附 Store 兜底包）。

---

## 十、增量维护规范（后续每次修改都遵循）

1. **版本号**：每修改一次，最小版本号 +1（`v0.0.x` → `v0.0.x+1`）。同步更新 `manifest.json`、`package.json`、本文件顶部「版本：**vX.Y.Z**」以及备份包文件名与包内顶层目录名。
2. **README 增量写入**：
   - 在本「九、版本与增量变更记录」最上方追加新版本条目，写明日期、改动文件、文档变更、验证结果；
   - 功能清单、安装方法、已知限制等章节按实际变化**增量更新**，旧条目不删除、不重写历史；
   - 验证数字（如测试项数）随实际结果同步更新。
3. **备份包**：每个版本只生成一个 deflate zip（不生成 Store 包），保留历史版本包用于回滚；新包必须显式包含目录条目并设置 UTF-8 标志。**正式包排除 `tests/` 目录**（插件运行不需要，测试留在源码仓库开发期使用）与 **`__pycache__/` / `*.pyc`**（Python 字节码缓存，插件运行无关）；`main.js`、`manifest.json`、`styles.css` 为必需，其余开发文件按需保留。
4. **验证**：每次修改后必须执行 `npm run build` 与 `npm test`，全部通过才打包交付。

---

## 十一、文件名规则设计说明（v1.0.19 定稿）

文件名方案从 v1.0.15 到 v1.0.19 反复调整过多轮。根因是把「同步工具安全约束」和「标点语义可读」塞进同一条正则管线，每遇到一个真实案例就加一条例外补丁。本章沉淀定稿的设计依据，**后续不再逐版本微调规则**，只在出现新平台硬性约束时按本章的分层结构增补。

### 11.1 双重长度上限与 180 字节的由来

- **字符上限**：设置项「笔记文件名最大长度」，默认 60，范围 10~120。
- **字节上限**：UTF-8 **180 字节**硬上限，与字符上限**先到者生效**。
- **180 的来历**：v1.0.15 定 50 字时按「50 字 × 3 字节 = 150 字节，留余量」取整而来；v1.0.18 默认提到 60 后，180 恰好等于 60 个中文字的 UTF-8 编码长度，开始真正生效。
- **常见误解澄清**：Windows `MAX_PATH=260` 按 **UTF-16 代码单元**计，中文只占 1 个单元，60 汉字离 260 很远——「防 Windows 路径超限」的说法不成立。180 真正保护的是 macOS APFS / Linux ext4 的 **255 字节单文件名上限**，以及坚果云等同步工具按字节计的长度限制，留约 75 字节余量。
- **结果**：纯中文最多 60 字，纯英文可达设置值（最多 120 字），中英混排按实际 UTF-8 字节数，先到者生效。设置面板与手册均已写明这一点。

### 11.2 成对符号的分类（固定分组，不再逐条增删）

- **首尾保留组**：`（）《》〈〉「」『』【】［］＜＞“”‘’＂＇`。首尾原样保留，中间也保留。v1.0.19 把中文弯引号与全角直引号从「首尾删」改回本组（推翻 v1.0.18 的决定），并补上原被白名单误删的中文尖括号 `〈〉`。
- **仅中间保留组**：`！？。，、；：…—～＃＊＋＝％＆` 等非成对符号。首尾剔除，中间保留——补句后第一句末尾的叹号变成中间符号，因此得以保留。
- 首尾清理只针对**非成对符号与空白**；原文单边符号（如 `＞标题＜`、只有开引号的 `“标题`）保持原样，**不主动补齐**——尊重原文用法。

### 11.3 截断与补全

- 触发条件：字符数超过上限，**或** UTF-8 字节数超过 180。
- 超长时以**半角 `...`** 收尾。
- `closingSuffixFor()` 扫描主体内未闭合的开符号，按嵌套逆序补全闭合符：`《（标题…` → `《（标题...）》`。
- `...` 与闭合符一起计入字符/字节预算，迭代收敛，保证结果同时不越字符上限与字节上限。
- 原则：**只对「插件自己造成的截断」负责**——未发生截断的原文单边符号不补齐。

### 11.4 清洗顺序（固定管线）

删网址/邮箱 → 删禁用半角标点 → 白名单过滤 → 空白折叠 → 截断（带 `...` 与闭合符）→ 首尾清理（非成对符号与空白）→ Windows 保留名加 `_` 前缀。补句场景改为「拼完整句子后统一清洗一次」，不再靠 `base = name` 绕过首尾清理。

### 11.5 已知残余限制

- 截断按码点，可能切断英文单词（不按词边界）。
- 设置范围 10~120，但纯中文受 180 字节限制实际最多 60 字——已在设置面板写明，不再改字节上限。
- 笔记名无剪藏前预览（用户明确不需要）；不满意需事后手动重命名。

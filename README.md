# 网页剪藏助手 · WB Web Clipper

版本：**v1.0.19**

把网页文章一键剪藏为 Markdown 笔记的 Obsidian 插件，安卓与桌面都能用。头条走移动端接口、知乎走登录票据通道、微信公众号与其它站点走通用正文提取；输出对齐 Obsidian 官方 Web Clipper 的 Article 模板（属性 + 干净正文 + 图片），离线可读、可编辑、可双链。

> **3 分钟上手与全部场景用法**：[使用手册.md](使用手册.md)
> **技术实现与历次更新记录**：[history.md](history.md)

## English

WB Web Clipper is an Obsidian plugin for saving web articles as clean Markdown notes on desktop and mobile. It supports arbitrary HTTP(S) URLs, system share sheets, Toutiao articles, Zhihu answers/articles/pins/questions, WeChat Official Account articles, and generic web pages. For script-rendered personal/academic homepages, it also extracts publications, profile, teaching, announcements, collaborators and keywords from bundled data. If article parsing fails, the shared text and link are still saved with an "auto-parse failed" note marker. Optional image downloading saves remote images into your vault with note-based filenames. An optional Zhihu `z_c0` login ticket can be stored locally to fetch protected content; it is never uploaded to third-party services. The plugin contains no telemetry, ads, or automatic updates.

---

## 网络使用、隐私与捐赠声明

上架 Obsidian 社区目录所需披露（依据官方 Developer policies）：

- **网络使用**：剪藏时会向你提供的网址发起 HTTP(S) 请求抓取正文与图片。具体远程服务：今日头条移动端接口（`m.toutiao.com`）、知乎网页（用于解析 SSR 数据）、微信公众号文章页（`mp.weixin.qq.com`）、以及你输入的任意其它网址；开启图片下载时，会从文章所在 CDN（如 `mmbiz.qpic.cn`、`toutiaoimg.com`）下载原图。
- **Cookie 与敏感数据**：知乎登录票据 `z_c0` 为**可选**，仅在设置中手动填入或主动执行「获取 Cookie」命令时读取，用于通过知乎验证（等同于账号登录态，请勿外泄）。票据只保存在本设备的 Obsidian 插件设置中，**不上传、不发送到任何第三方服务器**；随设置发往知乎 API 仅用于读取你指定链接的正文。
- **本地文件访问**：只在当前 Obsidian 库内新建/修改笔记与图片附件（写入你配置的保存目录和 Obsidian 附件目录），不访问库外的文件。
- **无遥测、无广告**：插件不含客户端遥测、统计上报、联网广告，也不自动安装/更新自身或依赖。
- **捐赠**：设置面板最上方「支持作者」仅展示一张**内嵌在插件代码中**的微信收款码图片，不含任何支付接口、跳转或上报；是否捐赠完全由用户决定，不影响任何功能。

---

## 它能做什么

- **任意网页 → 干净笔记**：头条文章/微头条/小视频（视频的文案会存进正文）、知乎回答/文章/想法/问题页、微信公众号、以及任何有服务端正文的网址；也能把浏览器里选中的一段正文直接写成笔记。
- **图片本地化**：可把正文里的网络图下载到库内（存到 Obsidian 附件目录 / 保存目录），并替换笔记中的外链；单图无序号、多图按 `-1/-2` 命名，文件名取笔记名。下载前弹窗可勾选、点缩略图放大、逐张改名（长名多行显示），下载中有进度提示。
- **长按/右键下载单图**：笔记里长按一张网络图，菜单里点「下载此图片」即可只存这一张。
- **安卓分享入口**：头条 / 知乎 App 分享到 Obsidian 即可剪藏，可开启「隐藏分享菜单」省掉一次点击。
- **剪贴板片段裁剪**：只剪藏网页里被你选中的那一段，按字符边界精准截取。
- **个人主页类 SPA 也能存**：对前端渲染、服务端只有空壳的个人主页（如学术主页），会从页面脚本里提取论文、个人信息、教学、公告、合作者、关键词等栏目，用页面自带中文标题排版。
- **解析失败也留内容**：网页正文抓取失败时不再报错中断，会把你分享的原始文本与链接存成笔记，并在正文顶部标注「自动解析失败」，方便你手动补全或反馈改进。

## 安装

**安卓 / 桌面通用**：解压 `wb-web-clipper-v1.0.19.zip`，把 `main.js`、`manifest.json`、`styles.css` 三个文件复制到：

```
<你的库目录>/.obsidian/plugins/wb-web-clipper/
```

然后 Obsidian → 设置 → 社区插件 → 打开社区插件 → 启用「WB Web Clipper」（中文名：网页剪藏助手）。

- 安卓需在「设置 → 关于 → 开发者模式」允许加载社区插件；列表不刷新时重启 Obsidian。
- 旧目录 `toutiao-clipper/` 建议停用，避免两个插件同时响应分享。
- 也可从源码构建：`npm install && npm run build && npm test`。

## 快速上手

1. **剪藏网址**：命令面板运行「剪藏网页文章（输入链接）」，粘贴网址即可。也可从剪贴板或当前笔记运行。
2. **安卓分享**：头条/知乎 App → 分享 → Obsidian → 选「保存到Obsidian笔记」（要图片就选带「下载图片」那项）。
3. **下载笔记里的图片**：打开笔记，点左侧 ribbon 的「下载当前笔记中的图片」，勾选后确认。
4. **知乎被安全验证拦住**：在设置里填一次 `z_c0`（登录票据），手机就能直接剪藏。获取方式见 [使用手册.md](使用手册.md) 场景 D；桌面可直接点设置里的「获取 Cookie」按钮。

## 设置速查

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 保存目录 | `剪藏` | 库内路径，支持多级；留空为库根 |
| 保存目录附带月份 | 关闭 | 实际目录追加 `-YYYY-MM` |
| 时间格式 | `YYYY-MM-DD HH:mm` | 属性 `published` / `created` 的格式 |
| 隐藏分享菜单 | 关闭 | 分享文章时直接剪藏、省一次点击 |
| 保存笔记图片到本地 | 关闭 | 仅在上项开启时可用；自动剪藏时下载正文图片 |
| 笔记文件名最大长度 | 60 | 字符上限 + 180 字节硬上限先到者生效；超长以 `...` 收尾并补全成对符号；网址/邮箱删除，半角禁用标点直删，成对符号首尾保留，emoji/装饰符号删除 |
| 剪藏后打开笔记 | 开启 | 完成后自动打开新笔记 |
| 写入 frontmatter | 开启 | author / published / created / source |
| 成功通知 | 开启 | 右上角提示 |
| 知乎 Cookie（z_c0） | 空 | 可选登录票据，支持粘贴整段 Cookie 自动提取；等同登录态请勿外泄 |
| 支持作者 | — | 展示内嵌的微信收款码，纯展示不影响功能 |

原文链接始终保留在 frontmatter 的 `source` 属性中；正文不再重复标题行与文末链接。

## 已知限制

- 不做自动剪藏：打开/同步笔记不会触发剪藏。
- 知乎风控升级为安全验证时，需有效 `z_c0`；兜底可在浏览器选中正文后分享。
- 微信外链图片在 Obsidian 内预览可能被防盗链替换，存到本地后正常；旧笔记的 `/640` 缩略图外链不自动迁移，重新下载即为原图。
- 纯脚本渲染的网页正文不一定能抓到；若抓取失败，会保存分享的原始文本并在笔记顶部标「自动解析失败」，可手动补全。个人主页类 SPA 的栏目提取依赖页面脚本里的数据结构，站点改版后可能需要适配。
- 已写出的笔记不随插件设置变化自动迁移，需重新剪藏或手动调整。

## 开发与分发

- 源码结构、关键技术决策、完整更新记录见 [history.md](history.md)。
- 分发协议：MIT（见 `LICENSE`）；插件包为 `wb-web-clipper-v1.0.19.zip`（可直接解压安装的精简包）。

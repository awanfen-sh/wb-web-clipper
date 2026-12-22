import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const root = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), "..");
const buildDir = path.join(root, "tests", ".build");
fs.mkdirSync(buildDir, { recursive: true });

async function loadTs(name) {
  const src = fs.readFileSync(path.join(root, "src", `${name}.ts`), "utf8");
  const { code } = await esbuild.transform(src, { loader: "ts", format: "esm", target: "es2019" });
  const out = path.join(buildDir, `${name}.mjs`);
  fs.writeFileSync(out, code);
  return import(pathToFileURL(out).href);
}

/** 加载依赖 obsidian 的模块：bundle 后把 obsidian 替换为本地 stub */
async function loadTsWithObsidianStub(name, opts = {}) {
  const { tag = "default", requestUrlCode, stubExtra = "" } = opts;
  // stubExtra 可能自带 Platform（如移动端测试），此时不要重复导出
  const platformStub = /export\s+const\s+Platform\b/.test(stubExtra)
    ? ""
    : "export const Platform = { isMobile: false };\n";
  const result = await esbuild.build({
    entryPoints: [path.join(root, "src", `${name}.ts`)],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    external: ["obsidian"],
  });
  const stubName = `obsidian_stub_${tag}.mjs`;
  const stub = path.join(buildDir, stubName);
  fs.writeFileSync(
    stub,
    "export class Notice { constructor(m){ this.message=m; (globalThis.__stubNotices ||= []).push(m); } setMessage(m){ this.message=m; (globalThis.__stubNotices ||= []).push(m); } hide(){} }\n" +
      "export const normalizePath = p => p;\n" +
      "export class TFile {}\n" +
      "export class App {}\n" +
      "export class Modal { constructor(app){ this.app=app; const mk=()=>({ children:[], style:{}, attrs:{}, setAttribute(k,v){this.attrs[k]=v}, setCssStyles(s){this.style={...(this.style||{}),...s}}, classList:{add(){},remove(){},contains(){return false}}, empty(){this.children=[]}, createEl(tag,opts){const c=mk(); c.tag=tag; c.opts=opts; this.children.push(c); return c}, createDiv(opts){return this.createEl('div',opts)}, createSpan(opts){return this.createEl('span',opts)} }); this.contentEl = globalThis.__makeContentEl ? globalThis.__makeContentEl() : mk(); globalThis.__lastModal=this; } open(){ globalThis.__modalOpened=(globalThis.__modalOpened||0)+1; this.onOpen(); } close(){ this.onClose(); } }\n" +
      platformStub +
      "export class PluginSettingTab { constructor(){} }\n" +
      "export class Setting { constructor(){ (globalThis.__settingRows ||= []).push(this); } setName(n){this.name=n;return this} setDesc(d){this.desc=d;return this} addText(cb){ const c={setPlaceholder(){return this},setValue(v){this.value=v;return this},onChange(){return this},inputEl:{style:{}}}; cb(c); this.text=c; return this} addToggle(cb){ const c={setValue(){return this},setDisabled(){return this},onChange(){return this}}; cb(c); this.toggle=c; return this} addButton(cb){ const c={setButtonText(t){this.text=t;return this},setCta(){return this},setTooltip(){return this},onClick(fn){this.click=fn;return this}}; cb(c); this.button=c; return this} addTextArea(cb){ const c={setPlaceholder(){return this},setValue(v){this.value=v;return this},onChange(){return this},inputEl:{style:{},rows:0}}; cb(c); this.textArea=c; return this} }\n" +
      (requestUrlCode || "export const requestUrl = async () => ({status:200, text:'', headers:{}});\n") +
      stubExtra
  );
  const code = result.outputFiles[0].text.replace(
    /from\s+["']obsidian["']/g,
    `from "./${stubName}"`
  );
  const out = path.join(buildDir, `${name}_stub_${tag}.mjs`);
  fs.writeFileSync(out, code);
  return import(pathToFileURL(out).href);
}

const { extractArticleId, extractArticleIdFromHtml, isToutiaoShare, isZhihuUrl, isSupportedShare, isPlainTextClip, hasWebUrl, extractZhihuTarget, extractFirstUrl, looksLikeShareText, extractShareUrl } = await loadTs("parser");
const { htmlToMarkdown, wechatOriginalImageUrl, toutiaoOriginalImageUrl, imageDownloadCandidates } = await loadTs("converter");
const { narrowMarkdownByClipboard } = await loadTs("clipboard-match");
const { readClipboardText, writeClipboardText, isUrlOnlyClipboard } = await loadTs("clipboard");
const { buildFilename, firstSentence, uniquePath } = await loadTs("filename");
const { buildFrontmatter, buildNoteContent, shouldDownloadImages, notifySuccess } = await loadTsWithObsidianStub("clipper");
const { pickArticleHtml, extractArticleFromPage, extractTitleFromPage, deriveTitle, formatDateTime, buildAuthor, isVideoShell, titleFirstSentence } = await loadTsWithObsidianStub("fetcher");
const { DEFAULT_SETTINGS, migrateLegacySettings, resolveSaveFolder } = await loadTsWithObsidianStub("settings", { tag: "settings" });
const { ToutiaoClipperSettingTab: SettingTabForTest } = await loadTsWithObsidianStub("settings", { tag: "settings-ui" });
const { DonateModal, donateImageSrc, buildQrFilename, dataUriToBytes } = await loadTsWithObsidianStub("donate-modal", { tag: "donate" });
const { fetchZhihuCookieViaWebviewer } = await loadTsWithObsidianStub("zhihu-cookie", { tag: "zhihu-cookie" });
const { uniqueCode, imageExtension, buildImageFilename, getAttachmentFolder, resolveImageFolder, clampImageNameLength, truncateImageStem, defaultImageStem, resolveImageStem } = await loadTsWithObsidianStub("images", { tag: "images" });

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (e) {
    console.error(`  FAIL  ${name}\n        ${e.message}`);
    process.exitCode = 1;
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (e) {
    console.error(`  FAIL  ${name}\n        ${e.message}`);
    process.exitCode = 1;
  }
}

console.log("\n[1] 链接解析");
check("article 链接", () => assert.equal(extractArticleId("https://www.toutiao.com/article/7626372435536871962/"), "7626372435536871962"));
check("i 链接", () => assert.equal(extractArticleId("https://www.toutiao.com/i7626372435536871962/"), "7626372435536871962"));
check("m/group 链接", () => assert.equal(extractArticleId("https://m.toutiao.com/group/7626372435536871962/"), "7626372435536871962"));
check("分享文本内嵌链接", () => assert.equal(extractArticleId("看看这篇 https://m.toutiao.com/i7626372435536871962/ 很有意思"), "7626372435536871962"));
check("纯 ID", () => assert.equal(extractArticleId("7626372435536871962"), "7626372435536871962"));
check("无关文本返回 null", () => assert.equal(extractArticleId("https://example.com/abc"), null));
check("分享识别", () => assert.equal(isToutiaoShare("分享 https://www.toutiao.com/article/7626372435536871962/"), true));
check("非分享识别", () => assert.equal(isToutiaoShare("今天天气不错"), false));
check("URL 提取去尾标点", () => assert.equal(extractFirstUrl("看 https://m.toutiao.com/i7626372435536871962/。"), "https://m.toutiao.com/i7626372435536871962/"));

// 截图中的真实头条系统分享文本（短链 + 口令）
const realShare = `变。…】
点击链接打开👉 https://m.toutiao.com/is/2y_MJZlfwQ/ 2y_MJZlfwQ
:5pm eRk:/ q@e.0x
复制此条消息，打开「今日头条APP」或「今日头条极速版APP」后直接查看~`;
check("真实分享文本识别为头条分享", () => assert.equal(isToutiaoShare(realShare), true));
check("真实分享文本口令特征", () => assert.equal(looksLikeShareText(realShare), true));
check("真实分享文本提取短链", () =>
  assert.equal(extractShareUrl(realShare), "https://m.toutiao.com/is/2y_MJZlfwQ/"));
check("普通写作不被误判为分享", () => assert.equal(looksLikeShareText("今天写了一篇关于头条的文章，感想很多。"), false));

// 新截图中的分享文本（短链带 share_token 查询参数）
const tokenShare = "和人打交道，最大的麻烦不是对方蠢，而是他会用一套自洽且扭曲的逻辑。 https://m.toutiao.com/is/Y1bcRsuwKVE/?share_token=93aa57d0-4302-4110-ba03-ae4e065be073";
check("带 share_token 的短链分享识别", () => assert.equal(isToutiaoShare(tokenShare), true));
check("带 share_token 的短链完整提取", () =>
  assert.equal(extractShareUrl(tokenShare), "https://m.toutiao.com/is/Y1bcRsuwKVE/?share_token=93aa57d0-4302-4110-ba03-ae4e065be073"));

// 本次用户分享格式：标题紧接短链（无空格），带 share_token
const titlePlusShort = "如何培养强悍的分析能力？（深度好文，建议收藏）https://m.toutiao.com/is/zTgHnmsu6ts/?share_token=f0adfa92-8487-471c-97a9-e6df50bc9b4f";
check("标题+短链（无空格）识别为头条分享", () => assert.equal(isToutiaoShare(titlePlusShort), true));
check("标题+短链提取完整 URL", () =>
  assert.equal(extractShareUrl(titlePlusShort), "https://m.toutiao.com/is/zTgHnmsu6ts/?share_token=f0adfa92-8487-471c-97a9-e6df50bc9b4f"));

console.log("\n[1b] 短链落地页 HTML 提取 ID（关键修复）");
check("canonical 链接提取 ID", () =>
  assert.equal(extractArticleIdFromHtml('<link rel="canonical" href="https://www.toutiao.com/article/7626372435536871962/">'), "7626372435536871962"));
check("og:url 提取 ID", () =>
  assert.equal(extractArticleIdFromHtml('<meta property="og:url" content="https://www.toutiao.com/article/7626372435536871962/">'), "7626372435536871962"));
check("转义斜杠的 HTML 提取 ID", () =>
  assert.equal(extractArticleIdFromHtml('href="https:\\/\\/www.toutiao.com\\/article\\/7626372435536871962\\/"'), "7626372435536871962"));
check("真实落地页 HTML 提取 ID", () => {
  const html = '<html><head><link rel="canonical" href="https://www.toutiao.com/article/7626372435536871962/"><meta property="og:url" content="https://www.toutiao.com/article/7626372435536871962/"></head><body>正文</body></html>';
  assert.equal(extractArticleIdFromHtml(html), "7626372435536871962");
});
check("普通 HTML 无 ID 返回 null", () => assert.equal(extractArticleIdFromHtml("<html><body>无链接</body></html>"), null));

console.log("\n[2] HTML → Markdown");
check("段落与空行", () => assert.equal(htmlToMarkdown("<p>第一段</p><p>第二段</p>"), "第一段\n\n第二段"));
check("标题层级", () => assert.equal(htmlToMarkdown("<h1 class=pgc-h-forward-slash>总结</h1><p>正文</p>"), "# 总结\n\n正文"));
check("加粗与强调", () => assert.equal(htmlToMarkdown("<p><strong>重要</strong>与<em>次要</em></p>"), "**重要**与*次要*"));
check("有序列表", () => assert.equal(htmlToMarkdown("<ol><li>甲</li><li>乙</li></ol>"), "1. 甲\n2. 乙"));
check("无序列表", () => assert.equal(htmlToMarkdown("<ul><li>甲</li><li>乙</li></ul>"), "- 甲\n- 乙"));
check("hr 与引用", () => assert.equal(htmlToMarkdown("<p>上</p><hr><blockquote><p>引用</p></blockquote>"), "上\n\n---\n\n> 引用"));
check("图片保留外链", () => {
  const md = htmlToMarkdown('<div class="pgc-img"><img src="https://img.example/a.png" alt="插图"></div>');
  assert.equal(md, "![插图](https://img.example/a.png)");
});
check("知乎懒加载占位 SVG 丢弃，真实图优先取 data-original 原图", () => {
  const html =
    "<p>正文</p>" +
    '<noscript><img src="https://img.example/thumb.jpg" data-original="https://img.example/origin.jpg"></noscript>' +
    '<img src="data:image/svg+xml;utf8,&lt;svg&gt;&lt;/svg&gt;" data-original="https://img.example/origin.jpg">';
  const md = htmlToMarkdown(html);
  assert.ok(md.includes("![](https://img.example/origin.jpg)"), "应保留真实原图");
  assert.ok(!md.includes("data:image"), "占位 SVG 不应进入正文");
  assert.equal((md.match(/!\[/g) || []).length, 1, "同一张图不应重复出现两次");
});
check("内嵌视频保留播放链接（v1.0.18）", () => {
  // 微信 iframe data-src 里的 & 是 &amp; 转义，必须解码成可点的链接
  const wx = htmlToMarkdown('<section><iframe class="video_iframe" data-src="https://mp.weixin.qq.com/mp/readtemplate?t=pages/video_player_tmpl&amp;action=mpvideo&amp;vid=wxv_123"></iframe></section>');
  assert.ok(wx.includes("[▶ 播放视频](https://mp.weixin.qq.com/mp/readtemplate?t=pages/video_player_tmpl&action=mpvideo&vid=wxv_123)"), `微信视频链接应保留并解码：${wx}`);
  const vid = htmlToMarkdown('<p>看视频</p><video src="https://cdn.example/v.mp4"></video>');
  assert.ok(vid.includes("[▶ 播放视频](https://cdn.example/v.mp4)"), `video 链接应保留：${vid}`);
  assert.ok(!wx.includes("iframe") && !wx.includes("data-src"), "不应残留标签属性");
});
check("HTML 实体解码", () => assert.equal(htmlToMarkdown("<p>甲&nbsp;乙 &amp; 丙</p>"), "甲 乙 & 丙"));
check("乘号等命名实体解码（&times; 不得原样残留）", () => {
  const md = htmlToMarkdown("<p>3 &times; 4 &mdash; 5 &hellip;</p>");
  assert.equal(md, "3 × 4 — 5 …");
});
check("真实头条正文片段", () => {
  const md = htmlToMarkdown('<p data-track="27">最近打开 <strong>DeepSeek</strong>。</p><h1 class="pgc-h-forward-slash">总结</h1><ol><li>第一</li></ol><div class="pgc-img"><img src="https://p3-sign.toutiaoimg.com/a.png"></div>');
  assert.ok(md.includes("**DeepSeek**"));
  assert.ok(md.includes("# 总结"));
  assert.ok(md.includes("1. 第一"));
  assert.ok(md.includes("![](https://p3-sign.toutiaoimg.com/a.png)"));
});
check("空输入", () => assert.equal(htmlToMarkdown(""), ""));
// v1.0.11：<pre> 代码块保留缩进/换行，转成 ``` 围栏
check("<pre> 代码块：多行缩进原样保留、转成围栏", () => {
  const md = htmlToMarkdown("<p>用法</p><pre><code>def add(a, b):\n    return a + b</code></pre>");
  assert.ok(md.includes("```\ndef add(a, b):\n    return a + b\n```"), "缩进与换行必须原样保留，实际：" + JSON.stringify(md));
  assert.ok(md.includes("用法"));
});
check("<pre> 代码块：language class 作为围栏语言、实体解码、<br> 转换行", () => {
  const md = htmlToMarkdown('<pre><code class="language-js">if (a &lt; b) {\n  go();<br>}</code></pre>');
  assert.ok(md.includes("```js\nif (a < b) {\n  go();\n}\n```"), "实际：" + JSON.stringify(md));
});
check("<pre> 代码块：含连续反引号时换用 ~~~~ 围栏", () => {
  const md = htmlToMarkdown("<pre><code>echo ```\nsecond</code></pre>");
  assert.ok(md.includes("~~~~\necho ```\nsecond\n~~~~"), "实际：" + JSON.stringify(md));
});
check("<pre> 代码块：无 <code> 包裹也能识别", () => {
  const md = htmlToMarkdown("<pre>line one\n  line two</pre>");
  assert.ok(md.includes("```\nline one\n  line two\n```"), "实际：" + JSON.stringify(md));
});
check("<pre> 代码块：inline 标记不被二次解析", () => {
  const md = htmlToMarkdown("<pre><code>**not bold** &amp; `not code`</code></pre>");
  assert.ok(md.includes("```\n**not bold** & `not code`\n```"), "代码块内文本不应被 markdown 化，实际：" + JSON.stringify(md));
});
// v1.0.6：微信正文图片默认给 /640 缩略图，归一化到 /0 原图
check("微信图片URL：/640 缩略图归一化为 /0 原图、保留 query", () => {
  assert.equal(
    wechatOriginalImageUrl("https://mmbiz.qpic.cn/mmbiz_jpg/AAA/640?wx_fmt=jpeg&from=appmsg"),
    "https://mmbiz.qpic.cn/mmbiz_jpg/AAA/0?wx_fmt=jpeg&from=appmsg"
  );
  assert.equal(
    wechatOriginalImageUrl("https://mmbiz.qpic.cn/sz_mmbiz_png/BBB/132?wx_fmt=png"),
    "https://mmbiz.qpic.cn/sz_mmbiz_png/BBB/0?wx_fmt=png"
  );
});
check("微信URL归一化：已是 /0 不变、非微信域名不变、http 微信也归一化", () => {
  const orig = "https://mmbiz.qpic.cn/mmbiz_jpg/AAA/0?wx_fmt=jpeg";
  assert.equal(wechatOriginalImageUrl(orig), orig, "/0 原图不变");
  assert.equal(wechatOriginalImageUrl("https://x.com/a/640?x=1"), "https://x.com/a/640?x=1", "非微信不动");
  assert.equal(
    wechatOriginalImageUrl("http://mmbiz.qpic.cn/mmbiz_jpg/AAA/640?wx_fmt=jpeg"),
    "http://mmbiz.qpic.cn/mmbiz_jpg/AAA/0?wx_fmt=jpeg",
    "http 微信也归一化"
  );
});
// v1.0.14：头条 ~tplv-* 缩放模板归一化到原图，保留 query 签名
check("头条图片URL：~tplv 缩放模板归一化为 ~tplv-obj.image、保留签名 query", () => {
  const src = "https://p3-sign.toutiaoimg.com/tos-cn-i-ezhpy3drpa/9a85fd~tplv-shrink:1024:1536.jpeg?_iz=97245&x-signature=abc%3D";
  assert.equal(
    toutiaoOriginalImageUrl(src),
    "https://p3-sign.toutiaoimg.com/tos-cn-i-ezhpy3drpa/9a85fd~tplv-obj.image?_iz=97245&x-signature=abc%3D"
  );
  assert.equal(
    toutiaoOriginalImageUrl("https://p6-sign.toutiaoimg.com/x/y~tplv-tt-post:640:360.jpeg?z=1"),
    "https://p6-sign.toutiaoimg.com/x/y~tplv-obj.image?z=1"
  );
});
check("头条归一化：非头条域名/无 tplv/其他站点不受影响", () => {
  assert.equal(toutiaoOriginalImageUrl("https://x.com/a~tplv-shrink:1:1.jpeg"), "https://x.com/a~tplv-shrink:1:1.jpeg", "非头条不动");
  const plain = "https://p3.toutiaoimg.com/x/y.jpg?q=1";
  assert.equal(toutiaoOriginalImageUrl(plain), plain, "无 tplv 模板不变");
});
check("图片下载候选：头条原图优先、失败回退原 URL；微信沿用 /0 原图", () => {
  const tt = "https://p3-sign.toutiaoimg.com/x/y~tplv-shrink:1024:1536.jpeg?sig=1";
  assert.deepEqual(imageDownloadCandidates(tt), [
    "https://p3-sign.toutiaoimg.com/x/y~tplv-obj.image?sig=1",
    tt,
  ], "头条：原图在前，原 URL 兜底");
  const wx = "https://mmbiz.qpic.cn/a/b/640?x=1";
  assert.deepEqual(imageDownloadCandidates(wx), ["https://mmbiz.qpic.cn/a/b/0?x=1"], "微信单一 /0 原图");
  assert.deepEqual(imageDownloadCandidates("https://x.com/a.jpg"), ["https://x.com/a.jpg"], "其它站点原 URL");
});
check("converter 正文 img 用 /640 时提取为 /0 原图", () => {
  const md = htmlToMarkdown('<p>正文</p><p><img data-src="https://mmbiz.qpic.cn/sz_mmbiz_png/AAAA/640?wx_fmt=png&amp;from=appmsg"></p>');
  assert.match(md, /!\[\]\(https:\/\/mmbiz\.qpic\.cn\/sz_mmbiz_png\/AAAA\/0\?wx_fmt=png&from=appmsg\)/);
  assert.ok(!md.includes("/640"), "正文外链不应再指向缩略图");
});

console.log("\n[3] 文件名规则");
check("标题优先", () => assert.equal(buildFilename("如何剪藏文章", "正文第一句。"), "如何剪藏文章"));
check("无标题用首句（末尾句号作为非成对符号剔除）", () => assert.equal(buildFilename("", "今天天气不错，适合出门。后文"), "今天天气不错，适合出门"));
check("标点全角替换保住原文样子，末尾非成对符号剔除", () => {
  assert.equal(buildFilename("如何正确炸好一盘花生米：原理、实操、火候、细节，一篇讲透，", "正文"), "如何正确炸好一盘花生米：原理、实操、火候、细节，一篇讲透");
  assert.equal(buildFilename("标题。！？", "正文"), "标题", "末尾连续标点剔除");
  assert.equal(buildFilename("Hello, world!", "正文"), "Hello, world", "半角叹号改全角后作为非成对符号剔除");
  assert.equal(buildFilename("-标题-.", "正文"), "标题", "首尾 ASCII 标点删掉");
  assert.equal(buildFilename("《标题》", "正文"), "《标题》", "首尾全角书名号保留");
});
check("禁用半角标点直接删除（坚果云/NTFS 安全），成对全角符号保留", () => {
  assert.equal(buildFilename("标题(上)", "正文"), "标题上", "半角圆括号直删");
  assert.equal(buildFilename("《标题》测试", "正文"), "《标题》测试", "全角书名号保留");
  assert.equal(buildFilename('"引号"包裹', "正文"), "引号包裹", "半角直引号直删");
  assert.equal(buildFilename("「书名号」和『双』", "正文"), "「书名号」和『双』", "直角引号保留");
  assert.equal(buildFilename("[方括号]与#标签", "正文"), "方括号与标签", "方括号/# 直删，避免 Obsidian 链接语法");
  assert.equal(buildFilename("据'报道'，<事件>（详情）", "正文"), "据报道，事件（详情）", "半角单引号/尖括号直删，全角括号/中文逗号保留");
});
check("短文件名（<5 码点）用正文句子补全，不重复首句", () => {
  const md = "今天天气不错，适合出门散步。后文还有很多内容值得读。";
  const name = buildFilename("短", md);
  assert.ok(Array.from(name).length >= 5, `补全后应≥5字符：${name}`);
  assert.ok(name.includes("今天天气不错"), `应含正文句子：${name}`);
  // 标题本身就是第一句（且<5字）时，跳过首句只补第二句，不重复
  const md2 = "你好世界。后文还有很多内容值得读下去。";
  const name2 = buildFilename("你好世界", md2);
  assert.ok(name2.includes("后文还有很多内容"), `应补第二句：${name2}`);
  assert.equal((name2.match(/你好世界/g) || []).length, 1, "首句不应重复");
  // 正文句子太短（占位文字）时不补
  assert.equal(buildFilename("短", "正文"), "短", "无有效句子时保留原标题");
});
check("首尾非成对符号循环剔除，成对符号按类型保留", () => {
  // 末尾多个非成对符号应连续剔除
  assert.equal(buildFilename("标题！！！？", "正文"), "标题", "末尾连续非成对符号全删");
  assert.equal(buildFilename("……标题——", "正文"), "标题", "首尾非成对符号都删");
  assert.equal(buildFilename("，、；：标题。！", "正文"), "标题", "中文标点非成对，首尾都删");
  // 成对符号按类型保留（即使实际未配对，也不逐字符核对）
  assert.equal(buildFilename("《标题》", "正文"), "《标题》", "书名号保留");
  assert.equal(buildFilename("（标题）", "正文"), "（标题）", "圆括号保留");
  assert.equal(buildFilename("「标题」", "正文"), "「标题」", "直角引号保留");
  assert.equal(buildFilename("【标题】", "正文"), "【标题】", "方括号保留");
  assert.equal(buildFilename("＞标题＜", "正文"), "＞标题＜", "成对尖括号按类型保留，不校验配对");
  // 中间的成对/非成对符号都不动
  assert.equal(buildFilename("如何？评价《这本书》", "正文"), "如何？评价《这本书》", "句中符号保留");
});
check("坚果云安全：斜杠直删、首尾空格剔除（v1.0.18）", () => {
  const n = buildFilename("十几个聚合搜索，还有 2GB/s 的 IDM ！", "");
  assert.equal(n, "十几个聚合搜索，还有 2GBs 的 IDM", "半角斜杠直删、句末叹号与尾随空格都清掉");
  assert.ok(!/[\\/:*?"<>|]/.test(n), "不得含坚果云禁用符号");
  assert.ok(!/\s$/.test(n), "不得以空格结尾");
  assert.equal(buildFilename("  标题  ", ""), "标题", "首尾空格剔除");
});
check("叹号首尾删、引号首尾保留（v1.0.19）", () => {
  assert.equal(buildFilename("！标题！", ""), "标题", "首尾叹号删");
  assert.equal(buildFilename("“标题”", ""), "“标题”", "首尾中文弯引号保留");
  assert.equal(buildFilename("‘标题’", ""), "‘标题’", "首尾单弯引号保留");
  assert.equal(buildFilename("＂标题＂", ""), "＂标题＂", "首尾全角直引号保留");
  assert.equal(buildFilename("笑不活了！再见", ""), "笑不活了！再见", "中间叹号保留");
  assert.equal(buildFilename('他说“我爸是我爸”走了', ""), '他说“我爸是我爸”走了', "中间中文弯引号保留");
  assert.equal(buildFilename("《标题", ""), "《标题", "原文单边符号保持原样，不补齐");
  // 补句场景：第一句末尾叹号因补句变成中间符号，应保留
  const md = "笑不活了！银行柜员让我去公证处开“我爸是我爸”，我当场把她问懵了。";
  const name = buildFilename("笑不活了！", md);
  assert.ok(name.includes("笑不活了！"), `补句后第一句末尾叹号应保留：${name}`);
  assert.ok(name.includes("“我爸是我爸”"), `中间引号应保留：${name}`);
});
check("emoji 与装饰符号删除，不留占位", () => {
  assert.equal(buildFilename("重要★更新→✅", "正文"), "重要更新", "★/→/✅ 删除");
});
check("Windows 保留设备名加下划线前缀", () => {
  assert.equal(buildFilename("CON", "正文"), "_CON");
  assert.equal(buildFilename("com1", "正文"), "_com1");
  assert.equal(buildFilename("普通名字", "正文"), "普通名字");
});
check("UTF-8 字节硬上限 180（中文约 60 字），字符上限优先（v1.0.19：... 收尾）", () => {
  const n120 = buildFilename("汉".repeat(100), "正文", 120);
  assert.ok(n120.endsWith("..."), "120 设置下超长以 ... 收尾");
  assert.ok(Array.from(n120).length <= 120 && Buffer.byteLength(n120) <= 180, "不越过任一上限");
  const n60 = buildFilename("汉".repeat(65), "正文");
  assert.equal(n60, "汉".repeat(57) + "...", "默认 60 字符上限：57 字 + ...");
});
check("截断以半角 ... 收尾并补齐未闭合的成对符号（v1.0.19）", () => {
  const cpLen = (s) => Array.from(s).length;
  // 双层嵌套：书名号 + 圆括号，闭合顺序必须为 ）》
  const nested = buildFilename("《（" + "笑".repeat(100), "正文");
  assert.ok(nested.endsWith("...）》"), `嵌套闭合顺序错误：${nested}`);
  assert.ok(cpLen(nested) <= 60 && Buffer.byteLength(nested) <= 180, "嵌套截断不越上限");
  // 引号截断：补中文弯引号
  const quoted = buildFilename("“" + "笑".repeat(100), "正文");
  assert.ok(quoted.endsWith("...”"), `引号闭合错误：${quoted}`);
  // 尖括号 〈〉 首尾保留（原被白名单误删）
  assert.equal(buildFilename("〈标题〉", "正文"), "〈标题〉", "中文尖括号保留");
  // 原文单边不补齐；截断才补齐
  assert.equal(buildFilename("《标题", "正文"), "《标题", "原文单边保持");
  assert.equal(buildFilename("标题》", "正文"), "标题》", "原文单边保持");
});
check("删除网址与邮箱整段（不留逗号占位）", () => {
  assert.equal(buildFilename("教程 https://a.com/b 总结", "正文"), "教程 总结");
  assert.equal(buildFilename("联系 a@b.com 我们", "正文"), "联系 我们");
  assert.equal(buildFilename("见 www.example.com 详情", "正文"), "见 详情");
  assert.equal(buildFilename("看这里https://a.com这篇文章", "正文"), "看这里这篇文章");
});
check("合法字符集保留：- _ . , 中文逗号与顿号、", () => {
  assert.equal(buildFilename("WorkBuddy必装12个技能", "正文"), "WorkBuddy必装12个技能");
  assert.equal(buildFilename("a_b-c.d", "正文"), "a_b-c.d");
  assert.equal(buildFilename("标题,v1.2_最终版", "正文"), "标题,v1.2_最终版");
  assert.equal(buildFilename("原理、实操、火候", "正文"), "原理、实操、火候", "顿号属合法字符，保留");
});
check("截断后落在 ASCII 标点/空格上再清理首尾，... 收尾", () => {
  const name = "汉".repeat(59) + "-后文";
  assert.equal(buildFilename(name, "正文"), "汉".repeat(57) + "...", "截断后清掉尾部连字符，以 ... 收尾");
});
check("禁用符号直接删除，空白/非法字符清理", () => {
  assert.equal(buildFilename('a/b:c*d?e"f<g>h|i', "正文"), "abcdefghi");
  assert.equal(buildFilename("哈哈！！！/// Western", "正文"), "哈哈！！！ Western", "半角斜杠直删，全角叹号在中间保留");
  assert.equal(buildFilename("a\u0000b✅c", "正文"), "abc", "控制字符和 emoji 删除");
});
check("60 汉字截断（57 字 + ...）", () => {
  const n = "汉".repeat(65);
  assert.equal(buildFilename(n, "正文"), "汉".repeat(57) + "...");
});
check("英文按码点截断到60（57 字符 + ...）", () => assert.equal(buildFilename("a".repeat(70), "正文"), "a".repeat(57) + "..."));
check("buildFilename 可按设置值截断", () => {
  assert.equal(buildFilename("汉".repeat(65), "正文", 20), "汉".repeat(17) + "...");
  assert.equal(buildFilename("汉".repeat(65), "正文", 5), "汉".repeat(57) + "...", "非法长度回退默认 60");
});
check("空白折叠", () => assert.equal(buildFilename("  多个   空格 \n 标题  ", "正文"), "多个 空格 标题"));
check("首句提取", () => assert.equal(firstSentence("**重点**是这件事。后面还有很多内容。"), "重点是这件事。"));
check("唯一路径冲突", () => {
  const exists = new Set(["头条剪藏/甲.md", "头条剪藏/甲 (1).md"]);
  assert.equal(uniquePath((p) => exists.has(p), "头条剪藏", "甲"), "头条剪藏/甲 (2).md");
});

console.log("\n[4] 设置空值容错");
const testArticle = {
  id: "7626372435536871962",
  title: "测试文章",
  markdown: "正文内容。",
  author: "作者",
  sourceName: "今日头条",
  publishedAt: 1767225600, // 北京时间 2026-01-01 08:00:00
  sourceUrl: "https://www.toutiao.com/article/7626372435536871962/",
  wordCount: 4,
};
const baseSettings = {
  saveFolder: "剪藏",
  timeFormat: "YYYY-MM-DD HH:mm",
  saveImages: false,
  openAfterClip: true,
  folderWithMonth: false,
  addFrontmatter: true,
  showNotice: true,
};
check("剪贴板裁剪的笔记顶部标注来源，通知也带剪裁标记", () => {
  const note = buildNoteContent(testArticle, "测试文章", baseSettings, true);
  assert.ok(note.includes("[!info] 内容来自剪裁"), "笔记应标注来自剪裁");
  assert.ok(note.includes("并非整篇文章"));
  const plain = buildNoteContent(testArticle, "测试文章", baseSettings, false);
  assert.ok(!plain.includes("[!info] 内容来自剪裁"), "非裁剪不标注");
  globalThis.__stubNotices = [];
  notifySuccess({ ...baseSettings, showNotice: true }, "测试文章", false, true);
  assert.ok(globalThis.__stubNotices.some((n) => /剪裁片段/.test(n)), "通知标注剪裁片段");
});
check("frontmatter 不再输出 category/tags 属性", () => {
  const note = buildNoteContent(testArticle, "测试文章", {
    ...baseSettings,
    // 旧配置残留字段也应被忽略
    category: "Clippings",
    tags: "clippings, 头条",
  });
  assert.ok(!note.includes("category:"));
  assert.ok(!note.includes("tags:"));
  assert.ok(note.includes("author:"));
  assert.ok(note.includes("正文内容"));
});
check("category/tags 为 null 也不崩溃", () => {
  const note = buildNoteContent(testArticle, "测试文章", {
    ...baseSettings,
    category: null,
    tags: null,
  });
  assert.ok(note.includes("---"));
  assert.ok(note.includes("正文内容"));
});
check("设置字段缺失不崩溃", () => {
  const note = buildNoteContent(testArticle, "测试文章", {
    saveFolder: "",
    addFrontmatter: true,
  });
  assert.ok(note.includes("---"));
  assert.ok(note.includes("正文内容"));
});
check("frontmatter 关闭时不输出属性", () => {
  const note = buildNoteContent(testArticle, "测试文章", {
    ...baseSettings,
    addFrontmatter: false,
  });
  assert.ok(!note.startsWith("---"));
});
check("正文前固定插入一个空行（frontmatter 与正文分隔）", () => {
  const note = buildNoteContent(testArticle, "测试文章", baseSettings);
  assert.match(note, /^---\n[\s\S]*?\n---\n\n正文内容/);
});
console.log("\n[4b] frontmatter 字段：去除 description / 时间格式可配置 / 新增 created");
check("不再输出 description 字段", () => {
  const note = buildNoteContent(testArticle, "测试文章", baseSettings);
  assert.ok(!note.includes("description:"));
});
check("published 按默认时间格式输出（中间单空格）", () => {
  const note = buildNoteContent(testArticle, "测试文章", baseSettings);
  assert.ok(note.includes("published: 2026-01-01 08:00"));
  assert.ok(!note.includes("2026-01-01  08:00"));
});
check("created 按默认格式输出（中间单空格）", () => {
  const note = buildNoteContent(testArticle, "测试文章", baseSettings);
  assert.match(note, /^created: \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/m);
});
check("formatDateTime 默认格式仍精确到秒", () => {
  assert.equal(formatDateTime(0), "1970-01-01 08:00:00");
  assert.equal(formatDateTime(1796189877 * 1000), "2026-12-02 13:37:57");
});
check("正文解析失败兜底：笔记顶部写入「自动解析失败」标记，保留原始文本", () => {
  const note = buildNoteContent(
    {
      ...testArticle,
      markdown: "原始分享文本 https://example.com/a",
      parseFailed: true,
      parseError: "未抓取到正文",
    },
    "测试文章",
    baseSettings
  );
  assert.match(note, /自动解析失败/);
  assert.match(note, /原始分享文本/);
  assert.match(note, /https:\/\/example\.com\/a/);
});
check("正常笔记不含「自动解析失败」标记", () => {
  const note = buildNoteContent(testArticle, "测试文章", baseSettings);
  assert.ok(!note.includes("自动解析失败"));
});

console.log("\n[5] 正文多源兜底");
check("info content 优先", () => {
  assert.equal(
    pickArticleHtml({ content: "<p>主正文</p>", article_text: "<p>备用</p>" }),
    "<p>主正文</p>"
  );
});
check("content 为空时取 article_text", () => {
  assert.equal(
    pickArticleHtml({ content: "", article_text: "<p>备用正文</p>" }),
    "<p>备用正文</p>"
  );
});
check("全空字段返回空字符串", () => {
  assert.equal(pickArticleHtml({ content: "", abstract: null }), "");
});
check("undefined article 返回空字符串", () => {
  assert.equal(pickArticleHtml(undefined), "");
});

// 构造真实 RENDER_DATA 结构（%xx 编码的 JSON）
const renderInfo = {
  gid: "7626372435536871962",
  title: "兜底标题",
  content: "<p>这是从文章页恢复的正文内容，足够长以通过段落过滤。</p>",
  publish_time: 1764000000,
  media_user: { screen_name: "兜底作者" },
};
const renderData = encodeURIComponent(JSON.stringify({ articleInfo: renderInfo }));
const fakePage = `<html><head><title>兜底标题 - 今日头条</title><script id="RENDER_DATA" type="application/json">${renderData}</script></head><body></body></html>`;
check("从 RENDER_DATA 提取完整 articleInfo", () => {
  const got = extractArticleFromPage(fakePage);
  assert.ok(got);
  assert.equal(got.title, "兜底标题");
  assert.equal(got.content, renderInfo.content);
  assert.equal(got.media_user?.screen_name, "兜底作者");
});
check("从 page <title> 提取标题并去掉站点后缀", () => {
  assert.equal(extractTitleFromPage("<title>文章标题 - 今日头条</title>"), "文章标题");
});
check("RENDER_DATA 解析失败时回退裸 <p>", () => {
  const html = `<html><body><script id="RENDER_DATA">not-json</script><p>第一段足够长的中文正文内容在这里。</p><p>第二段同样足够长的中文正文内容。</p></body></html>`;
  const got = extractArticleFromPage(html);
  assert.ok(got && got.content);
  assert.ok(got.content.includes("第一段"));
  assert.ok(got.content.includes("第二段"));
});
check("无正文页面返回 null", () => {
  assert.equal(extractArticleFromPage("<html><body><p>短</p></body></html>"), null);
});
check("落地页 RENDER_DATA 双层 data 结构", () => {
  const nested = encodeURIComponent(
    JSON.stringify({ data: { articleInfo: { content: "<p>嵌套结构正文内容测试。</p>", title: "嵌套标题" } } })
  );
  const got = extractArticleFromPage(
    `<script id="RENDER_DATA">${nested}</script>`
  );
  assert.ok(got && got.content.includes("嵌套结构正文"));
});

console.log("\n[6] 微头条（weitoutiao）正文提取");

// 按 2026-12-03 用户实测链接的真实 info 接口结构构造（正文在 thread.thread_base）
const weitoutiaoInfo = {
  data: {
    gid: "1883228810177539",
    biz_tag: "微头条",
    show_content: true,
    thread: {
      thread_base: {
        thread_id: 1883228810177539,
        content:
          "通过老爸这次生病，我更加看清了我的姐姐，更加坚信了一句话：“可怜之人必有可恨之处”。\n\n她听说我再次回到家乡，感觉她没有面子。",
        rich_content:
          "通过老爸这次生病，我更加看清了我的姐姐，更加坚信了一句话：“可怜之人必有可恨之处”。<br><br>她听说我再次回到家乡，感觉她没有面子。",
        title:
          "通过老爸这次生病，我更加看清了我的姐姐，更加坚信了一句话：“可怜之人必有可恨之处”。\n\n她听说我再次回到家乡，感觉她没有面子。",
        create_time: 1796189877,
        share_url: "https://m.toutiao.com/w/1883228810177539/",
        user: { info: { name: "芹姨的日常" } },
        large_image_list: [{ url: "https://p3-sign.toutiaoimg.com/a.png" }],
      },
    },
  },
};

check("微头条长链 /w/{id} 提取 ID", () =>
  assert.equal(extractArticleId("https://m.toutiao.com/w/1883228810177539/"), "1883228810177539"));
check("微头条 canonical 提取 ID", () =>
  assert.equal(
    extractArticleIdFromHtml('<link rel="canonical" href="https://www.toutiao.com/w/1883228810177539/">'),
    "1883228810177539"
  ));
check("微头条优先使用 rich_content，<br> 转成 <p> 分段", () => {
  const got = pickArticleHtml(weitoutiaoInfo.data);
  assert.ok(!got.includes("<br"), "rich_content 的 <br> 应全部转成段落");
  assert.ok(got.startsWith("<p>"));
  assert.ok(got.includes("</p><p>"));
});
check("微头条单 <br> 分段产出段间空行（真实 9 段场景）", () => {
  const paragraphs = Array.from({ length: 9 }, (_, i) => `第${i + 1}段正文。`);
  const got = pickArticleHtml({
    thread: { thread_base: { rich_content: paragraphs.join("<br>") } },
  });
  const md = htmlToMarkdown(got);
  assert.equal(md.split(/\n{2,}/).length, 9);
  assert.ok(md.includes("第1段正文。\n\n第2段正文。"));
  assert.ok(!md.includes("  \n"), "不应残留段内硬换行");
});
check("微头条 rich_content 已有 <p> 时不二次包裹", () => {
  const html = "<p>第一段</p><p>第二段</p>";
  assert.equal(pickArticleHtml({ thread: { thread_base: { rich_content: html } } }), html);
});
check("微头条连续空 <br> 不产生空段落", () => {
  const got = pickArticleHtml({
    thread: { thread_base: { rich_content: "甲<br><br><br>乙" } },
  });
  assert.equal(got, "<p>甲</p><p>乙</p>");
});
check("微头条纯文本 content 单 \\n 分段并转义尖括号", () => {
  const got = pickArticleHtml({
    thread: { thread_base: { content: "第一段 <b>安全</b>\n第二段内容。" } },
  });
  assert.ok(got.includes("&lt;b&gt;安全&lt;/b&gt;"));
  assert.ok(got.includes("</p><p>"));
});
check("微头条标题取正文第一句", () => {
  const title = deriveTitle(weitoutiaoInfo.data, pickArticleHtml(weitoutiaoInfo.data));
  assert.equal(title, "通过老爸这次生病，我更加看清了我的姐姐，更加坚信了一句话：“可怜之人必有可恨之处”。");
});
check("普通图文标题仍沿用接口 title", () =>
  assert.equal(deriveTitle({ title: "  普通文章  " }, "<p>正文</p>"), "普通文章"));
check("微头条话题链接开头 → 标题剥掉 # 与链接语法（v1.0.18）", () => {
  const html = pickArticleHtml({
    thread: { thread_base: { rich_content: '<a href="https://weitoutiao.zjurl.cn/topic/?id=1">#身体会说话！肝胆脾胃肾，这样自查虚实#</a><br>很多不舒服，去检查没大问题。' } },
  });
  const title = deriveTitle({ thread: { thread_base: {} } }, html);
  assert.equal(title, "身体会说话！", `标题不应含 [ ] # ( ) 等链接语法：${title}`);
  assert.ok(!/[\[\]#()]/.test(title));
});

// v1.0.16：小视频正文空壳时，用 title 文案补正文
check("isVideoShell：视频空壳命中、正常正文/短标题不误伤", () => {
  assert.equal(isVideoShell("视频加载中...", "全世界最大的图书馆变成AI Skill了 GitHub 上的开源项目 zlib，把找书这件事交给了 AI。只要说一句帮我找这本书，它就能帮你搜书、筛版本".slice(0, 100)), true);
  assert.equal(isVideoShell("<p>这是一篇正常的长文章正文内容超过二十个字不会被误判成视频空壳</p>", "短标题"), false, "正常正文不误伤");
  assert.equal(isVideoShell("视频加载中...", "短标题"), false, "标题太短不触发");
  assert.equal(isVideoShell("", "这是一段足够长的描述文字用于判断视频空壳场景超过三十个字没问题"), true, "空 markdown + 长 title 命中");
});
check("titleFirstSentence：取首句并截断话题标签不进标题", () => {
  const t = "全世界最大的图书馆变成AI Skill了 GitHub 上的开源项目 zlib，把找书这件事交给了 AI。只要说一句帮我找这本书。#图书馆 #AI #GitHub";
  assert.equal(titleFirstSentence(t), "全世界最大的图书馆变成AI Skill了 GitHub 上的开源项目 zlib，把找书这件事交给了 AI。");
  assert.equal(titleFirstSentence("无句号的一段很短的文字"), "无句号的一段很短的文字");
  assert.equal(titleFirstSentence("汉".repeat(80)), "汉".repeat(60) + "…");
});

// 端到端：短链 → 落地页 HTML → 微头条 info → Markdown
const fixtureJson = JSON.stringify(weitoutiaoInfo);
const { fetchArticle } = await loadTsWithObsidianStub("fetcher", {
  tag: "weitoutiao",
  requestUrlCode:
    "export const requestUrl = async ({url}) => {\n" +
    "  if (url.includes('/is/')) return {status:200, text:'<link rel=\"canonical\" href=\"https://www.toutiao.com/w/1883228810177539/\">', headers:{}};\n" +
    `  if (url.includes('/info/')) return {status:200, text:${JSON.stringify(fixtureJson)}, json:${fixtureJson}, headers:{}};\n` +
    "  return {status:200, text:'', headers:{}};\n" +
    "};\n",
});

const userShare =
  "通过老爸这次生病，我更加看清了我的姐姐，更加坚信了一句话：“可怜之人必有可恨之处”。她听说我再次回到家乡，感觉她没有面子，就给我打电话说她也...https://m.toutiao.com/is/KIZvrFqr8-c/?share_token=0edcd277-0e07-4960-ae15-2b5adaa2cf98";

await checkAsync("端到端：用户分享文案 → 微头条正文/作者/时间/配图", async () => {
  const article = await fetchArticle(userShare);
  assert.equal(article.id, "1883228810177539");
  assert.ok(article.markdown.includes("可怜之人必有可恨之处"));
  assert.ok(article.markdown.includes("她听说我再次回到家乡"));
  assert.ok(article.markdown.includes("![](https://p3-sign.toutiaoimg.com/a.png)"));
  assert.equal(article.author, "芹姨的日常");
  assert.equal(article.sourceUrl, "https://www.toutiao.com/w/1883228810177539/");
  assert.equal(article.publishedAt, 1796189877);
  assert.ok(article.wordCount > 10);
});

// 端到端：小视频（正文是播放器空壳，文案在 title）→ 正文用 title、标题取首句
const videoInfo = {
  data: {
    gid: "7719877024231211017",
    biz_tag: "小视频",
    title: "全世界最大的图书馆变成AI Skill了 GitHub 上的开源项目 zlib，把找书这件事交给了 AI。只要说一句「帮我找这本书，我想要中文版 EPUB」，它就能帮你搜书、筛版本，一键收进书架。爱看小说、爱读国外书籍的同学可以码住。#图书馆 #AI #GitHub #skill #AI时代",
    content: "<p><div class=\"tt-video-box\" tt-videoid='v1'>视频加载中...</div></p>",
    publish_time: 1797423936,
    source: "脑机智能装备社",
    detail_source: "脑机智能装备社",
    url: "http://toutiao.com/item/7719877024231211017/",
  },
  success: true,
};
const videoJson = JSON.stringify(videoInfo);
const { fetchArticle: fetchVideo } = await loadTsWithObsidianStub("fetcher", {
  tag: "video",
  requestUrlCode:
    "export const requestUrl = async ({url}) => {\n" +
    `  if (url.includes('/info/')) return {status:200, text:${JSON.stringify(videoJson)}, json:${videoJson}, headers:{}};\n` +
    "  return {status:200, text:'', headers:{}};\n" +
    "};\n",
});
await checkAsync("端到端：小视频空壳正文 → title 全文作正文、标题取首句、话题标签保留", async () => {
  const article = await fetchVideo("https://toutiao.com/item/7719877024231211017/");
  assert.ok(article.markdown.includes("把找书这件事交给了 AI"), "正文含 title 文案");
  assert.ok(article.markdown.includes("#图书馆 #AI #GitHub"), "话题标签原样保留");
  assert.ok(!article.markdown.includes("视频加载中"), "正文不再是播放器空壳");
  assert.equal(article.title, "全世界最大的图书馆变成AI Skill了 GitHub 上的开源项目 zlib，把找书这件事交给了 AI。", "标题取首句");
  assert.equal(article.author, "脑机智能装备社");
});

console.log("\n[7] 作者认证信息");

check("图文：media_user.user_auth_info 为对象", () => {
  const author = buildAuthor({
    media_user: {
      screen_name: "经济观察报",
      user_auth_info: {
        auth_type: "2",
        auth_info: "《经济观察报》官方账号 头条精选作者",
        other_auth: { high_quality: "头条精选作者" },
      },
    },
  });
  assert.equal(author, "经济观察报， 认证：《经济观察报》官方账号 头条精选作者");
});
check("微头条：user_auth_info 为 JSON 字符串", () => {
  const author = buildAuthor({
    thread: {
      thread_base: {
        user: {
          info: {
            name: "芹姨的日常",
            user_auth_info: JSON.stringify({ auth_type: "6", auth_info: "头条新锐创作者" }),
          },
        },
      },
    },
  });
  assert.equal(author, "芹姨的日常， 认证：头条新锐创作者");
});
check("auth_info 为空时兜底 other_auth", () => {
  const author = buildAuthor({
    media_user: {
      screen_name: "某账号",
      user_auth_info: { auth_info: "", other_auth: { high_quality: "优质创作者" } },
    },
  });
  assert.equal(author, "某账号， 认证：优质创作者");
});
check("无认证信息时不追加", () => {
  assert.equal(buildAuthor({ media_user: { screen_name: "普通作者" }, source: "头条" }), "普通作者");
});
check("损坏的 JSON 认证串不崩溃", () => {
  assert.equal(
    buildAuthor({ media_user: { screen_name: "普通作者", user_auth_info: "{broken" } }),
    "普通作者"
  );
});

// 端到端：用户本次分享的图文链接（认证信息来自真实接口的 user_auth_info 对象）
const authFixture = {
  data: {
    gid: "7714684962892644864",
    title: "主体性成长指南｜04 你是不是总是掉入同一个坑",
    content: "<p>这是一段足够长的正文内容，用于验证认证信息能正确写入作者字段。</p>",
    publish_time: 1767225600,
    media_user: {
      screen_name: "经济观察报",
      user_auth_info: {
        auth_type: "2",
        auth_info: "《经济观察报》官方账号 头条精选作者",
        other_auth: { high_quality: "头条精选作者" },
      },
    },
    source: "经济观察报",
    detail_source: "经济观察报",
  },
};
const authJson = JSON.stringify(authFixture);
const { fetchArticle: fetchArticleWithAuth } = await loadTsWithObsidianStub("fetcher", {
  tag: "auth",
  requestUrlCode:
    "export const requestUrl = async ({url}) => {\n" +
    "  if (url.includes('/is/')) return {status:200, text:'<link rel=\"canonical\" href=\"https://www.toutiao.com/article/7714684962892644864/\">', headers:{}};\n" +
    `  if (url.includes('/info/')) return {status:200, text:${JSON.stringify(authJson)}, json:${authJson}, headers:{}};\n` +
    "  return {status:200, text:'', headers:{}};\n" +
    "};\n",
});
await checkAsync("端到端：用户分享链接 → author 带认证信息", async () => {
  const article = await fetchArticleWithAuth(
    "主体性成长指南｜04 你是不是总是掉入同一个坑 https://m.toutiao.com/is/PX5Y-fCNomU/?share_token=4d4652c3-55ce-4422-9f5b-171b7e95402b"
  );
  assert.equal(article.author, "经济观察报， 认证：《经济观察报》官方账号 头条精选作者");
});

console.log("\n[8] 设置默认值与自定义时间格式");
check("默认保存目录为「剪藏」", () => assert.equal(DEFAULT_SETTINGS.saveFolder, "剪藏"));
check("保存目录可为库根起始的多级路径", () =>
  assert.equal(resolveSaveFolder({ saveFolder: "归档/网页剪藏/文章", folderWithMonth: false }), "归档/网页剪藏/文章"));
check("目录附带月份：按月追加 -YYYY-MM（北京时间 2026-12-04）", () =>
  assert.equal(
    resolveSaveFolder({ saveFolder: "剪藏", folderWithMonth: true }, new Date("2026-12-04T03:22:00Z").getTime()),
    "剪藏-2026-12"
  ));
check("多级目录同样可附带月份", () =>
  assert.equal(
    resolveSaveFolder({ saveFolder: "/归档/网页剪藏/", folderWithMonth: true }, new Date("2026-01-01T00:30:00Z").getTime()),
    "归档/网页剪藏-2026-01"
  ));
check("保存目录为空且开启月份时仅返回 YYYY-MM", () =>
  assert.equal(
    resolveSaveFolder({ saveFolder: "", folderWithMonth: true }, new Date("2026-12-31T16:00:00Z").getTime()),
    "2027-01"
  ));
check("默认时间格式为 YYYY-MM-DD HH:mm（单空格）", () =>
  assert.equal(DEFAULT_SETTINGS.timeFormat, "YYYY-MM-DD HH:mm"));
check("默认不保存图片", () => assert.equal(DEFAULT_SETTINGS.saveImages, false));
check("笔记文件名最大长度默认 60，迁移旧字段与非法值", () => {
  assert.equal(DEFAULT_SETTINGS.maxFilenameLength, 60);
  const old = { ...DEFAULT_SETTINGS };
  delete old.maxFilenameLength;
  old.maxImageNameLength = 80;
  migrateLegacySettings(old);
  assert.equal(old.maxFilenameLength, 80, "旧字段 maxImageNameLength 应迁移");
  const bad = { ...DEFAULT_SETTINGS, maxFilenameLength: 999 };
  migrateLegacySettings(bad);
  assert.equal(bad.maxFilenameLength, 60, "非法值回退默认 60");
  // 旧默认 30（未自定义）应提升到新默认 60
  const legacyDefault = { ...DEFAULT_SETTINGS, maxFilenameLength: 30 };
  migrateLegacySettings(legacyDefault);
  assert.equal(legacyDefault.maxFilenameLength, 60, "旧默认 30 提升到新默认 60");
  // 用户自定义的非默认 30 值保留
  const custom = { ...DEFAULT_SETTINGS, maxFilenameLength: 20 };
  migrateLegacySettings(custom);
  assert.equal(custom.maxFilenameLength, 20, "用户自定义值不动");
});
check("默认不隐藏分享菜单，迁移缺字段补 false", () => {
  assert.equal(DEFAULT_SETTINGS.hideShareMenu, false);
  const old = { ...DEFAULT_SETTINGS };
  delete old.hideShareMenu;
  delete old.saveImages;
  migrateLegacySettings(old);
  assert.equal(old.hideShareMenu, false);
  assert.equal(old.saveImages, false);
});
check("图片下载生效条件：设置项仅在隐藏菜单开启时生效，强制项始终生效", () => {
  assert.equal(shouldDownloadImages({ hideShareMenu: false, saveImages: true }), false);
  assert.equal(shouldDownloadImages({ hideShareMenu: true, saveImages: false }), false);
  assert.equal(shouldDownloadImages({ hideShareMenu: true, saveImages: true }), true);
  assert.equal(shouldDownloadImages({ hideShareMenu: false, saveImages: false }, true), true);
});
check("设置面板：隐藏分享菜单与保存笔记图片到本地的联动", () => {
  const src = fs.readFileSync(path.join(root, "src/settings.ts"), "utf-8");
  assert.ok(src.includes('.setName("隐藏分享菜单")'));
  assert.ok(src.includes('.setName("保存笔记图片到本地")'));
  assert.ok(src.includes("imageToggle?.setDisabled(!v)"), "关闭隐藏菜单时应禁用图片选项");
  assert.ok(src.includes(".setDisabled(!this.plugin.settings.hideShareMenu)"));
  assert.ok(src.includes("this.plugin.settings.saveImages = false"), "关闭隐藏菜单时应清掉图片选项残留值");
});
check("默认剪藏后打开笔记", () => assert.equal(DEFAULT_SETTINGS.openAfterClip, true));
check("category/tags 字段已从默认设置中删除", () => {
  assert.equal("category" in DEFAULT_SETTINGS, false);
  assert.equal("tags" in DEFAULT_SETTINGS, false);
});
check("目录附带月份默认关闭，迁移缺字段补 false", () => {
  assert.equal(DEFAULT_SETTINGS.folderWithMonth, false);
  const old = { ...DEFAULT_SETTINGS };
  delete old.folderWithMonth;
  migrateLegacySettings(old);
  assert.equal(old.folderWithMonth, false);
});
check("知乎 Cookie 默认为空且迁移缺字段", () => {
  assert.equal(DEFAULT_SETTINGS.zhihuCookie, "");
  const old = { ...DEFAULT_SETTINGS };
  delete old.zhihuCookie;
  migrateLegacySettings(old);
  assert.equal(old.zhihuCookie, "");
});
await checkAsync("设置面板：知乎 Cookie 有多行输入框与「获取 Cookie」按钮，点击后回填", async () => {
  globalThis.__settingRows = [];
  let fetched = 0;
  const fakeApp = { vault: { configDir: ".obsidian", adapter: { getResourcePath: (p) => `app://${p}` } } };
  const fakePlugin = {
    app: fakeApp,
    settings: { ...DEFAULT_SETTINGS, zhihuCookie: "旧值" },
    saveSettings: async () => {},
    fetchZhihuCookie: async () => {
      fetched += 1;
      return "__zse_ck=005_NEW";
    },
  };
  const tab = new SettingTabForTest(fakeApp, fakePlugin);
  tab.containerEl = { empty() {} };
  tab.display();
  const rows = globalThis.__settingRows;

  // 捐赠入口须在设置面板最上方（第一行）
  assert.equal(rows[0]?.name, "支持作者", "「支持作者」应为设置面板第一行");

  const areaRow = rows.find((r) => r.name === "z_c0 内容");
  assert.ok(areaRow?.textArea, "应有 z_c0 多行输入框");
  assert.equal(areaRow.textArea.value, "旧值");
  assert.ok(areaRow.textArea.inputEl.rows >= 3, "输入框应为多行");

  const buttonRow = rows.find((r) => r.button?.text === "获取 Cookie");
  assert.ok(buttonRow?.button, "应有「获取 Cookie」按钮");
  assert.equal(typeof buttonRow.button.click, "function");
  await buttonRow.button.click();
  assert.equal(fetched, 1, "点击应调用获取逻辑");
  assert.equal(areaRow.textArea.value, "__zse_ck=005_NEW", "获取后应回填到多行输入框");

  // 捐赠入口：设置面板底部按钮，点击弹出收款码（不影响任何设置项）
  const donateRow = rows.find((r) => r.name === "支持作者");
  assert.ok(donateRow?.button, "应有「支持作者」设置行与按钮");
  assert.equal(donateRow.button.text, "显示收款码");
  const before = globalThis.__modalOpened || 0;
  await donateRow.button.click();
  assert.equal((globalThis.__modalOpened || 0), before + 1, "点击应弹出收款码弹窗");
});
check("收款码图片：内嵌 base64 data URI，不依赖外部文件", () => {
  const src = donateImageSrc();
  assert.match(src, /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/);
  // 与传入的 app/pluginId 无关：即使不传参也返回同一张内嵌图
  const app = { vault: { configDir: ".obsidian", adapter: { getResourcePath: () => "app://x" } } };
  assert.equal(donateImageSrc(app, "wb-web-clipper"), src);
  assert.equal(donateImageSrc({ vault: {} }, "pid"), src);
  // 解码后应为有效 JPEG（SOI + EOI 标记），且尺寸足够扫码
  const b64 = src.slice("data:image/jpeg;base64,".length);
  const bytes = Buffer.from(b64, "base64");
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
  assert.equal(bytes[bytes.length - 2], 0xff);
  assert.equal(bytes[bytes.length - 1], 0xd9);
  assert.ok(bytes.length > 40000, "收款码数据应完整（>40KB）");
});
check("收款码弹窗：展示图片且 src 为内嵌 data URI", () => {
  const app = { vault: { configDir: ".obsidian" } };
  const modal = new DonateModal(app, "wb-web-clipper");
  modal.open();
  const html = JSON.stringify(modal.contentEl);
  assert.match(html, /支持作者/);
  assert.match(html, /微信收款码/);
  assert.match(html, /data:image\/jpeg;base64,/);
  assert.ok(!html.includes("donate.png"), "不应引用外部 donate.png 文件");
  modal.close();
});
check("收款码弹窗：文案含扫码支持与长按保存提示", () => {
  const app = { vault: { configDir: ".obsidian" } };
  const modal = new DonateModal(app, "wb-web-clipper");
  modal.open();
  const html = JSON.stringify(modal.contentEl);
  assert.match(html, /如果这款插件对你有帮助，欢迎扫码支持。/);
  assert.match(html, /长按图片保存到相册。微信扫描二维码即可识别。/);
  modal.close();
});
check("收款码文件名：wb-web-clipper-donate[-N].jpg，不覆盖已有文件", () => {
  assert.equal(buildQrFilename(), "wb-web-clipper-donate.jpg");
  assert.equal(buildQrFilename(0), "wb-web-clipper-donate.jpg");
  assert.equal(buildQrFilename(1), "wb-web-clipper-donate-1.jpg");
  assert.equal(buildQrFilename(2), "wb-web-clipper-donate-2.jpg");
  assert.notEqual(buildQrFilename(1), buildQrFilename(2));
});
check("收款码 data URI 可解码为原始 JPEG 字节", () => {
  const bytes = dataUriToBytes(donateImageSrc());
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8);
  assert.equal(bytes[bytes.length - 2], 0xff);
  assert.equal(bytes[bytes.length - 1], 0xd9);
  assert.ok(bytes.length > 150000, "新收款码应完整（>150KB）");
});

const {
  saveDonateImageToAndroidPictures: saveDonateAndroid,
  shouldThrottleSave,
  SAVE_THROTTLE_MS,
} = await loadTsWithObsidianStub(
  "donate-modal",
  { tag: "donate-android", stubExtra: "export const Platform = { isAndroidApp: true, isMobileApp: true };\n" }
);
const PICTURES_ROOT = "/storage/emulated/0/Pictures";
const DONATE_SIZE = dataUriToBytes(donateImageSrc()).byteLength;
// existing: [{ path, size }]；size 缺省用真实收款码大小（表示「已存的是我们自己的图」）
function mockAndroidWindow(existing = [], writeShouldFail = false, opts = {}) {
  const calls = [];
  const files = new Map();
  const failDirectories = new Set(opts.failDirectories || []);
  for (const e of existing) {
    files.set(e.path, e.size === undefined ? DONATE_SIZE : e.size);
  }
  const fs = {
    stat: async ({ path, directory }) => {
      if (files.has(path)) return { size: files.get(path) };
      throw new Error("not found");
    },
    writeFile: async (o) => {
      calls.push(o);
      if (writeShouldFail || failDirectories.has(o.directory)) throw new Error("permission denied");
      files.set(o.path, DONATE_SIZE);
      return {};
    },
  };
  globalThis.activeWindow = {
    Capacitor: { isPluginAvailable: () => true, Plugins: { Filesystem: fs } },
    setTimeout: () => 0,
    clearTimeout: () => {},
  };
  return calls;
}
await checkAsync("安卓收款码用 EXTERNAL_STORAGE 枚举 + 相对路径写 Pictures 根目录", async () => {
  const calls = mockAndroidWindow([]);
  const result = await saveDonateAndroid();
  assert.equal(result.ok, true);
  assert.equal(result.path, `${PICTURES_ROOT}/wb-web-clipper-donate.jpg`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "Pictures/wb-web-clipper-donate.jpg");
  assert.equal(calls[0].data, donateImageSrc().split(",")[1]);
  assert.equal(calls[0].directory, "EXTERNAL_STORAGE");
  assert.equal(calls[0].recursive, true);
  assert.ok(!calls[0].path.includes("/Pictures/wb-web-clipper-donate/"), "不建子目录");
});
await checkAsync("已存同一张收款码（size 一致）：不重复写，提示成功并返回该路径", async () => {
  const calls = mockAndroidWindow([{ path: "Pictures/wb-web-clipper-donate.jpg" }]);
  const result = await saveDonateAndroid();
  assert.equal(result.ok, true);
  assert.equal(result.path, `${PICTURES_ROOT}/wb-web-clipper-donate.jpg`);
  assert.equal(calls.length, 0, "已存同图不应再次写入");
});
await checkAsync("同名但非我方文件（size 不同）：递增 -1，不覆盖", async () => {
  const calls = mockAndroidWindow([
    { path: "Pictures/wb-web-clipper-donate.jpg", size: 999 },
  ]);
  const result = await saveDonateAndroid();
  assert.equal(result.ok, true);
  assert.equal(result.path, `${PICTURES_ROOT}/wb-web-clipper-donate-1.jpg`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "Pictures/wb-web-clipper-donate-1.jpg");
});
await checkAsync("EXTERNAL_STORAGE 枚举失败时回退 EXTERNAL", async () => {
  const calls = mockAndroidWindow([], false, { failDirectories: ["EXTERNAL_STORAGE"] });
  const result = await saveDonateAndroid();
  assert.equal(result.ok, true);
  assert.equal(calls[0].directory, "EXTERNAL_STORAGE");
  assert.equal(calls[1].directory, "EXTERNAL");
});
await checkAsync("所有枚举都写入失败时直接返回失败", async () => {
  mockAndroidWindow([], false, {
    failDirectories: ["EXTERNAL_STORAGE", "EXTERNAL", "DOCUMENTS"],
  });
  const result = await saveDonateAndroid();
  assert.equal(result.ok, false);
  assert.equal(result.path, undefined);
});
check("长按节流：窗口内重复触发被合并为一次", () => {
  assert.equal(SAVE_THROTTLE_MS, 2000);
  assert.equal(shouldThrottleSave(1000, 0), false, "首次保存不节流");
  assert.equal(shouldThrottleSave(2500, 1000), true, "1.5s 内的重复触发被节流");
  assert.equal(shouldThrottleSave(3000, 1000), false, "2s 后允许再次保存");
  assert.equal(shouldThrottleSave(1000, 1000), true, "同一时刻视为重复");
});
check("旧双空格时间格式迁移为标准格式", () => {
  const old = { ...DEFAULT_SETTINGS, timeFormat: "YYYY-MM-DD  HH:mm" };
  migrateLegacySettings(old);
  assert.equal(old.timeFormat, "YYYY-MM-DD HH:mm");
});
check("ddd 占位符输出中文周几", () =>
  assert.equal(formatDateTime(1767225600 * 1000, "YYYY-MM-DD ddd HH:mm"), "2026-01-01 周四 08:00"));
check("自定义格式应用到 published", () => {
  const note = buildNoteContent(testArticle, "测试文章", {
    ...baseSettings,
    timeFormat: "YYYY/MM/DD ddd HH:mm",
  });
  assert.ok(note.includes("published: 2026/01/01 周四 08:00"));
});
check("自定义格式应用到 created", () => {
  const note = buildNoteContent(testArticle, "测试文章", {
    ...baseSettings,
    timeFormat: "YYYY/MM/DD HH:mm",
  });
  assert.match(note, /^created: \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/m);
});
check("timeFormat 为空时回退默认值", () => {
  const note = buildNoteContent(testArticle, "测试文章", { ...baseSettings, timeFormat: "" });
  assert.match(note, /^created: \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/m);
});

console.log("\n[9] 正文图片本地保存");
check("图片名=完整笔记名-{数字序号}.ext（不再按30截断主体，序号替代唯一码）", () => {
  const name = buildImageFilename(
    "https://p3-sign.toutiaoimg.com/abc~tplv-shrink:1280:1706.jpeg?x=1",
    "WorkBuddy必装12个技能",
    "jpeg"
  );
  assert.match(name, /^WorkBuddy必装12个技能-1\.jpeg$/, "主体应为完整笔记名 + 序号 1");
});
check("图片文件名剔除 emoji 等非合法符号（笔记名含 🥢）", () => {
  const name = buildImageFilename(
    "https://x.com/a.jpg",
    "家常调料作用对照表🥢",
    "jpg"
  );
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(name), `文件名不应含表情：${name}`);
  assert.match(name, /^家常调料作用对照表-1\.jpg$/);
});
check("图片名复用笔记名规则：删网址邮箱、非合法字符删除、数字空格合法字符保留", () => {
  const url = "https://x.com/a.jpg";
  // 笔记名含网址/邮箱/符号 → 清洗后拼数字序号
  const name = buildImageFilename(url, "教程 https://a.com 联系 a@b.com：实操、细节！", "jpg");
  assert.ok(!name.includes("http"), "图片名不应含网址");
  assert.ok(!name.includes("@"), "图片名不应含邮箱");
  assert.ok(name.includes("实操") && name.includes("细节"), "中文正文应保留");
  assert.ok(name.includes("实操、细节"), "顿号属合法字符，图片名同样保留");
  assert.ok(name.includes("："), "中间的全角冒号保留");
  assert.ok(!name.endsWith("！-1.jpg"), "末尾非成对符号 ！ 应剔除");
  assert.match(name, /-1\.jpg$/, "数字序号后缀");
  // 数字与空格保留
  const name2 = buildImageFilename(url, "WorkBuddy 必装12个技能", "jpg", "${notename}-${unique}", 80);
  assert.ok(name2.includes("WorkBuddy 必装12个技能"), `数字空格应保留：${name2}`);
});
check("unique 基于 URL 稳定且可区分", () => {
  const url = "https://x.com/a.jpg";
  assert.equal(uniqueCode(url), uniqueCode(url));
  assert.notEqual(uniqueCode(url), uniqueCode(url + "?b"));
});
check("clampImageNameLength：非法值回退默认 60，范围钳制 10~120", () => {
  assert.equal(clampImageNameLength(30), 30);
  assert.equal(clampImageNameLength(5), 60);
  assert.equal(clampImageNameLength(200), 60);
  assert.equal(clampImageNameLength("abc"), 60);
  assert.equal(clampImageNameLength(10), 10);
  assert.equal(clampImageNameLength(120), 120);
});
check("图片超长名：按 OS 字节上限截断，保留 -{序号} 后缀、清理悬空符号", () => {
  const url = "https://x.com/a.jpg";
  const longName = "这是一个非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常非常长的笔记名字".repeat(4);
  const stem = truncateImageStem(`${longName}-7`, 30, "7");
  const bytes = new TextEncoder().encode(stem).length;
  assert.ok(bytes <= 235, `UTF-8 字节应 <=235，实际 ${bytes}`);
  assert.ok(stem.endsWith("-7"), "应保留完整序号后缀");
  assert.ok(!/[-.]$/.test(stem.slice(0, -2)), "截断处不应残留连字符/点");
});
check("图片名主体=完整笔记名（不二次截断），defaultImageStem 按序号预填", () => {
  const url = "https://x.com/a.jpg";
  // 40 字（约 120 字节）在 OS 上限内：即使设置 maxLength=25 也不二次截断
  const note = "很长的笔记名".repeat(6) + "abcdefghij";
  const name = buildImageFilename(url, note, "jpg", "${notename}-${unique}", 25);
  assert.equal(name, `${note}-1.jpg`, "maxLength 不再二次截断图片主体");
  assert.equal(defaultImageStem(url, "笔记", 80), "笔记-1");
  assert.equal(defaultImageStem(url, "笔记", 80, 3), "笔记-3", "按出现序号预填");
  assert.equal(defaultImageStem(url, "笔记", 80, 0), "笔记", "单图 index=0 无序号后缀");
  assert.ok(!defaultImageStem(url, "笔记", 80).endsWith(".jpg"));
});
check("buildImageFilename：index=0（单图）不加数字后缀", () => {
  const url = "https://x.com/a.jpg";
  assert.equal(buildImageFilename(url, "笔记", "jpg", "${notename}", 80, 0), "笔记.jpg");
  assert.equal(buildImageFilename(url, "笔记", "jpg", "${notename}-${unique}", 80, 0), "笔记.jpg");
});
check("resolveImageStem：默认从 1 起；冲突递增不覆盖现有文件，序号可不连续", () => {
  const url = "https://x.com/a.jpg";
  const noteName = "笔记";
  const fallback = defaultImageStem(url, noteName, 80);
  // 未改名 → 默认名 笔记-1
  assert.equal(resolveImageStem(fallback, url, noteName, 80, () => false), fallback);
  assert.equal(fallback, "笔记-1");
  // 改名无冲突 → 用改名主体 - 1
  assert.equal(resolveImageStem("自定义名", url, noteName, 80, () => false), "自定义名-1");
  // 改名自带序号 → 从该序号起
  assert.equal(resolveImageStem("自定义名-5", url, noteName, 80, () => false), "自定义名-5");
  // 1、2、3 被占用 → 递增到 4
  const occupied = new Set(["笔记-1.jpg", "笔记-2.jpg", "笔记-3.jpg"]);
  assert.equal(resolveImageStem("", url, noteName, 80, (n) => occupied.has(`${n}.jpg`)), "笔记-4");
  // 两张图改同一个名字：本次已占用集合生效，第二张 -2
  const used = new Set(["同名-1"]);
  assert.equal(resolveImageStem("同名", url, noteName, 80, () => false, used), "同名-2");
});
check("resolveImageStem 单图模式：默认无序号，冲突才从 -1 起", () => {
  const url = "https://x.com/a.jpg";
  const noteName = "笔记";
  assert.equal(resolveImageStem("", url, noteName, 80, () => false, new Set(), true), "笔记");
  // 弹窗按出现序号预填的 笔记-3 在单图模式视为未改名 → 去掉后缀
  assert.equal(resolveImageStem("笔记-3", url, noteName, 80, () => false, new Set(), true), "笔记");
  // 笔记名主体已存在 → 退到 笔记-1
  assert.equal(resolveImageStem("", url, noteName, 80, (n) => n === "笔记", new Set(), true), "笔记-1");
  // 手工改名（非笔记名序号形式）保持原名，无后缀
  assert.equal(resolveImageStem("封面", url, noteName, 80, () => false, new Set(), true), "封面");
});
check("扩展名支持 URL 与 Content-Type 兜底", () => {
  assert.equal(imageExtension("https://x.com/a.PNG?x=1"), "png");
  assert.equal(imageExtension("https://x.com/raw", "image/webp"), "webp");
  assert.equal(imageExtension("https://x.com/raw", ""), "jpg");
});
check("头条 ~tplv-*.image 伪后缀不再当扩展名（按 Content-Type 得 jpg）", () => {
  const url = "https://p3-sign.toutiaoimg.com/tos-cn-i-axegupay5k/e8adb2d3045e458abb9d7490b806f144~tplv-tt-large.image?_iz=30575&x-expires=1796886967";
  assert.equal(imageExtension(url, "image/jpeg"), "jpg");
  assert.notEqual(imageExtension(url, "image/jpeg"), "image");
});
check("真实扩展名在 ~tplv 之前时保留", () => {
  const url = "https://p3-sign.toutiaoimg.com/tos-cn-i-tt/5dbd112aca5dfedbc815984d75f8035b.png~tplv-tt-large.image?x=1";
  assert.equal(imageExtension(url, "image/jpeg"), "jpg"); // 实际字节为 jpeg，以 Content-Type 为准
  assert.equal(imageExtension(url, ""), "png");
});
check("附件目录：未设置时为空（库根，直接以插件保存目录为根）", () =>
  assert.equal(getAttachmentFolder({ vault: { config: {} } }), ""));
check("附件目录：使用 Obsidian 配置", () =>
  assert.equal(
    getAttachmentFolder({ vault: { config: { attachmentFolderPath: "assets/images" } } }),
    "assets/images"
  ));
check("附件目录：/ 与 ./ 视为库根", () => {
  assert.equal(getAttachmentFolder({ vault: { config: { attachmentFolderPath: "/" } } }), "");
  assert.equal(getAttachmentFolder({ vault: { config: { attachmentFolderPath: "./" } } }), "");
});
check("图片目录：附件目录 + 插件保存目录（单图不加笔记名层）", () => {
  const app = { vault: { config: { attachmentFolderPath: "assets" } } };
  assert.equal(resolveImageFolder(app, { ...baseSettings, saveFolder: "剪藏" }, "我的笔记", false), "assets/剪藏");
  assert.equal(resolveImageFolder(app, { ...baseSettings, saveFolder: "剪藏" }, "我的笔记", true), "assets/剪藏/我的笔记");
});
check("图片目录：附件目录未配置时从插件保存目录起", () => {
  const app = { vault: { config: {} } };
  assert.equal(resolveImageFolder(app, { ...baseSettings, saveFolder: "剪藏" }, "笔记", true), "剪藏/笔记");
});
check("图片目录：保存目录多级 + 附带月份时原样拼接", () => {
  const app = { vault: { config: { attachmentFolderPath: "/assets/" } } };
  const s = { ...baseSettings, saveFolder: "/归档/网页剪藏/", folderWithMonth: true };
  const expectedMonth = resolveSaveFolder(s);
  assert.equal(
    resolveImageFolder(app, s, "笔记", true),
    `assets/${expectedMonth}/笔记`
  );
  assert.ok(expectedMonth.includes("-20"), "月份应已追加到保存目录末段");
});

const createdEntries = [];
const { saveImages: saveImagesWithStub, downloadImagesInNote, downloadImageByUrl, findNoteImages } = await loadTsWithObsidianStub("images", {
  tag: "images-save",
  requestUrlCode:
    "export const requestUrl = async () => ({status:200, arrayBuffer:new ArrayBuffer(4), headers:{'content-type':'image/jpeg'}});\n",
});
const fakeApp = {
  vault: {
    config: { attachmentFolderPath: "assets" },
    getAbstractFileByPath: () => null,
    createFolder: async (p) => createdEntries.push(["folder", p]),
    createBinary: async (p, b) => createdEntries.push(["file", p, b.byteLength]),
  },
};
await checkAsync("saveImages 进度回调：每张都触发、done 递增、失败名为空", async () => {
  createdEntries.length = 0;
  const events = [];
  await saveImagesWithStub(
    fakeApp,
    "![图1](https://x.com/a.jpeg)\n\n![图2](https://x.com/b.jpeg)",
    "我的笔记",
    { ...baseSettings, saveFolder: "剪藏", saveImages: true },
    undefined,
    undefined,
    (done, total, failed) => events.push([done, total, failed.slice()])
  );
  assert.equal(events.length, 2, "每张图各回调一次");
  assert.deepEqual(events.map((e) => e[0]), [1, 2], "done 从 1 递增到 2");
  assert.ok(events.every((e) => e[1] === 2), "total 恒为 2");
  assert.ok(events.every((e) => e[2].length === 0), "全部成功时失败名为空");
});
await checkAsync("多图：建笔记名同名子目录、替换链接、字节不压缩", async () => {
  createdEntries.length = 0;
  const md = await saveImagesWithStub(
    fakeApp,
    "![图1](https://x.com/a.jpeg)\n\n![图2](https://x.com/b.jpeg)",
    "我的笔记",
    { ...baseSettings, saveFolder: "剪藏", saveImages: true }
  );
  assert.ok(createdEntries.some((e) => e[0] === "folder" && e[1] === "assets/剪藏/我的笔记"));
  assert.equal(createdEntries.filter((e) => e[0] === "file").length, 2);
  assert.ok(
    createdEntries.some((e) => e[0] === "file" && e[1].startsWith("assets/剪藏/我的笔记/我的笔记-"))
  );
  assert.ok(md.includes("assets/剪藏/我的笔记/"));
  assert.ok(!md.includes("https://x.com/a.jpeg"));
  assert.ok(createdEntries.some((e) => e[0] === "file" && e[2] === 4), "图片字节未压缩");
});
await checkAsync("图片链接：含空格路径用 <> 包裹，磁盘文件名保持原样不转码", async () => {
  createdEntries.length = 0;
  const md = await saveImagesWithStub(
    fakeApp,
    "![图](https://x.com/a.jpeg)",
    "带 空格 的笔记🥢",
    { ...baseSettings, saveFolder: "剪藏", saveImages: true }
  );
  assert.ok(!md.includes("%20"), `链接不应百分号转码：${md}`);
  assert.ok(!md.includes("%E5"), `中文不应百分号转码：${md}`);
  // 磁盘文件名原样保留空格
  assert.ok(createdEntries.some((e) => e[0] === "file" && e[1].includes("assets/剪藏/带 空格 的笔记.jpg")));
  // Markdown 链接用 <> 包裹，避免 CommonMark / Obsidian 在空格处截断 target 导致图片裂开
  assert.match(md, /!\[图\]\(<assets\/剪藏\/带 空格 的笔记\.jpg>\)/);
});
await checkAsync("单图：保存在附件目录/保存目录，无笔记名子目录、无数字后缀", async () => {
  createdEntries.length = 0;
  const md = await saveImagesWithStub(
    fakeApp,
    "![图](https://x.com/single.jpeg)",
    "单图笔记",
    { ...baseSettings, saveFolder: "剪藏", saveImages: true }
  );
  assert.ok(!createdEntries.some((e) => e[0] === "folder" && e[1] === "assets/剪藏/单图笔记"));
  assert.ok(
    createdEntries.some((e) => e[0] === "file" && e[1] === "assets/剪藏/单图笔记.jpg")
  );
  assert.ok(md.includes("assets/剪藏/单图笔记.jpg"));
});
await checkAsync("多图真实头条 URL：保存后缀为 jpg 而非 image", async () => {
  createdEntries.length = 0;
  const realUrl = "https://p3-sign.toutiaoimg.com/tos-cn-i-6w9my0ksvp/919fffef0401431185059201b24e24f6~tplv-tt-large.image?_iz=30575&x-signature=abc%3D";
  const md = await saveImagesWithStub(
    fakeApp,
    `![图1](${realUrl})\n\n![图2](${realUrl}&x=2)`,
    "花生米",
    { ...baseSettings, saveFolder: "剪藏", saveImages: true }
  );
  const files = createdEntries.filter((e) => e[0] === "file");
  assert.equal(files.length, 2);
  assert.ok(files.every((e) => e[1].endsWith(".jpg")), JSON.stringify(files.map((e) => e[1])));
  assert.ok(!files.some((e) => e[1].endsWith(".image")));
  assert.ok(md.includes(".jpg"));
});
await checkAsync("回归：真实微头条长笔记名（含空格+中文逗号）多图下载，链接完整不截断", async () => {
  createdEntries.length = 0;
  const realName = "血压血糖是否正常，别靠感觉，对照数据更安心 三张实用对照表一次收好 各年龄段正常血压参考值男女分开";
  const u = (n) => `https://p3-sign.toutiaoimg.com/tos-cn-i-x/${n}~tplv-shrink:1088:1440.jpeg?x-signature=a%3D`;
  const md = await saveImagesWithStub(
    fakeApp,
    `![](${u("a")})\n\n![](${u("b")})`,
    realName,
    { ...baseSettings, saveFolder: "剪藏", saveImages: true }
  );
  // 实际落盘的文件夹/文件名仍是完整笔记名（无转码）
  assert.ok(createdEntries.some((e) => e[0] === "folder" && e[1] === `assets/剪藏/${realName}`));
  assert.ok(createdEntries.some((e) => e[0] === "file" && e[1] === `assets/剪藏/${realName}/${realName}-1.jpg`));
  // 每条 Markdown 链接都用 <> 包裹完整路径，不被空格截断
  const links = [...md.matchAll(/!\[\]\((<[^>]*>)\)/g)].map((m) => m[1]);
  assert.equal(links.length, 2, JSON.stringify(md));
  for (const link of links) {
    const inner = link.slice(1, -1);
    assert.ok(inner.endsWith(".jpg"), `链接应完整到 .jpg：${link}`);
    assert.equal(inner, `assets/剪藏/${realName}/${realName}-${links.indexOf(link) + 1}.jpg`);
  }
  assert.ok(!md.includes("%20") && !md.includes("%2F"), "不做百分号转码");
});
await checkAsync("回归：长按单图下载，含空格笔记名的本地链接用 <> 包裹", async () => {
  let written = "";
  const realName = "人吃五谷杂粮，难免有不舒服的时候很多毛病，吃上面就得留心 给大家整理了 13 种常见病的饮食宜忌";
  const url = "https://p3-sign.toutiaoimg.com/tos-cn-i-x/587a9d2c~tplv-shrink:1170:1614.jpeg?x-signature=YwK%2BlkUDE%3D";
  const content = `# 标题\n\n正文\n\n![](${url})\n`;
  const app = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      getAbstractFileByPath: () => null,
      createFolder: () => {},
      createBinary: () => {},
      read: () => content,
      modify: (_p, c) => { written = c; },
    },
  };
  const ok = await downloadImageByUrl(app, { basename: realName + ".md", extension: "md" }, url, {
    ...baseSettings, saveFolder: "剪藏", saveImages: true,
  });
  assert.equal(ok, true);
  const link = written.match(/!\[\]\((<[^>]*\.jpg>)\)/);
  assert.ok(link, `单图本地链接应 <> 包裹：${written}`);
  assert.equal(link[1].slice(1, -1), `assets/剪藏/${realName}.jpg`);
  assert.ok(!written.includes("%20"), "不做百分号转码");
});
await checkAsync("saveImages 应用 nameOverrides：按图片序号使用改名，冲突追加唯一码", async () => {
  createdEntries.length = 0;
  const md = await saveImagesWithStub(
    fakeApp,
    "![图1](https://x.com/a.jpeg)\n\n![图2](https://x.com/b.jpeg)",
    "我的笔记",
    { ...baseSettings, saveFolder: "剪藏", saveImages: true },
    undefined,
    new Map([[0, "手动改名"], [1, "手动改名"]])
  );
  const files = createdEntries.filter((e) => e[0] === "file");
  assert.equal(files.length, 2);
  assert.ok(files.some((e) => e[1].endsWith(`手动改名-1.jpg`)), "第一张用改名 + 序号 1");
  assert.ok(files.some((e) => e[1].endsWith(`手动改名-2.jpg`)), "第二张同名冲突递增到 2");
  assert.ok(md.includes("手动改名"));
});
await checkAsync("saveImages：手工改名不按 maxFilenameLength 截断，仅受 OS 字节上限", async () => {
  createdEntries.length = 0;
  const long = "一个特别特别特别特别特别特别特别特别特别特别特别长的名字";
  const md = await saveImagesWithStub(
    fakeApp,
    "![图](https://x.com/a.jpeg)",
    "笔记",
    { ...baseSettings, saveFolder: "剪藏", saveImages: true, maxFilenameLength: 20 },
    undefined,
    new Map([[0, long]])
  );
  const files = createdEntries.filter((e) => e[0] === "file");
  assert.equal(files.length, 1);
  const stem = files[0][1].split("/").pop().replace(/\.jpg$/, "");
  assert.ok(stem.includes(long), "改名的完整内容应保留，不受 maxFilenameLength=20 截断");
  assert.ok(new TextEncoder().encode(stem).length <= 235, "但受 OS 字节上限约束");
  assert.ok(md.includes(stem), "笔记链接应与实际文件名一致");
});
await checkAsync("下载当前笔记图片：读取笔记→替换链接→写回，返回张数", async () => {
  createdEntries.length = 0;
  let written = "";
  let noteContent = "正文\n\n![图1](https://x.com/a.jpeg)\n\n![图2](https://x.com/b.jpeg)\n";
  const noteApp = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      getAbstractFileByPath: () => null,
      createFolder: async (p) => createdEntries.push(["folder", p]),
      createBinary: async (p, b) => createdEntries.push(["file", p, b.byteLength]),
      read: async () => noteContent,
      modify: async (_f, c) => { written = c; },
    },
  };
  const file = { basename: "我的笔记.md" };
  const count = await downloadImagesInNote(noteApp, file, { ...baseSettings, saveFolder: "剪藏" });
  assert.equal(count, 2, "应返回成功下载张数");
  assert.ok(written.includes("assets/剪藏/我的笔记/"), "写回内容应含本地图片链接");
  assert.ok(!written.includes("https://x.com/a.jpeg"));
  assert.equal(createdEntries.filter((e) => e[0] === "file").length, 2);
});
await checkAsync("下载当前笔记图片：无网络图片时返回 0 且不写回", async () => {
  let modified = false;
  const noteApp = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      read: async () => "纯文字笔记，无图片",
      modify: async () => { modified = true; },
    },
  };
  const count = await downloadImagesInNote(noteApp, { basename: "纯文字" }, baseSettings);
  assert.equal(count, 0);
  assert.equal(modified, false);
});
// v1.0.6：下载兜底——旧笔记里残留的 /640 缩略图外链，下载时请求 /0 原图
await checkAsync("saveImages 下载微信 /640 时实际请求 /0 原图", async () => {
  const requested = [];
  const { saveImages: saveWx } = await loadTsWithObsidianStub("images", {
    tag: "images-wx-original",
    requestUrlCode:
      "export const requestUrl = async (o) => { globalThis.__wxRequested.push(o.url); return {status:200, arrayBuffer:new ArrayBuffer(4), headers:{'content-type':'image/jpeg'}}; };\n",
  });
  globalThis.__wxRequested = requested;
  const wxApp = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      getAbstractFileByPath: () => null,
      createFolder: async () => {},
      createBinary: async () => {},
    },
  };
  const md = await saveWx(
    wxApp,
    "![封面](https://mmbiz.qpic.cn/mmbiz_jpg/OLD/640?wx_fmt=jpeg&from=appmsg)",
    "微信笔记",
    { ...baseSettings, saveFolder: "剪藏", saveImages: true }
  );
  assert.equal(requested.length, 1);
  assert.match(requested[0], /\/OLD\/0\?wx_fmt=jpeg/, "下载请求必须是 /0 原图而非 /640");
  assert.ok(md.includes("微信笔记.jpg"), "链接仍替换为本地文件名");
});
await checkAsync("长按下载单张：只下载目标 URL 那张并替换其链接", async () => {
  createdEntries.length = 0;
  let written = "";
  const noteContent = "正文\n\n![甲](https://x.com/a.jpeg)\n\n![乙](https://x.com/b.jpeg)\n";
  const noteApp = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      getAbstractFileByPath: () => null,
      createFolder: async (p) => createdEntries.push(["folder", p]),
      createBinary: async (p, b) => createdEntries.push(["file", p, b.byteLength]),
      read: async () => noteContent,
      modify: async (_f, c) => { written = c; },
    },
  };
  const ok = await downloadImageByUrl(noteApp, { basename: "单张笔记.md" }, "https://x.com/b.jpeg", {
    ...baseSettings, saveFolder: "剪藏",
  });
  assert.equal(ok, true);
  assert.equal(createdEntries.filter((e) => e[0] === "file").length, 1, "只下载一张");
  assert.ok(written.includes("assets/剪藏/单张笔记.jpg"), "目标图替换为本地链接，单图无序号");
  assert.ok(written.includes("![甲](https://x.com/a.jpeg)"), "另一张外链保持不变");
  assert.ok(!written.includes("![乙](https://x.com/b.jpeg)"));
});
await checkAsync("长按下载单张：URL 带查询参数差异也能匹配", async () => {
  let written = "";
  const noteApp = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      getAbstractFileByPath: () => null,
      createFolder: async () => {},
      createBinary: async () => {},
      read: async () => "![图](https://x.com/pic.jpeg?x=1)",
      modify: async (_f, c) => { written = c; },
    },
  };
  const ok = await downloadImageByUrl(noteApp, { basename: "查询串" }, "https://x.com/pic.jpeg", baseSettings);
  assert.equal(ok, true, "长按 src 去掉查询串后应能匹配笔记里的图");
  assert.ok(!written.includes("https://x.com/pic.jpeg?x=1"));
});
await checkAsync("长按下载单张：找不到对应图片返回 false 且不写回", async () => {
  let modified = false;
  const noteApp = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      read: async () => "![甲](https://x.com/a.jpeg)",
      modify: async () => { modified = true; },
    },
  };
  const ok = await downloadImageByUrl(noteApp, { basename: "无匹配" }, "https://other.com/z.png", baseSettings);
  assert.equal(ok, false);
  assert.equal(modified, false);
});
check("findNoteImages：列出网络图片及出现位置，忽略本地图片", () => {
  const imgs = findNoteImages("![甲](https://x.com/a.jpeg)\n本地![](assets/b.png)\n![乙](https://x.com/b.jpeg)");
  assert.equal(imgs.length, 2);
  assert.deepEqual(imgs.map((x) => x.alt), ["甲", "乙"]);
  assert.deepEqual(imgs.map((x) => x.url), ["https://x.com/a.jpeg", "https://x.com/b.jpeg"]);
  assert.ok(imgs[1].index > imgs[0].index);
  assert.ok(imgs[0].raw.includes("https://x.com/a.jpeg"));
});
await checkAsync("下载当前笔记图片：只下载勾选的图片，未勾选的外链保留", async () => {
  createdEntries.length = 0;
  let written = "";
  const noteContent = "正文\n\n![图1](https://x.com/a.jpeg)\n![图2](https://x.com/b.jpeg)\n![图3](https://x.com/c.jpeg)\n";
  const noteApp = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      getAbstractFileByPath: () => null,
      createFolder: async (p) => createdEntries.push(["folder", p]),
      createBinary: async (p, b) => createdEntries.push(["file", p, b.byteLength]),
      read: async () => noteContent,
      modify: async (_f, c) => { written = c; },
    },
  };
  const count = await downloadImagesInNote(
    noteApp, { basename: "选择下载" }, baseSettings, [1]
  );
  assert.equal(count, 1, "只返回勾选图片的下载张数");
  assert.equal(createdEntries.filter((e) => e[0] === "file").length, 1);
  assert.ok(written.includes("https://x.com/a.jpeg"), "未勾选图1保持外链");
  assert.ok(written.includes("https://x.com/c.jpeg"), "未勾选图3保持外链");
  assert.ok(!written.includes("https://x.com/b.jpeg"), "勾选图2应替换为本地链接");
  assert.ok(written.includes("assets/剪藏/选择下载.jpg"), "单张勾选不建子目录、无数字后缀");
});
await checkAsync("下载当前笔记图片：一张都不勾选则不下载、不写回", async () => {
  let modified = false;
  const noteApp = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      read: async () => "![图](https://x.com/a.jpeg)",
      modify: async () => { modified = true; },
    },
  };
  const count = await downloadImagesInNote(noteApp, { basename: "空选择" }, baseSettings, []);
  assert.equal(count, 0);
  assert.equal(modified, false);
});
await checkAsync("重复 URL 只替换被勾选的那一张", async () => {
  createdEntries.length = 0;
  let written = "";
  const same = "https://x.com/same.jpeg";
  const noteContent = `![前](${same})\n![后](${same})`;
  const noteApp = {
    vault: {
      config: { attachmentFolderPath: "assets" },
      getAbstractFileByPath: () => null,
      createFolder: async () => {},
      createBinary: async (p, b) => createdEntries.push(["file", p, b.byteLength]),
      read: async () => noteContent,
      modify: async (_f, c) => { written = c; },
    },
  };
  const count = await downloadImagesInNote(noteApp, { basename: "重复图" }, baseSettings, [1]);
  assert.equal(count, 1);
  assert.match(written, /^!\[前\]\(https:\/\/x\.com\/same\.jpeg\)\n!\[后\]\(assets\//);
});

console.log("\n[10] 知乎剪藏");
check("识别问题下的回答链接", () => {
  const t = extractZhihuTarget("https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177");
  assert.deepEqual(t, { kind: "answer", id: "2111727937175151177", questionId: "2067224625583494453" });
});
check("识别 /answer/{id} 与专栏文章 /p/{id}", () => {
  assert.equal(extractZhihuTarget("https://www.zhihu.com/answer/2111727937175151177").kind, "answer");
  assert.equal(extractZhihuTarget("https://zhuanlan.zhihu.com/p/123456789").kind, "article");
});
check("识别想法 /pin/{id}（v0.0.14 新增）", () => {
  assert.deepEqual(extractZhihuTarget("https://www.zhihu.com/pin/2105831528521544302"), {
    kind: "pin", id: "2105831528521544302",
  });
  assert.equal(extractZhihuTarget("https://www.zhihu.com/pin/2105831528521544302?native=0").kind, "pin");
});
check("识别纯问题页 /question/{qid}（v0.0.15 新增）", () => {
  assert.deepEqual(extractZhihuTarget("https://www.zhihu.com/question/660710248"), {
    kind: "question", id: "660710248",
  });
  assert.equal(
    extractZhihuTarget("https://www.zhihu.com/question/660710248?utm_id=0").kind,
    "question"
  );
  // 优先级：带 /answer/ 的问题链接仍须识别为 answer，不能被纯问题页规则误吞
  assert.equal(
    extractZhihuTarget(
      "https://www.zhihu.com/question/660710248/answer/2035419793214420903"
    ).kind,
    "answer"
  );
});
check("分享文本中的知乎链接可识别为支持内容", () => {
  const text = "如何看这个问题 https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177 一起讨论";
  assert.ok(isZhihuUrl(text));
  assert.ok(isSupportedShare(text));
  assert.ok(!isToutiaoShare(text), "知乎链接不应再走头条通道");
});
check("普通文本不被误判为知乎", () => assert.ok(!isSupportedShare("今天天气不错")));
check("长段正文文字可作为纯文字剪藏", () => {
  const text = "回国那段时间，我妈病了。家里人都不在身边，我每天下班就往医院跑。\n那段时间我才明白，所谓思维方式，其实是在最困难的时候还能把事情一件件做完。".repeat(2);
  assert.ok(isPlainTextClip(text));
  assert.ok(isSupportedShare(text));
  assert.ok(!isPlainTextClip("今天天气不错"));
});

const zhihuInitialData = {
  initialState: {
    entities: {
      answers: {
        "2111727937175151177": {
          id: "2111727937175151177",
          content: "<p>知乎正文<strong>加粗</strong>段落。</p><p>第二段内容。</p>",
          createdTime: 1796257670,
          contentNeedTruncated: false,
          author: { name: "知乎作者" },
          question: { title: "如何正确理解这个问题？" },
        },
      },
      articles: {
        "123456789": {
          id: "123456789",
          title: "专栏文章标题",
          content: "<p>专栏正文内容。</p>",
          createdTime: 1796257670,
          author: { name: "专栏作者" },
        },
      },
      questions: {},
      users: {},
    },
  },
};
const zhihuHtml = `<html><body><script id="js-initialData" type="application/json">${JSON.stringify(zhihuInitialData)}</script></body></html>`;
const {
  parseZhihuPage,
  fetchZhihuArticle,
  extractZhihuInitialData,
  canonicalUrlFromHtml,
  extractZhihuAnswerFromDom,
  zhihuZc0Request,
  pinTitleFromBlocks,
  pinBlocksToHtml,
} = await loadTsWithObsidianStub("zhihu", { tag: "zhihu" });
check("js-initialData 解析", () => {
  const data = extractZhihuInitialData(zhihuHtml);
  assert.ok(data?.initialState?.entities?.answers);
});
check("回答正文/标题/作者/时间正确提取", () => {
  const article = parseZhihuPage(
    zhihuHtml,
    { kind: "answer", id: "2111727937175151177", questionId: "2067224625583494453" },
    "https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177"
  );
  assert.equal(article.title, "如何正确理解这个问题？");
  assert.ok(article.markdown.includes("知乎正文**加粗**段落"));
  assert.equal(article.author, "知乎作者");
  assert.equal(article.publishedAt, 1796257670);
  assert.equal(article.sourceName, "知乎");
});
check("专栏文章正确提取", () => {
  const article = parseZhihuPage(
    zhihuHtml,
    { kind: "article", id: "123456789" },
    "https://zhuanlan.zhihu.com/p/123456789"
  );
  assert.equal(article.title, "专栏文章标题");
  assert.ok(article.markdown.includes("专栏正文内容"));
  assert.equal(article.author, "专栏作者");
});
check("想法 pin 正确提取（content 数组图文混排 + 作者从 users 解析）", () => {
  const pinData = {
    initialState: {
      entities: {
        pins: {
          "2105831528521544302": {
            id: "2105831528521544302",
            content: [
              { type: "text", content: "<p>一个单位最大的悲哀，就是没有人干活。</p>" },
              { type: "image", url: "https://pic1.zhimg.com/test.jpg" },
              { type: "text", content: "<p>这是第二段内容。</p>" },
            ],
            excerptTitle: "<p>一个单位最大的悲哀，就是没有人干活。</p>",
            author: "test-user",
            created: 1794849375,
          },
        },
        users: { "test-user": { name: "花非花" } },
      },
    },
  };
  const pinHtml = `<html><script id="js-initialData">${JSON.stringify(pinData)}</script></html>`;
  const article = parseZhihuPage(
    pinHtml,
    { kind: "pin", id: "2105831528521544302" },
    "https://www.zhihu.com/pin/2105831528521544302"
  );
  assert.equal(article.title, "一个单位最大的悲哀，就是没有人干活");
  assert.ok(article.markdown.includes("一个单位最大的悲哀"));
  assert.ok(article.markdown.includes("![]("), "图片应转为 Markdown 图片");
  assert.ok(article.markdown.includes("这是第二段内容"));
  assert.equal(article.author, "花非花");
  assert.equal(article.publishedAt, 1794849375);
});
check("z_c0 专栏文章请求 zhuanlan API 与对应 Referer", () => {
  const req = zhihuZc0Request({ kind: "article", id: "2102504244372938823" });
  assert.equal(req.url, "https://zhuanlan.zhihu.com/api/articles/2102504244372938823");
  assert.equal(req.referer, "https://zhuanlan.zhihu.com/p/2102504244372938823");
});
check("z_c0 想法请求 pins API，不带无效 include", () => {
  const req = zhihuZc0Request({ kind: "pin", id: "2111786557787092605" });
  assert.equal(req.url, "https://www.zhihu.com/api/v4/pins/2111786557787092605");
  assert.equal(req.referer, "https://www.zhihu.com/pin/2111786557787092605");
});
check("pin 标题：显式 title 优先于正文 | 分割", () => {
  const title = pinTitleFromBlocks([
    { type: "text", title: "<p>官方想法标题</p>", content: "<p>这段不应被当标题 | 后面是正文。</p>" },
  ]);
  assert.equal(title, "官方想法标题");
});
check("pin 标题：无 title 时取竖线前半段", () => {
  const title = pinTitleFromBlocks([
    { type: "text", content: "<p>这是真正的标题 | 后面全是正文内容。</p>" },
  ]);
  assert.equal(title, "这是真正的标题");
});
check("pin 标题：超长时截 30 字并加省略号", () => {
  const long = "一二三四五六七八九".repeat(5);
  const title = pinTitleFromBlocks([{ type: "text", content: long }]);
  assert.equal(Array.from(title).length, 31);
  assert.ok(title.endsWith("…"));
});
check("pin blocks 兼容 original_url 图片与 link 卡片", () => {
  const html = pinBlocksToHtml([
    { type: "image", original_url: "https://pic1.zhimg.com/original.jpg" },
    { type: "link", url: "https://example.com/a", draft_title: "外链标题" },
  ]);
  assert.ok(html.includes('data-original="https://pic1.zhimg.com/original.jpg"'));
  assert.ok(html.includes('<a href="https://example.com/a">外链标题</a>'));
});

const zhihuZc0Cookie = "2|1:0|10:1796639821|4:z_c0|92:Mi4xVGVzdA==";
const { fetchZhihuArticle: fetchZhihuArticleZc0 } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-zc0",
  requestUrlCode:
    "export const requestUrl = async ({url, headers}) => {\n" +
    "  (globalThis.__zc0Urls ||= []).push({url, headers});\n" +
    `  if (url.includes('/api/articles/')) return {status:200, text:'', json:${JSON.stringify({ title: "专栏真实标题", content: "<p>专栏正文内容</p>", author: { name: "专栏作者" }, created: 1796257670 })}, headers:{}};\n` +
    `  if (url.includes('/api/v4/pins/')) return {status:200, text:'', json:${JSON.stringify({ content: [{ type: "text", title: "显式的想法标题", content: "<p>正文 | 不该作标题</p>" }, { type: "image", original_url: "https://pic1.zhimg.com/original.jpg" }], author: { name: "想法作者" }, created: 1794849375 })}, headers:{}};\n` +
    "  return {status:404, text:'', headers:{}};\n" +
    "};\n",
});
await checkAsync("端到端：z_c0 长 ID 专栏文章走 zhuanlan API 取回正文", async () => {
  globalThis.__zc0Urls = [];
  const article = await fetchZhihuArticleZc0(
    "https://zhuanlan.zhihu.com/p/2102504244372938823",
    zhihuZc0Cookie
  );
  assert.equal(article.title, "专栏真实标题");
  assert.ok(article.markdown.includes("专栏正文内容"));
  assert.equal(article.sourceUrl, "https://zhuanlan.zhihu.com/p/2102504244372938823");
  assert.equal(globalThis.__zc0Urls[0].url, "https://zhuanlan.zhihu.com/api/articles/2102504244372938823");
  assert.equal(globalThis.__zc0Urls[0].headers.Referer, "https://zhuanlan.zhihu.com/p/2102504244372938823");
});
await checkAsync("端到端：z_c0 想法解析 blocks 标题与原图", async () => {
  globalThis.__zc0Urls = [];
  const article = await fetchZhihuArticleZc0(
    "https://www.zhihu.com/pin/2111786557787092605",
    zhihuZc0Cookie
  );
  assert.equal(article.title, "显式的想法标题");
  assert.ok(article.markdown.includes("![](") && article.markdown.includes("original.jpg"));
  assert.equal(globalThis.__zc0Urls[0].url, "https://www.zhihu.com/api/v4/pins/2111786557787092605");
});
check("纯问题页 SSR 聚合解析（问题 + 可见回答列表，v0.0.15 新增）", () => {
  const qData = {
    initialState: {
      entities: {
        users: { u0: { name: "提问者" } },
        questions: {
          "660710248": {
            id: "660710248",
            title: "有哪些女主让你觉得真是人间尤物？",
            detail: "<p>问题描述内容</p>",
            answerCount: 1435,
            created: 1720076066,
            author: { name: "提问者" },
          },
        },
        answers: {
          "2035419793214420903": {
            id: "2035419793214420903",
            content: "<p>第一条回答正文。</p>",
            author: { name: "雨先生" },
            createdTime: 1778061894,
          },
          "2051965474787930162": {
            id: "2051965474787930162",
            content: "<p>第二条回答正文。</p>",
            author: { name: "忘世麒麟" },
            createdTime: 1782006692,
            contentNeedTruncated: true,
          },
          // 推荐流里其它问题的回答：必须被归属过滤排除
          "9999999999999999": {
            id: "9999999999999999",
            question: { id: "999999999", title: "别的问题" },
            content: "<p>别的问题的回答正文。</p>",
            author: { name: "无关用户" },
          },
        },
        articles: {},
        pins: {},
      },
    },
  };
  const html = `<html><script id="js-initialData">${JSON.stringify(qData)}</script></html>`;
  const article = parseZhihuPage(
    html,
    { kind: "question", id: "660710248" },
    "https://www.zhihu.com/question/660710248"
  );
  assert.ok(article, "纯问题页应能解析出文章");
  assert.equal(article.title, "有哪些女主让你觉得真是人间尤物？");
  assert.ok(article.markdown.includes("问题描述内容"), "应含问题描述");
  assert.ok(article.markdown.includes("共 1435 个回答"), "应标注回答总数");
  assert.ok(article.markdown.includes("可见的 2 条"), "应标注可见条数");
  assert.ok(article.markdown.includes("### 1. 雨先生"), "应含第一条回答作者");
  assert.ok(article.markdown.includes("第一条回答正文"), "应含第一条回答正文");
  assert.ok(article.markdown.includes("### 2. 忘世麒麟"), "应含第二条回答作者");
  assert.ok(article.markdown.includes("仅显示部分正文"), "截断回答应标注");
  assert.ok(!article.markdown.includes("别的问题的回答正文"), "其它问题的回答不应混入");
  assert.equal(article.author, "提问者");
  assert.equal(article.publishedAt, 1720076066);
  assert.equal(article.sourceUrl, "https://www.zhihu.com/question/660710248");
});
check("SSR 中找不到目标 ID 时不冒用其他回答", () => {
  assert.equal(
    parseZhihuPage(
      zhihuHtml,
      { kind: "answer", id: "999999999999999", questionId: "2067224625583494453" },
      "https://www.zhihu.com/answer/999999999999999"
    ),
    null
  );
});
check("风控页面无 SSR 数据时返回 null", () => {
  assert.equal(parseZhihuPage("<html>unhuman</html>", { kind: "answer", id: "1" }, ""), null);
});
check("SSR 结构改版时按回答 ID 递归找到正文", () => {
  const nested = {
    props: {
      pageProps: {
        question: {
          answers: [
            {
              id: "2102178846015500440",
              content: "<p>嵌套结构里的正文段落。</p>",
              author: { name: "嵌套作者" },
              createdTime: 1796257670,
            },
          ],
        },
      },
    },
  };
  const html = `<html><head><title>人性到底有多复杂？ - 知乎</title></head><body>` +
    `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nested)}</script>` +
    `<div class="modal">登录知乎，问答干货一键收藏</div></body></html>`;
  const article = parseZhihuPage(
    html,
    { kind: "answer", id: "2102178846015500440" },
    "https://www.zhihu.com/question/284310973/answer/2102178846015500440",
    "人性到底有多复杂？"
  );
  assert.ok(article, "应解析到嵌套 SSR 数据里的目标回答");
  assert.ok(article.markdown.includes("嵌套结构里的正文段落"));
  assert.equal(article.author, "嵌套作者");
  assert.equal(article.title, "人性到底有多复杂？");
});
check("结构化数据缺失时从 RichText 容器兜底提取正文", () => {
  const html =
    `<title>人性到底有多复杂？ - 知乎</title>` +
    `<div class="modal">登录知乎，问答干货一键收藏</div>` +
    `<div data-answer-id="2102178846015500440"><div class="RichText"><p>DOM 兜底正文段落。</p></div></div>`;
  const article = extractZhihuAnswerFromDom(
    html,
    { kind: "answer", id: "2102178846015500440" },
    "https://www.zhihu.com/answer/2102178846015500440",
    "人性到底有多复杂？"
  );
  assert.ok(article?.markdown.includes("DOM 兜底正文段落"));
  assert.ok(article.markdown.includes("结构化数据不可用"));
  assert.equal(article.title, "人性到底有多复杂？");
});
check("回答 ID 不在 HTML 中时也能从 RichText 提取最长正文", () => {
  const html =
    `<title>你有哪些很牛逼的思维方式？ - 知乎</title>` +
    `<div class="modal">登录知乎，问答干货一键收藏</div>` +
    `<div class="RichText"><p>短干扰文本。</p></div>` +
    `<div class="RichText"><p>${"正文很长很完整。".repeat(20)}</p></div>`;
  const article = extractZhihuAnswerFromDom(
    html,
    { kind: "answer", id: "2111464529959965131" },
    "https://www.zhihu.com/answer/2111464529959965131",
    "你有哪些很牛逼的思维方式？"
  );
  assert.ok(article, "ID 不在源码也应能提取");
  assert.ok(article.markdown.includes("正文很长很完整"));
  assert.ok(!article.markdown.includes("短干扰文本"));
});
check("window.__INITIAL_STATE__ 赋值形式的 SSR 也能解析", () => {
  const data = {
    initialState: {
      entities: {
        answers: {
          "2102178846015500440": {
            content: "<p>初始状态赋值正文。</p>",
            author: { name: "赋值作者" },
          },
        },
      },
    },
  };
  const html = `<script>window.__INITIAL_STATE__ = ${JSON.stringify(data)};</script>`;
  const article = parseZhihuPage(
    html,
    { kind: "answer", id: "2102178846015500440" },
    "https://www.zhihu.com/answer/2102178846015500440"
  );
  assert.ok(article?.markdown.includes("初始状态赋值正文"));
});
check("canonical 只接受与目标一致的知乎链接", () => {
  const html = `<link rel="canonical" href="https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177">`;
  assert.equal(
    canonicalUrlFromHtml(html, { kind: "answer", id: "2111727937175151177" }),
    "https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177"
  );
  assert.equal(canonicalUrlFromHtml(html, { kind: "answer", id: "999" }), "");
});

const zhihuHtmlWithCanonical =
  `<link rel="canonical" href="https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177">` +
  zhihuHtml;
const { fetchZhihuArticle: fetchZhihuFirstHop } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-firsthop",
  requestUrlCode:
    `export const requestUrl = async ({url}) => {\n` +
    `  if (url === "https://www.zhihu.com/") return {status:200, text:"", headers:{}};\n` +
    `  return {status:302, text:${JSON.stringify(zhihuHtmlWithCanonical)}, headers:{location:"https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177"}};\n` +
    `};\n`,
});
await checkAsync("302 首跳响应体已有正文时直接采用，不再依赖跳转", async () => {
  const article = await fetchZhihuFirstHop(
    "https://www.zhihu.com/answer/2111727937175151177"
  );
  assert.ok(article.markdown.includes("知乎正文**加粗**段落"));
  assert.equal(
    article.sourceUrl,
    "https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177"
  );
});

const { fetchArticle: fetchArticleZhihu } = await loadTsWithObsidianStub("fetcher", {
  tag: "fetcher-zhihu",
  requestUrlCode:
    `export const requestUrl = async () => ({status:200, text:${JSON.stringify(zhihuHtml)}, headers:{}});\n`,
});
await checkAsync("端到端：知乎链接经统一入口抓取为 Markdown", async () => {
  const article = await fetchArticleZhihu(
    "https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177"
  );
  assert.equal(article.title, "如何正确理解这个问题？");
  assert.equal(article.sourceName, "知乎");
  assert.ok(article.markdown.includes("知乎正文**加粗**段落"));
});
const { fetchZhihuArticle: fetchZhihuBlocked } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-blocked",
  requestUrlCode:
    "export const requestUrl = async () => ({status:403, text:'unhuman', headers:{}});\n",
});
await checkAsync("403 时给出明确的知乎风控提示而非头条错误", async () => {
  await assert.rejects(
    () => fetchZhihuBlocked("https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177"),
    /知乎拒绝了当前网络访问/
  );
});
await checkAsync("安全验证失败提示标出自定义 Cookie 状态并给出对应引导", async () => {
  const url = "https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177";
  await assert.rejects(
    () => fetchZhihuBlocked(url),
    (err) => {
      assert.match(err.message, /自定义Cookie=未填/);
      assert.match(err.message, /填入账号登录票据 z_c0/);
      assert.match(err.message, /换网络通常无效/);
      return true;
    }
  );
  await assert.rejects(
    () => fetchZhihuBlocked(url, "__zse_ck=005_TEST"),
    (err) => {
      assert.match(err.message, /自定义Cookie=已填/);
      assert.match(err.message, /可能已失效/);
      return true;
    }
  );
});

console.log("\n[11] 安卓分享菜单入口（知乎链接回归）");

/** 简易 DOM 桩：仅实现分享注入器用到的属性与方法 */
function matchSelector(el, sel) {
  const s = sel.trim();
  if (s.includes(">")) {
    const [p, c] = s.split(">").map((x) => x.trim());
    return matchSelector(el, c) && !!el.parentElement && matchSelector(el.parentElement, p);
  }
  if (/\s/.test(s)) {
    const parts = s.split(/\s+/);
    if (!matchSelector(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      let found = false;
      while (cur) {
        if (matchSelector(cur, parts[i])) {
          found = true;
          cur = cur.parentElement;
          break;
        }
        cur = cur.parentElement;
      }
      if (!found) return false;
    }
    return true;
  }
  const tokens = s.match(/\.[\w-]+|#[\w-]+|\[[^\]]+\]|[\w-]+/g) ?? [];
  for (const token of tokens) {
    if (token.startsWith(".")) {
      if (!(el.className || "").split(/\s+/).includes(token.slice(1))) return false;
    } else if (token.startsWith("[")) {
      const m = token.match(/^\[data-section="?([^"\]]+)"?\]$/);
      if (!m || String(el.attrs["data-section"] ?? "") !== m[1]) return false;
    } else if (el.tag !== token) {
      return false;
    }
  }
  return true;
}

class FakeEl {
  constructor(tag, doc) {
    this.tag = tag;
    this.tagName = String(tag).toUpperCase();
    this.doc = doc;
    this.children = [];
    this.parentElement = null;
    this.attrs = {};
    this.className = "";
    this.style = {};
    this.classList = {
      add: (c) => { if (!this.className.split(/\s+/).includes(c)) this.className = (this.className + " " + c).trim(); },
      remove: (c) => { this.className = this.className.split(/\s+/).filter((x) => x !== c).join(" "); },
      contains: (c) => this.className.split(/\s+/).includes(c),
    };
    this.setCssStyles = (s) => { this.style = { ...this.style, ...s }; };
    this.listeners = {};
    this._text = "";
  }
  instanceOf() {
    return true;
  }
  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  }
  get src() {
    return this.attrs["src"] || "";
  }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (matchSelector(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  appendChild(el) {
    el.parentElement = this;
    this.children.push(el);
    return el;
  }
  get textContent() {
    return (this._text || "") + this.children.map((c) => c.textContent).join(" ");
  }
  set textContent(v) {
    this._text = v;
    this.children = [];
  }
  matches(sel) {
    return matchSelector(this, sel);
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (matchSelector(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  createEl(tag, opts = {}) {
    const el = new FakeEl(tag, this.doc);
    el.className = opts.cls || "";
    if (opts.text) el._text = opts.text;
    this.children.push(el);
    el.parentElement = this;
    return el;
  }
  setText(t) {
    this._text = t;
  }
  setAttribute(k, v) {
    this.attrs[k] = v;
  }
  addEventListener(ev, fn) {
    (this.listeners[ev] ||= []).push(fn);
  }
  click() {
    for (const fn of this.listeners.click || []) fn();
  }
  after(el) {
    const sibs = this.parentElement?.children;
    if (!sibs) return;
    sibs.splice(sibs.indexOf(this) + 1, 0, el);
    el.parentElement = this.parentElement;
  }
  remove() {
    const sibs = this.parentElement?.children;
    if (!sibs) return;
    const i = sibs.indexOf(this);
    if (i >= 0) sibs.splice(i, 1);
  }
}

function makeShareMenu(sharedText) {
  const doc = { body: new FakeEl("body", null) };
  doc.createElement = (tag) => new FakeEl(tag, doc);
  doc.querySelectorAll = (sel) => {
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (matchSelector(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(doc.body);
    return out;
  };
  const menu = doc.createElement("div");
  menu.className = "menu";
  doc.body.children.push(menu);
  menu.parentElement = doc.body;
  const add = (parent, tag, attrs = {}) => {
    const el = doc.createElement(tag);
    Object.assign(el.attrs, attrs);
    parent.children.push(el);
    el.parentElement = parent;
    return el;
  };
  const title = add(menu, "div", { "data-section": "title" });
  const titleItem = add(title, "div");
  titleItem.className = "menu-item-title";
  titleItem.setText(sharedText);
  add(menu, "div", { "data-section": "options" });
  const option = add(menu.children[1], "div", { "data-section": "options" });
  option.className = "menu-item tappable";
  add(menu, "div", { "data-section": "danger" });
  return { doc, menu };
}

const { ShareMenuInjector } = await loadTsWithObsidianStub("share-menu", {
  tag: "share-menu",
  stubExtra:
    "export const Platform = { isMobile: true };\nexport const setIcon = () => {};\n",
});
globalThis.HTMLElement = FakeEl;
globalThis.MutationObserver = class {
  constructor(cb) { globalThis.__mutationCb = cb; }
  observe() {}
  disconnect() {}
};
/** 模拟 Obsidian 在 contextmenu 之后把菜单插入 DOM，触发注入器的 observer */
function fireMenuInserted(menu) {
  if (globalThis.__mutationCb) globalThis.__mutationCb([{ addedNodes: [menu] }]);
}

for (const sharedText of [
  "https://www.zhihu.com/answer/2111742364737990880",
  "如何看待这个回答 https://www.zhihu.com/answer/2111742364737990880 一起讨论",
]) {
  check(`分享菜单识别知乎链接并触发剪藏：${sharedText.slice(0, 24)}...`, () => {
    const { doc, menu } = makeShareMenu(sharedText);
    globalThis.activeDocument = doc;
    const clipped = [];
    const injector = new ShareMenuInjector({ hideShareMenu: false }, (text, dl) => clipped.push({ text, dl }));
    injector.start();
    const button = menu.querySelector(".toutiao-clipper-share-action");
    const imageButton = menu.querySelector(".toutiao-clipper-share-action-images");
    assert.ok(button, "分享菜单应注入「保存到Obsidian笔记」按钮");
    assert.ok(imageButton, "分享菜单应注入「保存到Obsidian笔记（下载图片）」按钮");
    assert.match(button.querySelector(".menu-item-title").textContent, /保存到Obsidian笔记$/);
    assert.match(imageButton.querySelector(".menu-item-title").textContent, /下载图片/);
    button.click();
    assert.equal(clipped.length, 1, "点击后应把知乎分享文本交给剪藏流程");
    assert.match(clipped[0].text, /zhihu\.com\/answer\/2111742364737990880/);
    assert.equal(clipped[0].dl, false, "普通项不下载图片");
    imageButton.click();
    assert.equal(clipped.length, 2, "下载图片项也应触发剪藏");
    assert.equal(clipped[1].dl, true, "下载图片项应传入 downloadImages=true");
    injector.stop();
  });
}
check("分享菜单对非链接文本不触发剪藏", () => {
  const { doc, menu } = makeShareMenu("今天天气不错");
  globalThis.activeDocument = doc;
  const clipped = [];
  const injector = new ShareMenuInjector({ hideShareMenu: false }, (text, dl) => clipped.push({ text, dl }));
  injector.start();
  menu.querySelector(".toutiao-clipper-share-action")?.click();
  assert.equal(clipped.length, 0);
  injector.stop();
});
check("分享菜单接受任意网址（微信链接）", () => {
  const text = "广州美食 https://mp.weixin.qq.com/s/_MhGvA8Er9qCWe1VxPQ29A";
  const { doc, menu } = makeShareMenu(text);
  globalThis.activeDocument = doc;
  const clipped = [];
  const injector = new ShareMenuInjector({ hideShareMenu: false }, (t, dl) => clipped.push({ t, dl }));
  injector.start();
  menu.querySelector(".toutiao-clipper-share-action")?.click();
  assert.equal(clipped.length, 1);
  injector.stop();
});
check("隐藏分享菜单开启：识别到文章链接 → 自动普通剪藏并隐藏菜单", () => {
  const { doc, menu } = makeShareMenu("https://www.zhihu.com/answer/2111742364737990880");
  globalThis.activeDocument = doc;
  const clipped = [];
  const injector = new ShareMenuInjector({ hideShareMenu: true }, (t, dl) => clipped.push({ t, dl }));
  injector.start();
  assert.equal(clipped.length, 1, "应自动执行一次剪藏");
  assert.match(clipped[0].t, /zhihu\.com\/answer/);
  assert.equal(clipped[0].dl, false, "自动执行普通项，不强制下载图片");
  assert.match(menu.className || "", /wbwc-share-menu-hidden/, "菜单应被隐藏");
  assert.equal(menu.querySelector(".toutiao-clipper-share-action"), null, "自动模式无需再注入按钮");
  injector.stop();
});
check("隐藏分享菜单开启但识别不出文章 → 保留菜单供手动选择", () => {
  const { doc, menu } = makeShareMenu("今天天气不错");
  globalThis.activeDocument = doc;
  const clipped = [];
  const injector = new ShareMenuInjector({ hideShareMenu: true }, (t, dl) => clipped.push({ t, dl }));
  injector.start();
  assert.equal(clipped.length, 0, "非文章内容不应自动剪藏");
  assert.doesNotMatch(menu.className || "", /wbwc-share-menu-hidden/, "菜单应保持可见");
  assert.ok(menu.querySelector(".toutiao-clipper-share-action"), "仍应注入按钮供手动选择");
  injector.stop();
});
check("隐藏分享菜单开关实时读取设置，无需重建注入器", () => {
  const settings = { hideShareMenu: false };
  const url = "https://www.zhihu.com/answer/2111742364737990880";
  const first = makeShareMenu(url);
  globalThis.activeDocument = first.doc;
  const clipped = [];
  const injector = new ShareMenuInjector(settings, (t, dl) => clipped.push({ t, dl }));
  injector.start();
  assert.equal(clipped.length, 0, "关闭时不自动执行");
  settings.hideShareMenu = true;
  const second = makeShareMenu(url);
  globalThis.activeDocument = second.doc;
  injector.start();
  assert.equal(clipped.length, 1, "开启后同一个注入器应自动执行");
  assert.match(second.menu.className || "", /wbwc-share-menu-hidden/);
  injector.stop();
});

console.log("\n[11b] 图片长按菜单：下载此图片（Menu API 注入）");
const { ImageContextMenuInjector: ImageMenuInjector, isRemoteImageUrl } = await loadTsWithObsidianStub("image-context-menu", {
  tag: "image-menu-api",
  stubExtra:
    "export const Platform = { isMobile: true };\n" +
    "export const setIcon = () => {};\n" +
    "export class Menu {\n" +
    "  constructor(){ this.items = []; }\n" +
    "  addItem(cb){\n" +
    "    const it = { title:'', section:'', icon:'', fn:null,\n" +
    "      setTitle(t){ this.title=t; return this; },\n" +
    "      setSection(s){ this.section=s; return this; },\n" +
    "      setIcon(i){ this.icon=i; return this; },\n" +
    "      onClick(f){ this.fn=f; return this; } };\n" +
    "    cb(it); this.items.push(it); return this;\n" +
    "  }\n" +
    "  showAtMouseEvent(){ return this; }\n" +
    "  showAtPosition(){ return this; }\n" +
    "}\n" +
    "globalThis.__TestMenu = Menu;\n",
});
const TestMenu = globalThis.__TestMenu;

/** 图片长按场景：doc 支持 contextmenu 捕获监听 + 手动派发 */
function makeImageDoc() {
  const listeners = {};
  const doc = { body: new FakeEl("body", null) };
  doc.createElement = (tag) => new FakeEl(tag, doc);
  doc.querySelectorAll = () => [];
  doc.addEventListener = (ev, fn) => { (listeners[ev] ||= []).push(fn); };
  doc.removeEventListener = (ev, fn) => {
    listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn);
  };
  doc.fireContextMenu = (img) => {
    for (const fn of listeners.contextmenu || []) fn({ target: img });
  };
  doc.listenerCount = (ev) => (listeners[ev] || []).length;
  return doc;
}
function makeImage(src) {
  const img = new FakeEl("img", null);
  if (src !== undefined) img.attrs["src"] = src;
  return img;
}
/** 模拟 Obsidian 弹出菜单：触发被包装的 showAtMouseEvent */
function showImageMenu() {
  const menu = new TestMenu();
  menu.showAtMouseEvent();
  return menu;
}

check("isRemoteImageUrl：仅 http(s) 外链为网络图", () => {
  assert.equal(isRemoteImageUrl("https://x.com/a.jpeg"), true);
  assert.equal(isRemoteImageUrl("http://x.com/a.jpeg"), true);
  assert.equal(isRemoteImageUrl("app://local/abc.png"), false);
  assert.equal(isRemoteImageUrl("data:image/png;base64,AAAA"), false);
  assert.equal(isRemoteImageUrl("blob:app://obsidian.md/uuid"), false);
  assert.equal(isRemoteImageUrl("assets/local.png"), false);
  assert.equal(isRemoteImageUrl(""), false);
});
check("网络图长按 → Menu 加「下载此图片」，点击回调收到 src", () => {
  const doc = makeImageDoc();
  globalThis.activeDocument = doc;
  const got = [];
  const injector = new ImageMenuInjector((url) => got.push(url));
  injector.start();
  doc.fireContextMenu(makeImage("https://x.com/a.jpeg"));
  const menu = showImageMenu();
  const item = menu.items.find((x) => x.title === "下载此图片");
  assert.ok(item, "网络图长按后菜单应含下载项");
  assert.equal(item.section, "image");
  item.fn();
  assert.deepEqual(got, ["https://x.com/a.jpeg"]);
  injector.stop();
});
check("本地图长按 → 菜单不加下载项", () => {
  const doc = makeImageDoc();
  globalThis.activeDocument = doc;
  const injector = new ImageMenuInjector(() => {});
  injector.start();
  doc.fireContextMenu(makeImage("app://local/abc.png"));
  assert.equal(showImageMenu().items.length, 0);
  injector.stop();
});
check("非图片长按 / 图片无 src → 不加下载项", () => {
  const a = makeImageDoc();
  globalThis.activeDocument = a;
  const inj1 = new ImageMenuInjector(() => {});
  inj1.start();
  a.fireContextMenu(new FakeEl("div", null));
  assert.equal(showImageMenu().items.length, 0);
  inj1.stop();

  const b = makeImageDoc();
  globalThis.activeDocument = b;
  const inj2 = new ImageMenuInjector(() => {});
  inj2.start();
  b.fireContextMenu(makeImage());
  assert.equal(showImageMenu().items.length, 0);
  inj2.stop();
});
check("移动端 showAtPosition 兜底也能加项", () => {
  const doc = makeImageDoc();
  globalThis.activeDocument = doc;
  const injector = new ImageMenuInjector(() => {});
  injector.start();
  doc.fireContextMenu(makeImage("https://x.com/m.jpeg"));
  const menu = new TestMenu();
  menu.showAtPosition({ x: 0, y: 0 });
  assert.ok(menu.items.find((x) => x.title === "下载此图片"), "showAtPosition 也应挂上下载项");
  injector.stop();
});
check("stop 后恢复 Menu 原型并移除 contextmenu 监听", () => {
  const doc = makeImageDoc();
  globalThis.activeDocument = doc;
  const injector = new ImageMenuInjector(() => {});
  const origShow = TestMenu.prototype.showAtMouseEvent;
  const origPos = TestMenu.prototype.showAtPosition;
  injector.start();
  assert.notEqual(TestMenu.prototype.showAtMouseEvent, origShow, "start 应包装 showAtMouseEvent");
  assert.equal(doc.listenerCount("contextmenu"), 1);
  injector.stop();
  assert.equal(TestMenu.prototype.showAtMouseEvent, origShow, "stop 应恢复原型");
  assert.equal(TestMenu.prototype.showAtPosition, origPos, "stop 应恢复原型");
  assert.equal(doc.listenerCount("contextmenu"), 0, "stop 应移除监听");
});

console.log("\n[12] 任意网址：通用正文通道");
const wechatHtml = `<html><head>
<title>广州美食鄙视链，来旅游照着吃！</title>
<meta property="og:title" content="广州美食鄙视链，来旅游照着吃！">
<meta name="author" content="广州吃喝玩乐">
<link rel="canonical" href="https://mp.weixin.qq.com/s/_MhGvA8Er9qCWe1VxPQ29A">
<script>var ct = "1762770000";</script>
</head><body>
<h1 id="activity-name">广州美食鄙视链，来旅游照着吃！</h1>
<span id="js_name">广州吃喝玩乐</span>
<div id="js_content"><p>很多外地朋友提到广东的美食，第一反应都是肠粉。</p><p>分享一些来广州必吃的美食。</p></div>
</body></html>`;
check("任意 http(s) 链接都被识别为可剪藏内容", () => {
  assert.ok(hasWebUrl("广州美食 https://mp.weixin.qq.com/s/_MhGvA8Er9qCWe1VxPQ29A"));
  assert.ok(isSupportedShare("广州美食 https://mp.weixin.qq.com/s/_MhGvA8Er9qCWe1VxPQ29A"));
  assert.ok(!hasWebUrl("今天天气不错"));
});
const { fetchGenericArticle } = await loadTsWithObsidianStub("generic", {
  tag: "generic",
  requestUrlCode:
    `export const requestUrl = async () => ({status:200, text:${JSON.stringify(wechatHtml)}, headers:{}});\n`,
});
await checkAsync("通用通道提取微信公众号标题/作者/时间/正文", async () => {
  const article = await fetchGenericArticle(
    "广州美食 https://mp.weixin.qq.com/s/_MhGvA8Er9qCWe1VxPQ29A"
  );
  assert.equal(article.title, "广州美食鄙视链，来旅游照着吃！");
  assert.equal(article.author, "广州吃喝玩乐");
  assert.equal(article.publishedAt, 1762770000);
  assert.equal(article.sourceUrl, "https://mp.weixin.qq.com/s/_MhGvA8Er9qCWe1VxPQ29A");
  assert.match(article.markdown, /第一反应都是肠粉/);
  assert.equal(article.sourceName, "mp.weixin.qq.com");
});
// SPA 空壳页：正文是前端渲染的，服务端 HTML 只有 <div id="app">，
// 正文数据内嵌在打包 JS 的 JSON.parse(`...`) 里（如学术主页的论文列表）。
const spaHtml = `<!doctype html><html lang="en"><head><meta charset="UTF-8">
<title>Renjie Chen's Homepage</title>
<script type="module" crossorigin src="/~renjiec/assets/app-ABC.js"></script>
</head><body><div id="app"></div></body></html>`;
const spaJs = `var uk=JSON.parse(\`[{"id":"toro","title":{"en":"TORO Curves","zh":"TORO曲线：极大曲率控制的插值曲线"},"authors":"Bowen Jiang, Renjie Chen","venue":"ACM Trans. Graph.","year":"2026","abstract":{"en":"We introduce TORO curves","zh":"我们提出TORO曲线，一种新型连续插值样条族"},"publisher_link":"https://dl.acm.org/doi/10.1145/1"},{"id":"agc","title":{"en":"Anisotropic Green Coordinates","zh":"各向异性格林坐标"},"authors":"Renjie Chen","venue":"ACM TOG","year":"2025","abstract":{"zh":"研究空间变形中的各向异性"},"publisher_link":"https://dl.acm.org/doi/10.1145/2"}]\`);var PS={pubs_title:"论文",nav_teaching:"教学",nav_announcements:"公告",pubs_phd_thesis:"博士学位论文",pubs_phd_thesis_title:"内容敏感的图像重映射算法研究, 浙江大学, 2010年6月"};var ck=\`name: Renjie Chen|陈仁杰\\r\\nemail: renjiec at ustc.edu.cn\\r\\naffiliation1: USTC|中国科学技术大学|http://en.ustc.edu.cn\\r\\n\`;var dk=\`Computer Aided Geometric Design|计算机辅助几何设计|cagd2026|EditPen\\r\\nMathematical Modelling|数学建模|mm2026|Notebook\\r\\n\`;var fk=\`en:We have openings for postdoc positions.\\r\\nzh:我们现有博士后职位空缺，欢迎联系。\\r\\n\`;var sk={"Ligang Liu":"http://staff.ustc.edu.cn/~lgliu/","Craig Gotsman":"https://example.com/gotsman"};var ik=["Geometry Processing","Geometric Modeling"];`;
const { fetchGenericArticle: fetchSpa } = await loadTsWithObsidianStub("generic", {
  tag: "generic-spa",
  requestUrlCode:
    `export const requestUrl = async ({url}) => {\n` +
    `  if (/\\.js(\\?|$)/.test(url)) return {status:200, text:${JSON.stringify(spaJs)}, headers:{}};\n` +
    `  return {status:200, text:${JSON.stringify(spaHtml)}, headers:{}};\n` +
    `};\n`,
});
await checkAsync("SPA 空壳页：从打包 JS 的 JSON.parse 数据提取论文正文", async () => {
  const article = await fetchSpa("http://staff.ustc.edu.cn/~renjiec/");
  assert.equal(article.title, "Renjie Chen's Homepage");
  assert.match(article.markdown, /TORO曲线/);
  assert.match(article.markdown, /Bowen Jiang, Renjie Chen/);
  assert.match(article.markdown, /各向异性格林坐标/);
  assert.match(article.markdown, /我们提出TORO曲线/);
  assert.match(article.markdown, /dl\.acm\.org\/doi/);
});
await checkAsync("SPA 辅助栏目：从 ck/dk/fk 提取个人信息、教学、公告", async () => {
  const article = await fetchSpa("http://staff.ustc.edu.cn/~renjiec/");
  assert.match(article.markdown, /## 个人信息/);
  assert.match(article.markdown, /陈仁杰（Renjie Chen）/);
  assert.match(article.markdown, /邮箱：renjiec at ustc\.edu\.cn/);
  assert.match(article.markdown, /中国科学技术大学（USTC） \[链接\]/);
  assert.match(article.markdown, /## 教学/);
  assert.match(article.markdown, /计算机辅助几何设计（Computer Aided Geometric Design）/);
  assert.match(article.markdown, /数学建模（Mathematical Modelling）/);
  assert.match(article.markdown, /## 公告/);
  assert.match(article.markdown, /我们现有博士后职位空缺/);
  assert.ok(!article.markdown.includes("We have openings"), "中文优先时不输出英文招聘");
});
await checkAsync("SPA 辅助栏目：栏目名 PS 作小标题 + 博士论文 + 合作者 + 关键词", async () => {
  const article = await fetchSpa("http://staff.ustc.edu.cn/~renjiec/");
  assert.match(article.markdown, /## 论文/, "pubs_title 作为论文段小标题");
  assert.match(article.markdown, /## 博士学位论文/);
  assert.match(article.markdown, /内容敏感的图像重映射算法研究, 浙江大学, 2010年6月/);
  assert.match(article.markdown, /## 合作者/);
  assert.match(article.markdown, /\[Ligang Liu\]\(http:\/\/staff\.ustc\.edu\.cn\/~lgliu\/\)/);
  assert.match(article.markdown, /## 关键词/);
  assert.match(article.markdown, /Geometry Processing、Geometric Modeling/);
});
const { fetchGenericArticle: fetchSpaFail } = await loadTsWithObsidianStub("generic", {
  tag: "generic-spa-fail",
  requestUrlCode:
    `export const requestUrl = async ({url}) => {\n` +
    `  if (/\\.js(\\?|$)/.test(url)) return {status:200, text:"var x=1;", headers:{}};\n` +
    `  return {status:200, text:${JSON.stringify(spaHtml)}, headers:{}};\n` +
    `};\n`,
});
await checkAsync("SPA 空壳页 JS 无可用数据时仍报未抓取到正文", async () => {
  await assert.rejects(
    () => fetchSpaFail("http://example.com/"),
    /未抓取到正文/
  );
});
const { fetchArticle: fetchArticleGeneric } = await loadTsWithObsidianStub("fetcher", {
  tag: "fetcher-generic",
  requestUrlCode:
    `export const requestUrl = async ({url}) => {\n` +
    `  if (/toutiao/.test(url)) throw new Error("微信链接不应走头条通道");\n` +
    `  return {status:200, text:${JSON.stringify(wechatHtml)}, headers:{}};\n` +
    `};\n`,
});
await checkAsync("统一入口按域名分流，未知站点走通用通道", async () => {
  const article = await fetchArticleGeneric(
    "广州美食 https://mp.weixin.qq.com/s/_MhGvA8Er9qCWe1VxPQ29A"
  );
  assert.equal(article.title, "广州美食鄙视链，来旅游照着吃！");
  assert.equal(article.sourceName, "mp.weixin.qq.com");
});

console.log("\n[13] 知乎 403：重定向与 Cookie 重试");
const zhihuRedirectHtml = `<html><head><script id="js-initialData">${JSON.stringify({
  initialState: {
    entities: {
      answers: {
        "2102178846015500440": {
          content: "<p>重定向后的正文内容</p>",
          createdTime: 1762770000,
          author: { name: "知乎作者A" },
          question: { title: "人性到底有多复杂？" },
        },
      },
      articles: {},
      questions: {},
      users: {},
    },
  },
})}</script></head><body></body></html>`;
const { fetchZhihuArticle: fetchZhihuRedirect } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-redirect",
  requestUrlCode:
    `export const requestUrl = async ({url}) => {\n` +
    `  if (url === "https://www.zhihu.com/") return {status:200, text:"", headers:{}};\n` +
    `  if (url === "https://www.zhihu.com/answer/2102178846015500440") {\n` +
    `    return {status:302, text:"", headers:{location:"https://www.zhihu.com/question/284310973/answer/2102178846015500440"}};\n` +
    `  }\n` +
    `  return {status:200, text:${JSON.stringify(zhihuRedirectHtml)}, headers:{}};\n` +
    `};\n`,
});
await checkAsync("裸 /answer/ 链接经 302 Location 得到规范问题链接", async () => {
  const article = await fetchZhihuRedirect(
    "https://www.zhihu.com/answer/2102178846015500440"
  );
  assert.equal(article.title, "人性到底有多复杂？");
  assert.equal(
    article.sourceUrl,
    "https://www.zhihu.com/question/284310973/answer/2102178846015500440"
  );
  assert.match(article.markdown, /重定向后的正文内容/);
});
globalThis.__zhihuCookieSeen = false;
const { fetchZhihuArticle: fetchZhihuRetry } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-retry",
  requestUrlCode:
    `let n = 0;\n` +
    `export const requestUrl = async ({url, headers}) => {\n` +
    `  if (url === "https://www.zhihu.com/") return {status:200, text:"", headers:{}};\n` +
    `  if (String(headers.Cookie || "").includes("_xsrf=xyz")) globalThis.__zhihuCookieSeen = true;\n` +
    `  n += 1;\n` +
    `  if (n === 1) return {status:403, text:"", headers:{"set-cookie":"_xsrf=xyz; path=/"}};\n` +
    `  return {status:200, text:${JSON.stringify(zhihuRedirectHtml)}, headers:{}};\n` +
    `};\n`,
});
await checkAsync("403 后携带站点 Cookie 重试成功", async () => {
  const article = await fetchZhihuRetry(
    "https://www.zhihu.com/answer/2102178846015500440"
  );
  assert.match(article.markdown, /重定向后的正文内容/);
  assert.equal(globalThis.__zhihuCookieSeen, true, "重试请求应带上 _xsrf Cookie");
});

// WebView fetch 通道：知乎 CORS 放行 app://obsidian.md，走 Chromium 网络栈
globalThis.window = {};
globalThis.__webviewFetchCalls = [];
globalThis.fetch = async (url, init) => {
  globalThis.__webviewFetchCalls.push({ url, init });
  return {
    status: 200,
    url: "https://www.zhihu.com/question/284310973/answer/2111464529959965131",
    text: async () => zhihuRedirectHtml,
    headers: { get: () => null },
  };
};
const { fetchZhihuArticle: fetchZhihuWebview } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-webview",
  requestUrlCode:
    `export const requestUrl = async () => { throw new Error("不应走 requestUrl 通道"); };\n`,
});
await checkAsync("WebView fetch 通道直接拿到正文且带 credentials", async () => {
  const article = await fetchZhihuWebview(
    "https://www.zhihu.com/answer/2102178846015500440"
  );
  assert.match(article.markdown, /重定向后的正文内容/);
  // 首次 fetch 预热首页 Cookie，第二次才是正文请求
  assert.equal(globalThis.__webviewFetchCalls.length, 2);
  assert.equal(globalThis.__webviewFetchCalls[0].url, "https://www.zhihu.com/");
  const answerCall = globalThis.__webviewFetchCalls.find((c) => String(c.url).includes("/answer/"));
  assert.ok(answerCall, "应有正文页请求");
  assert.equal(answerCall.init.credentials, "include");
});
delete globalThis.window;
globalThis.fetch = async () => { throw new Error("fetch 不可用"); };

// 知乎 Cookie 规范化：只接受 z_c0 登录票据
console.log("\n[14] 知乎 Cookie 规范化（z_c0 only）");
const { normalizeZhihuCookie, extractZc0 } = await loadTsWithObsidianStub("zhihu", { tag: "zhihu-cookie-norm" });
check("normalizeZhihuCookie：旧 __zse_ck 值不再接受", () => {
  assert.equal(normalizeZhihuCookie("005_ABC"), "");
  assert.equal(normalizeZhihuCookie("__zse_ck=005_ABC; d_c0=xyz"), "");
});
check("normalizeZhihuCookie：空值返回空", () => {
  assert.equal(normalizeZhihuCookie(""), "");
  assert.equal(normalizeZhihuCookie("   "), "");
});

// z_c0 登录票据通道（v1.0.7 核心：安卓端绕开安全验证 SPA）
console.log("\n[14b] z_c0 登录票据通道");
const ZC0_RAW = "2|1:0|10:1796639821|4:z_c0|92:Mi4xX0xtVEFnQUFBQUJ3c0FBQUFBQT09";
check("extractZc0：从整段 Cookie 挑出 z_c0（掠过 d_c0/zse 等段）", () => {
  const header = `d_c0=abc; z_c0=${ZC0_RAW}; __zse_ck=005_x; _xsrf=y`;
  assert.equal(extractZc0(header), ZC0_RAW);
});
check("extractZc0：裸 z_c0 值原样返回（数字开头含 |4:z_c0| 段，不误判为 __zse_ck）", () => {
  assert.equal(extractZc0(ZC0_RAW), ZC0_RAW);
});
check("extractZc0：Cookie: 前缀整行也能挑出", () => {
  assert.equal(extractZc0(`Cookie: z_c0=${ZC0_RAW}`), ZC0_RAW);
});
check("extractZc0：旧 __zse_ck 值不误挑，返回空", () => {
  assert.equal(extractZc0("__zse_ck=005_ABC"), "");
  assert.equal(extractZc0("005_ABC=xyz"), "");
});
check("normalizeZhihuCookie：识别 z_c0 裸值/整段，补成 z_c0= 而不误加 __zse_ck", () => {
  assert.equal(normalizeZhihuCookie(ZC0_RAW), `z_c0=${ZC0_RAW}`);
  assert.equal(normalizeZhihuCookie(`d_c0=x; z_c0=${ZC0_RAW}`), `z_c0=${ZC0_RAW}`);
});

// z_c0 API 通道端到端：带 Cookie 打 /api/v4/answers/{id}，从 JSON 拿正文
globalThis.__zc0ApiSeen = {};
const { fetchZhihuArticle: fetchZhihuZc0 } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-zc0-api",
  requestUrlCode:
    `export const requestUrl = async ({url, method, headers}) => {\n` +
    `  globalThis.__zc0ApiSeen = {url, method, headers};\n` +
    `  if (url.includes("/api/v4/answers/")) {\n` +
    `    return {status:200, json: {\n` +
    `      id: "2111727937175151177",\n` +
    `      content: "<p>知乎正文**加粗**段落 z_c0 通道</p>",\n` +
    `      question: {id: "2067224625583494453", title: "知乎问题标题"},\n` +
    `      author: {name: "作者甲", headline: "简介"},\n` +
    `      voteup_count: 42, comment_count: 7, created_time: 1700000000\n` +
    `    }, text: "", headers:{}};\n` +
    `  }\n` +
    `  return {status:200, text:'<title>安全验证</title>', headers:{}};\n` +
    `};\n`,
});
await checkAsync("z_c0 通道：调用 JSON API 并从 content 拿到正文（无 SSR/无验证页）", async () => {
  const article = await fetchZhihuZc0(
    "https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177",
    `z_c0=${ZC0_RAW}`
  );
  assert.ok(article.markdown.includes("知乎正文**加粗**段落 z_c0 通道"), "应从 API content 拿正文");
  assert.equal(article.title, "知乎问题标题");
  assert.equal(article.author, "作者甲");
});
check("z_c0 通道：method 大写 GET、Cookie 带 z_c0、Referer 指向问题页、不带指纹头", () => {
  const s = globalThis.__zc0ApiSeen || {};
  assert.equal(s.method, "GET", "安卓原生层要求 method 大写");
  assert.match(s.url, /\/api\/v4\/answers\/2111727937175151177\?include=/);
  assert.ok(String(s.headers?.Cookie || "").startsWith("z_c0="), "应带 z_c0 Cookie");
  assert.equal(s.headers?.["sec-ch-ua-platform"], undefined, "不发送平台指纹头");
  assert.match(s.headers?.Referer || "", /question\/2067224625583494453/);
});
await checkAsync("z_c0 通道：粘贴整段 Cookie 也能命中（自动挑出 z_c0）", async () => {
  const article = await fetchZhihuZc0(
    "https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177",
    `d_c0=abc; z_c0=${ZC0_RAW}; _xsrf=y`
  );
  assert.ok(article.markdown.includes("z_c0 通道"), "整段 Cookie 应挑出 z_c0 并命中 API");
});
// z_c0 失败时降级到旧通道（SSR）仍能拿到正文
globalThis.__zc0FallbackApiTried = false;
const { fetchZhihuArticle: fetchZhihuZc0Fallback } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-zc0-fallback",
  requestUrlCode:
    `export const requestUrl = async ({url, headers}) => {\n` +
    `  if (url === "https://www.zhihu.com/") return {status:200, text:"", headers:{}};\n` +
    `  if (url.includes("/api/v4/answers/")) {\n` +
    `    globalThis.__zc0FallbackApiTried = true;\n` +
    `    return {status:403, text:"登录失效", headers:{}};\n` +
    `  }\n` +
    `  return {status:200, text:${JSON.stringify(zhihuHtml)}, headers:{}};\n` +
    `};\n`,
});
await checkAsync("z_c0 失效时回落默认通道仍拿到正文", async () => {
  const article = await fetchZhihuZc0Fallback(
    "https://www.zhihu.com/question/2067224625583494453/answer/2111727937175151177",
    `z_c0=EXPIRED`
  );
  assert.equal(globalThis.__zc0FallbackApiTried, true, "应先尝试 z_c0 API");
  assert.ok(article.markdown.includes("知乎正文**加粗**段落"), "降级后应从 SSR 拿到正文");
});

// pin 端到端：/pin/{id} 走 Cookie 通道，请求的 URL 必须是 /pin/ 而非 /p/
console.log("\n[15] 知乎想法 pin 端到端");
globalThis.__pinRequestedUrl = "";
const { fetchZhihuArticle: fetchPin } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-pin-e2e",
  requestUrlCode:
    `const pinData = { initialState: { entities: { pins: { "2105831528521544302": {\n` +
    `  id: "2105831528521544302",\n` +
    `  content: [{ type: "text", content: "<p>想法正文内容足够长能够识别</p>" }, { type: "image", url: "https://pic.zhimg.com/a.jpg" }],\n` +
    `  excerptTitle: "<p>想法正文内容足够长能够识别</p>", author: "u1", created: 1794849375\n` +
    `} }, users: { u1: { name: "想法作者" } } } } };\n` +
    `const pinHtml = '<html><script id="js-initialData">' + JSON.stringify(pinData) + '</script></html>';\n` +
    `export const requestUrl = async ({url}) => {\n` +
    `  globalThis.__pinRequestedUrl = url;\n` +
    `  return {status:200, text:pinHtml, headers:{}};\n` +
    `};\n`,
});
await checkAsync("pin 链接端到端抓取成功且使用 /pin/ 规范地址", async () => {
  const article = await fetchPin(
    "https://www.zhihu.com/pin/2105831528521544302",
    "__zse_ck=005_TEST"
  );
  assert.ok(article.markdown.includes("想法正文内容"), "应拿到想法正文");
  assert.ok(article.markdown.includes("![]("), "应含图片");
  assert.equal(article.author, "想法作者");
  assert.match(globalThis.__pinRequestedUrl, /zhihu\.com\/pin\/2105831528521544302/);
});

// 纯问题页端到端：/question/{qid} 走 Cookie 通道，请求 URL 必须是问题页而非 /p/ 或 /api/
console.log("\n[15b] 知乎纯问题页端到端");
globalThis.__questionRequestedUrl = "";
const { fetchZhihuArticle: fetchQuestion } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-question-e2e",
  requestUrlCode:
    `const qData = { initialState: { entities: {\n` +
    `  questions: { "660710248": { id:"660710248", title:"问题标题测试", detail:"<p>问题描述测试</p>",\n` +
    `    answerCount: 1435, created:1720076066, author:{name:"提问者"} } },\n` +
    `  answers: { "2035419793214420903": { id:"2035419793214420903",\n` +
    `    content:"<p>问题页首条回答正文内容足够长用于验证解析是否成功</p>", author:{name:"回答者甲"} } },\n` +
    `  users: {}, articles: {}, pins: {}\n` +
    `} } };\n` +
    `const qHtml = '<html><script id="js-initialData">' + JSON.stringify(qData) + '</script></html>';\n` +
    `export const requestUrl = async ({url}) => {\n` +
    `  if (url === "https://www.zhihu.com/") return {status:200, text:"", headers:{}};\n` +
    `  globalThis.__questionRequestedUrl = url;\n` +
    `  return {status:200, text:qHtml, headers:{}};\n` +
    `};\n`,
});
await checkAsync("纯问题页 /question/{qid} 端到端剪藏成功且 URL 正确", async () => {
  const article = await fetchQuestion(
    "https://www.zhihu.com/question/660710248",
    "__zse_ck=005_TEST"
  );
  assert.equal(article.title, "问题标题测试");
  assert.ok(article.markdown.includes("问题页首条回答正文内容足够长用于验证解析是否成功"));
  assert.equal(
    globalThis.__questionRequestedUrl,
    "https://www.zhihu.com/question/660710248",
    "应请求问题页 URL，不能拼成 /p/ 或 /api/"
  );
});

// 专栏文章长 ID：zhuanlan 域名请求 + SSR 实体键不等于 URL ID 时兜底
console.log("\n[15c] 知乎专栏长 ID 文章（zhuanlan 域名 + 实体键不匹配）");
const LONG_ID = "2102504244372938823";
const zhuanlanData = {
  initialState: {
    entities: {
      // 实体键是内部短 content_id，而非 URL 里的长 ID
      articles: {
        "287075197": {
          id: "287075197",
          title: "坏人是怎么炼成的？",
          content: "<p>跟一个大佬聊了三个多小时，讲的是做人的道理。</p><p>第二段正文内容。>></p>",
          created: 1793160000,
          author: { name: "专栏作者" },
        },
      },
      answers: {}, questions: {}, pins: {}, users: {},
    },
  },
};
const zhuanlanHtml =
  `<html><head><title>坏人是怎么炼成的？ - 知乎</title></head><body>` +
  `<script id="js-initialData">${JSON.stringify(zhuanlanData)}</script></body></html>`;

check("(zhuanlan) 按页面标题兜底找到实体键不匹配的文章正文", () => {
  const article = parseZhihuPage(
    zhuanlanHtml,
    { kind: "article", id: LONG_ID },
    `https://zhuanlan.zhihu.com/p/${LONG_ID}`,
    "坏人是怎么炼成的？"
  );
  assert.ok(article, "应兜底找到文章实体");
  assert.equal(article.title, "坏人是怎么炼成的？");
  assert.ok(article.markdown.includes("跟一个大佬聊了三个多小时"));
  assert.equal(article.author, "专栏作者");
});

globalThis.__zhuanlanRequestedUrls = [];
const { fetchZhihuArticle: fetchZhuanlanArticle } = await loadTsWithObsidianStub("zhihu", {
  tag: "zhihu-zhuanlan-longid",
  requestUrlCode:
    `const longHtml = ${JSON.stringify(zhuanlanHtml)};\n` +
    `export const requestUrl = async ({url}) => {\n` +
    `  globalThis.__zhuanlanRequestedUrls.push(url);\n` +
    `  if (url === "https://www.zhihu.com/") return {status:200, text:"", headers:{}};\n` +
    `  // 长 ID 在 www 域名返回 404，只有 zhuanlan 域名有正文\n` +
    `  if (url.indexOf("www.zhihu.com/p/") >= 0) return {status:404, text:"404", headers:{}};\n` +
    `  return {status:200, text:longHtml, headers:{}};\n` +
    `};\n`,
});
await checkAsync("(zhuanlan) 长 ID 文章不改写成 www 域名，端到端拿到正文", async () => {
  delete globalThis.window;
  globalThis.fetch = async () => { throw new Error("fetch 未启用"); };
  const article = await fetchZhuanlanArticle(`https://zhuanlan.zhihu.com/p/${LONG_ID}?share_code=7ibmTCZFvmyv`);
  assert.ok(article, "应拿到文章");
  assert.ok(article.markdown.includes("跟一个大佬聊了三个多小时"), "应拿到正文");
  assert.equal(article.sourceUrl, `https://zhuanlan.zhihu.com/p/${LONG_ID}`, "原文链接应保留 zhuanlan 域名");
  const reqs = globalThis.__zhuanlanRequestedUrls || [];
  assert.ok(
    reqs.some((u) => u.indexOf(`zhuanlan.zhihu.com/p/${LONG_ID}`) >= 0),
    "应请求 zhuanlan 域名文章页"
  );
  assert.ok(
    !reqs.some((u) => u.indexOf(`www.zhihu.com/p/${LONG_ID}`) >= 0),
    "不应改写成 www 域名（该地址返回 404）"
  );
});

// 左侧边栏 ribbon 按钮：已改为「下载当前笔记中的图片」；输入网址仍保留在命令面板入口
console.log("\n[16] 左侧边栏 ribbon 按钮（下载当前笔记图片）与命令入口");
globalThis.__notices = [];
globalThis.__commands = [];
globalThis.__protocols = {};
globalThis.__modalOpened = 0;
globalThis.__modalClosed = 0;
globalThis.__makeContentEl = () => {
  const el = {
    children: [], style: {}, value: "", tag: "", handlers: {},
    addEventListener(t, fn) { this.handlers[t] = fn; },
    setAttribute(k, v) { this.attrs = this.attrs || {}; this.attrs[k] = v; },
    setCssStyles(s) { this.style = { ...(this.style || {}), ...s }; },
    classList: { add() {}, remove() {}, contains() { return false; } },
    createEl(tag, opts) { const c = globalThis.__makeContentEl(); c.tag = tag; c.opts = opts; this.children.push(c); return c; },
    createDiv(opts) { return this.createEl("div", opts); },
    createSpan(opts) { return this.createEl("span", opts); },
    focus() {}, empty() { this.children = []; },
  };
  return el;
};
const mainObsStub = path.join(buildDir, "obsidian_stub_main.mjs");
fs.writeFileSync(mainObsStub,
  "export class Notice { constructor(m,t){ this.message=m; globalThis.__notices.push(m); } setMessage(m){ this.message=m; globalThis.__notices.push(m); } hide(){ globalThis.__noticeHidden=(globalThis.__noticeHidden||0)+1; } }\n" +
  "export const normalizePath = p => p;\n" +
  "export class TFile {}\nexport class App {}\n" +
  "export class Platform { static isMobile = true; }\n" +
  "export class PluginSettingTab { constructor(){} }\n" +
  "export class Setting { setName(){return this} setDesc(){return this} addText(){return this} addToggle(){return this} }\n" +
  "export class Plugin {\n" +
  "  constructor(app){ this.app=app; app.workspace={ getLeaf: () => ({ openFile: async()=>{} }), getActiveFile: () => ({ extension:'md', basename:'当前笔记' }) }; app.vault={ read: async()=>(globalThis.__noteContent||''), modify: async()=>{} }; }\n" +
  "  addRibbonIcon(icon,title,cb){ globalThis.__ribbon={icon,title,cb}; return {}; }\n" +
  "  addCommand(cmd){ globalThis.__commands.push(cmd); }\n" +
  "  registerObsidianProtocolHandler(id,cb){ globalThis.__protocols[id]=cb; }\n" +
  "  addSettingTab(){}\n  async loadData(){ return {}; }\n  async saveData(){}\n" +
  "}\n" +
  "export class Modal {\n" +
  "  constructor(app){ this.app=app; this.contentEl=globalThis.__makeContentEl(); globalThis.__lastModal=this; }\n" +
  "  open(){ globalThis.__modalOpened++; this.onOpen(); }\n" +
  "  close(){ globalThis.__modalClosed++; this.onClose(); }\n" +
  "}\n"
);
const clipperStub = path.join(buildDir, "clipper_stub_main.mjs");
fs.writeFileSync(clipperStub,
  "export const clipToVault = async (app,settings,input,replaceFile,downloadImages,clipboardText) => { globalThis.__clipInput=input; globalThis.__clipDownload=!!downloadImages; globalThis.__clipboardText=clipboardText; return { file:{}, article:{}, title:'t', narrowed: !!globalThis.__clipNarrowed }; };\n" +
  "export const notifySuccess = (settings,title) => { globalThis.__notified='已剪藏：'+title; };\n"
);
const imagesStub = path.join(buildDir, "images_stub_main.mjs");
fs.writeFileSync(imagesStub,
  "export const findNoteImages = (content) => { globalThis.__findImagesContent = content; return globalThis.__findImagesResult || []; };\n" +
  "export const defaultImageStem = (url,noteName,maxLen,index=1) => index > 0 ? noteName + '-' + index : noteName;\n" +
  "export const downloadImagesInNote = async (app,file,settings,selected,names,onProgress) => { globalThis.__imageDownloadFile=file; globalThis.__imageSelected=selected; globalThis.__imageNames=names; const total=selected ? selected.length : 2; if(onProgress){ onProgress(1,total,[]); if(globalThis.__imageFailName) onProgress(2,total,[globalThis.__imageFailName]); } return globalThis.__imageFailName ? total-1 : total; };\n" +
  "export const downloadImageByUrl = async (app,file,url,settings) => { globalThis.__tappedImageUrl=url; globalThis.__tappedImageFile=file; return true; };\n"
);
const settingsStub = path.join(buildDir, "settings_stub_main.mjs");
fs.writeFileSync(settingsStub,
  "export const DEFAULT_SETTINGS={openAfterClip:true,showNotice:true,saveFolder:'剪藏',hideShareMenu:false,saveImages:false};\n" +
  "export const migrateLegacySettings=()=>{};\nexport class ToutiaoClipperSettingTab{}\n"
);
const shareMenuStub = path.join(buildDir, "share_menu_stub_main.mjs");
fs.writeFileSync(shareMenuStub,
  "export class ShareMenuInjector { constructor(settings,cb){ globalThis.__shareSettings=settings; globalThis.__shareClipCb=cb; } start(){} stop(){} }\n"
);
const imageMenuStub = path.join(buildDir, "image_context_menu_stub_main.mjs");
fs.writeFileSync(imageMenuStub,
  "export class ImageContextMenuInjector { constructor(cb){ globalThis.__imageMenuCb=cb; globalThis.__imageMenuStarted=true; } start(){ globalThis.__imageMenuRunning=true; } stop(){ globalThis.__imageMenuRunning=false; } }\n" +
  "export const isRemoteImageUrl = () => true;\n"
);
const zhihuCookieStub = path.join(buildDir, "zhihu_cookie_stub_main.mjs");
fs.writeFileSync(zhihuCookieStub,
  "export const fetchZhihuCookieViaWebviewer = async () => { globalThis.__cookieCmdRan=true; if (globalThis.__cookieThrow) throw new Error('内部 API 不可用'); if (globalThis.__cookieResult) return globalThis.__cookieResult; return {ok:true, cookie:'z_c0=005_TEST', message:'已获取'}; };\n"
);
const mainResult = await esbuild.build({
  entryPoints: [path.join(root, "main.ts")],
  bundle: true, format: "esm", platform: "node", write: false,
  plugins: [{
    name: "main-stubs",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, () => ({ path: mainObsStub }));
      build.onResolve({ filter: /src\/clipper$/ }, () => ({ path: clipperStub }));
      build.onResolve({ filter: /src\/settings$/ }, () => ({ path: settingsStub }));
      build.onResolve({ filter: /src\/share-menu$/ }, () => ({ path: shareMenuStub }));
      build.onResolve({ filter: /src\/image-context-menu$/ }, () => ({ path: imageMenuStub }));
      build.onResolve({ filter: /src\/zhihu-cookie$/ }, () => ({ path: zhihuCookieStub }));
      build.onResolve({ filter: /src\/images$/ }, () => ({ path: imagesStub }));
    },
  }],
});
const mainOut = path.join(buildDir, "main_stub.mjs");
fs.writeFileSync(mainOut, mainResult.outputFiles[0].text);
const { default: MainPlugin } = await import(pathToFileURL(mainOut).href);
const plugin = new MainPlugin({});
await plugin.onload();
check("ribbon 按钮已替换为「下载当前笔记中的图片」", () => {
  assert.ok(globalThis.__ribbon, "应调用 addRibbonIcon");
  assert.match(globalThis.__ribbon.title, /WB Web Clipper: 下载当前笔记中的图片/);
  assert.equal(typeof globalThis.__ribbon.cb, "function");
});
function findModalEl(root, pred) {
  if (pred(root)) return root;
  for (const c of root.children || []) {
    const found = findModalEl(c, pred);
    if (found) return found;
  }
  return null;
}
function imageList(modal) {
  const list = findModalEl(modal.contentEl, (e) => e.opts?.cls === "wbwc-image-list");
  assert.ok(list, "应有图片列表");
  return list;
}
function isSelectAllRow(row) {
  return typeof row.opts?.cls === "string" && row.opts.cls.includes("wbwc-image-select-all");
}
function selectAllCheckbox(modal) {
  const row = imageList(modal).children.find(isSelectAllRow);
  assert.ok(row, "列表最上方应有「全部下载」选择项");
  const cb = row.children.find((c) => c.tag === "input" && c.opts?.type === "checkbox");
  assert.ok(cb, "「全部下载」应为复选框");
  return cb;
}
function imageCheckboxes(modal) {
  return imageList(modal).children
    .filter((row) => !isSelectAllRow(row))
    .map((row) => row.children.find((c) => c.tag === "input" && c.opts?.type === "checkbox"));
}
globalThis.__noteContent = "三张图片的笔记";
globalThis.__findImagesResult = [
  { index: 0, raw: "![图1](https://x.com/a.jpeg)", alt: "图1", url: "https://x.com/a.jpeg" },
  { index: 1, raw: "![图2](https://x.com/b.jpeg)", alt: "图2", url: "https://x.com/b.jpeg" },
  { index: 2, raw: "![图3](https://x.com/c.jpeg)", alt: "图3", url: "https://x.com/c.jpeg" },
];
await checkAsync("点击 ribbon → 先弹确认框，不立即下载", async () => {
  globalThis.__imageDownloadFile = null;
  globalThis.__modalOpened = 0;
  globalThis.__ribbon.cb();
  await new Promise((r) => setImmediate(r));
  assert.equal(globalThis.__modalOpened, 1, "应打开确认弹窗");
  assert.equal(globalThis.__imageDownloadFile, null, "确认前不应下载");
  assert.equal(globalThis.__findImagesContent, "三张图片的笔记");
  const texts = [];
  (function walk(e) { if (e.opts?.text) texts.push(e.opts.text); (e.children || []).forEach(walk); })(globalThis.__lastModal.contentEl);
  assert.ok(texts.some((t) => t.includes("当前笔记：当前笔记")), "应写明当前笔记名称");
  assert.ok(!texts.some((t) => /^\d+\. 图/.test(t)), "不应显示「N. 图片 N」序号标签");
  const buttons = [];
  (function walk(e) { if (e.tag === "button" && e.opts?.text) buttons.push(e.opts.text); (e.children || []).forEach(walk); })(globalThis.__lastModal.contentEl);
  assert.deepEqual(buttons, ["下载", "取消"], "只保留「下载」「取消」两个按钮");
  assert.ok(texts.includes("全部下载"), "「全部下载」应作为选项文字出现");
  const list = imageList(globalThis.__lastModal);
  assert.ok(isSelectAllRow(list.children[0]), "「全部下载」应位于图片列表最上方");
  const allCb = selectAllCheckbox(globalThis.__lastModal);
  assert.equal(allCb.checked, true, "默认勾选全部下载");
  const boxes = imageCheckboxes(globalThis.__lastModal);
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every((b) => b.checked === true), "默认全部勾选");
});
await checkAsync("图片列表项显示缩略图：原图 URL + lazy，失败降级图标且不影响勾选", async () => {
  globalThis.__ribbon.cb();
  await new Promise((r) => setImmediate(r));
  const modal = globalThis.__lastModal;
  const rows = imageList(modal).children.filter((row) => !isSelectAllRow(row));
  assert.equal(rows.length, 3);
  rows.forEach((row, i) => {
    const thumb = row.children.find((c) => c.tag === "div" && (c.children || []).some((x) => x.tag === "img"));
    assert.ok(thumb, `第 ${i + 1} 行应有缩略图容器`);
    const image = thumb.children.find((c) => c.tag === "img");
    assert.equal(image.attrs.src, `https://x.com/${"abc"[i]}.jpeg`, "缩略图 src 用原始网络图 URL");
    assert.equal(image.attrs.loading, "lazy", "缩略图应懒加载");
    assert.equal(image.attrs.alt, `图${i + 1}`);
    const labelSpan = row.children.find((c) => c.tag === "span");
    assert.equal(labelSpan, undefined, "每行不再显示「N. 图片 N」说明文字");
    image.handlers.error();
    assert.equal(thumb.children[0].tag, "span", "加载失败应降级为占位元素");
    assert.equal(thumb.children[0].opts.text, "🖼");
    assert.equal(imageCheckboxes(modal)[i].checked, true, "缩略图失败不应改变勾选状态");
  });
});
check("「全部下载」选项：勾选全选、取消全不选，逐张改动会同步状态", () => {
  const modal = globalThis.__lastModal;
  const allCb = selectAllCheckbox(modal);
  const boxes = imageCheckboxes(modal);
  allCb.checked = false;
  allCb.handlers.change();
  assert.ok(boxes.every((b) => b.checked === false), "取消「全部下载」应取消所有图片勾选");
  allCb.checked = true;
  allCb.handlers.change();
  assert.ok(boxes.every((b) => b.checked === true), "勾选「全部下载」应勾选所有图片");
  boxes[0].checked = false;
  boxes[0].handlers.change();
  assert.equal(allCb.checked, false, "取消任一张应同步取消「全部下载」");
  boxes[0].checked = true;
  boxes[0].handlers.change();
  assert.equal(allCb.checked, true, "全部重新勾选应同步勾选「全部下载」");
});
check("图片列表每行有文件名输入框，预填当前默认名且为可换行 textarea", () => {
  globalThis.__ribbon.cb();
  const modal = globalThis.__lastModal;
  const rows = imageList(modal).children.filter((row) => !isSelectAllRow(row));
  assert.equal(rows.length, 3);
  rows.forEach((row, i) => {
    const input = row.children.find((c) => c.tag === "textarea" && c.opts?.cls === "wbwc-image-name-input");
    assert.ok(input, `第 ${i + 1} 行应有文件名输入框`);
    assert.equal(input.value, `当前笔记-${i + 1}`, "应按出现序号预填数字默认名");
    assert.equal(input.attrs.rows, "2", "默认两行起步，长名一眼看全");
    assert.ok(input.handlers.input, "应注册 input 事件实现随内容自动增高");
    assert.ok(input.handlers.keydown, "应拦截回车，避免文件名含换行");
  });
});
await checkAsync("手工改文件名 → 改名映射按图片序号传给下载逻辑", async () => {
  globalThis.__ribbon.cb();
  await new Promise((r) => setImmediate(r));
  const modal = globalThis.__lastModal;
  const rows = imageList(modal).children.filter((row) => !isSelectAllRow(row));
  const inputs = rows.map((row) => row.children.find((c) => c.tag === "textarea"));
  inputs[0].value = "我改的名字";
  const confirmBtn = findModalEl(modal.contentEl, (e) => e.tag === "button" && e.opts?.text === "下载");
  confirmBtn.handlers.click();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(globalThis.__imageSelected, [0, 1, 2]);
  assert.ok(globalThis.__imageNames instanceof Map, "应传名字映射给下载逻辑");
  assert.equal(globalThis.__imageNames.get(0), "我改的名字");
  assert.equal(globalThis.__imageNames.get(1), "当前笔记-2");
});
await checkAsync("确认下载 → 只把勾选的图片索引交给下载逻辑并提示张数", async () => {
  // 前面的改名测试已关闭弹窗，重新打开
  globalThis.__ribbon.cb();
  await new Promise((r) => setImmediate(r));
  const modal = globalThis.__lastModal;
  const boxes = imageCheckboxes(modal);
  boxes[1].checked = false;
  globalThis.__imageDownloadFile = null;
  globalThis.__notices.length = 0;
  const confirmBtn = findModalEl(modal.contentEl, (e) => e.tag === "button" && e.opts?.text === "下载");
  confirmBtn.handlers.click();
  // 下载进行中的提示应在点击后立刻出现（不等下载完成）
  assert.ok(globalThis.__notices.some((n) => /正在下载 2 张图片/.test(n)), "点击后应立即提示下载进行中");
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(globalThis.__imageSelected, [0, 2], "应只下载第 1、3 张");
  assert.equal(globalThis.__imageDownloadFile.basename, "当前笔记");
  assert.ok(globalThis.__notices.some((n) => /已下载 2 张图片/.test(n)), "结束后应更新为下载结果");
  // 每张下载完都更新进度（done/total），且完成后 hide 常驻进度条
  assert.ok(globalThis.__notices.some((n) => /正在下载 \d+\/2 张图片/.test(n)), "应逐张更新进度");
  assert.ok((globalThis.__noticeHidden || 0) >= 1, "完成后应关闭常驻进度通知");
});
await checkAsync("下载有失败 → 结果通知列出失败图片名", async () => {
  globalThis.__ribbon.cb();
  await new Promise((r) => setImmediate(r));
  const modal = globalThis.__lastModal;
  globalThis.__imageFailName = "坏图 A";
  globalThis.__notices.length = 0;
  const confirmBtn = findModalEl(modal.contentEl, (e) => e.tag === "button" && e.opts?.text === "下载");
  confirmBtn.handlers.click();
  await new Promise((r) => setImmediate(r));
  const result = globalThis.__notices.find((n) => /张失败/.test(n)) || "";
  assert.ok(/1 张失败/.test(result), `结果应提示失败张数：${result}`);
  assert.ok(result.includes("坏图 A"), `结果应列出失败图片名：${result}`);
  assert.ok(result.includes("原外链已保留"), `失败应说明外链保留：${result}`);
  globalThis.__imageFailName = "";
});
await checkAsync("点击「取消」→ 关闭弹窗且不下载", async () => {
  globalThis.__imageDownloadFile = null;
  globalThis.__imageSelected = null;
  globalThis.__ribbon.cb();
  await new Promise((r) => setImmediate(r));
  const modal = globalThis.__lastModal;
  const cancelBtn = findModalEl(modal.contentEl, (e) => e.tag === "button" && e.opts?.text === "取消");
  cancelBtn.handlers.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(globalThis.__imageDownloadFile, null, "取消不应下载");
  assert.equal(globalThis.__imageSelected, null);
});
await checkAsync("一张都不勾选时确认 → 不下载并提示", async () => {
  globalThis.__imageDownloadFile = null;
  globalThis.__notices.length = 0;
  globalThis.__ribbon.cb();
  await new Promise((r) => setImmediate(r));
  const modal = globalThis.__lastModal;
  const allCb = selectAllCheckbox(modal);
  allCb.checked = false;
  allCb.handlers.change();
  const confirmBtn = findModalEl(modal.contentEl, (e) => e.tag === "button" && e.opts?.text === "下载");
  confirmBtn.handlers.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(globalThis.__imageDownloadFile, null);
  assert.ok(globalThis.__notices.some((n) => /未勾选任何图片/.test(n)));
});
await checkAsync("弹窗不显示「N. 图片 N」序号标签，仅保留可编辑文件名输入框", async () => {
  const saved = globalThis.__findImagesResult;
  globalThis.__findImagesResult = [
    { index: 0, raw: "![](https://x.com/a.jpeg)", alt: "", url: "https://x.com/a.jpeg" },
    { index: 5, raw: "![](https://x.com/b.jpeg)", alt: "", url: "https://x.com/b.jpeg" },
  ];
  try {
    globalThis.__ribbon.cb();
    await new Promise((r) => setImmediate(r));
    const rows = imageList(globalThis.__lastModal).children.filter((row) => !isSelectAllRow(row));
    assert.ok(rows.every((row) => !row.children.some((c) => c.tag === "span")), "每行不应出现「N. 图片 N」说明文字");
    const inputs = rows.map((row) => row.children.find((c) => c.tag === "textarea" && c.opts?.cls === "wbwc-image-name-input"));
    assert.deepEqual(inputs.map((i) => i.value), ["当前笔记-1", "当前笔记-2"], "每行仅显示可修改的文件名");
  } finally {
    globalThis.__findImagesResult = saved;
  }
});
await checkAsync("只有一张图时弹窗预填笔记名本身（无 -1 后缀）", async () => {
  const saved = globalThis.__findImagesResult;
  globalThis.__findImagesResult = [
    { index: 0, raw: "![](https://x.com/a.jpeg)", alt: "", url: "https://x.com/a.jpeg" },
  ];
  try {
    globalThis.__ribbon.cb();
    await new Promise((r) => setImmediate(r));
    const rows = imageList(globalThis.__lastModal).children.filter((row) => !isSelectAllRow(row));
    const input = rows[0].children.find((c) => c.tag === "textarea" && c.opts?.cls === "wbwc-image-name-input");
    assert.equal(input.value, "当前笔记", "单图预填不带序号后缀");
  } finally {
    globalThis.__findImagesResult = saved;
  }
});
await checkAsync("当前笔记无网络图片 → 提示且不弹窗", async () => {
  globalThis.__findImagesResult = [];
  globalThis.__modalOpened = 0;
  globalThis.__notices.length = 0;
  globalThis.__ribbon.cb();
  await new Promise((r) => setImmediate(r));
  assert.equal(globalThis.__modalOpened, 0, "无图片不应弹窗");
  assert.ok(globalThis.__notices.some((n) => /没有可下载的网络图片/.test(n)));
  globalThis.__findImagesResult = [
    { index: 0, raw: "![图1](https://x.com/a.jpeg)", alt: "图1", url: "https://x.com/a.jpeg" },
    { index: 1, raw: "![图2](https://x.com/b.jpeg)", alt: "图2", url: "https://x.com/b.jpeg" },
  ];
});
await checkAsync("点击缩略图 → 弹出大图预览 Modal，src 为同一 URL 且不影响下载弹窗勾选", async () => {
  globalThis.__ribbon.cb();
  await new Promise((r) => setImmediate(r));
  const downloadModal = globalThis.__lastModal;
  const beforeOpened = globalThis.__modalOpened;
  const row = imageList(downloadModal).children.find((r) => !isSelectAllRow(r));
  const thumb = row.children.find((c) => c.tag === "div" && (c.children || []).some((x) => x.tag === "img"));
  assert.ok(thumb.handlers.click, "缩略图应注册点击放大");
  thumb.handlers.click();
  assert.equal(globalThis.__modalOpened, beforeOpened + 1, "点击应打开预览弹窗");
  const preview = globalThis.__lastModal;
  const texts = [];
  (function walk(e) { if (e.opts?.text) texts.push(e.opts.text); (e.children || []).forEach(walk); })(preview.contentEl);
  assert.ok(texts.some((t) => /第 1 张 \/ 共 2 张/.test(t)), "预览应标明第几张");
  const bigImg = preview.contentEl.children.find((c) => c.tag === "img" && c.opts?.cls === "wbwc-image-preview");
  assert.ok(bigImg, "预览应有大图元素");
  assert.equal(bigImg.attrs.src, "https://x.com/a.jpeg", "大图用同一 URL");
  // 关闭预览后回到下载弹窗，勾选状态不受影响
  preview.close();
  assert.ok(imageCheckboxes(downloadModal).every((b) => b.checked), "放大预览不应改变勾选");
});
check("注册了「下载当前笔记中的图片」命令", () => {
  const cmd = globalThis.__commands.find((c) => c.id === "download-current-note-images");
  assert.ok(cmd, "应注册 download-current-note-images 命令");
  assert.equal(cmd.name, "下载当前笔记中的图片");
  assert.equal(cmd.checkCallback(true), true, "有 markdown 笔记时命令可用");
});
await checkAsync("命令面板「输入链接」入口仍可剪藏网址", async () => {
  globalThis.__modalOpened = 0;
  globalThis.__modalClosed = 0;
  const cmd = globalThis.__commands.find((c) => c.id === "clip-from-input");
  assert.ok(cmd, "应保留 clip-from-input 命令");
  cmd.callback();
  assert.equal(globalThis.__modalOpened, 1, "应弹出网址输入框");
  const modal = globalThis.__lastModal;
  const row = modal.contentEl.children.find((c) => c.tag === "div");
  assert.ok(row, "应有输入行");
  const input = row.children.find((c) => c.tag === "input");
  const btn = row.children.find((c) => c.tag === "button");
  assert.ok(input && btn, "应有输入框和剪藏按钮");
  const url = "https://www.zhihu.com/question/284310973/answer/2102178846015500440";
  input.value = url;
  btn.handlers.click();
  await new Promise((r) => setImmediate(r));
  assert.equal(globalThis.__clipInput, url, "应把输入的网址交给剪藏流程");
  assert.equal(globalThis.__clipDownload, false, "普通入口不下载图片");
  assert.equal(globalThis.__modalClosed, 1, "提交后应关闭弹窗");
  assert.match(globalThis.__notified, /已剪藏/, "应显示成功通知");
});

await checkAsync("分享菜单「（下载图片）」回调把 downloadImages 传给剪藏入口", async () => {
  assert.equal(typeof globalThis.__shareClipCb, "function", "应构造 ShareMenuInjector 并传入回调");
  assert.equal(globalThis.__shareSettings.hideShareMenu, false, "应把插件设置传给注入器实时读取");
  const url = "https://www.zhihu.com/question/284310973/answer/2102178846015500440";
  globalThis.__shareClipCb(url, true);
  await new Promise((r) => setImmediate(r));
  assert.equal(globalThis.__clipInput, url);
  assert.equal(globalThis.__clipDownload, true, "下载图片项应传 true 给剪藏流程");
  globalThis.__shareClipCb(url, false);
  await new Promise((r) => setImmediate(r));
  assert.equal(globalThis.__clipDownload, false, "普通项应传 false");
});

await checkAsync("注册了「知乎：获取 Cookie」命令，点击后先弹提示再写入设置", async () => {
  const cmd = globalThis.__commands.find((c) => c.id === "fetch-zhihu-cookie");
  assert.ok(cmd, "应注册 fetch-zhihu-cookie 命令");
  assert.match(cmd.name, /知乎.*Cookie/);
  globalThis.__cookieCmdRan = false;
  globalThis.__cookieThrow = false;
  globalThis.__cookieResult = null;
  globalThis.__notices.length = 0;
  await cmd.callback();
  assert.equal(globalThis.__cookieCmdRan, true, "应调用 Cookie 获取逻辑");
  assert.equal(plugin.settings.zhihuCookie, "z_c0=005_TEST", "应把 Cookie 写入设置");
  assert.ok(globalThis.__notices[0].includes("正在获取知乎 z_c0"), "命令应立即弹出正在获取提示");
  assert.ok(globalThis.__notices.some((n) => /已获取/.test(n)), "成功后应弹结果提示");
});
await checkAsync("Cookie 获取内部抛错 → 弹可读失败提示，不抛出也不改设置", async () => {
  const cmd = globalThis.__commands.find((c) => c.id === "fetch-zhihu-cookie");
  const before = plugin.settings.zhihuCookie;
  globalThis.__notices.length = 0;
  globalThis.__cookieThrow = true;
  const origError = console.error;
  console.error = () => {};
  let threw = false;
  try {
    await cmd.callback();
  } catch {
    threw = true;
  } finally {
    console.error = origError;
    globalThis.__cookieThrow = false;
  }
  assert.equal(threw, false, "异常不得抛到命令面板");
  assert.ok(globalThis.__notices.some((n) => /正在获取知乎 z_c0/.test(n)), "仍应先弹即时提示");
  assert.ok(globalThis.__notices.some((n) => /获取知乎 z_c0 失败/.test(n) && /内部 API 不可用/.test(n)), "应弹可读失败原因");
  assert.equal(plugin.settings.zhihuCookie, before, "失败时不得改动已有设置");
});

check("图片长按菜单注入器：onload 时启动", () => {
  assert.equal(globalThis.__imageMenuStarted, true, "应构造 ImageContextMenuInjector");
  assert.equal(globalThis.__imageMenuRunning, true, "应调用 start()");
});
await checkAsync("图片菜单「下载此图片」回调 → 按 URL 下载单张并提示", async () => {
  assert.equal(typeof globalThis.__imageMenuCb, "function", "应传入下载回调");
  globalThis.__tappedImageUrl = null;
  globalThis.__notices.length = 0;
  globalThis.__imageMenuCb("https://x.com/tapped.jpeg");
  await new Promise((r) => setImmediate(r));
  assert.equal(globalThis.__tappedImageUrl, "https://x.com/tapped.jpeg");
  assert.ok(globalThis.__notices.some((n) => /已下载此图片到本地/.test(n)));
});
check("插件卸载时停止图片菜单注入器", () => {
  plugin.onunload();
  assert.equal(globalThis.__imageMenuRunning, false, "应调用 stop()");
});

console.log("\n[12] 剪贴板片段裁剪：只保留网页正文中被复制的部分");
check("复制中间段落 → 只保留该段，前后段落裁掉", () => {
  const md = [
    "第一段：介绍文章的开头内容，这里有很多文字。",
    "",
    "第二段：这是用户选中的正文，内容包含关键信息和详细说明。",
    "",
    "第三段：这是文章的结尾部分，用户没有复制这一段。",
  ].join("\n");
  const clip = "第二段：这是用户选中的正文，内容包含关键信息和详细说明。";
  const r = narrowMarkdownByClipboard(md, clip);
  assert.equal(r.matched, true);
  assert.ok(r.markdown.includes("第二段：这是用户选中的正文"));
  assert.ok(!r.markdown.includes("第一段"));
  assert.ok(!r.markdown.includes("第三段"));
});
check("首尾锚点跨段落 → 夹在中间的图片块完整保留", () => {
  const md = [
    "开头段落，这里不会被复制。",
    "",
    "选中段落一，这里有要保留的文字内容。",
    "",
    "![示意图](https://x.com/a.jpeg)",
    "",
    "选中段落二，这里还有要保留的文字内容。",
    "",
    "结尾段落，不在复制范围内。",
  ].join("\n");
  const clip =
    "选中段落一，这里有要保留的文字内容。\n\n选中段落二，这里还有要保留的文字内容。";
  const r = narrowMarkdownByClipboard(md, clip);
  assert.equal(r.matched, true);
  assert.ok(r.markdown.includes("![示意图](https://x.com/a.jpeg)"));
  assert.ok(r.markdown.includes("选中段落一"));
  assert.ok(r.markdown.includes("选中段落二"));
  assert.ok(!r.markdown.includes("开头段落"));
  assert.ok(!r.markdown.includes("结尾段落"));
});
check("剪贴板与网页无关 → 不裁剪，保留全文", () => {
  const md = "第一段文字内容足够长用于这里。\n\n第二段文字内容同样足够长。";
  const r = narrowMarkdownByClipboard(md, "这是完全无关的保存到笔记的内容");
  assert.equal(r.matched, false);
  assert.equal(r.markdown, md);
});
check("剪贴板文本过短(≤3字) → 不裁剪，避免误判", () => {
  const md = "第一段文字。\n\n第二段文字。";
  const r = narrowMarkdownByClipboard(md, "短文本");
  assert.equal(r.matched, false);
  assert.equal(r.markdown, md);
});
check("锚点最小长度：4 中文字/4 英文词不裁剪，5 中文字/5 英文词可裁剪", () => {
  const md = [
    "开头段落这里是不需要保留的文字内容。",
    "",
    "选中段落这里有五个以上的中文字符内容。",
    "",
    "This paragraph has more than five english words here.",
  ].join("\n");
  // 4 个中文字 → 不裁剪
  assert.equal(narrowMarkdownByClipboard(md, "丁戊己庚").matched, false, "4 中文字不裁剪");
  // 4 个英文词 → 不裁剪
  assert.equal(narrowMarkdownByClipboard(md, "one two three four").matched, false, "4 英文词不裁剪");
  // 5 个中文字 → 可裁剪
  const cn = narrowMarkdownByClipboard(md, "五个以上的中文字符");
  assert.equal(cn.matched, true, "5 中文字可裁剪");
  assert.ok(cn.markdown.includes("中文字符"));
  // 5 个英文词 → 可裁剪
  const en = narrowMarkdownByClipboard(md, "This paragraph has more than five");
  assert.equal(en.matched, true, "5 英文词可裁剪");
});
check("只复制一句话(4~15字)：开头/中间/结尾都能裁剪，不再保存整篇", () => {
  const md = [
    "开头段落：家常调料的作用对照表介绍，这里有很多内容。",
    "",
    "![示意图](https://x.com/a.jpeg)",
    "",
    "中间段落：盐的用量要控制好，别放太多。酱油和醋的搭配也很重要。",
    "",
    "结尾段落：这是用户没有复制的最后一段文字。",
  ].join("\n");
  const cases = [
    { clip: "家常调料的作用对照表介绍", keep: "家常调料", drop: "最后一段" },
    { clip: "盐的用量要控制好", keep: "盐的用量", drop: "开头段落" },
    { clip: "酱油和醋的搭配", keep: "酱油和醋", drop: "开头段落" },
    { clip: "这是用户没有复制的最后一段文字", keep: "最后一段", drop: "开头段落" },
  ];
  for (const { clip, keep, drop } of cases) {
    const r = narrowMarkdownByClipboard(md, clip);
    assert.equal(r.matched, true, `短句应裁剪：${clip}`);
    assert.ok(r.markdown.includes(keep), `应保留命中句：${clip}`);
    assert.ok(!r.markdown.includes(drop), `应裁掉未复制句：${clip}`);
    assert.ok(r.markdown.length < md.length, `结果应比原文短：${clip}`);
  }
});
check("同一行多句：只保留命中的句子，不保留同行其它句子", () => {
  const md =
    "鹽的用量要控制好，别放太多。酱油和醋的搭配也很重要，可以试试。\n\n结尾段落：这里是总结文字内容。";
  const r = narrowMarkdownByClipboard(md, "酱油和醋的搭配");
  assert.equal(r.matched, true);
  assert.ok(r.markdown.includes("酱油和醋"));
  assert.ok(!r.markdown.includes("别放太多"));
  assert.ok(!r.markdown.includes("结尾段落"));
});
check("段落中间的非句首非句尾片段 → 只留被复制文字，不扩成整段（v0.0.30）", () => {
  const md = "开头文字甲乙丙丁戊己庚辛壬癸结尾文字，这是同一段里的内容。";
  const clip = "丁戊己庚辛";
  const r = narrowMarkdownByClipboard(md, clip);
  assert.equal(r.matched, true);
  assert.equal(r.markdown, clip, "应精确到字符，不多留同段前后文字");
  assert.ok(!r.markdown.includes("开头文字"));
  assert.ok(!r.markdown.includes("结尾文字"));
  assert.ok(r.markdown.length < md.length);
});
check("段落中间片段跨链接与图片 → 标记完整、前后同段文字裁掉（v0.0.30）", () => {
  const md = [
    "前面的同段文字不需要。",
    "",
    "这是段落开头，中间有[链接文字](https://x.com)和![示意图](https://x.com/a.jpeg)，后面还有结尾文字。",
    "",
    "下一段文字也不需要。",
  ].join("\n");
  const clip = "链接文字和，后面还有结尾文字";
  const r = narrowMarkdownByClipboard(md, clip);
  assert.equal(r.matched, true);
  assert.ok(r.markdown.includes("[链接文字](https://x.com)"), "链接标记应完整");
  assert.ok(r.markdown.includes("![示意图](https://x.com/a.jpeg)"), "中间图片应保留");
  assert.ok(!r.markdown.includes("这是段落开头"));
  assert.ok(!r.markdown.includes("下一段文字"));
  assert.ok(!r.markdown.includes("前面的同段"));
});
check("只取加粗文字内部片段 → 不产生残缺的 Markdown 标记（v0.0.30）", () => {
  const md = "前文说明。**加粗文字内容**后面说明。";
  const r = narrowMarkdownByClipboard(md, "加粗文字内容");
  assert.equal(r.matched, true);
  assert.equal(r.markdown, "加粗文字内容");
  assert.ok(!r.markdown.includes("*"), "不应留下半个 ** 标记");
});
check("短句跨图片块 → 图片完整保留", () => {
  const md = [
    "开头段落，不会被复制。",
    "",
    "选中段落一，这里有要保留的文字内容。",
    "",
    "![示意图](https://x.com/a.jpeg)",
    "",
    "选中段落二，这里还有要保留的文字内容。",
    "",
    "结尾段落，不在复制范围内。",
  ].join("\n");
  const clip =
    "选中段落一，这里有要保留的文字内容。\n\n选中段落二，这里还有要保留的文字内容。";
  const r = narrowMarkdownByClipboard(md, clip);
  assert.equal(r.matched, true);
  assert.ok(r.markdown.includes("![示意图](https://x.com/a.jpeg)"));
  assert.ok(!r.markdown.includes("开头段落"));
  assert.ok(!r.markdown.includes("结尾段落"));
});
check("剪贴板只有一个网址 → 不作为定位锚点", () => {
  assert.equal(isUrlOnlyClipboard("https://www.example.com/a?b=1"), true);
  assert.equal(isUrlOnlyClipboard("obsidian://toutiao-clip?url=x"), true);
  assert.equal(isUrlOnlyClipboard("www.example.com/a"), true);
  assert.equal(isUrlOnlyClipboard("盐的用量要控制好"), false);
  assert.equal(isUrlOnlyClipboard(""), false);
});
check("网页 Markdown 的标题/加粗/链接标记不影响定位", () => {
  const md =
    "## 小标题\n\n**加粗正文**这里是用户复制的内容，[链接文字](https://x.com) 结尾部分。";
  const clip = "小标题\n加粗正文这里是用户复制的内容，链接文字结尾部分。";
  const r = narrowMarkdownByClipboard(md, clip);
  assert.ok(r.markdown.includes("这里是用户复制的内容"));
  assert.ok(!r.markdown.includes("## 小标题") || r.markdown === md);
});
await checkAsync("分享剪藏：用户手势内读取剪贴板文本并交给裁剪逻辑", async () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { readText: async () => "用户复制的正文片段" },
  });
  try {
    globalThis.__clipboardText = null;
    globalThis.__shareClipCb("https://example.com/a", false);
    await new Promise((r) => setImmediate(r));
    assert.equal(globalThis.__clipboardText, "用户复制的正文片段");
  } finally {
    if (desc) Object.defineProperty(globalThis.navigator, "clipboard", desc);
    else delete globalThis.navigator.clipboard;
  }
});
await checkAsync("剪贴板读取被拒 → 传空串，按整篇剪藏处理", async () => {
  const desc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: {
      readText: async () => {
        throw new Error("denied");
      },
    },
  });
  try {
    globalThis.__clipboardText = null;
    globalThis.__shareClipCb("https://example.com/a", false);
    await new Promise((r) => setImmediate(r));
    assert.equal(globalThis.__clipboardText, "");
  } finally {
    if (desc) Object.defineProperty(globalThis.navigator, "clipboard", desc);
    else delete globalThis.navigator.clipboard;
  }
});
await checkAsync("片段裁剪成功后（移动端）清空剪贴板，防止下次重复裁剪", async () => {
  const navDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  const capDesc = Object.getOwnPropertyDescriptor(globalThis, "Capacitor");
  let writes = [];
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: {
      readText: async () => "用户复制的正文片段",
      writeText: async (t) => { writes.push(t); },
    },
  });
  Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: undefined });
  try {
    globalThis.__clipNarrowed = true;
    globalThis.__shareClipCb("https://example.com/a", false);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(writes, [""], "narrowed 且移动端应写空串清空剪贴板");
  } finally {
    globalThis.__clipNarrowed = false;
    if (navDesc) Object.defineProperty(globalThis.navigator, "clipboard", navDesc);
    else delete globalThis.navigator.clipboard;
    if (capDesc) Object.defineProperty(globalThis, "Capacitor", capDesc);
    else delete globalThis.Capacitor;
  }
});
await checkAsync("未发生裁剪时不清空剪贴板", async () => {
  const navDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  const capDesc = Object.getOwnPropertyDescriptor(globalThis, "Capacitor");
  let writes = [];
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: {
      readText: async () => "无关的残留文字",
      writeText: async (t) => { writes.push(t); },
    },
  });
  Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: undefined });
  try {
    globalThis.__clipNarrowed = false;
    globalThis.__shareClipCb("https://example.com/a", false);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(writes, [], "未裁剪不应写剪贴板");
  } finally {
    if (navDesc) Object.defineProperty(globalThis.navigator, "clipboard", navDesc);
    else delete globalThis.navigator.clipboard;
    if (capDesc) Object.defineProperty(globalThis, "Capacitor", capDesc);
    else delete globalThis.Capacitor;
  }
});
await checkAsync("标准 API 被拒时回退 Capacitor 原生剪贴板（安卓非手势场景）", async () => {
  const navDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  const capDesc = Object.getOwnPropertyDescriptor(globalThis, "Capacitor");
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: {
      readText: async () => {
        throw new Error("Not allowed to read clipboard");
      },
    },
  });
  Object.defineProperty(globalThis, "Capacitor", {
    configurable: true,
    value: { Plugins: { Clipboard: { read: async () => ({ value: "原生桥接读到的正文片段", type: "text/plain" }) } } },
  });
  try {
    const result = await readClipboardText();
    assert.equal(result.text, "原生桥接读到的正文片段");
    assert.equal(result.source, "capacitor");
  } finally {
    if (navDesc) Object.defineProperty(globalThis.navigator, "clipboard", navDesc);
    else delete globalThis.navigator.clipboard;
    if (capDesc) Object.defineProperty(globalThis, "Capacitor", capDesc);
    else delete globalThis.Capacitor;
  }
});
await checkAsync("标准 API 与 Capacitor 都失败 → 返回空串", async () => {
  const navDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  const capDesc = Object.getOwnPropertyDescriptor(globalThis, "Capacitor");
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { readText: async () => { throw new Error("denied"); } },
  });
  Object.defineProperty(globalThis, "Capacitor", {
    configurable: true,
    value: { Plugins: { Clipboard: { read: async () => { throw new Error("native denied"); } } } },
  });
  try {
    const result = await readClipboardText();
    assert.equal(result.text, "");
    assert.equal(result.source, "none");
  } finally {
    if (navDesc) Object.defineProperty(globalThis.navigator, "clipboard", navDesc);
    else delete globalThis.navigator.clipboard;
    if (capDesc) Object.defineProperty(globalThis, "Capacitor", capDesc);
    else delete globalThis.Capacitor;
  }
});
await checkAsync("写剪贴板：Capacitor write 优先，写入空串成功", async () => {
  const capDesc = Object.getOwnPropertyDescriptor(globalThis, "Capacitor");
  let written = null;
  Object.defineProperty(globalThis, "Capacitor", {
    configurable: true,
    value: { Plugins: { Clipboard: { write: async (o) => { written = o.string; } } } },
  });
  try {
    const ok = await writeClipboardText("");
    assert.equal(ok, true);
    assert.equal(written, "", "应写入空串消费锚点");
  } finally {
    if (capDesc) Object.defineProperty(globalThis, "Capacitor", capDesc);
    else delete globalThis.Capacitor;
  }
});
await checkAsync("写剪贴板：Capacitor 不可用回退 navigator.writeText", async () => {
  const navDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  const capDesc = Object.getOwnPropertyDescriptor(globalThis, "Capacitor");
  let written = null;
  Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: undefined });
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (t) => { written = t; } },
  });
  try {
    const ok = await writeClipboardText("标记");
    assert.equal(ok, true);
    assert.equal(written, "标记");
  } finally {
    if (navDesc) Object.defineProperty(globalThis.navigator, "clipboard", navDesc);
    else delete globalThis.navigator.clipboard;
    if (capDesc) Object.defineProperty(globalThis, "Capacitor", capDesc);
    else delete globalThis.Capacitor;
  }
});
await checkAsync("写剪贴板：两条路都不可用返回 false（静默）", async () => {
  const navDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");
  const capDesc = Object.getOwnPropertyDescriptor(globalThis, "Capacitor");
  Object.defineProperty(globalThis, "Capacitor", { configurable: true, value: undefined });
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText: async () => { throw new Error("denied"); } },
  });
  try {
    assert.equal(await writeClipboardText(""), false);
  } finally {
    if (navDesc) Object.defineProperty(globalThis.navigator, "clipboard", navDesc);
    else delete globalThis.navigator.clipboard;
    if (capDesc) Object.defineProperty(globalThis, "Capacitor", capDesc);
    else delete globalThis.Capacitor;
  }
});

// [13] 知乎 Cookie 获取：webview dom-ready 时机重试
{
  // zhihu-cookie 内部用 window.require / window.setTimeout，测试时临时注入并在结束后恢复，避免污染其它测试
  const savedWindow = globalThis.window;
  globalThis.window = {
    require: (n) => {
      if (n === "@electron/remote") return globalThis.__mockRemote;
      throw new Error("no module " + n);
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
  };
  try {
  const DOM_READY_ERR = "The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called.";
  function makeApp(getId, opts = {}) {
    const webviewEl = { getWebContentsId: getId };
    const leaf = {
      view: { containerEl: { querySelector: () => webviewEl } },
      detach() { globalThis.__detached = (globalThis.__detached || 0) + 1; },
    };
    return {
      workspace: { getLeavesOfType: () => [leaf] },
      internalPlugins: {
        getPluginById: () => ({
          enabled: true,
          instance: { openUrl: () => { globalThis.__opened = (globalThis.__opened || 0) + 1; } },
        }),
      },
    };
  }
  function mockRemote(cookies) {
    globalThis.__mockRemote = {
      webContents: {
        fromId: () => ({
          session: { cookies: { get: async () => cookies } },
        }),
      },
    };
  }

  await checkAsync("getWebContentsId 遇到 dom-ready 时机错误 → 重试直到成功后拿到 Cookie", async () => {
    mockRemote([{ name: "z_c0", value: "005_RETRY_OK" }]);
    let calls = 0;
    const app = makeApp(() => {
      calls += 1;
      if (calls <= 3) throw new Error(DOM_READY_ERR);
      return 123;
    });
    const res = await fetchZhihuCookieViaWebviewer(app);
    assert.equal(res.ok, true, "重试后应成功拿到 Cookie");
    assert.equal(res.cookie, "z_c0=005_RETRY_OK");
    assert.equal(calls, 4, "应在第 4 次调用成功（前 3 次时机错误重试）");
  });

  await checkAsync("getWebContentsId 抛非时机错误 → 立即失败不重试", async () => {
    mockRemote([]);
    let calls = 0;
    const app = makeApp(() => {
      calls += 1;
      throw new Error("权限不足");
    });
    const res = await fetchZhihuCookieViaWebviewer(app);
    assert.equal(res.ok, false);
    assert.equal(calls, 1, "非时机错误不应重试");
    assert.match(res.message, /权限不足/);
  });

  await checkAsync("getWebContentsId 持续 dom-ready 错误但最终就绪 → 不误判为失败", async () => {
    mockRemote([{ name: "z_c0", value: "005_LATE" }]);
    let calls = 0;
    const app = makeApp(() => {
      calls += 1;
      if (calls <= 5) throw new Error("WebView is not attached to the DOM");
      return 456;
    });
    const res = await fetchZhihuCookieViaWebviewer(app);
    assert.equal(res.ok, true);
    assert.ok(calls >= 6, "应在持续重试后成功，而非首次失败即返回");
  });
  } finally {
    if (savedWindow === undefined) delete globalThis.window;
    else globalThis.window = savedWindow;
  }
}

// [14] v0.0.35：微信 meta description 兜底 + 图片名一致性
{
  // 问题1：无 js_content 容器、正文只在 meta description 的微信文章（\x0a 转义换行）
  const descOnlyHtml = `<html><head>
    <meta property="og:title" content="以一本分数到上海二本院校值吗">
    <meta name="description" content="讲到上海工程技术大学，经常有人说外省要超一本线。\\x0a\\x0a对于上海考生当然不值得。\\x0a\\x0a但是上海有区位优势，这是一个跳板，可接触上海的资源与实习机会。\\x0a\\x0a说白了，以更高的分数选择上海，是在选择上海这座城市。">
    <meta name="author" content="管明安">
    </head><body><div id="js_share_content_page_hd">分享页</div></body></html>`;
  const { fetchGenericArticle: fetchDescOnly } = await loadTsWithObsidianStub("generic", {
    tag: "generic-desc-only",
    requestUrlCode:
      `export const requestUrl = async () => ({status:200, text:${JSON.stringify(descOnlyHtml)}, headers:{}});\n`,
  });
  await checkAsync("微信无正文容器时从 meta description 兜底正文", async () => {
    const a = await fetchDescOnly("https://mp.weixin.qq.com/s/WPYXZiM9GbXD6lDAuRUAmQ");
    assert.match(a.markdown, /讲到上海工程技术大学/, "应取到 description 正文");
    assert.match(a.markdown, /选择上海这座城市/, "结尾也应保留");
    assert.ok(!a.markdown.includes("\\x0a"), "\\x0a 应被还原为换行而非字面量");
    assert.ok(a.markdown.split("\n").filter((l) => l.trim()).length >= 3, "应按空行分成多段");
  });

  // v1.0.6：description 末尾话题标签是 JS 转义的 HTML（\x26lt;a class=\x26quot;wx_topic_link...）
  const topicHtml = `<html><head>
    <meta property="og:title" content="蓝牙耳机分享">
    <meta name="description" content="正文段落，介绍耳机。\\x0a\\x0a\\x26lt;a class=\\x26quot;wx_topic_link\\x26quot; topic-id=\\x26quot;abc-123\\x26quot; style=\\x26quot;color: red !important;\\x26quot; data-topic=\\x26quot;1\\x26quot; data-recommend=\\x26quot;\\x26quot;\\x26gt;#个人感受\\x26lt;/a\\x26gt;\\x26lt;a class=\\x26quot;wx_topic_link\\x26quot; topic-id=\\x26quot;def-456\\x26quot;\\x26gt;#蓝牙耳机\\x26lt;/a\\x26gt; \\x0a个人认为，仅供参考">
    </head><body><div id="js_share_content_page_hd">分享页</div></body></html>`;
  const { fetchGenericArticle: fetchTopic } = await loadTsWithObsidianStub("generic", {
    tag: "generic-topic",
    requestUrlCode:
      `export const requestUrl = async () => ({status:200, text:${JSON.stringify(topicHtml)}, headers:{}});\n`,
  });
  await checkAsync("微信description话题标签还原为干净#标签，不残留\\x26乱码", async () => {
    const a = await fetchTopic("https://mp.weixin.qq.com/s/Akh6kLqsDhA-pYqlLG7rdw");
    assert.match(a.markdown, /#个人感受/, "话题1文字应保留");
    assert.match(a.markdown, /#蓝牙耳机/, "话题2文字应保留");
    assert.ok(!a.markdown.includes("\\x26"), "不应残留 \\x26 JS 转义");
    assert.ok(!a.markdown.includes("wx_topic_link"), "不应残留话题 a 标签属性");
    assert.ok(!a.markdown.includes("topic-id"), "不应残留 topic-id");
    assert.ok(!a.markdown.includes("&lt;"), "不应残留 HTML 实体形式的尖括号");
    assert.ok(!a.markdown.includes("!important"), "不应残留 style 属性值");
    assert.match(a.markdown, /个人认为，仅供参考/, "标签后的正文仍保留");
  });

  // v0.0.36：微信「图片页」插图在 picture_page_info_list，不在 js_content 里
  const picturePageHtml = `<html><head>
    <meta property="og:title" content="上海院校段位图">
    <meta name="description" content="第一段正文，介绍上海院校。\\x0a\\x0a第二段正文，说明选择城市。">
    </head><body>
    <div class="img_swiper_area"><div id="img_list"></div></div>
    <div class="share_content_page_bd" id="js_base_container"></div>
    <script>
    window.cgiDataNew = {
      picture_page_info_list: [
        {
          cdn_url: 'https://mmbiz.qpic.cn/mmbiz_jpg/AAA/0?wx_fmt=jpeg\\x26amp;from=appmsg',
          width: '1080' * 1,
          watermark_info: { cdn_url: 'http://mmbiz.qpic.cn/mmbiz_jpg/WATERMARK/0?wx_fmt=jpeg' },
          share_cover: { cdn_url: 'https://mmbiz.qpic.cn/mmbiz_jpg/COVER/0?wx_fmt=jpeg' }
        },
        {
          cdn_url: 'http://mmbiz.qpic.cn/mmbiz_jpg/BBB/0?wx_fmt=jpeg',
          width: '1080' * 1
        }
      ],
      reward_author_head: 'https://mmbiz.qlogo.cn/HEAD/0'
    };
    </script></body></html>`;
  const { fetchGenericArticle: fetchPicturePage } = await loadTsWithObsidianStub("generic", {
    tag: "generic-picture-page",
    requestUrlCode:
      `export const requestUrl = async () => ({status:200, text:${JSON.stringify(picturePageHtml)}, headers:{}});\n`,
  });
  await checkAsync("微信图片页把 picture_page_info_list 插图补进笔记", async () => {
    const a = await fetchPicturePage("https://mp.weixin.qq.com/s/WPYXZiM9GbXD6lDAuRUAmQ");
    assert.match(a.markdown, /第一段正文/, "description 正文仍要保留");
    assert.match(
      a.markdown,
      /!\[正文图片 1\]\(https:\/\/mmbiz\.qpic\.cn\/mmbiz_jpg\/AAA\/0\?wx_fmt=jpeg&from=appmsg\)/,
      "第一张图解码 \\x26amp; 后保留查询参数"
    );
    assert.match(
      a.markdown,
      /!\[正文图片 2\]\(https:\/\/mmbiz\.qpic\.cn\/mmbiz_jpg\/BBB\/0\?wx_fmt=jpeg\)/,
      "第二张图 http 转 https"
    );
    assert.ok(!a.markdown.includes("WATERMARK"), "不应取水印图");
    assert.ok(!a.markdown.includes("COVER"), "不应取分享封面");
    assert.ok(!a.markdown.includes("HEAD"), "不应取作者头像");
    assert.equal(findNoteImages(a.markdown).length, 2, "恰好两张正文插图可被下载流程识别");
    assert.ok(
      a.markdown.indexOf("![正文图片 1]") < a.markdown.indexOf("第一段正文"),
      "原文图片块在前，笔记里图片也应在文字之前"
    );
  });

  // v0.0.37：顺序按原文 DOM 判定，而非固定前置/后置
  const orderMarkerHtml = (markers) => `<html><head>
    <meta name="description" content="这是文字段落，顺序校验用。">
    </head><body>${markers}
    <script>window.cgiDataNew = {
      picture_page_info_list: [{ cdn_url: 'https://mmbiz.qpic.cn/mmbiz_jpg/ORDER/0?wx_fmt=jpeg' }]
    };</script></body></html>`;
  const imgMarker = `<div class="img_swiper_area"></div>`;
  const textMarker = `<div class="share_content_page_bd" id="js_base_container"></div>`;
  const { fetchGenericArticle: fetchTextFirst } = await loadTsWithObsidianStub("generic", {
    tag: "generic-order-text-first",
    requestUrlCode:
      `export const requestUrl = async () => ({status:200, text:${JSON.stringify(orderMarkerHtml(textMarker + imgMarker))}, headers:{}});\n`,
  });
  await checkAsync("微信图片页文字块在前时插图放在文字之后", async () => {
    const a = await fetchTextFirst("https://mp.weixin.qq.com/s/WPYXZiM9GbXD6lDAuRUAmQ");
    assert.ok(
      a.markdown.indexOf("这是文字段落") < a.markdown.indexOf("![正文图片 1]"),
      "原文文字块在前，笔记里图片应在文字之后"
    );
  });

  const { fetchGenericArticle: fetchNoMarker } = await loadTsWithObsidianStub("generic", {
    tag: "generic-order-no-marker",
    requestUrlCode:
      `export const requestUrl = async () => ({status:200, text:${JSON.stringify(orderMarkerHtml(""))}, headers:{}});\n`,
  });
  await checkAsync("无渲染容器标记时不猜顺序，保持文字在前兜底", async () => {
    const a = await fetchNoMarker("https://mp.weixin.qq.com/s/WPYXZiM9GbXD6lDAuRUAmQ");
    assert.ok(
      a.markdown.indexOf("这是文字段落") < a.markdown.indexOf("![正文图片 1]"),
      "无标记时保持原兜底，避免误判"
    );
  });

  // 问题3/4：图片名 = 完整笔记名 + 数字序号，与笔记名一致；超 OS 限制才截断
  const wxUrl = "https://mmbiz.qpic.cn/sz_mmbiz_jpg/srxadZZtNVVR/640?wx_fmt=jpg";
  check("图片名主体=完整笔记名（50字），不再出现15字二次截断", () => {
    // 用不含需清洗符号的笔记名，精确验证「完整主体 + 数字序号」
    const note = "WorkBuddy 初中数学学科教师使用全书更新PDF下载学习笔记";
    const stem = defaultImageStem(wxUrl, note, 50);
    assert.equal(stem, `${note}-1`, "主体应为完整笔记名，而非截断到15字");
    assert.ok(stem.endsWith("-1"), "序号从 1 起");
  });
  check("书名号全角保留，图片名主体仍取完整笔记名不二次截断", () => {
    const stem = defaultImageStem(wxUrl, "《WorkBuddy 使用全书》更新PDF", 50);
    assert.equal(stem, "《WorkBuddy 使用全书》更新PDF-1", "书名号保留且不二次截断");
  });
  await checkAsync("saveImages：笔记链接文件名 == 实际保存文件名（含完整笔记名）", async () => {
    createdEntries.length = 0;
    const note = "WorkBuddy 初中数学学科教师使用全书更新PDF下载";
    const md = await saveImagesWithStub(
      fakeApp,
      `![封面](${wxUrl})`,
      note,
      { ...baseSettings, saveFolder: "剪藏", saveImages: true, maxFilenameLength: 50 }
    );
    const files = createdEntries.filter((e) => e[0] === "file");
    assert.equal(files.length, 1);
    const savedName = files[0][1].split("/").pop();
    assert.equal(savedName, `${note}.jpg`, "单图实际文件名=完整笔记名，无数字序号");
    assert.ok(md.includes(savedName), "笔记正文链接应指向同一文件名");
    assert.ok(!md.includes(wxUrl), "外链应被替换");
  });
}

// v1.0.14：兜底场景下通知改为温和文案，不再弹出「剪藏失败」
check("正常剪藏通知仍为「已剪藏」", () => {
  globalThis.__stubNotices = [];
  notifySuccess({ ...baseSettings, showNotice: true }, "测试文章", false);
  assert.ok(globalThis.__stubNotices.some((n) => /已剪藏：测试文章/.test(n)));
});
check("解析失败兜底通知为温和文案，不含「失败」弹窗", () => {
  globalThis.__stubNotices = [];
  notifySuccess({ ...baseSettings, showNotice: true }, "测试文章", true);
  const msg = globalThis.__stubNotices[0] || "";
  assert.match(msg, /已保存原始内容/);
  assert.match(msg, /正文自动解析失败/);
  assert.ok(!/网页剪藏失败/.test(msg), "不应使用旧的失败错误弹窗文案");
});
check("showNotice 关闭时不弹任何通知", () => {
  globalThis.__stubNotices = [];
  notifySuccess({ ...baseSettings, showNotice: false }, "测试文章", true);
  assert.equal(globalThis.__stubNotices.length, 0);
});

console.log(`\n完成：${passed} 项通过\n`);

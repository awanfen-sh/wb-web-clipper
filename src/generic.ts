import { requestUrl } from "obsidian";
import { htmlToMarkdown } from "./converter";
import { extractFirstUrl } from "./parser";
import type { ParsedArticle } from "./types";

/**
 * 通用网页正文通道。
 *
 * 设计目标：分享入口不再为每一个新网站改代码。头条、知乎因为反爬/SSR 结构特殊
 * 走专用通道；其余任何网页统一走这里，用通用元数据 + 正文容器规则提取正文，
 * 覆盖微信公众号、常见博客与新闻站点的服务端渲染页面。
 */

const UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&hellip;/g, "…");
}

function textOf(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function attrFromTag(tag: string, names: string[]): string {
  for (const name of names) {
    const m = tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']+)["']`, "i"));
    if (m) return decodeEntities(m[1]).trim();
  }
  return "";
}

/** 从 <meta name/property="..." content="..."> 中取值 */
function metaContent(html: string, keys: string[]): string {
  for (const key of keys) {
    const re = new RegExp(
      `<meta[^>]+(?:name|property)=["']${key}["'][^>]*>`,
      "gi"
    );
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) {
      const content = attrFromTag(m[0], ["content"]);
      if (content) return content;
    }
  }
  return "";
}

/** 从指定开标签位置取到匹配的闭标签，支持同名标签嵌套 */
function containerFrom(html: string, tag: string, start: number): string {
  const open = new RegExp(`<${tag}(?:\\s[^>]*)?>`, "gi");
  const close = new RegExp(`</${tag}\\s*>`, "gi");
  let depth = 1;
  let i = start;
  open.lastIndex = i;
  close.lastIndex = i;
  while (i < html.length) {
    const o = open.exec(html);
    const c = close.exec(html);
    if (!c) break;
    if (o && o.index < c.index) {
      depth += 1;
      i = o.index + o[0].length;
    } else {
      depth -= 1;
      i = c.index + c[0].length;
      if (depth === 0) return html.slice(start, c.index);
    }
    open.lastIndex = i;
    close.lastIndex = i;
  }
  return html.slice(start);
}

/** 按常见容器规则定位正文；列表是通用规则，不针对某个站点单独判断 */
function pickContentHtml(html: string): string {
  const selectors: RegExp[] = [
    /<(div)(?:\s[^>]*)?\bid=["']js_content["'][^>]*>/i,
    /<(div)(?:\s[^>]*)?\bid=["'](?:content|article|articleContent)["'][^>]*>/i,
    /<(article)(?:\s[^>]*)?>/i,
    /<(div|section)(?:\s[^>]*)?\b(?:class|itemprop)=["'][^"']*(?:article-body|articleBody|rich_media_content|post-content|article-content|entry-content|markdown-body)[^"']*["'][^>]*>/i,
  ];
  for (const re of selectors) {
    const m = html.match(re);
    if (!m || m.index === undefined) continue;
    const tag = (m[1] || "div").toLowerCase();
    const block = containerFrom(html, tag, m.index + m[0].length);
    if (textOf(block).length >= 20) return block;
  }

  // 兜底：取包含多个 <p> 且文字最多的 div（多数文章页都符合）
  const re = /<div(?:\s[^>]*)?>/gi;
  let best = "";
  let bestLen = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const block = containerFrom(html, "div", m.index + m[0].length);
    const pCount = (block.match(/<p(?:\s|>)/gi) || []).length;
    const len = textOf(block).length;
    if (pCount >= 2 && len > bestLen) {
      best = block;
      bestLen = len;
    }
  }
  return best;
}

/** 解码 JS 字符串字面量里的转义（微信把 & 写成 \x26） */
function decodeJsLiteral(raw: string): string {
  return raw
    .replace(/\\x([0-9a-fA-F]{2})/g, (_f, hex: string) =>
      String.fromCharCode(parseInt(hex, 16))
    )
    .replace(/\\u([0-9a-fA-F]{4})/g, (_f, hex: string) =>
      String.fromCharCode(parseInt(hex, 16))
    )
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "")
    .replace(/\\t/g, " ")
    .replace(/\\(['"\\])/g, "$1");
}

/** 从 marker 之后截取完整的 JS 数组字面量（跳过字符串里的括号） */
function sliceJsArrayAfter(html: string, marker: RegExp): string {
  const m = marker.exec(html);
  if (!m || m.index === undefined) return "";
  const open = html.indexOf("[", m.index + m[0].length - 1);
  if (open < 0) return "";
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let i = open; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return html.slice(open, i + 1);
    }
  }
  return "";
}

/** 切出数组里每个顶层对象（嵌套 {} / [] 不拆开） */
function topLevelJsObjects(array: string): string[] {
  const inner = array.slice(1, -1);
  const out: string[] = [];
  let depth = 0;
  let start = -1;
  let quote = "";
  let escaped = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "{" || ch === "[") {
      if (ch === "{" && depth === 0) start = i;
      depth += 1;
    } else if (ch === "}" || ch === "]") {
      depth -= 1;
      if (ch === "}" && depth === 0 && start >= 0) {
        out.push(inner.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return out;
}

/** 只取对象第一层的 cdn_url，避开 watermark_info / share_cover 里的同名键 */
function topLevelCdnUrl(obj: string): string {
  const inner = obj.slice(1, -1);
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "{" || ch === "[") {
      depth += 1;
      continue;
    }
    if (ch === "}" || ch === "]") {
      depth -= 1;
      continue;
    }
    if (depth === 0) {
      const m = /^cdn_url\s*:\s*(['"])([\s\S]*?)\1/.exec(inner.slice(i));
      if (m) return decodeJsLiteral(m[2]);
    }
  }
  return "";
}

/**
 * 微信「图片页」正文不在 <div id="js_content"> 里，而是 JS 数据
 * `picture_page_info_list[].cdn_url`（服务端 HTML 内嵌在 window.cgiDataNew）。
 * 这里只取数组每个顶层对象的 cdn_url，避开水印 / 头像 / 分享封面。
 */
function extractPicturePageImages(html: string): string[] {
  const array = sliceJsArrayAfter(html, /picture_page_info_list\s*:\s*/);
  if (!array) return [];
  const urls: string[] = [];
  for (const obj of topLevelJsObjects(array)) {
    const raw = topLevelCdnUrl(obj);
    if (!raw) continue;
    const decoded = decodeEntities(raw).trim();
    const url = decoded.replace(
      /^http:\/\/mmbiz\.qpic\.cn\//i,
      "https://mmbiz.qpic.cn/"
    );
    if (/^https?:\/\//i.test(url) && !urls.includes(url)) urls.push(url);
  }
  return urls;
}

/**
 * 微信图片页把图片块和文字块分开渲染，两个数据字段本身不含顺序信息。
 * 这里按页面 DOM 里渲染容器的先后判断原文顺序：
 * `img_swiper_area` 在 `js_base_container` 之前 → 图片在前，反之文字在前。
 * 找不到标记时返回 false，保持原兜底（文字在前），不猜。
 */
function picturePageImagesFirst(html: string): boolean {
  const imagePos = html.search(/class=["']img_swiper_area["']/i);
  const textPos = html.search(/id=["']js_base_container["']/i);
  if (imagePos < 0 || textPos < 0) return false;
  return imagePos < textPos;
}

/**
 * 微信<meta name="description">兜底：部分公众号文章（如被折叠/特殊排版/旧文章）
 * 服务端 HTML 里没有 <div id="js_content">，正文只存在于 meta description 中，
 * 且换行被写成字面量 \x0a（反斜杠+x0a）。WebFetch/浏览器能读到正文，
 * 但专用容器选择器 + 通用 div 兜底都取不到，导致误报"未抓取到正文"。
 * 图片页的插图一并补上，位置按原文渲染顺序，而不是固定在前或在后。
 */
function articleDescriptionFallback(
  html: string,
  imageUrls: string[] = [],
  imagesFirst = false
): string {
  const raw = metaContent(html, ["description", "og:description"]);
  // 微信把 description 里的正文写成 JS 转义序列：换行是 \x0a，& 是 \x26。
  // 末尾话题标签因此变成 \x26lt;a class=\x26quot;wx_topic_link...\x26gt;#标签\x26lt;/a\x26gt;，
  // 若只还原换行，\x26 原样进入正文就是一大串乱码。先用 decodeJsLiteral 统一还原，
  // 再把话题 <a> 标签剥成纯文字（#标签），避免 "…;" 实体串混进笔记。
  const decoded = decodeJsLiteral(raw)
    .replace(/&lt;a\b[\s\S]*?&gt;([\s\S]*?)&lt;\/a&gt;/gi, "$1 ");
  const normalized = decoded
    .replace(/\\x0a/gi, "\n")
    .replace(/\\r/gi, "")
    .replace(/\\n/gi, "\n");
  const paras = normalized
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p.length >= 2);
  // 走 HTML 转义后包成 <p>，交给 htmlToMarkdown 统一处理
  const textHtml = paras
    .map((p) =>
      `<p>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p>`
    )
    .join("");
  const imageHtml = imageUrls
    .map((url, i) => `<p><img src="${url}" alt="正文图片 ${i + 1}"></p>`)
    .join("");
  return imagesFirst ? imageHtml + textHtml : textHtml + imageHtml;
}

/** 稳定短 ID：同一链接重复剪藏得到同一结果 */
function stableId(url: string): string {
  let h = 2166136261;
  for (const ch of url) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** 解析页面中的发布时间：ISO 字符串或 Unix 秒/毫秒 */
function parsePublished(raw: string): number {
  if (!raw) return 0;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return n > 1e12 ? Math.floor(n / 1000) : n;
  }
  const t = Date.parse(raw);
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0;
}

/** 抓取任意网页并提取正文为 Markdown */
export async function fetchGenericArticle(input: string): Promise<ParsedArticle> {
  const url = extractFirstUrl(input);
  if (!url) throw new Error("未识别到可访问的网址链接");

  let status = 0;
  let html = "";
  try {
    const resp = await requestUrl({
      url,
      method: "GET",
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "zh-CN,zh;q=0.9",
      },
    });
    status = resp.status;
    html = typeof resp.text === "string" ? resp.text : "";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`网页请求失败（${msg}）：请确认浏览器能打开原文，或换一个网络后重试。`);
  }
  if (status >= 400) {
    throw new Error(`网页请求失败（status ${status}）：请确认浏览器能打开原文，或换一个网络后重试。`);
  }

  const title =
    metaContent(html, ["og:title", "twitter:title", "title"]) ||
    textOf(html.match(/<h1(?:\s[^>]*)?>([\s\S]*?)<\/h1>/i)?.[1] || "") ||
    textOf(html.match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i)?.[1] || "");
  const author =
    metaContent(html, ["author", "og:article:author", "article:author"]) ||
    textOf(html.match(/<[^>]+id=["']js_name["'][^>]*>([\s\S]*?)<\/[^>]+>/i)?.[1] || "") ||
    textOf(html.match(/var\s+nickname\s*=\s*["']([^"']+)["']/i)?.[1] || "");
  const publishedRaw =
    metaContent(html, ["article:published_time", "og:article:published_time", "date"]) ||
    html.match(/datePublished["']?\s*[:=]\s*["']([^"']+)["']/i)?.[1] ||
    html.match(/var\s+ct\s*=\s*["'](\d+)["']/i)?.[1] ||
    html.match(/<time[^>]+datetime=["']([^"']+)["']/i)?.[1] ||
    "";

  // 微信图片页：正文文字在 meta description，插图在 picture_page_info_list，
  // 两者都不在常规正文容器里。先识别图片，避免只存文字丢插图。
  const isWechatArticle = /^https?:\/\/mp\.weixin\.qq\.com\//i.test(url);
  const pictureImages = isWechatArticle ? extractPicturePageImages(html) : [];
  const imagesFirst = pictureImages.length > 0 && picturePageImagesFirst(html);
  const contentHtml = pickContentHtml(html);
  let markdown = htmlToMarkdown(contentHtml);
  // 容器选择器未命中（如部分微信文章正文只在 meta description）时，用 description 兜底。
  // 注意 description 有时只是摘要（如 wx2 仅 41 字），故仅在容器结果为空时启用。
  if (!markdown.trim()) {
    markdown = htmlToMarkdown(
      articleDescriptionFallback(html, pictureImages, imagesFirst)
    );
  } else if (pictureImages.length && !/!\[[^\]]*\]\(https?:\/\//.test(markdown)) {
    // 容器有正文但图片页插图没进正文时，按原文渲染顺序补图片，不改写已有排版。
    const extra = pictureImages
      .map((imageUrl, i) => `![正文图片 ${i + 1}](${imageUrl})`)
      .join("\n\n");
    markdown = imagesFirst
      ? `${extra}\n\n${markdown}`
      : `${markdown}\n\n${extra}`;
  }
  if (!markdown.trim()) {
    throw new Error(
      "未抓取到正文：该网页可能由脚本动态渲染或需要登录。请在浏览器打开原文后重试，或换用「插入文本至文件」+ 命令面板。"
    );
  }

  const canonical =
    html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] ||
    metaContent(html, ["og:url"]);
  const host = (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return "网页";
    }
  })();

  return {
    id: stableId(url),
    title: title || "网页剪藏",
    markdown,
    author: author || host,
    sourceName: host,
    publishedAt: parsePublished(publishedRaw),
    sourceUrl: decodeEntities(canonical || url),
    wordCount: markdown.replace(/\s/g, "").length,
  };
}

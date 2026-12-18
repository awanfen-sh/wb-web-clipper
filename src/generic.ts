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

/**
 * 还原 JS 模板字符串里的转义，使其成合法 JSON。
 * bundle 里的数据写成 JSON.parse(`[...]`)，模板字符串中带 \\" 与 \` 等转义，
 * 直接 JSON.parse 原文字节会失败，需先把 JS 层的双反斜杠引号还原为 JSON 的 \"。
 */
function unescapeTemplateJson(raw: string): string {
  return raw
    .replace(/\\\\"/g, '\\"')
    .replace(/\\\\`/g, "`")
    .replace(/\\\\\\\\/g, "\\");
}

/** 取对象某字段的中文或英文字符串值；字段可能是字符串或 {zh,en} 对象 */
function valueText(v: unknown): string {
  if (typeof v === "string") return v.trim();
  if (v && typeof v === "object") {
    const rec = v as Record<string, unknown>;
    const zh = rec.zh;
    if (typeof zh === "string" && zh.trim()) return zh.trim();
    const en = rec.en;
    if (typeof en === "string" && en.trim()) return en.trim();
  }
  return "";
}

/**
 * 把 JSON.parse(`[...]`) 提取出的对象数组转成 Markdown 段落。
 * 只接受「看起来像内容条目」的数组（对象含 title / 中文摘要 / 作者等字段），
 * 避免把框架配置数组误当正文。返回空串表示不是可用内容。
 */
function structuredArrayToMarkdown(data: unknown): string {
  if (!Array.isArray(data) || data.length === 0) return "";
  const blocks: string[] = [];
  let contentHits = 0;
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = valueText(rec.title);
    const authors = valueText(rec.authors) || valueText(rec.author);
    const venue = valueText(rec.venue);
    const year = valueText(rec.year);
    const summary = valueText(rec.summary) || valueText(rec.abstract);
    const link = typeof rec.publisher_link === "string" ? rec.publisher_link.trim() : "";
    if (title || summary) contentHits += 1;
    const lines: string[] = [];
    if (title) lines.push(`**${title}**`);
    const meta = [authors, venue, year].filter(Boolean).join(" · ");
    if (meta) lines.push(meta);
    if (summary) lines.push(summary);
    if (link && /^https?:\/\//i.test(link)) lines.push(`[原文链接](${link})`);
    if (lines.length) blocks.push(lines.join("  \n"));
  }
  // 至少 2 条命中内容字段，才认为是数据而非配置数组
  if (contentHits < 2 || blocks.length === 0) return "";
  return blocks.join("\n\n");
}

/**
 * SPA（前端渲染）兜底：页面 HTML 是空壳（无正文容器）时，正文往往内嵌在
 * 打包的 JS 里，例如 `uk=JSON.parse(`[{...论文数据...}]`)`。这里抓取页面引用的
 * module JS，提取所有 JSON.parse(`...`) 字面量，能解析成内容数组的转成 Markdown。
 * 通用规则，不针对具体站点；找不到可用数据返回空串，由调用方保留原报错。
 */
async function spaBundleToMarkdown(html: string, pageUrl: string): Promise<string> {
  const srcs: string[] = [];
  const re = /<script[^>]+type=["']module["'][^>]+src=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) srcs.push(m[1]);
  // 也兼容 src 在 type 之前的写法
  const re2 = /<script[^>]+src=["']([^"']+)["'][^>]+type=["']module["']/gi;
  while ((m = re2.exec(html))) srcs.push(m[1]);
  if (srcs.length === 0) return "";

  const bt = "`";
  const out: string[] = [];
  for (const src of srcs.slice(0, 4)) {
    let jsUrl = "";
    try {
      jsUrl = new URL(src, pageUrl).toString();
    } catch {
      continue;
    }
    try {
      const resp = await requestUrl({
        url: jsUrl,
        method: "GET",
        headers: { "User-Agent": UA },
      });
      if (resp.status >= 400) continue;
      const js = typeof resp.text === "string" ? resp.text : "";
      if (!js) continue;

      // 辅助栏目（个人信息 / 教学 / 招聘 / 博士论文 / 合作者 / 关键词）
      const aux = spaAuxToMarkdown(js);
      if (aux) out.push(aux);

      // 栏目名映射：给论文段落一个中文小标题（若 PS 里有 pubs_title）
      const ps = stringFieldsFromLiteral(literalVar(js, "PS", "{"));
      const pubTitle = ps.pubs_title;
      const pubs: string[] = [];
      const litRe = new RegExp("JSON\\.parse\\(" + bt + "([\\s\\S]*?)" + bt + "\\)", "g");
      let lit: RegExpExecArray | null;
      while ((lit = litRe.exec(js))) {
        const md = structuredArrayToMarkdown(safeParseJson(unescapeTemplateJson(lit[1])));
        if (md) pubs.push(md);
      }
      if (pubs.length) {
        out.push(pubTitle ? `## ${pubTitle}\n\n${pubs.join("\n\n")}` : pubs.join("\n\n"));
      }
    } catch {
      // 单个 JS 抓取失败不影响其它尝试
    }
  }
  return out.join("\n\n");
}

/** JSON.parse 容错版：失败返回 null，不抛异常 */
function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 中科大式个人主页（SPA）除论文数组外，正文还散落在若干模板字符串变量里：
 *   ck=`name: 英文|中文\r\nemail: ...`   个人信息（key: 英文|中文|URL，\r\n 分隔）
 *   dk=`课程英文|课程中文|code|icon\r\n…` 教学经历
 *   fk=`en:...\r\nzh:...`               招聘/公告（双语）
 *   PS={pubs_title:"论文", nav_teaching:"教学", pubs_phd_thesis_title:"..."} 栏目名
 *   sk={"姓名":"主页"}                  合作者
 *   ik=["关键词"]                       关键词
 * 这些都是通用变量名（不是站点专属常量），找不到就返回空串，不影响其它站点。
 */

/** 从 JS 里取形如 `name=`模板文本`` 的变量内容（支持单引号/双引号/反引号包裹） */
function templateVar(js: string, name: string): string {
  const bt = "`";
  const re = new RegExp(
    `(?:^|[,;{}\\s])${name}\\s*=\\s*(['"\`])([\\s\\S]*?)\\1`
  );
  const m = re.exec(js);
  return m ? m[2] : "";
}

/** 从 JS 里取形如 `name={...}` / `name=[...]` 的对象/数组字面量源文本 */
function literalVar(js: string, name: string, open: "{" | "["): string {
  const close = open === "{" ? "}" : "]";
  const re = new RegExp(`(?:^|[,;{}\\s])${name}\\s*=\\s*\\${open}`);
  const m = re.exec(js);
  if (!m) return "";
  const start = m.index + m[0].length - 1;
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let i = start; i < js.length; i++) {
    const ch = js[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return js.slice(start, i + 1);
    }
  }
  return "";
}

/** 解析 `key: 英文|中文|URL` 逐行的模板字符串，输出 Markdown 段落 */
function keyValueTemplateToMarkdown(raw: string): string {
  if (!raw) return "";
  const lines = decodeJsLiteral(raw)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    if (key === "image") continue;
    const parts = line
      .slice(colon + 1)
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.length) continue;
    const url = parts.find((p) => /^https?:\/\//i.test(p)) || "";
    const words = parts.filter((p) => !/^https?:\/\//i.test(p));
    const zh = words.find((p) => /[\u4e00-\u9fa5]/.test(p)) || "";
    const en = words.find((p) => p !== zh) || "";
    let value = zh && en && zh !== en ? `${zh}（${en}）` : zh || words.join(" / ");
    if (url) value += ` [链接](${url})`;
    const label = key.startsWith("affiliation")
      ? "单位"
      : key === "name"
        ? "姓名"
        : key === "email"
          ? "邮箱"
          : key;
    out.push(`- ${label}：${value}`);
  }
  return out.join("\n");
}

/** 解析 `en:...`/`zh:...` 双语模板（fk），中文优先 */
function bilingualTemplateToMarkdown(raw: string): string {
  if (!raw) return "";
  const lines = decodeJsLiteral(raw)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  let zh = "";
  let en = "";
  for (const line of lines) {
    const m = /^(en|zh)\s*:\s*([\s\S]+)$/i.exec(line);
    if (!m) continue;
    if (m[1].toLowerCase() === "zh") zh = m[2].trim();
    else en = m[2].trim();
  }
  return zh || en;
}

/** 从对象字面量源文本里取若干字符串字段（如 PS 的栏目标题） */
function stringFieldsFromLiteral(literal: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!literal) return out;
  const re = /([A-Za-z_$][\w$]*)\s*:\s*"((?:\\.|[^"\\])*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(literal))) out[m[1]] = decodeJsLiteral(m[2]);
  return out;
}

/** SPA bundle 里的辅助栏目（个人信息/教学/招聘/合作者/关键词 + 中文栏目名） */
function spaAuxToMarkdown(js: string): string {
  const ps = stringFieldsFromLiteral(literalVar(js, "PS", "{"));
  const label = (key: string, fallback: string) => ps[key] || fallback;
  const out: string[] = [];

  // 个人信息：ck
  const contact = keyValueTemplateToMarkdown(templateVar(js, "ck"));
  if (contact) out.push(`## ${label("nav_about", "个人信息")}\n\n${contact}`);

  // 教学：dk（每行取中英文课程名，忽略 code/icon 标记）
  const coursesRaw = templateVar(js, "dk");
  if (coursesRaw) {
    const lines = decodeJsLiteral(coursesRaw)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const items = lines
      .map((line) => {
        const parts = line.split("|").map((s) => s.trim()).filter(Boolean);
        if (!parts.length) return "";
        const zh = parts.find((p) => /[\u4e00-\u9fa5]/.test(p)) || "";
        const en = parts.find((p) => p !== zh) || "";
        return zh && en && zh !== en ? `${zh}（${en}）` : zh || en;
      })
      .filter(Boolean)
      .map((s) => `- ${s}`);
    if (items.length) out.push(`## ${label("nav_teaching", "教学")}\n\n${items.join("\n")}`);
  }

  // 招聘/公告：fk
  const announcement = bilingualTemplateToMarkdown(templateVar(js, "fk"));
  if (announcement) {
    out.push(`## ${label("nav_announcements", "公告")}\n\n${announcement}`);
  }

  // 博士论文标题（栏目名里的长字段）
  if (ps.pubs_phd_thesis_title) {
    const thesisUrl = ps.pubs_phd_thesis_url ? ` [链接](${ps.pubs_phd_thesis_url})` : "";
    out.push(
      `## ${label("pubs_phd_thesis", "博士学位论文")}\n\n${ps.pubs_phd_thesis_title}${thesisUrl}`
    );
  }

  // 合作者：sk={ "姓名": "主页" }，关键词：ik=[ "..." ]
  const collaborators = safeParseJson(literalVar(js, "sk", "{"));
  if (collaborators && typeof collaborators === "object" && !Array.isArray(collaborators)) {
    const items = Object.entries(collaborators as Record<string, unknown>)
      .filter(([, v]) => typeof v === "string" && /^https?:\/\//i.test(v))
      .map(([k, v]) => `- [${k}](${v})`);
    if (items.length) out.push(`## ${label("nav_coauthors", "合作者")}\n\n${items.join("\n")}`);
  }
  const keywords = safeParseJson(literalVar(js, "ik", "["));
  if (Array.isArray(keywords)) {
    const words = keywords.filter((w): w is string => typeof w === "string" && !!w.trim());
    if (words.length) out.push(`## ${label("nav_keywords", "关键词")}\n\n${words.join("、")}`);
  }

  return out.join("\n\n");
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
    // SPA 空壳页兜底：正文内嵌在打包 JS 的结构化数据里，抓 JS 提取。
    markdown = await spaBundleToMarkdown(html, url);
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

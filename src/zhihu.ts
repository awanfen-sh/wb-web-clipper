import { Platform, requestUrl } from "obsidian";
import { htmlToMarkdown } from "./converter";
import { extractFirstUrl, extractZhihuTarget, pickLocation, type ZhihuTarget } from "./parser";
import type { ParsedArticle } from "./types";

/**
 * 知乎剪藏通道。
 *
 * 关键事实（2026 实测）：知乎正文与元数据都在页面内嵌的
 * `<script id="js-initialData">` JSON 里（entities.answers / articles），
 * 无需登录；`/api/v4/*` 普遍要求登录，不作为首选。
 *
 * 裸回答链接 `/answer/{id}` 可能首跳就带 SSR 正文，随后 302 到规范问题链接。
 * 插件先解析任意响应正文（含 302 的 body），再决定是否跟随跳转。
 * 知乎的 zse-ck 脚本求解通道已移除；安全验证场景依赖 z_c0 登录票据。
 */

const UA_MOBILE =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const UA_DESKTOP =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

type ZhihuEntity = Record<string, unknown> | null | undefined;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 从若干候选字段中取第一个非空字符串 */
function firstString(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

/** 从 js-initialData 里按 ID 找实体；兼容字符串/数字键与数组形式 */
function findEntity(dict: unknown, id: string): Record<string, unknown> | null {
  if (Array.isArray(dict)) {
    for (const item of dict) {
      const rec = asRecord(item);
      if (rec && String(rec.id ?? rec.answerId ?? rec.articleId ?? "") === id) return rec;
    }
    return null;
  }
  const map = asRecord(dict);
  if (!map) return null;
  const direct = asRecord(map[id]);
  if (direct) return direct;
  for (const key of Object.keys(map)) {
    if (String(key) === id) return asRecord(map[key]);
  }
  return null;
}

/**
 * 解析页面内嵌的 SSR JSON。
 * 优先取 `<script id="js-initialData">`；知乎改版后也可能放在
 * __NEXT_DATA__ / 其他 script，或赋给 window.__INITIAL_STATE__，
 * 因此再按「含 initialState/entities 的可解析 JSON」兜底扫描。
 */
export function extractZhihuInitialData(html: string): Record<string, unknown> | null {
  if (!html) return null;
  const tryParse = (text: string): Record<string, unknown> | null => {
    if (!text || text.length < 20) return null;
    try {
      const data = asRecord(JSON.parse(text.trim()));
      if (!data) return null;
      if (asRecord(data.initialState) || asRecord(data.entities) || asRecord(data.props)) {
        return data;
      }
      return null;
    } catch {
      return null;
    }
  };

  const m = html.match(
    /<script[^>]*\bid=["']js-initialData["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (m && m[1]) {
    const parsed = tryParse(m[1]);
    if (parsed) return parsed;
  }

  const scripts = html.match(/<script[^>]*>[\s\S]*?<\/script>/gi) || [];
  for (const script of scripts) {
    const text = script.replace(/^<script[^>]*>/i, "").replace(/<\/script>\s*$/i, "");
    if (!/"(?:initialState|entities|answers|articles)"/.test(text)) continue;
    const parsed = tryParse(text);
    if (parsed) return parsed;
  }

  const assignment = html.match(
    /(?:window\.)?__(?:INITIAL|NEXT)_STATE__\s*=\s*(\{[\s\S]*?\});/
  );
  if (assignment && assignment[1]) return tryParse(assignment[1]);
  return null;
}

/** 按 ID 在整份 SSR 数据里递归找带正文的对象（兼容结构改版） */
function findEntityDeep(root: unknown, id: string): Record<string, unknown> | null {
  const hasContent = (rec: Record<string, unknown>): boolean =>
    ["content", "contentHtml", "content_html", "contentV2", "answerContent", "contentText", "excerpt"].some(
      (key) => typeof rec[key] === "string" && (rec[key] as string).trim().length > 0
    );
  const idMatches = (rec: Record<string, unknown>): boolean =>
    String(rec.id ?? rec.answerId ?? rec.articleId ?? rec.answer_id ?? rec.article_id ?? "") === id;

  const walk = (node: unknown, depth: number): Record<string, unknown> | null => {
    if (!node || typeof node !== "object" || depth > 20) return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = walk(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    const rec = node as Record<string, unknown>;
    if (idMatches(rec) && hasContent(rec)) return rec;
    for (const [key, value] of Object.entries(rec)) {
      if (key === id) {
        const direct = asRecord(value);
        if (direct && hasContent(direct)) return direct;
      }
      if (!value || typeof value !== "object") continue;
      const found = walk(value, depth + 1);
      if (found) return found;
    }
    return null;
  };

  return walk(root, 0);
}

/** 正文纯文本转段落 HTML（知乎极少数回答只有纯文本字段） */
function plainToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .split(/\n{2,}/)
    .map((p) => `<p>${p.trim().replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** 从正文 HTML 里取简短标题（无问题标题时的兜底） */
function titleFromContent(html: string): string {
  const text = html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // 按 Unicode 码点截断，避免把 emoji 等代理对切成半个字符
  return Array.from(text).slice(0, 60).join("");
}

/** 把标题里的 HTML 标签与常见实体清掉，并去掉句尾标点 */
function cleanPinTitle(raw: string): string {
  const text = String(raw || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[。！？!?，,、；;：:]+$/, "")
    .trim();
  // 想法常用「标题 | 正文」写法：前半段不短于 4 字时视为标题
  const head = text.split(/\s*[|｜]\s*/)[0].trim();
  const body = head.length >= 4 ? head : text;
  const chars = Array.from(body);
  return chars.length > 30 ? `${chars.slice(0, 30).join("")}…` : body;
}

/** 从 pin 的 blocks 数组里取标题：显式 title 优先，其次正文首句 */
export function pinTitleFromBlocks(blocks: unknown[]): string {
  for (const item of blocks || []) {
    const rec = asRecord(item);
    if (!rec || String(rec.type || "") !== "text") continue;
    const own = firstString(rec, ["title"]);
    if (own) return cleanPinTitle(own);
    const content = firstString(rec, ["content", "ownText", "text", "contentHtml", "content_html"]);
    if (content) return cleanPinTitle(content);
  }
  return "";
}

function escapeHtmlAttr(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * 把知乎想法的 blocks 数组拼成 HTML。
 * 同时兼容 SSR 的 camelCase 字段与 API 的 snake_case 字段。
 */
export function pinBlocksToHtml(blocks: unknown[]): string {
  const out: string[] = [];
  for (const item of blocks || []) {
    const rec = asRecord(item);
    if (!rec) continue;
    const type = String(rec.type || "");
    if (type === "text") {
      const content = firstString(rec, [
        "content", "ownText", "text", "contentHtml", "content_html",
      ]);
      if (content) out.push(content);
    } else if (type === "image") {
      const src = firstString(rec, [
        "original_url", "originalUrl", "url", "watermarkUrl",
      ]);
      if (src) {
        const safe = escapeHtmlAttr(src);
        out.push(`<p><img data-original="${safe}" src="${safe}" alt=""></p>`);
      }
    } else if (type === "video") {
      const poster = firstString(rec, [
        "thumbnail", "cover_url", "coverUrl", "thumbnailUrl",
      ]);
      const link = firstString(rec, ["url", "play_url", "playUrl"]);
      if (poster) {
        out.push(`<p><img data-original="${escapeHtmlAttr(poster)}" alt="视频封面"></p>`);
      }
      if (link) {
        out.push(`<p>视频：<a href="${escapeHtmlAttr(link)}">${escapeHtmlAttr(link)}</a></p>`);
      }
    } else if (type === "link") {
      const href = firstString(rec, ["url", "original_url", "originalUrl"]);
      const label = firstString(rec, ["title", "draft_title", "draftTitle"]) || href;
      if (href) {
        out.push(`<p><a href="${escapeHtmlAttr(href)}">${escapeHtmlAttr(label)}</a></p>`);
      }
    }
  }
  return out.join("\n");
}

/** <title> 兜底（裸回答页的 SSR 数据可能不含 question.title） */
export function titleFromHtml(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m || !m[1]) return "";
  return m[1].replace(/&nbsp;/g, " ").replace(/\s*[-—]\s*知乎\s*$/i, "").trim();
}

/** 时间戳统一为 Unix 秒 */
function toUnixSeconds(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

/**
 * 从 SSR 数据中抽取指定回答/文章，组装为统一文章结构。
 * 解析失败返回 null，由调用方给出面向用户的提示。
 */
export function parseZhihuPage(
  html: string,
  target: ZhihuTarget,
  sourceUrl: string,
  pageTitle = ""
): ParsedArticle | null {
  const data = extractZhihuInitialData(html);
  if (!data) return null;
  const entities =
    asRecord(asRecord(data.initialState)?.entities) || asRecord(data.entities) || {};

  let entity: ZhihuEntity = null;
  let title = "";
  let questionTitle = "";
  let pinMarkdown = ""; // 想法（pin）的正文由 content 数组拼装，不走通用 rawHtml 路径
  let composedMarkdown = ""; // 问题页（question）：问题详情 + 多条可见回答拼成的 Markdown

  if (target.kind === "pin") {
    // 想法：entities.pins[id].content 是 blocks 数组，text/image/video/link 按原顺序拼接。
    // 标题优先用 text.title；否则取「标题 | 正文」的前半段或正文首句。
    entity = findEntity(entities.pins, target.id) || findEntityDeep(data, target.id);
    if (!entity) return null;
    const items = Array.isArray(entity.content)
      ? (entity.content as unknown[])
      : [];
    pinMarkdown = htmlToMarkdown(pinBlocksToHtml(items)).trim();
    const fallback = pinMarkdown
      ? ""
      : firstString(entity, ["contentHtml", "excerptTitle", "content_text"]) || "";
    if (fallback) pinMarkdown = htmlToMarkdown(fallback).trim();
    if (!pinMarkdown.trim()) return null;
    title =
      pinTitleFromBlocks(items) ||
      (fallback ? cleanPinTitle(fallback) : "") ||
      pageTitle ||
      "知乎想法";
  } else if (target.kind === "question") {
    // 纯问题页 /question/{qid}（未指定具体回答）：
    // SSR 的 entities.questions[qid] 有问题本体，entities.answers 只带页面初始
    // 加载可见的少数回答（每问题通常 2~3 条，不是全部）。用户没指定回答，
    // 因此剪藏「问题 + 可见回答列表」，并明确标注总数与截断，避免误导为全文。
    entity = findEntity(entities.questions, target.id) || findEntityDeep(data, target.id);
    if (!entity) return null;
    title = firstString(entity, ["title", "name"]) || pageTitle || "知乎问题";

    const detailHtml =
      firstString(entity, ["detail", "editableDetail", "contentHtml", "excerpt"]) || "";
    const detailMd = detailHtml ? htmlToMarkdown(detailHtml).trim() : "";

    const answerEntries: Record<string, unknown>[] = [];
    const questionId = String(entity.id ?? target.id);
    for (const v of Object.values(asRecord(entities.answers) || {})) {
      const rec = asRecord(v);
      if (!rec) continue;
      // SSR 偶尔会混入推荐流里其它问题的回答，只保留属于当前问题的
      const q = asRecord(rec.question);
      const ownerId = q ? String(q.id ?? "") : String(rec.questionId ?? "");
      if (ownerId && ownerId !== questionId) continue;
      answerEntries.push(rec);
    }
    const total = Number(entity.answerCount) || 0;

    const head: string[] = [];
    if (detailMd) head.push(detailMd);
    if (answerEntries.length) {
      head.push(
        total > answerEntries.length
          ? `> 该问题共 ${total} 个回答，以下为页面初始加载可见的 ${answerEntries.length} 条。`
          : `> 以下为页面初始加载可见的 ${answerEntries.length} 条回答。`
      );
    }
    const blocks: string[] = [];
    if (head.length) blocks.push(head.join("\n\n"));

    answerEntries.forEach((a, i) => {
      const au =
        asRecord(a.author) ||
        asRecord(findEntity(entities.users, String(a.author ?? ""))) ||
        {};
      const name = firstString(au, ["name", "screenName"]) || "知乎用户";
      const cHtml = firstString(a, ["content", "contentHtml", "content_html", "excerpt"]) || "";
      const cMd = htmlToMarkdown(cHtml).trim();
      if (!cMd) return;
      const truncated =
        a.contentNeedTruncated === true || a.forceLoginWhenClickReadMore === true;
      blocks.push(
        `### ${i + 1}. ${name}\n\n${cMd}` +
          (truncated
            ? "\n\n> 注：该回答在未登录页仅显示部分正文，完整内容请打开原文查看。"
            : "")
      );
    });

    composedMarkdown = blocks.join("\n\n---\n\n").trim();
    if (!composedMarkdown) return null;
  } else if (target.kind === "answer") {
    // 先按经典结构取，取不到再按 ID 递归搜索整份 SSR（兼容改版/嵌套结构）
    entity = findEntity(entities.answers, target.id) || findEntityDeep(data, target.id);
    // SSR 只带部分回答；若目标 ID 不在其中，不冒用其他回答的正文
    if (!entity) return null;
    const question = asRecord(entity.question);
    questionTitle =
      firstString(question || {}, ["title", "name"]) ||
      firstString(entity, ["questionTitle"]) ||
      (target.questionId
        ? firstString(findEntity(entities.questions, target.questionId) || {}, ["title", "name"])
        : "");
    title = questionTitle || pageTitle || titleFromContent(firstString(entity, ["content", "contentText"]));
  } else {
    entity = findEntity(entities.articles, target.id) || findEntityDeep(data, target.id);
    // 新版专栏文章（zhuanlan.zhihu.com/p/{19位长ID}）的 SSR 实体键可能与 URL 里的
    // 长 ID 不一致（内部用短 content_id），按 URL ID 精确查找会落空。此时在
    // articles 字典里找「带标题且带正文」的实体：单篇文章页通常只有一个，
    // 并用页面 <title> 校验，避免误取推荐流里的其它文章。
    if (!entity) {
      const articleMap = asRecord(entities.articles) || {};
      const candidates = Object.values(articleMap)
        .map((v) => asRecord(v))
        .filter((rec): rec is Record<string, unknown> => !!rec)
        .filter((rec) =>
          ["content", "contentHtml", "content_html", "contentV2"].some(
            (k) => typeof rec[k] === "string" && (rec[k] as string).trim()
          )
        );
      const titleMatches = (rec: Record<string, unknown>): boolean => {
        if (!pageTitle) return false;
        const t = firstString(rec, ["title", "name"]);
        if (!t) return false;
        // 标题互为子串即视为同一篇（<title> 常带「 - 知乎」后缀，已由 titleFromHtml 去除）
        return t.includes(pageTitle) || pageTitle.includes(t);
      };
      entity =
        candidates.find(titleMatches) ||
        (candidates.length === 1 ? candidates[0] : null);
    }
    if (!entity) return null;
    title = firstString(entity, ["title", "name"]) || pageTitle;
  }

  const rawHtml = firstString(entity, [
    "content",
    "contentHtml",
    "content_html",
    "contentV2",
    "answerContent",
  ]);
  const plain = firstString(entity, ["contentText", "content_text", "text", "excerpt"]);
  const htmlBody = rawHtml || plainToHtml(plain);
  let markdown =
    target.kind === "pin"
      ? pinMarkdown
      : composedMarkdown || htmlToMarkdown(htmlBody);
  if (!markdown.trim()) return null;
  // 未登录的 SSR 页面可能只给摘要，明确标注避免误以为是全文
  if (entity.contentNeedTruncated === true || entity.forceLoginWhenClickReadMore === true) {
    markdown += "\n\n> 注：知乎未登录页面仅返回部分正文，完整内容请打开原文查看。\n";
  }

  const authorObj =
    asRecord(entity.author) ||
    asRecord(findEntity(entities.users, String(entity.author ?? ""))) ||
    {};
  const author = firstString(authorObj, ["name", "screenName"]) || "知乎用户";

  return {
    id: target.id,
    title: title || "知乎内容",
    markdown,
    author,
    sourceName: "知乎",
    publishedAt: toUnixSeconds(
      entity.createdTime ?? entity.created ?? entity.createdAt ?? entity.createTime
    ),
    sourceUrl,
    wordCount: markdown.replace(/\s/g, "").length,
  };
}

type Headers = Record<string, unknown>;
type FakeRecord = Record<string, unknown>;

/** 组装尽量接近浏览器的请求头；cookie 非空时带上站点会话。 */
function zhihuHeaders(ua: string, cookie: string): Record<string, string> {
  const mobile = ua === UA_MOBILE;
  const headers: Record<string, string> = {
    "User-Agent": ua,
    Accept:
      "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Upgrade-Insecure-Requests": "1",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": mobile ? "none" : "same-origin",
    "Sec-Fetch-User": "?1",
    "sec-ch-ua-mobile": mobile ? "?1" : "?0",
    Referer: "https://www.zhihu.com/",
  };
  headers["sec-ch-ua-platform"] = mobile ? '"Android"' : '"Windows"';
  if (cookie) headers.Cookie = cookie;
  return headers;
}

/** 从响应头收集 Set-Cookie（可能字符串或数组），合并成 Cookie 请求头 */
const COOKIE_ATTRS = new Set([
  "expires", "path", "domain", "max-age", "secure", "httponly", "samesite", "priority",
]);

function collectCookies(headers: Headers | undefined): string {
  if (!headers) return "";
  const raw: unknown =
    headers["set-cookie"] ?? headers["Set-Cookie"] ?? headers["Set-cookie"];
  if (!raw) return "";
  const list = Array.isArray(raw) ? raw : [raw];
  const pairs: string[] = [];
  for (const item of list) {
    if (typeof item !== "string") continue;
    // Obsidian 可能把多条 Set-Cookie 合并成一个字符串；按「逗号 + name=」切分，
    // 避免把 Expires 里的日期逗号误当成新 Cookie。
    const chunks = item.split(/,(?=\s*[^;,=\s]+\s*=)/);
    for (const chunk of chunks) {
      const m = chunk.trim().match(/^([^=;\s]+)\s*=\s*([^;]*)/);
      if (!m) continue;
      if (COOKIE_ATTRS.has(m[1].toLowerCase())) continue;
      const pair = `${m[1]}=${m[2].trim()}`;
      if (!pairs.includes(pair)) pairs.push(pair);
    }
  }
  return pairs.join("; ");
}

function mergeCookies(oldCookie: string, newCookie: string): string {
  if (!newCookie) return oldCookie;
  const map = new Map<string, string>();
  for (const pair of `${oldCookie}; ${newCookie}`.split(";")) {
    const i = pair.indexOf("=");
    if (i > 0) map.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  return Array.from(map, ([k, v]) => `${k}=${v}`).join("; ");
}

/** 归一化 HTML/JSON 里被转义的斜杠，便于匹配 canonical */
function normalizeEscapedSlashes(value: string): string {
  return value.replace(/\\\//g, "/").replace(/\\u002F/gi, "/");
}

type ZhihuResponse = {
  status: number;
  text: string;
  headers: Headers;
  finalUrl: string;
};

/**
 * WebView fetch 通道（2026-12 新增）。
 *
 * 知乎响应头明确放行 `Access-Control-Allow-Origin: app://obsidian.md` +
 * `Access-Control-Allow-Credentials: true`，因此插件可以直接用 WebView 的
 * `fetch()` 跨域请求知乎。这条路走 Chromium 网络栈（与 Via/Quark 浏览器一致），
 * 而 `requestUrl` 走的是另一套栈，会被知乎按客户端指纹风控（40362）。
 *
 * fetch 无法自定义 User-Agent / Cookie（浏览器禁止设置这些头），但这正是优势：
 * 真实浏览器 UA 与 TLS 指纹一致，Cookie 由 WebView 自动管理。
 */
async function requestZhihuViaFetch(url: string, cookie = ""): Promise<ZhihuResponse | null> {
  // 只在真实 WebView 里启用；Node 测试环境没有 window，保持原有 requestUrl 路径
  if (typeof window === "undefined") return null;
  const fetchFn = (globalThis as { fetch?: unknown }).fetch;
  if (typeof fetchFn !== "function") return null;
  try {
    const headers: Record<string, string> = {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "zh-CN,zh;q=0.9",
    };
    // 保留显式 Cookie 参数；Chromium 通常禁止设置 Cookie 头，
    // 但 Obsidian WebView 的 webSecurity 配置可能放行，值得一试。
    if (cookie) headers.Cookie = cookie;
    const resp = (await (fetchFn as (u: string, init: Record<string, unknown>) => Promise<unknown>)(
      url,
      {
        credentials: "include",
        redirect: "follow",
        headers,
      }
    )) as {
      status: number;
      url?: string;
      text: () => Promise<string>;
      headers?: { get?: (name: string) => string | null } | Record<string, unknown>;
    };
    const text = await resp.text();
    const responseHeaders = (resp.headers ?? {}) as Headers;
    return {
      status: resp.status,
      text,
      headers: responseHeaders,
      finalUrl: resp.url || url,
    };
  } catch {
    return null;
  }
}

/**
 * 在 WebView 里预热知乎会话：跨域响应里的 Set-Cookie 会写入 zhihu.com 的
 * cookie jar（CORS 放行 app://obsidian.md + credentials），让后续 fetch 携带
 * d_c0 / _xsrf / _zap，行为更接近「先用浏览器打开知乎再看回答」。
 */
async function warmZhihuCookiesViaFetch(): Promise<void> {
  await requestZhihuViaFetch("https://www.zhihu.com/");
}

/**
 * 安全验证 SPA 通道（2026-12 新增）。
 *
 * 诊断 `title=安全验证 / scripts=heifetz vendor + react / zse=无` 表明：请求已通，
 * 但知乎要求执行页面 JS 才放行正文。fetch 只拿 HTML、不执行脚本，所以永远停在验证页。
 * 这里把验证页放进隐藏 iframe 的 srcdoc，由 Chromium 真正执行其中的脚本；
 * 同源 srcdoc 让脚本的跨域请求继续使用 WebView 的 zhihu.com Cookie jar。
 * 脚本跑完（写 Cookie / 完成校验）后再用 WebView fetch 重试原文。
 *
 * 注意：srcdoc 不受 X-Frame-Options 限制；iframe 只在验证页场景下临时插入，
 * 并移除常见的跳框代码，避免把 Obsidian 自身页面导航到知乎。
 */
async function passSecurityValidationViaIframe(
  html: string,
  pageUrl: string,
  target: ZhihuTarget
): Promise<ParsedArticle | null> {
  if (typeof document === "undefined" || typeof window === "undefined") return null;
  const fetchFn = (globalThis as { fetch?: unknown }).fetch;
  if (typeof fetchFn !== "function") return null;
  const host = document.body || document.documentElement;
  if (!host) return null;

  const safeHtml = html
    .replace(/\bwindow\s*\.\s*top\s*\.\s*location(?:\s*\.\s*href)?\s*=/gi, "void 0; // ")
    .replace(/\btop\s*\.\s*location(?:\s*\.\s*href)?\s*=/gi, "void 0; // ")
    .replace(/\bparent\s*\.\s*location(?:\s*\.\s*href)?\s*=/gi, "void 0; // ")
    .replace(/\bwindow\s*\.\s*open\s*\(/gi, "void 0 && window.open(");

  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText =
    "position:absolute!important;left:-99999px!important;top:0!important;width:1px!important;" +
    "height:1px!important;border:0!important;opacity:0!important;pointer-events:none!important;";
  iframe.srcdoc = `<base href="https://www.zhihu.com/">${safeHtml}`;
  host.appendChild(iframe);
  try {
    // 给验证脚本最多 6 秒完成；load 后再留 2.5 秒给异步 API 调用。
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      iframe.addEventListener("load", () => setTimeout(finish, 2500));
      setTimeout(finish, 6000);
    });
    const retry = await requestZhihuViaFetch(pageUrl);
    if (!retry) return null;
    return parseResponseHtml(retry.text, retry.finalUrl || pageUrl, target);
  } catch {
    return null;
  } finally {
    try {
      if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
    } catch {
      // ignore
    }
  }
}

/** 构造格式合规的 x-zse-96；知乎 GET 接口只校验头部存在与格式 */
function fakeZse96(): string {
  let raw = "";
  for (let i = 0; i < 32; i++) raw += String.fromCharCode((i * 37 + 11) & 0xff);
  if (typeof btoa === "function") return `2.0_${btoa(raw)}`;
  return "2.0_MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
}

/**
 * 结构化 API 兜底：WebView fetch 带 x-zse-93 / x-zse-96 头请求知乎 API。
 * 走 Chromium 网络栈，且响应是 JSON，不受页面安全验证 SPA 影响。
 */
async function fetchZhihuArticleViaApi(
  target: ZhihuTarget
): Promise<ParsedArticle | null> {
  // 纯问题页的问题本体与可见回答都在 SSR 里，API 结构不同且无增量，直接跳过，
  // 避免误发 /api/v4/articles/{qid} 这种无效请求。
  if (target.kind === "question") return null;
  if (typeof window === "undefined") return null;
  const fetchFn = (globalThis as { fetch?: unknown }).fetch;
  if (typeof fetchFn !== "function") return null;
  const api =
    target.kind === "answer"
      ? `https://www.zhihu.com/api/v4/answers/${target.id}?include=content,question,author`
      : target.kind === "pin"
        ? `https://www.zhihu.com/api/v4/pins/${target.id}`
        : `https://www.zhihu.com/api/v4/articles/${target.id}?include=content,author`;
  try {
    const resp = (await (fetchFn as (u: string, init: Record<string, unknown>) => Promise<unknown>)(
      api,
      {
        credentials: "include",
        headers: {
          Accept: "application/json, text/plain, */*",
          "x-zse-93": "101_3_3.0",
          "x-zse-96": fakeZse96(),
          "x-requested-with": "XMLHttpRequest",
        },
      }
    )) as {
      status?: number;
      json?: () => Promise<unknown>;
      text?: () => Promise<string>;
    };
    if (!resp || (typeof resp.status === "number" && resp.status >= 400)) return null;
    let data: unknown;
    if (typeof resp.json === "function") data = await resp.json();
    else if (typeof resp.text === "function") data = JSON.parse(await resp.text());
    const rec = asRecord(data);
    if (!rec) return null;
    const content = firstString(rec, ["content", "content_html"]);
    if (!content) return null;
    const question = asRecord(rec.question);
    const author = asRecord(rec.author);
    const title =
      firstString(rec, ["title"]) ||
      firstString(question ?? {}, ["title"]) ||
      "知乎内容";
    const markdown = htmlToMarkdown(content);
    if (!markdown.trim()) return null;
    const created = Number(rec.created_time ?? rec.created);
    const publishedAt =
      Number.isFinite(created) && created > 0 ? (created < 1e11 ? created : Math.floor(created / 1000)) : 0;
    return {
      id: target.id,
      title,
      markdown,
      author: firstString(author ?? {}, ["name"]) || "知乎用户",
      sourceName: "知乎",
      publishedAt,
      // 原文地址而不是 API 地址：笔记里的 source 应指向可打开的页面
      sourceUrl:
        target.kind === "answer"
          ? `https://www.zhihu.com/answer/${target.id}`
          : target.kind === "pin"
            ? `https://www.zhihu.com/pin/${target.id}`
            : `https://www.zhihu.com/p/${target.id}`,
      wordCount: markdown.replace(/\s/g, "").length,
    };
  } catch {
    return null;
  }
}

/** 单次知乎请求；noRedirect 时尝试读取 Location，拿到浏览器实际跳转到的规范地址 */
async function requestZhihu(
  url: string,
  ua: string,
  cookie: string,
  noRedirect: boolean
): Promise<ZhihuResponse> {
  const params: Record<string, unknown> = {
    url,
    method: "GET",
    headers: zhihuHeaders(ua, cookie),
    // 知乎会用 4xx 返回验证页；throw:false 才能读到响应体用于诊断。
    throw: false,
  };
  if (noRedirect) params.followRedirects = false;
  const resp = await requestUrl(params as unknown as Parameters<typeof requestUrl>[0]);
  return {
    status: resp.status,
    text: typeof resp.text === "string" ? resp.text : "",
    headers: (resp.headers ?? {}) as Headers,
    finalUrl: (resp as unknown as { url?: string }).url || "",
  };
}

/** 从跳转地址或页面 canonical 中补全问题 ID（裸 /answer/{id} 链接需要） */
export function questionIdFrom(value: string, answerId: string): string {
  const normalized = normalizeEscapedSlashes(value);
  const m = normalized.match(
    /zhihu\.com\/question\/(\d{6,22})\/answer\/(\d{6,22})/i
  );
  return m && m[2] === answerId ? m[1] : "";
}

/** 从页面中取 canonical / og:url，且只接受与当前目标匹配的知乎链接 */
export function canonicalUrlFromHtml(html: string, target: ZhihuTarget): string {
  const normalized = normalizeEscapedSlashes(html);
  const patterns = [
    /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i,
    /<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i,
    /<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:url["']/i,
  ];
  for (const re of patterns) {
    const m = normalized.match(re);
    if (!m || !m[1]) continue;
    let url = m[1];
    try {
      url = new URL(url, "https://www.zhihu.com/").href;
    } catch {
      continue;
    }
    const found = extractZhihuTarget(url);
    if (found && found.id === target.id && found.kind === target.kind) return url;
  }
  return "";
}

/**
 * 结构化数据缺失时的兜底：从目标回答 ID 附近的 RichText 容器取正文。
 * 未登录知乎会弹登录遮罩，但正文仍渲染在页面 DOM 中；登录弹窗不是正文容器。
 */
/** 从某个 <div> 开始标签配对出完整的 div 片段（支持嵌套） */
function readDiv(chunk: string, openTag: RegExpMatchArray): string {
  const bodyStart = (openTag.index ?? 0) + openTag[0].length;
  let pos = bodyStart;
  let depth = 1;
  while (pos < chunk.length) {
    const open = chunk.indexOf("<div", pos);
    const close = chunk.indexOf("</div>", pos);
    if (close < 0) break;
    if (open >= 0 && open < close) {
      depth += 1;
      pos = open + 4;
    } else {
      depth -= 1;
      pos = close + 6;
      if (depth === 0) return chunk.slice(bodyStart, close);
    }
  }
  return "";
}

/**
 * 结构化数据缺失时的兜底：从页面 DOM 的 RichText 容器直接提取正文。
 * 未登录知乎会弹登录遮罩，但正文通常仍渲染在页面 DOM 中；登录弹窗不是正文容器。
 * 两级策略：先在目标 ID 附近找；ID 不在源码中时，扫描全页所有 RichText 容器，
 * 取文本最长的那个（裸回答页正文通常唯一且最长）。
 */
export function extractZhihuAnswerFromDom(
  html: string,
  target: ZhihuTarget,
  sourceUrl: string,
  pageTitle = ""
): ParsedArticle | null {
  if (!html || !target?.id) return null;
  const normalized = html;
  const candidates: string[] = [];

  const at = normalized.indexOf(target.id);
  const searchAreas: Array<{ from: number; text: string }> = [];
  if (at >= 0) {
    searchAreas.push({ from: at, text: normalized.slice(Math.max(0, at - 2000), at + 60000) });
  }
  // 裸回答页 / 已渲染页面：ID 可能不在 HTML 源码中，直接扫全页
  searchAreas.push({ from: 0, text: normalized });

  for (const area of searchAreas) {
    const re = /<div[^>]+class=["'][^"']*RichText[^"']*["'][^>]*>/gi;
    let m: RegExpMatchArray | null;
    while ((m = re.exec(area.text)) !== null) {
      const body = readDiv(area.text, m);
      if (!body) continue;
      const plain = body.replace(/<[^>]+>/g, "").replace(/\s+/g, "").trim();
      if (plain.length >= 8) candidates.push(body);
    }
    if (candidates.length) break;
  }
  if (!candidates.length) return null;

  const body = candidates.sort(
    (a, b) => b.replace(/<[^>]+>/g, "").length - a.replace(/<[^>]+>/g, "").length
  )[0];
  let markdown = htmlToMarkdown(body);
  if (!markdown.trim()) return null;
  markdown += "\n\n> 注：正文从知乎页面 HTML 提取（结构化数据不可用），可能不完整。\n";

  return {
    id: target.id,
    title: pageTitle || titleFromContent(body) || "知乎内容",
    markdown,
    author: "知乎用户",
    sourceName: "知乎",
    publishedAt: 0,
    sourceUrl,
    wordCount: markdown.replace(/\s/g, "").length,
  };
}

/** 解析任意响应正文；3xx 的 body 也可能带 SSR 数据，不能丢 */
function parseResponseHtml(
  html: string,
  url: string,
  target: ZhihuTarget
): ParsedArticle | null {
  const normalized = normalizeEscapedSlashes(html);
  const qid =
    target.kind === "answer"
      ? questionIdFrom(normalized, target.id) || questionIdFrom(url, target.id)
      : "";
  const enriched: ZhihuTarget = qid ? { ...target, questionId: qid } : target;
  const canonical = canonicalUrlFromHtml(normalized, target);
  const sourceUrl =
    canonical ||
    (enriched.kind === "answer" && enriched.questionId
      ? `https://www.zhihu.com/question/${enriched.questionId}/answer/${enriched.id}`
      : url);
  const pageTitle = titleFromHtml(normalized);
  return (
    parseZhihuPage(normalized, enriched, sourceUrl, pageTitle) ||
    extractZhihuAnswerFromDom(normalized, enriched, sourceUrl, pageTitle)
  );
}

/**
 * 诊断页面特征：把安全验证页里的脚本、SSR 键等关键信息压缩成一行，
 * 一次反馈即可判断是哪种验证机制，避免反复盲改。
 */
function describePage(html: string, status: number, target: ZhihuTarget): string {
  const scripts = Array.from(html.matchAll(/<script[^>]*\bsrc=["']([^"']+)["']/gi))
    .map((m) => m[1])
    .filter((s) => /zse|captcha|challenge|guard|verify|security/i.test(s))
    .slice(0, 3);
  const ssr = extractZhihuInitialData(html);
  const ssrKeys = ssr ? Object.keys(ssr).slice(0, 6).join(",") : "";
  const initialState = ssr ? asRecord(ssr.initialState) : null;
  const stateKeys = initialState ? Object.keys(initialState).slice(0, 8).join(",") : "";
  const challenge = /zh-zse-ck|zse-ck/i.test(html);
  // 验证页正文不在 SSR 时，输出 HTML 里所有外部脚本，便于判断验证机制
  const allScripts = Array.from(html.matchAll(/<script[^>]*\bsrc=["']([^"']+)["']/gi))
    .map((m) => m[1])
    .slice(0, 6);
  return [
    `status=${status}`,
    `html=${html.length}`,
    `id=${html.includes(target.id) ? "有" : "无"}`,
    `SSR=${ssr ? "有" : "无"}${ssrKeys ? `(${ssrKeys})` : ""}${stateKeys ? `[${stateKeys}]` : ""}`,
    `RichText=${/<div[^>]+class=["'][^"']*RichText/i.test(html) ? "有" : "无"}`,
    `title=${titleFromHtml(html).slice(0, 30) || "无"}`,
    `zse=${challenge ? "有" : "无"}`,
    `scripts=${(scripts.length ? scripts : allScripts).join("|").slice(0, 200) || "无"}`,
  ].join("/");
}

/**
 * 从用户粘贴的任意内容里挑出 z_c0 值（裸值），用于拼成 Cookie 头。
 * 支持三种输入：
 *  1. 完整 Cookie 头：`z_c0=2|1:0|...; d_c0=xxx` → 取 z_c0 段的值
 *  2. 裸值：`2|1:0|10:...|4:z_c0|92:Mi4x...`（以数字开头，含 | 分隔）
 *  3. 带前缀的整行：`Cookie: z_c0=...`
 * 取不到时返回空串。
 *
 * 注意：裸 z_c0 也是数字开头，必须靠是否含 |4:z_c0| 段区分。
 */
export function extractZc0(raw: string): string {
  let value = (raw || "").trim();
  if (!value) return "";
  // 剥掉可能的 "Cookie: " 整行前缀，再按 Cookie 段解析
  value = value.replace(/^cookie\s*[:：]\s*/i, "").trim();
  const m = value.match(/(?:^|;\s*)z_c0\s*=\s*([^;\s]+)/i);
  if (m && m[1]) return m[1].trim();
  // 裸 z_c0：形如 2|1:0|10:1796639821|4:z_c0|92:Mi4x...，含 "|4:z_c0|" 段
  if (/^\d+\|/.test(value) && /\|4:z_c0\|/i.test(value)) return value;
  return "";
}

/**
 * 规范化用户填入的知乎 Cookie：只接受 z_c0 登录票据。
 */
export function normalizeZhihuCookie(raw: string): string {
  const value = (raw || "").trim();
  if (!value) return "";
  const zc0 = extractZc0(value);
  return zc0 ? `z_c0=${zc0}` : "";
}

/**
 * z_c0 通道请求地址。
 * 关键：专栏文章必须用 zhuanlan.zhihu.com/api/articles/{id}，
 * www.zhihu.com/api/v4/articles/{id} 对长 ID 会返回 10003/403。
 */
export function zhihuZc0Request(target: ZhihuTarget): { url: string; referer: string } {
  if (target.kind === "answer") {
    const include = [
      "content", "voteup_count", "comment_count", "created_time", "updated_time",
      "author.name", "author.headline", "question.title", "question.id",
    ].join(",");
    return {
      url: `https://www.zhihu.com/api/v4/answers/${target.id}?include=${include}`,
      referer: target.questionId
        ? `https://www.zhihu.com/question/${target.questionId}`
        : "https://www.zhihu.com/",
    };
  }
  if (target.kind === "pin") {
    return {
      url: `https://www.zhihu.com/api/v4/pins/${target.id}`,
      referer: `https://www.zhihu.com/pin/${target.id}`,
    };
  }
  return {
    url: `https://zhuanlan.zhihu.com/api/articles/${target.id}`,
    referer: `https://zhuanlan.zhihu.com/p/${target.id}`,
  };
}

/**
 * z_c0 登录票据通道（2026-12 新增，安卓端核心解法）。
 *
 * z_c0 是账号登录票据，与服务端的会话绑定、不绑客户端指纹，可跨设备复用。
 * 走原生 requestUrl 直接打 JSON API，响应是 JSON 而非「安全验证」SPA，
 * 不受页面 JS 是否执行影响，安卓可用。
 */
async function fetchZhihuArticleByZc0(
  target: ZhihuTarget,
  zc0: string,
  ua: string,
  sourceUrl: string
): Promise<ParsedArticle | null> {
  if (target.kind === "question") return null;
  const request = zhihuZc0Request(target);
  const api = request.url;
  try {
    const resp = await requestUrl({
      url: api,
      method: "GET", // 必须大写：安卓原生层对方法名敏感
      headers: {
        "User-Agent": ua,
        Accept: "application/json, text/plain, */*",
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: request.referer,
        "x-requested-with": "fetch",
        Cookie: `z_c0=${zc0}`,
      },
      throw: false,
    } as unknown as Parameters<typeof requestUrl>[0]);
    if (resp.status !== 200) return null;
    let data: unknown = resp.json;
    if (!data || typeof data !== "object") {
      try {
        data = JSON.parse(resp.text);
      } catch {
        return null;
      }
    }
    const rec = asRecord(data);
    if (!rec) return null;
    const question = asRecord(rec.question);
    const author = asRecord(rec.author);

    let markdown = "";
    let title = "";
    if (target.kind === "pin" && Array.isArray(rec.content)) {
      const blocks = rec.content as unknown[];
      markdown = htmlToMarkdown(pinBlocksToHtml(blocks)).trim();
      title = pinTitleFromBlocks(blocks);
    } else {
      const content = firstString(rec, ["content", "content_html"]);
      if (!content) return null;
      markdown = htmlToMarkdown(content);
      title =
        firstString(rec, ["title"]) ||
        firstString(question ?? {}, ["title"]) ||
        "知乎内容";
    }
    if (!markdown.trim()) return null;

    let created = Number(rec.created_time ?? rec.created);
    if (Number.isFinite(created) && created > 0 && created >= 1e11) {
      created = Math.floor(created / 1000);
    }
    return {
      id: target.id,
      title: title || "知乎内容",
      markdown,
      author: firstString(author ?? {}, ["name"]) || "知乎用户",
      sourceName: "知乎",
      publishedAt: Number.isFinite(created) && created > 0 ? created : 0,
      sourceUrl,
      wordCount: markdown.replace(/\s/g, "").length,
    };
  } catch {
    return null;
  }
}

export async function fetchZhihuArticle(input: string, customCookie = ""): Promise<ParsedArticle> {
  const target = extractZhihuTarget(input);
  if (!target) throw new Error("无法识别知乎链接");

  // 专栏文章：zhuanlan.zhihu.com 与 www.zhihu.com 是两套路由。新版专栏文章的
  // 长 ID（如 2102504244372938823）只在 zhuanlan 域名下有效，强制改写为
  // www.zhihu.com/p/{id} 会返回 404（实测）导致「未获取到正文」。保留原域名。
  const inputUrl = extractFirstUrl(input) || input.trim();
  const isZhuanlanArticle =
    target.kind === "article" && /^https?:\/\/zhuanlan\.zhihu\.com\//i.test(inputUrl);
  const articleSourceUrl = isZhuanlanArticle
    ? `https://zhuanlan.zhihu.com/p/${target.id}`
    : `https://www.zhihu.com/p/${target.id}`;

  const bareAnswer = target.kind === "answer" && !target.questionId;
  const canonical =
    target.kind === "pin"
      ? `https://www.zhihu.com/pin/${target.id}`
      : target.kind === "question"
        ? `https://www.zhihu.com/question/${target.id}`
        : bareAnswer
          ? `https://www.zhihu.com/answer/${target.id}`
          : target.kind === "answer"
            ? `https://www.zhihu.com/question/${target.questionId}/answer/${target.id}`
            : articleSourceUrl;

  // 使用 Obsidian 官方 Platform API 区分平台；z_c0 是账号登录票据，不绑定设备指纹，
  // 因此按平台选择常规 UA 即可，不再读取 navigator.userAgent。
  const runtimeUa = Platform.isMobileApp ? UA_MOBILE : UA_DESKTOP;

  // 通道 0（最高优先级）：z_c0 登录票据 → JSON API。
  // z_c0 是账号登录态、不绑设备指纹，跨设备可用且不受「安全验证」SPA 影响；
  // 这是安卓端绕开新版风控的核心通道。用户粘贴整段 Cookie 时 extractZc0 会挑出 z_c0。
  if (customCookie) {
    const zc0 = extractZc0(customCookie);
    if (zc0) {
      const zc0Article = await fetchZhihuArticleByZc0(target, zc0, runtimeUa, canonical);
      if (zc0Article) return zc0Article;
    }
  }

  // 首选 WebView fetch 通道：知乎 CORS 放行 app://obsidian.md，且走 Chromium 网络栈，
  // 与 Via/Quark 浏览器一致，能绕过 requestUrl 通道的客户端指纹风控。
  // 先用 fetch 访问首页预热会话（让 WebView 写入 d_c0/_xsrf/_zap），再抓正文。
  await warmZhihuCookiesViaFetch();
  // 裸回答链接同时试规范问题页，避免首跳 302 空壳。
  const fetchQueue = [canonical];
  if (bareAnswer && target.questionId) {
    fetchQueue.push(`https://www.zhihu.com/question/${target.questionId}/answer/${target.id}`);
  }
  let fetchDiagnostics = "fetch=未启用";
  let validationTried = false;
  for (const fetchUrl of fetchQueue) {
    let resp = await requestZhihuViaFetch(fetchUrl);
    if (!resp) continue;
    fetchDiagnostics = describePage(resp.text, resp.status, target);
    let article = parseResponseHtml(resp.text, resp.finalUrl || fetchUrl, target);
    if (article) return article;

    // 安全验证 React SPA：让 WebView 真正执行页面 JS，隐藏 iframe 执行后重试。
    if (!validationTried && /安全验证|unhuman/i.test(resp.text)) {
      validationTried = true;
      const validated = await passSecurityValidationViaIframe(
        resp.text, resp.finalUrl || fetchUrl, target
      );
      if (validated) return validated;
    }
  }

  // 页面通道拿到「安全验证」SPA 时，改用结构化 API：JSON 里直接带 content，
  // 不受验证页 JS 是否执行影响。签名头按知乎 GET 接口的格式构造。
  const apiArticle = await fetchZhihuArticleViaApi(target);
  if (apiArticle) return apiArticle;

  // 浏览器会先访问站点再打开文章，插件也先预热一次会话以取得 _xsrf 等 Cookie。
  let cookies = "";
  try {
    const warm = await requestZhihu("https://www.zhihu.com/", runtimeUa, cookies, false);
    cookies = mergeCookies(cookies, collectCookies(warm.headers));
  } catch {
    // 预热失败不阻断主流程
  }

  const queue: string[] = [canonical];
  // 裸回答链接：同时把可能的规范页入队。真机上 followRedirects 参数可能被忽略，
  // 也可能首跳 302 的 body 只是空壳；两条 URL 都试，命中正文即返回。
  if (bareAnswer) {
    const targetUrl = `https://www.zhihu.com/question/${target.questionId || ""}/answer/${target.id}`;
    if (target.questionId) queue.push(targetUrl);
  }
  const visited = new Set<string>();
  const enqueue = (raw: string): void => {
    if (!raw) return;
    let url = raw;
    try {
      url = new URL(url, "https://www.zhihu.com/").href;
    } catch {
      return;
    }
    if (visited.has(url) || queue.includes(url)) return;
    queue.push(url);
  };

  let html = "";
  let status = 0;
  let lastError = "";
  // 40362 属于服务端风控判定，继续换 UA 重试只会加重限制，立即停止
  let ipBlocked = false;

  // 按平台使用常规 UA；z_c0 票据不绑定设备指纹。
  for (let round = 0; round < 3 && !ipBlocked; round++) {
    const ua = runtimeUa;
    for (let i = 0; i < queue.length && i < 16; i++) {
      const url = queue[i];
      if (visited.has(url)) continue;
      visited.add(url);

      // 同一 URL 最多请求三次：取质询页 → 带 Cookie 重试 → 更新会话 Cookie 重试
      for (let attempt = 0; attempt < 3 && !ipBlocked; attempt++) {
        let resp: ZhihuResponse;
        const cookiesBefore = cookies;
        try {
          // 裸 /answer/{id} 首跳不跟随重定向，读取 Location 得到规范问题链接
          const noRedirect = bareAnswer && url === canonical && attempt === 0;
          resp = await requestZhihu(url, ua, cookies, noRedirect);
          cookies = mergeCookies(cookies, collectCookies(resp.headers));
          status = resp.status;
          html = resp.text;
        } catch (e) {
          lastError = e instanceof Error ? e.message : String(e);
          break;
        }

        // 40362 一旦出现，后续重试只会加重风控，立刻停止
        if (/40362|请求存在异常/.test(html)) {
          ipBlocked = true;
          lastError = "浏览器校验已通过，但当前网络 IP 被知乎风控（40362）";
          break;
        }

        // 先解析任意响应体（403 质询首跳、302 body 都可能带正文）
        const article = parseResponseHtml(html, url, target);
        if (article) return article;

        // 403 但首次拿到新 Cookie（如 _xsrf）时，同 URL 立刻重试一次
        if (status >= 400 && cookies !== cookiesBefore && attempt === 0) {
          lastError = "已更新站点 Cookie，重试中";
          continue;
        }

        const location = pickLocation(resp.headers as Record<string, string>);
        let finalUrl = resp.finalUrl || url;
        if (status >= 300 && status < 400 && location) {
          finalUrl = new URL(location, url).href;
          enqueue(finalUrl);
          const qid = questionIdFrom(finalUrl, target.id);
          if (qid && target.kind === "answer") {
            enqueue(`https://www.zhihu.com/question/${qid}/answer/${target.id}`);
          }
        }
        const canonicalUrl = canonicalUrlFromHtml(html, target);
        if (canonicalUrl) enqueue(canonicalUrl);
        if (finalUrl !== url && extractZhihuTarget(finalUrl)) enqueue(finalUrl);

        lastError = status >= 400 ? `status ${status}` : "页面无正文数据";
        break;
      }
    }
  }

  const detailBlocked = /40362|请求存在异常|网络环境存在异常/.test(html);
  // 诊断特征：两个错误分支都带上页面关键信息，一次反馈即可定位卡在哪一层
  const diag = describePage(html, status, target);
  // 是否配置了自定义 Cookie 是区分「没设置」与「设置了但失效」的关键，
  // 直接写进诊断，避免用户反馈时漏掉这一项导致反复排查。
  const cookieState = customCookie ? "已填" : "未填";
  if (status >= 400 || detailBlocked || /unhuman|安全验证/i.test(html)) {
    const detail = detailBlocked
      ? "浏览器校验已通过，但当前网络 IP 被知乎风控（40362）"
      : lastError || (status ? `status ${status}` : "未知错误");
    // 安全验证 SPA（title=安全验证）：可靠解法是填入真实浏览器导出的 z_c0，
    // 而不是换网络或尝试求解已废弃的 zse-ck 脚本。
    const guide = customCookie
      ? "设置里的知乎 z_c0 可能已失效（登录过期），请重新登录知乎后导出填入；也可在浏览器选中正文后分享到 Obsidian（纯文字剪藏，不依赖知乎接口）。"
      : "请先在设置 → 网页剪藏助手 → 知乎 z_c0 填入账号登录票据 z_c0（设置里有「获取 Cookie」按钮，仅电脑端可用；或运行 tools/zhihu_clip.py --export-cookie；手机端把导出的值粘进来）；也可在浏览器选中正文后分享到 Obsidian 走纯文字剪藏。如浏览器打开原文正常而仅此处失败，基本可判定为缺少有效登录票据，换网络通常无效。";
    throw new Error(
      `知乎拒绝了当前网络访问（${detail}；诊断:${diag}；自定义Cookie=${cookieState}；${fetchDiagnostics}）。${guide}`
    );
  }
  const loginHint = /登录知乎|登录\/注册|问答干货一键收藏/.test(html)
    ? "；页面含登录弹窗"
    : "";
  throw new Error(
    `未获取到知乎正文（${lastError || "页面无 SSR 数据"}；诊断:${diag}；${fetchDiagnostics}${loginHint}）：该回答可能需要登录、已被删除，或未包含目标内容。若浏览器可打开原文，建议选中正文后分享到 Obsidian（纯文字剪藏）。请回传此诊断信息。`
  );
}

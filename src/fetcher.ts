import { requestUrl } from "obsidian";
import {
  extractArticleId,
  extractArticleIdFromHtml,
  extractFirstUrl,
  isPlainTextClip,
  isShortLink,
  isToutiaoShare,
  isZhihuUrl,
  pickLocation,
} from "./parser";
import { fetchZhihuArticle } from "./zhihu";
import { fetchGenericArticle } from "./generic";
import type {
  ParsedArticle,
  ToutiaoArticle,
  ToutiaoInfoResponse,
} from "./types";
import { htmlToMarkdown } from "./converter";

/**
 * 按自定义格式输出北京时间（UTC+8）。不依赖设备 locale / Intl，输出跨平台一致。
 * 支持占位符：YYYY MM DD ddd(周几) HH mm ss；未识别的字符原样保留。
 */
export function formatDateTime(
  epochMs: number,
  format = "YYYY-MM-DD HH:mm:ss"
): string {
  const shifted = new Date(epochMs + 8 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const tokens: Record<string, string> = {
    YYYY: String(shifted.getUTCFullYear()),
    MM: pad(shifted.getUTCMonth() + 1),
    DD: pad(shifted.getUTCDate()),
    ddd: weekdays[shifted.getUTCDay()] || "",
    HH: pad(shifted.getUTCHours()),
    mm: pad(shifted.getUTCMinutes()),
    ss: pad(shifted.getUTCSeconds()),
  };
  return format.replace(/YYYY|MM|DD|ddd|HH|mm|ss/g, (m) => tokens[m] ?? m);
}

type AuthObj = { auth_info?: string; other_auth?: Record<string, string> };

/** 从 user_auth_info（图文是对象，微头条是 JSON 字符串）中取出认证文案 */
function readAuthText(raw: unknown): string {
  if (!raw) return "";
  let obj: AuthObj | null = null;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw) as AuthObj;
    } catch {
      return "";
    }
  } else if (typeof raw === "object") {
    obj = raw as AuthObj;
  }
  if (!obj) return "";
  let text = typeof obj.auth_info === "string" ? obj.auth_info.trim() : "";
  // auth_info 为空时兜底取 other_auth 里第一项认证文案
  if (!text && obj.other_auth && typeof obj.other_auth === "object") {
    const found = Object.values(obj.other_auth).find(
      (v) => typeof v === "string" && v.trim().length > 0
    );
    text = typeof found === "string" ? found.trim() : "";
  }
  return text;
}

/** 组装作者字段：有认证信息时追加「， 认证：xxx」 */
export function buildAuthor(article: ToutiaoArticle): string {
  const tb = article.thread?.thread_base;
  const baseAuthor =
    article.media_user?.screen_name ||
    tb?.user?.info?.name ||
    tb?.user?.info?.screen_name ||
    article.source ||
    article.detail_source ||
    "未知作者";
  const auth =
    readAuthText(article.media_user?.user_auth_info) ||
    readAuthText(tb?.user?.info?.user_auth_info) ||
    "";
  return auth ? `${baseAuthor}， 认证：${auth}` : baseAuthor;
}

const UA =
  "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

/**
 * 跟随头条短链，返回最终解析出的文章 ID。
 *
 * 关键：Obsidian 的 requestUrl 默认自动跟随 302，但响应对象不暴露最终 URL
 * （RequestUrlResponse 无 url 字段，旧版也没有可靠的最终地址）。
 * 因此不能依赖 resp.url —— 这正是此前「短链无法解析」的根因。
 * 正确做法：自动跟随拿到的 resp.text 就是落地页 HTML，头条落地页的
 * canonical / og:url 指向 article/{id}，从 HTML 里提取 ID 即可。
 * 另外保留两条兜底：响应头 Location、手动 followRedirects:false 逐跳。
 */
export async function resolveShortLink(url: string): Promise<string> {
  let current = url;

  // 方式一（主）：默认自动跟随，从最终落地页 HTML 正文提取 ID
  try {
    const resp = await requestUrl({
      url: current,
      method: "GET",
      headers: {
        "User-Agent": UA,
        "Accept-Language": "zh-CN,zh;q=0.9",
        Referer: "https://www.toutiao.com/",
      },
    });
    const html = typeof resp.text === "string" ? resp.text : "";
    const idFromHtml = extractArticleIdFromHtml(html);
    if (idFromHtml) return idFromHtml;

    // 新版 Obsidian 可能提供 url 字段，顺手检查
    const respUrl = (resp as unknown as { url?: string }).url;
    if (respUrl) {
      const idFromUrl = extractArticleId(respUrl);
      if (idFromUrl) return idFromUrl;
    }
    // 响应头里的 Location（未跟随到底时）
    const loc = resp.headers && pickLocation(resp.headers as Record<string, string>);
    if (loc) {
      const idFromLoc = extractArticleId(loc);
      if (idFromLoc) return idFromLoc;
    }
    current = respUrl || current;
  } catch (e) {
    // 自动跟随失败（如 3xx 抛错或被风控），尝试从错误信息里提取落地 URL
    const msg = e instanceof Error ? e.message : String(e);
    const m = msg.match(/https?:\/\/[^\s"'}]*toutiao\.com[^\s"'}]*/i);
    if (m) {
      const id = extractArticleId(m[0]);
      if (id) return id;
    }
  }

  // 方式二：手动逐跳读取 Location（followRedirects:false 生效的环境）
  for (let i = 0; i < 5 && isShortLink(current); i++) {
    let headers: Record<string, string> = {};
    let bodyHtml = "";
    try {
      const resp = await requestUrl({
        url: current,
        method: "GET",
        headers: { "User-Agent": UA },
        followRedirects: false,
      } as unknown as Parameters<typeof requestUrl>[0]);
      headers = resp.headers as Record<string, string>;
      bodyHtml = typeof resp.text === "string" ? resp.text : "";
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const m = msg.match(/location:\s*(https?:\/\/[^\s"'}]+)/i);
      if (!m) break;
      current = new URL(m[1], current).toString();
      const id = extractArticleId(current);
      if (id) return id;
      continue;
    }
    const location = pickLocation(headers);
    if (!location) {
      // 无 Location 时，检查本次响应体是否已落地到文章页
      const id = extractArticleIdFromHtml(bodyHtml);
      if (id) return id;
      break;
    }
    current = new URL(location, current).toString();
    const id = extractArticleId(current);
    if (id) return id;
  }
  return current;
}

/** 从分享文本（可能含标题+链接、纯 URL、短链、纯 ID）解析出文章 ID */
export async function resolveArticleId(input: string): Promise<string> {
  const trimmed = (input || "").trim();

  // 纯数字 ID
  if (/^\d{12,22}$/.test(trimmed)) return trimmed;

  // 先从整段文本找 ID（长链、分享文案里的数字 ID）
  const direct = extractArticleId(trimmed);
  if (direct) return direct;

  const url = extractFirstUrl(trimmed) || trimmed;
  if (isShortLink(url)) {
    const finalUrl = await resolveShortLink(url);
    const id = extractArticleId(finalUrl) || extractArticleIdFromHtml(finalUrl);
    if (id) return id;
    throw new Error(
      "短链无法解析：请打开文章后从浏览器地址栏复制完整链接，或在头条中分享时选择「复制链接」"
    );
  }

  const id = extractArticleId(url);
  if (!id) {
    throw new Error("无法从分享内容中识别头条文章链接");
  }
  return id;
}

/**
 * 微头条 content 是纯文本，实测段落用单个 \n 分隔（不是 \n\n）。
 * 先做 HTML 转义，再把每个换行当段落边界转成 <p>，
 * 由 htmlToMarkdown 现有的段落规则产出段间空行（\n\n）。
 */
function plainTextToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .split(/\n+/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `<p>${para}</p>`)
    .join("");
}

/**
 * 微头条 rich_content 用 <br> 表示段落分隔（实测各段之间都是单个 <br>，没有 <p>）。
 * 若直接交给统一转换器，<br> 只会变成段内硬换行，产出没有空行的一大段。
 * 这里把 <br> 切成独立 <p>，复用段落规则产出段间空行；
 * 已含 <p> 的内容保持原样，避免二次嵌套。
 */
function richTextToParagraphs(html: string): string {
  if (/<p\b/i.test(html)) return html;
  return html
    .split(/<br\s*\/?>/i)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `<p>${para}</p>`)
    .join("");
}

/**
 * 从 article 对象的多个可能字段中取正文 HTML。
 * - 普通图文：content / article_text / content_html / abstract
 * - 微头条（biz_tag=微头条，短链落地页 /w/{id}/）：正文在 thread.thread_base，
 *   rich_content 带 <br> 分段优先（转成 <p> 以便产出段间空行），
 *   content 为纯文本（单 \n 分段）时转成 <p>。
 */
export function pickArticleHtml(article: ToutiaoArticle | undefined): string {
  if (!article) return "";

  const tb = article.thread?.thread_base;
  if (tb) {
    if (typeof tb.rich_content === "string" && tb.rich_content.trim()) {
      return richTextToParagraphs(tb.rich_content);
    }
    if (typeof tb.content === "string" && tb.content.trim()) {
      return plainTextToHtml(tb.content);
    }
  }

  for (const v of [
    article.content,
    article.article_text,
    article.content_html,
    article.abstract,
  ]) {
    if (typeof v === "string" && v.trim()) return v;
  }
  return "";
}

/**
 * 微头条没有独立标题（title 字段等于整篇正文），取正文第一句作为标题。
 * 普通图文文章直接沿用接口的 title。
 */
export function deriveTitle(article: ToutiaoArticle, html: string): string {
  if (!article.thread?.thread_base && article.title) return article.title.trim();
  const md = htmlToMarkdown(html);
  let firstPara = md.split(/\n{2,}/)[0] || "";
  // v1.0.18：微头条常以话题链接开头，形如 [#话题文字#](https://...)。
  // 直接取锚文本作为标题，避免把 markdown 链接语法 [ ] # ( ) 带进笔记名。
  const topicLink = firstPara.match(/^\[(#[^\]]+#)\]\([^)]+\)\s*/);
  if (topicLink) {
    firstPara = topicLink[1].replace(/^#|#$/g, "") + firstPara.slice(topicLink[0].length);
  }
  const matched = firstPara.match(/^[^。！？!?\n]+[。！？!?]?/);
  let title = (matched ? matched[0] : firstPara).trim();
  const chars = Array.from(title);
  if (chars.length > 60) title = chars.slice(0, 60).join("") + "…";
  return title || article.title?.trim() || "网页剪藏";
}

/**
 * 小视频/纯视频动态兜底判定：正文 content 只是播放器空壳（转成 markdown 后
 * 通常是「视频加载中...」），真正的文案存在 title 里（一段带话题标签的长描述）。
 * 条件保守：正文去空白 ≤ 20 字，且 title ≥ 30 字并明显更长，避免误伤正常短文章。
 */
export function isVideoShell(markdown: string, title: string): boolean {
  const mdLen = markdown.replace(/\s/g, "").length;
  const titleLen = Array.from((title || "").trim()).length;
  return mdLen <= 20 && titleLen >= 30 && titleLen > mdLen;
}

/** 从长描述里取首句作为标题（截到 60 字），话题标签原样保留在正文中 */
export function titleFirstSentence(title: string): string {
  const t = (title || "").trim();
  const matched = t.match(/^[^。！？!?\n]+[。！？!?]?/);
  let s = (matched ? matched[0] : t).trim();
  const chars = Array.from(s);
  if (chars.length > 60) s = chars.slice(0, 60).join("") + "…";
  return s || t;
}

/** URL 解码 RENDER_DATA（头条文章页内嵌 JSON 用了 %xx 编码） */
function decodeRenderData(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * 从头条移动端文章页 HTML 中提取完整 articleInfo（含正文与元数据）。
 * 优先解析 `<script id="RENDER_DATA">` 里的 JSON（%xx 编码），失败则构造仅含裸 <p> 的对象。
 */
export function extractArticleFromPage(html: string): ToutiaoArticle | null {
  if (!html || typeof html !== "string") return null;

  // 方式一：RENDER_DATA（SSR 内嵌 JSON，最可靠，含完整元数据）
  const render = html.match(
    /<script[^>]*\bid=["']RENDER_DATA["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (render && render[1]) {
    try {
      const data = JSON.parse(decodeRenderData(render[1].trim()));
      const info = (data?.articleInfo || data?.data?.articleInfo) as ToutiaoArticle | undefined;
      if (info && pickArticleHtml(info)) return info;
    } catch {
      // 解析失败，继续走后续兜底
    }
  }

  // 方式二：__INITIAL_STATE__ / _SSR_DATA 中的 content 字段
  const stateMatch = html.match(
    /(?:__INITIAL_STATE__|_SSR_DATA)\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/i
  );
  if (stateMatch && stateMatch[1]) {
    const contentMatch = stateMatch[1].match(
      /["']content["']\s*:\s*["']((?:\\.|[^"'])*)["']/i
    );
    if (contentMatch && contentMatch[1]) {
      let decoded = contentMatch[1];
      try {
        decoded = JSON.parse(`"${contentMatch[1]}"`);
      } catch {
        // 保留原始内容
      }
      if (decoded.trim()) return { content: decoded };
    }
  }

  // 方式三：正文中裸 <p> 段落（跳过导航与推荐）
  const paragraphs: string[] = [];
  const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let m: RegExpExecArray | null;
  while ((m = pRe.exec(html)) !== null) {
    const inner = m[1] || "";
    if (/class=["'][^"']*(?:recommend|related|comment|nav|footer)/i.test(m[0])) continue;
    const text = inner.replace(/<[^>]+>/g, "").trim();
    if (text.length >= 8 && /[\u4e00-\u9fa5a-zA-Z]/.test(text)) {
      paragraphs.push(`<p>${text}</p>`);
    }
  }
  if (paragraphs.length) return { content: paragraphs.join("") };

  return null;
}

/** 从文章页 <title> 提取标题，作为元数据兜底 */
export function extractTitleFromPage(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m || !m[1]) return "";
  return m[1]
    .replace(/[-_]\s*今日头条\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 抓取移动端文章页 HTML，作为 info 接口失败/正文为空时的兜底 */
async function fetchArticlePageHtml(id: string): Promise<string> {
  try {
    const resp = await requestUrl({
      url: `https://m.toutiao.com/i${id}/`,
      method: "GET",
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "zh-CN,zh;q=0.9",
      },
    });
    if (resp.status >= 200 && resp.status < 300 && typeof resp.text === "string") {
      return resp.text;
    }
  } catch {
    // 兜底失败不影响主流程的错误提示
  }
  return "";
}

/** 分享文本本身即是正文（无网址）时，直接构造成笔记，不再发起网络请求 */
export function articleFromPlainText(input: string): ParsedArticle {
  const text = (input || "").trim();
  const lines = text.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  const first = lines[0] || "";
  const titleChars = Array.from(first);
  const title =
    titleChars.length > 60 ? titleChars.slice(0, 60).join("") + "…" : first || "文字剪藏";
  return {
    id: `text-${Date.now()}`,
    title,
    markdown: text,
    author: "",
    sourceName: "文字剪藏",
    publishedAt: 0,
    sourceUrl: "",
    wordCount: text.replace(/\s/g, "").length,
  };
}

/**
 * 抓取网页文章并解析为 Markdown。
 * 分流规则：知乎 → SSR 通道；头条 → 移动端接口；其余任意网址 → 通用正文提取。
 * 因此新增分享站点时无需再改分享入口或本函数。
 */
export async function fetchArticle(
  input: string,
  zhihuCookie = ""
): Promise<ParsedArticle> {
  if (isPlainTextClip(input)) {
    return articleFromPlainText(input);
  }
  if (isZhihuUrl(input)) {
    return fetchZhihuArticle(input, zhihuCookie);
  }
  const firstUrl = extractFirstUrl(input);
  const toutiao = firstUrl
    ? /toutiao\.com/i.test(firstUrl)
    : isToutiaoShare(input);
  if (!toutiao) {
    return fetchGenericArticle(input);
  }
  const id = await resolveArticleId(input);
  const api = `https://m.toutiao.com/i${id}/info/`;

  // 主路径：info 接口。失败时静默降级到文章页，不直接抛错。
  let article: ToutiaoArticle | undefined;
  try {
    const resp = await requestUrl({
      url: api,
      method: "GET",
      headers: {
        "User-Agent": UA,
        Referer: `https://m.toutiao.com/i${id}/`,
      },
    });
    if (resp.status >= 200 && resp.status < 300) {
      const data = typeof resp.json === "object" && resp.json !== null
        ? (resp.json as ToutiaoInfoResponse)
        : (JSON.parse(resp.text) as ToutiaoInfoResponse);
      article = data?.data ?? undefined;
    }
  } catch {
    // 交给下面的文章页兜底
  }

  // 兜底路径：info 无数据或 content 为空时，抓文章页 HTML 解析 RENDER_DATA
  if (!pickArticleHtml(article)) {
    const pageHtml = await fetchArticlePageHtml(id);
    if (pageHtml) {
      const pageArticle = extractArticleFromPage(pageHtml);
      if (pageArticle) {
        // info 有部分元数据（作者/时间）时保留，正文用页面解析结果补全
        article = {
          ...(article || {}),
          ...pageArticle,
          title: (article?.title || pageArticle.title || "").trim(),
          content: pickArticleHtml(pageArticle),
        };
      } else if (article) {
        // 页面也没正文，但 info 有元数据，保留原样让后续给出明确错误
        const title = extractTitleFromPage(pageHtml);
        if (title && !article.title) article.title = title;
      }
    }
  }

  if (!article) {
    throw new Error(
      "未获取到头条文章内容：链接可能已失效、需要登录，或当前网络被头条风控拦截。请在浏览器打开原文确认后可访问，再用长链重试。"
    );
  }

  const html = pickArticleHtml(article);
  let markdown = htmlToMarkdown(html);

  // 小视频兜底：正文只是播放器空壳（「视频加载中...」），文案全在 title 里。
  // 把 title 全文作为正文，标题取首句（重复可接受，话题标签原样保留）。
  let videoTitle = "";
  if (isVideoShell(markdown, article.title || "")) {
    markdown = (article.title || "").trim();
    videoTitle = titleFirstSentence(article.title || "");
  }

  if (!markdown.trim()) {
    throw new Error(
      "未抓取到正文：该内容可能是视频、纯图片动态，或正文需登录查看。可在浏览器打开原文后，从地址栏复制长链重试。"
    );
  }

  const tb = article.thread?.thread_base;

  // 微头条配图：正文（含 rich_content）里一般没有图片标记，把图片列表附到末尾
  let finalMarkdown = markdown;
  const imageUrls = (tb?.large_image_list || [])
    .map((im) => (typeof im?.url === "string" ? im.url.trim() : ""))
    .filter(Boolean);
  if (imageUrls.length) {
    finalMarkdown = `${markdown}\n\n${imageUrls.map((u) => `![](${u})`).join("\n\n")}`;
  }

  const author = buildAuthor(article);

  const ts = Number(article.publish_time ?? tb?.create_time);
  const publishedAt = Number.isFinite(ts) && ts > 0 ? ts : 0;

  // 微头条的长链是 /w/{id}/，普通图文才是 /article/{id}/
  const sourceUrl = tb
    ? `https://www.toutiao.com/w/${id}/`
    : (article.url || `https://www.toutiao.com/article/${id}/`);

  return {
    id,
    title: videoTitle || deriveTitle(article, html),
    markdown: finalMarkdown,
    author,
    sourceName: "今日头条",
    publishedAt,
    sourceUrl,
    wordCount: finalMarkdown.replace(/\s/g, "").length,
  };
}

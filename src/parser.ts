/**
 * 头条链接解析：从任意文本（分享文案、纯链接、协议参数）中提取文章 ID。
 * 支持的格式：
 *   https://www.toutiao.com/article/{id}/
 *   https://www.toutiao.com/i{id}/
 *   https://m.toutiao.com/group/{id}/
 *   https://m.toutiao.com/w/{id}/      （微头条，短链常见落地页）
 *   https://m.toutiao.com/i{id}/info/
 *   https://m.toutiao.com/is/{shortCode}/   （短链需跟随跳转，见 resolveShortLink）
 *   纯 16~20 位数字 ID
 */

const ID_PATTERNS: RegExp[] = [
  // /article/{id}/  /group/{id}/  /item/{id}/  /w/{id}/（微头条）
  /toutiao\.com\/(?:article|group|item|w)\/(\d{12,22})/i,
  // /i{id}/  (www 或 m 域)
  /toutiao\.com\/i(\d{12,22})/i,
  // 独立数字 ID（整段文本就是 ID，或分享文本中的独立长数字）
  /\b(\d{16,22})\b/,
];

/** 从文本中提取头条文章 ID，失败返回 null */
export function extractArticleId(input: string): string | null {
  if (!input || typeof input !== "string") return null;
  const text = input.trim();
  for (const re of ID_PATTERNS) {
    const m = text.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

/**
 * 从 HTML 正文中提取文章 ID。
 * 头条文章页（含短链跟随后的落地页）的 canonical / og:url 指向
 * `https://www.toutiao.com/article/{id}/`（图文）或 `https://www.toutiao.com/w/{id}/`
 * （微头条），其中 id 即文章 ID。
 * 部分页面用 `\/` 或 `\u002F` 转义斜杠，先归一化再匹配。
 */
export function extractArticleIdFromHtml(html: string): string | null {
  if (!html || typeof html !== "string") return null;
  const normalized = html
    .replace(/\\\//g, "/") // \/ -> /
    .replace(/\\u002F/gi, "/") // \u002F -> /
    .replace(/&amp;/g, "&");
  // 优先 canonical / og:url 指向的 article 链接
  const canonical = normalized.match(
    /(?:canonical|og:url)[^>]{0,200}?toutiao\.com\/(?:article|i|group|item|w)\/(\d{12,22})/i
  );
  if (canonical && canonical[1]) return canonical[1];
  // 其次任意 article/group/item 链接
  return extractArticleId(normalized);
}

/** 提取文本中的第一个 URL */
export function extractFirstUrl(input: string): string | null {
  if (!input || typeof input !== "string") return null;
  const m = input.match(/https?:\/\/[^\s<>"'）)]+/i);
  return m ? m[0].replace(/[.,;，。；]+$/, "") : null;
}

/** 判断是否为头条分享内容 */
export function isToutiaoShare(input: string): boolean {
  if (!input || typeof input !== "string") return false;
  // 知乎回答/文章 ID 也是 16~22 位数字，先排除避免误走头条通道
  if (isZhihuUrl(input)) return false;
  return /toutiao\.com/i.test(input) || extractArticleId(input) !== null || looksLikeShareText(input);
}

/**
 * 识别头条分享文本特征。
 * 头条 App 系统分享出来的文案通常形如：
 *   「点击链接打开👉 https://m.toutiao.com/is/xxx/ xxx
 *     复制此条消息，打开「今日头条APP」...」
 * 即使链接域名被改写，口令特征依然稳定，可用于识别。
 */
export function looksLikeShareText(input: string): boolean {
  if (!input || typeof input !== "string") return false;
  return (
    /点击链接打开|长按复制此条消息|复制此条消息|打开「?今日头条|今日头条APP|今日头条极速版|share_token=/i.test(
      input
    ) && /toutiao|头条|https?:\/\//i.test(input)
  );
}

/**
 * 从任意文本中提取用于剪藏的头条链接。
 * 优先取 http(s) URL；没有 URL 但有分享口令时返回整段文本（交由 ID 提取兜底）。
 */
export function extractShareUrl(input: string): string | null {
  if (!input || typeof input !== "string") return null;
  const url = extractFirstUrl(input);
  if (url) return url;
  return isToutiaoShare(input) ? input.trim() : null;
}

/** 知乎内容类型与 ID */
export interface ZhihuTarget {
  kind: "answer" | "article" | "pin" | "question";
  id: string;
  /** 问题 ID（仅回答有，用于构造规范链接） */
  questionId?: string;
}

/**
 * 从文本（分享文案或纯链接）中识别知乎回答/文章/想法/问题页。
 * 支持：
 *   https://www.zhihu.com/question/{qid}/answer/{aid}
 *   https://www.zhihu.com/answer/{aid}
 *   https://www.zhihu.com/p/{articleId}
 *   https://zhuanlan.zhihu.com/p/{articleId}
 *   https://www.zhihu.com/pin/{pinId}（想法，v0.0.14 新增）
 *   https://www.zhihu.com/question/{qid}（纯问题页，未指定回答，v0.0.15 新增）
 */
export function extractZhihuTarget(input: string): ZhihuTarget | null {
  if (!input || typeof input !== "string") return null;
  const url = extractFirstUrl(input) || input.trim();
  let m = url.match(/zhihu\.com\/question\/(\d{6,22})\/answer\/(\d{6,22})/i);
  if (m) return { kind: "answer", id: m[2], questionId: m[1] };
  m = url.match(/zhihu\.com\/answer\/(\d{6,22})/i);
  if (m) return { kind: "answer", id: m[1] };
  // 想法（pin）：/pin/{id}，注意要在 /p/ 之前匹配，避免被通用文章规则误吞（其实 /p/ 要求后面是数字且路径边界不同，但显式前置更稳）
  m = url.match(/zhihu\.com\/pin\/(\d{6,22})/i);
  if (m) return { kind: "pin", id: m[1] };
  m = url.match(/zhihu\.com\/p\/(\d{6,22})/i);
  if (m) return { kind: "article", id: m[1] };
  // 纯问题页 /question/{qid}（无 /answer/ 后缀）：必须放最后，
  // 因为上面的「问题+回答」规则已经先命中并 return，不会被此前缀规则误吞。
  m = url.match(/zhihu\.com\/question\/(\d{6,22})/i);
  if (m) return { kind: "question", id: m[1] };
  return null;
}

/** 是否为知乎链接（用于分流到知乎抓取通道） */
export function isZhihuUrl(input: string): boolean {
  if (!input || typeof input !== "string") return false;
  return /zhihu\.com/i.test(extractFirstUrl(input) || input);
}

/** 文本中是否含有任意 http(s) 网址（分享入口不再逐站白名单） */
export function hasWebUrl(input: string): boolean {
  if (!input || typeof input !== "string") return false;
  return extractFirstUrl(input) !== null;
}

/**
 * 是否为「直接剪藏正文文字」的分享内容。
 * 浏览器里复制/分享的长段文字（例如知乎页面正文）没有网址时，直接写成笔记，
 * 不再尝试抓取——这是站点风控页面无法读取时的可靠兜底。
 */
export function isPlainTextClip(input: string): boolean {
  if (!input || typeof input !== "string") return false;
  const text = input.trim();
  if (hasWebUrl(text) || isToutiaoShare(text) || isZhihuUrl(text)) return false;
  return (
    text.length >= 60 &&
    /[\u4e00-\u9fa5]/.test(text) &&
    /[\n。！？!?]/.test(text)
  );
}

/**
 * 是否为可进入剪藏流程的分享内容。
 * 有网址即可（抓取层按域名分流，未知站点走通用正文提取）；
 * 纯头条 ID / 口令文本、长段正文文字也支持。
 */
export function isSupportedShare(input: string): boolean {
  if (!input || typeof input !== "string") return false;
  return hasWebUrl(input) || isToutiaoShare(input) || isPlainTextClip(input);
}

/** 是否为需要跟随跳转的短链 */
export function isShortLink(input: string): boolean {
  return /toutiao\.com\/is\//i.test(input);
}

/**
 * 从 302/301 响应头中取 Location。
 * Obsidian requestUrl 的 headers 是普通对象，键名大小写不保证，做兼容。
 */
export function pickLocation(headers: Record<string, string>): string | null {
  if (!headers) return null;
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === "location") return headers[key] ?? null;
  }
  return null;
}

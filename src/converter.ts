/**
 * 轻量 HTML → Markdown 转换器（零依赖，移动端可用）。
 * 保留：段落、h1~h6、strong/em、有序/无序列表、hr、blockquote、img（外链形式）、a、br、code。
 * 头条正文里的 <p data-track>、<div class="pgc-img"> 等容器属性会被忽略。
 */

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  middot: "·",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  laquo: "«",
  raquo: "»",
  times: "×",
  copy: "©",
  reg: "®",
};

function decodeEntities(s: string): string {
  return s
    .replace(/&(#x[0-9a-f]+|#\d+|[a-zA-Z]+);/gi, (full, code: string) => {
      if (code[0] === "#") {
        const num = code[1]?.toLowerCase() === "x"
          ? parseInt(code.slice(2), 16)
          : parseInt(code.slice(1), 10);
        return Number.isFinite(num) && num > 0 && num < 0x110000
          ? String.fromCodePoint(num)
          : full;
      }
      return ENTITIES[code.toLowerCase()] ?? full;
    });
}

function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`, "i"));
  return m ? m[1] : "";
}

/**
 * 微信图片 CDN 归一化到原图（v1.0.6）。
 * mmbiz.qpic.cn 的图片 URL 路径末段是尺寸档：`/0` 为原图，`/640`、`/132`
 * 等为缩略图。微信正文 <img src> 默认给缩略图地址，下载后在大屏（安卓 pad）
 * 上明显发糊。这里仅对该域名、仅把路径末段的纯数字尺寸改成 `/0`，保留 query。
 */
export function wechatOriginalImageUrl(url: string): string {
  if (!/^https?:\/\/mmbiz\.qpic\.cn\//i.test(url)) return url;
  const q = url.indexOf("?");
  const path = q < 0 ? url : url.slice(0, q);
  const query = q < 0 ? "" : url.slice(q);
  return path.replace(/\/\d+$/, "/0") + query;
}

/**
 * 头条图片 CDN 归一化到原图（v1.0.14）。
 * p*-sign.toutiaoimg.com 的图片 URL 路径末段是 tplv 处理模板，
 * 如 `~tplv-shrink:1024:1536.jpeg`、`~tplv-tt-post:640:360.jpeg`，
 * 这些是缩放/压缩派生图，下载后明显发糊。`~tplv-obj.image` 是头条系
 * 通用「原始对象」模板。只替换路径末段的模板、保留 query 里的签名参数。
 * 注意：签名可能绑定原 path，改模板后 CDN 可能返回 403，所以调用方必须
 * 失败回退原 URL（见 imageDownloadCandidates）。
 */
export function toutiaoOriginalImageUrl(url: string): string {
  if (!/^https?:\/\/(?:[a-z0-9-]+\.)*toutiaoimg\.com\//i.test(url)) return url;
  const q = url.indexOf("?");
  const path = q < 0 ? url : url.slice(0, q);
  const query = q < 0 ? "" : url.slice(q);
  if (!/~tplv-/i.test(path)) return url;
  return path.replace(/~tplv-[^/?]*$/i, "~tplv-obj.image") + query;
}

/**
 * 下载图片时的候选 URL 列表（按优先级），供逐个尝试 + 失败回退：
 * - 头条系：先试原图（去缩放模板），失败回退原始 URL
 * - 微信：沿用 /0 原图（单一候选，失败保留外链）
 * - 其它站点：原 URL
 */
export function imageDownloadCandidates(url: string): string[] {
  if (/^https?:\/\/(?:[a-z0-9-]+\.)*toutiaoimg\.com\//i.test(url)) {
    const original = toutiaoOriginalImageUrl(url);
    return original === url ? [url] : [original, url];
  }
  return [wechatOriginalImageUrl(url)];
}

/**
 * v1.0.11：提取 <pre> 代码块为 Markdown 围栏，并用占位符替代原 html。
 * 代码块里的缩进与换行必须原样保留（Python / Shell 靠它们表达结构），
 * 所以要在 inline() 之前抽走，避免被后续的标签清理与空白折叠压平。
 * 只解码实体、剥掉标签，不改代码内容本身。
 */
function extractPreBlocks(html: string): { html: string; blocks: string[] } {
  const blocks: string[] = [];
  const replaced = html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_full, inner: string) => {
    // 常见结构 <pre><code class="language-js">…</code></pre>，取语言标记用于高亮
    const langMatch = inner.match(
      /<code\b[^>]*class=["'][^"']*language-([a-zA-Z0-9+#._-]+)/i
    );
    const lang = langMatch ? langMatch[1] : "";
    let code = inner
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/?code\b[^>]*>/gi, "")
      .replace(/<[^>]+>/g, "");
    code = decodeEntities(code).replace(/^\n+|\n+$/g, "");
    // 代码本身含连续反引号时换用更长围栏，避免提前闭合
    const fence = /`{3,}/.test(code) ? "~~~~" : "```";
    const block = `${fence}${lang}\n${code}\n${fence}`;
    const token = `WBPREBLOCK@@${blocks.length}@@END`;
    blocks.push(block);
    return `\n\n${token}\n\n`;
  });
  return { html: replaced, blocks };
}

/** 包裹内容但不产生额外空行的行内转换 */
function inline(text: string): string {
  let s = text;
  // 图片：保留外链形式。
  // 知乎等站点用懒加载：真实图片放在 <noscript> 内，另有一张
  // src="data:image/svg+xml;utf8,<svg .../>" 的占位图用于撑开尺寸。
  // 占位图不是内容，直接丢弃；带 data-original / data-actualsrc 时优先取原图。
  s = s.replace(/<img\b([^>]*)>/gi, (_full, a: string) => {
    const rawSrc = attr(a, "src");
    if (!rawSrc || /^data:/i.test(rawSrc)) return "";
    const src = wechatOriginalImageUrl(
      attr(a, "data-original") || attr(a, "data-actualsrc") || rawSrc
    );
    const alt = decodeEntities(attr(a, "alt")).replace(/[\[\]]/g, "");
    return `![${alt}](${src})`;
  });
  // 视频播放链接（v1.0.18）：微信/公众号内嵌 <iframe data-src=...>、通用
  // <video src=...> 原本会被后面的 <[^>]+> 整段剥掉，正文只剩文字、播放入口全丢。
  // 这里在剥标签前把播放地址提取成 Markdown 链接，保证至少留下可点的播放链接。
  // 微信 data-src 里的 & 是 &amp; 转义，需先解码。
  s = s.replace(/<(iframe|video|embed)\b([^>]*)>/gi, (_full, tag: string, a: string) => {
    const raw = attr(a, "data-src") || attr(a, "src") || attr(a, "data-url");
    if (!raw) return "";
    const url = decodeEntities(raw);
    if (!/^https?:\/\//i.test(url)) return "";
    const label = tag.toLowerCase() === "video" ? "▶ 播放视频" : "▶ 播放视频";
    return `\n\n[${label}](${url})\n\n`;
  });
  // 链接
  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_full, a: string, inner: string) => {
    const href = attr(a, "href");
    const label = decodeEntities(inner.replace(/<[^>]+>/g, "")).trim();
    return href ? `[${label}](${href})` : label;
  });
  // 加粗 / 强调 / 代码
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_f, _t, inner: string) => `**${inner}**`);
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_f, _t, inner: string) => `*${inner}*`);
  s = s.replace(/<(code|kbd)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_f, _t, inner: string) => `\`${inner.replace(/`/g, "\\`")}\``);
  // 换行
  s = s.replace(/<br\s*\/?>/gi, "  \n");
  // 去掉残余标签（含 span、font 等）
  s = s.replace(/<[^>]+>/g, "");
  return decodeEntities(s);
}

/** HTML 片段转 Markdown */
export function htmlToMarkdown(html: string): string {
  if (!html || typeof html !== "string") return "";

  let s = html;
  // 去掉脚本/样式/注释
  s = s.replace(/<script[\s\S]*?<\/script>/gi, "");
  s = s.replace(/<style[\s\S]*?<\/style>/gi, "");
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  // 空图片说明段
  s = s.replace(/<p[^>]*class=["'][^"']*pgc-img-caption[^"']*["'][^>]*>\s*<\/p>/gi, "");

  // v1.0.11：<pre> 代码块先抽成占位符，保留缩进/换行，稍后原样放回
  const pre = extractPreBlocks(s);
  s = pre.html;

  // 标题 h1~h6（头条 h1 常是 section 标题）
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_f, n: string, inner: string) => {
    const text = inline(inner).trim();
    return `\n\n${"#".repeat(Number(n))} ${text}\n\n`;
  });

  // 引用块
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_f, inner: string) => {
    const body = inline(inner)
      .split("\n")
      .map((l) => (l.trim() ? `> ${l.trim()}` : ">"))
      .join("\n");
    return `\n\n${body}\n\n`;
  });

  // 列表（先处理嵌套外层，再内层）
  for (let depth = 0; depth < 3; depth++) {
    s = s.replace(/<(ol|ul)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_f, tag: string, inner: string) => {
      let idx = 0;
      const lines: string[] = [];
      const re = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(inner)) !== null) {
        idx += 1;
        const prefix = tag.toLowerCase() === "ol" ? `${idx}. ` : "- ";
        const content = inline(m[1] || "").trim();
        if (content) lines.push(prefix + content);
      }
      return lines.length ? `\n\n${lines.join("\n")}\n\n` : "";
    });
  }

  // 分隔线
  s = s.replace(/<hr\s*\/?>/gi, "\n\n---\n\n");

  // 段落
  s = s.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_f, inner: string) => {
    const body = inline(inner).trim();
    return body ? `\n\n${body}\n\n` : "";
  });

  // 表格（少见，做基础支持）
  s = s.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_f, inner: string) => {
    const rows: string[][] = [];
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let tr: RegExpExecArray | null;
    while ((tr = trRe.exec(inner)) !== null) {
      const cells: string[] = [];
      const cellRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let c: RegExpExecArray | null;
      while ((c = cellRe.exec(tr[1] || "")) !== null) {
        cells.push(inline(c[1] || "").replace(/\|/g, "\\|").trim());
      }
      if (cells.length) rows.push(cells);
    }
    if (!rows.length) return "";
    const width = Math.max(...rows.map((r) => r.length));
    const norm = rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
    const head = norm[0] || [];
    const rest = norm.slice(1);
    const table = [
      `| ${head.join(" | ")} |`,
      `| ${head.map(() => "---").join(" | ")} |`,
      ...rest.map((r) => `| ${r.join(" | ")} |`),
    ].join("\n");
    return `\n\n${table}\n\n`;
  });

  // 剩余块级容器（div/section/article）转为换行，其余标签交给 inline 清理
  s = s.replace(/<\/?(?:div|section|article|figure|figcaption|header|main)\b[^>]*>/gi, "\n");
  s = inline(s);

  // 收尾：统一空行
  s = s
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "");

  // 放回代码块：占位符是纯文本 token，前面 inline() 不会改动它
  for (let i = 0; i < pre.blocks.length; i += 1) {
    s = s.split(`WBPREBLOCK@@${i}@@END`).join(pre.blocks[i]);
  }

  return s.trim();
}

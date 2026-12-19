/**
 * 剪贴板片段裁剪。
 *
 * 场景：用户在网页上选中一部分正文（含图片）复制，再把页面分享到 Obsidian。
 * 系统分享只带网址，图片不在剪贴板文本里；但抓取到的网页 Markdown 本身含图片。
 * 因此只用剪贴板纯文本做「定位锚点」，从网页正文中截出对应片段——图片随原文保留。
 *
 * 关键：v0.0.29 按「句/段单元」切片，复制段落中间的非句首、非句尾片段时，
 * 整个单元都会被保留，用户看到的就是「保存了一整段」。v0.0.30 改为：
 * 归一化文本逐字符记录其在原文中的位置与所属行内标记区间，按字符边界精确切片；
 * 优先整段归一化文本直接命中，命中不了再用首尾锚点降级定位。
 * 短句（4 字起）同样适用；读不到剪贴板时调用方保留全文，天然降级。
 */

export interface NarrowResult {
  markdown: string;
  /** 是否成功裁剪出比原文更短的片段 */
  matched: boolean;
}

/**
 * 剪贴板锚点的最小长度门槛：中文 ≥ 5 个字符，或英文 ≥ 5 个单词。
 * 只复制一两个词时到处都能匹配，会把整篇裁成几个字，看起来像「没保存成功」；
 * 低于门槛一律不裁剪、保留全文（安全降级）。
 * 纯数字/标点/其它语言不满足任一条件，同样不参与裁剪。
 */
function isAnchorLongEnough(clip: string): boolean {
  const hanCount = (clip.match(/[\u3400-\u9fff]/g) || []).length;
  if (hanCount >= 5) return true;
  const wordCount = (clip.match(/[a-zA-Z]+(?:['’-][a-zA-Z]+)*/g) || []).length;
  return wordCount >= 5;
}

interface Normalized {
  /** 去掉 Markdown 标记与全部空白后的文本 */
  text: string;
  /** text[i] 对应的原文字符位置 */
  map: number[];
  /** text[i] 所属行内标记的原文起止区间；普通字符即自身 */
  starts: number[];
  ends: number[];
}

/**
 * 归一化并逐字符记录原文位置。
 * 图片整段丢弃（剪贴板纯文本里没有图片）；链接只丢语法符号，保留可见文字；
 * 标题/引用/列表标记与强调符号、空白全部丢弃。clip 与 markdown 共用此函数，保证对齐。
 *
 * link/emphasis 字符额外记录完整标记区间：切片落在标记内部时，
 * 只有标记的起止都在片段范围内才扩展边界，避免产生半个 `**` 或 `[`。
 */
function normalizeWithMap(input: string): Normalized {
  const source = input || "";
  const drop = new Array<boolean>(source.length).fill(false);
  const starts = new Array<number>(source.length);
  const ends = new Array<number>(source.length);
  for (let i = 0; i < source.length; i++) {
    starts[i] = i;
    ends[i] = i + 1;
  }

  const mark = (start: number, end: number): void => {
    for (let i = Math.max(0, start); i < Math.min(source.length, end); i++) {
      drop[i] = true;
    }
  };
  const markConstruct = (start: number, end: number): void => {
    for (let i = Math.max(0, start); i < Math.min(source.length, end); i++) {
      // 已归一化的字符所在构造不被覆盖（链接优先于强调）
      if (starts[i] === i) {
        starts[i] = start;
        ends[i] = end;
      }
    }
  };

  // 强调/代码：先登记完整标记区间，再丢弃标记符号
  const emphasisRe = /(\*\*|__|~~|`{1,3})([\s\S]*?)\1/g;
  let emphasis: RegExpExecArray | null;
  while ((emphasis = emphasisRe.exec(source)) !== null) {
    const from = emphasis.index;
    const to = emphasis.index + emphasis[0].length;
    markConstruct(from, to);
    mark(from, from + emphasis[1].length);
    mark(to - emphasis[1].length, to);
  }

  // 链接：[可见文字](地址) → 只保留可见文字，整段登记为一个构造
  const linkRe = /\[([^\]]+)\]\(([^)]*)\)/g;
  let link: RegExpExecArray | null;
  while ((link = linkRe.exec(source)) !== null) {
    const from = link.index;
    const to = from + link[0].length;
    markConstruct(from, to);
    mark(from, from + 1); // 开头的 [
    mark(from + 1 + link[1].length, to); // ](url)
  }

  // HTML 注释与图片：整段不参与文字对齐
  for (const re of [/<!--[\s\S]*?-->/g, /!\[[^\]]*\]\([^)]*\)/g]) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(source)) !== null) mark(m.index, m.index + m[0].length);
  }

  // 行首块标记：只丢弃标记本身，不扩展边界（用户复制正文时不会带上 # / >）
  const blockRe =
    /^[ \t]{0,3}#{1,6}[ \t]+|^[ \t]{0,3}>[ \t]?|^[ \t]{0,3}(?:[-+*]|\d+\.)[ \t]+/gm;
  let block: RegExpExecArray | null;
  while ((block = blockRe.exec(source)) !== null) {
    mark(block.index, block.index + block[0].length);
  }

  // 全部空白（含换行）不参与对齐；原文切片时仍会完整保留
  const spaceRe = /\s+/g;
  let space: RegExpExecArray | null;
  while ((space = spaceRe.exec(source)) !== null) {
    mark(space.index, space.index + space[0].length);
  }

  const chars: string[] = [];
  const map: number[] = [];
  const normStarts: number[] = [];
  const normEnds: number[] = [];
  for (let i = 0; i < source.length; i++) {
    if (!drop[i]) {
      chars.push(source[i]);
      map.push(i);
      normStarts.push(starts[i]);
      normEnds.push(ends[i]);
    }
  }
  return { text: chars.join(""), map, starts: normStarts, ends: normEnds };
}

/**
 * 把剪贴板片段定位到网页 Markdown 中，按字符边界精确截取。
 *
 * 归一化文本直接命中时（绝大多数情况，包括段落中间的半句话），
 * 直接用位置映射切原文：前后同段文字会被裁掉，夹在其中的图片与 Markdown 标记完整保留。
 * 只有在渲染文字与 Markdown 不完全一致（多了/少了分隔文字）时，才用首尾锚点估算范围。
 * 匹配不上、过短、或裁剪结果没变短时一律返回原文，避免把笔记截坏。
 */
export function narrowMarkdownByClipboard(
  markdown: string,
  clipboardText: string
): NarrowResult {
  const clip = (clipboardText || "").trim();
  // 最小长度：5 个中文字或 5 个英文单词，低于则不裁剪、保留全文
  if (!isAnchorLongEnough(clip)) return { markdown, matched: false };
  const normClip = normalizeWithMap(clip).text;
  if (!normClip) return { markdown, matched: false };

  const { text: norm, map, starts, ends } = normalizeWithMap(markdown);
  if (!norm || norm.length < normClip.length) {
    return { markdown, matched: false };
  }

  let startNorm = norm.indexOf(normClip);
  let endNorm = startNorm >= 0 ? startNorm + normClip.length : -1;

  if (startNorm < 0) {
    // 降级：首尾锚点定位（例如网页渲染时多出编号、按钮文字等）
    const anchorLength = Math.min(24, Math.max(4, Math.floor(normClip.length / 2)));
    const head = normClip.slice(0, anchorLength);
    const tail = normClip.slice(-anchorLength);
    startNorm = norm.indexOf(head);
    if (startNorm < 0) return { markdown, matched: false };

    let tailPos = norm.indexOf(tail, startNorm + anchorLength);
    if (tailPos < 0 || tailPos > startNorm + normClip.length + anchorLength) {
      tailPos = Math.min(
        Math.max(0, norm.length - tail.length),
        Math.max(startNorm, startNorm + normClip.length - tail.length)
      );
    }
    if (tailPos < startNorm) tailPos = startNorm;
    endNorm = Math.min(norm.length, tailPos + tail.length);
  }

  if (endNorm <= startNorm) return { markdown, matched: false };

  const lastNorm = endNorm - 1;
  let start = map[startNorm];
  let end = map[lastNorm] + 1;
  // 只有标记的起止都落在片段内时才扩展，保证不出现半个 ** 或 [
  if (starts[startNorm] < start && ends[startNorm] <= end) start = starts[startNorm];
  if (ends[lastNorm] > end && starts[lastNorm] >= start) end = ends[lastNorm];

  const sliced = markdown
    .slice(start, end)
    .replace(/^\n+|\n+$/g, "")
    .trim();
  if (!sliced) return { markdown, matched: false };

  // 覆盖率校验：结果必须包含剪贴板的绝大部分文字
  if (normalizeWithMap(sliced).text.length < normClip.length * 0.7) {
    return { markdown, matched: false };
  }
  // 没真正裁短（例如原文只有这一句话）就不算匹配，避免无意义改写
  if (sliced.length >= markdown.trim().length * 0.95) {
    return { markdown, matched: false };
  }

  return { markdown: sliced, matched: true };
}

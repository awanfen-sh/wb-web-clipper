/**
 * 文件名生成规则（笔记名与图片名共用同一套清洗逻辑）：
 *  - 优先用文章标题；无标题则用正文第一句话
 *  - 删除网址 / 邮箱整段（不留占位）
 *  - 半角禁用标点（坚果云/NTFS 禁止的 \ / : * ? " < > | 等）直接删除，
 *    不留占位、不转全角（全角也曾导致部分同步工具异常）
 *  - 合法字符集：中文 / 英文 / 数字 / 空格 / 安全标点（含全角标点与中文弯引号）；
 *    emoji、装饰符号等不在白名单内的字符直接删除
 *  - 空白折叠为单个空格
 *  - 首尾删除空白与非成对符号（叹号等非成对标点首尾删、中间留）；
 *    成对符号（书名号 / 括号 / 引号等）与中英文数字首尾都保留
 *  - 超长截断：字符数上限（设置项 maxFilenameLength，默认 60）+ UTF-8 字节硬上限（笔记名 180），
 *    先到者生效；截断时以半角 `...` 收尾，并把截断处未闭合的成对符号补全，
 *    最终长度（含 `...` 与补全符号）仍不超过两项上限
 *  - 原文未截断时，单边成对符号保持原样，不主动补齐
 *  - Windows 保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）加 `_` 前缀
 */

/** 默认文件名最大长度（按 Unicode 码点，仅约束笔记名；图片名另受 OS 字节上限约束） */
export const DEFAULT_FILENAME_LENGTH = 60;
/** 笔记名 UTF-8 字节硬上限：给 Windows 260 字符全路径、深层 vault 留余量 */
const NOTE_NAME_MAX_BYTES = 180;
/** 长度合法范围 */
const MIN_LENGTH = 10;
const MAX_LENGTH = 120;

/**
 * 半角禁用标点：直接删除，不留占位。
 * 坚果云明确禁止文件名包含 \ / : * ? " < > |，且不能以空格/点结尾；
 * 其余半角装饰符号（# ^ [ ] % & + = ' ! ~ ; $ ` 等）一并删除，避免 Obsidian
 * 的 [[...]] / # / ^ 链接语法误解析，也避免不同同步工具的兼容差异。
 * v1.0.18 起不再转全角（全角斜杠等也曾导致同步工具异常）。
 */
const FORBIDDEN_HALFWIDTH = /[\\/:*?"<>|#^\[\]%&=+()'!~;$`]/g;

/** 白名单之外的字符（emoji、★、→ 等）直接删除，不留占位 */
const DISALLOWED_CHARS =
  /[^\p{Script=Han}a-zA-Z0-9\s\-_.,@，、。；：？！（）《》〈〉＜＞／＼｜＊＃＾［］％＆＋＝＂＇＄｀·—…「」『』【】～“”‘’]+/gu;
/**
 * 成对符号（按类型判断保留，不要求实际配对）：圆括号 / 书名号 / 直角引号 /
 * 方括号 / 尖括号 / 引号（全角＂＇与中文弯引号“”‘’）。
 * 首尾遇到这些符号时停止剔除，因此单边符号也原样保留（原文怎么写就怎么留）；
 * 只有截断新产生的单边符号才由 closingSuffixFor 补齐。
 * 其余符号（。！？，、；：…—～＃＊＋＝％＆ 等）以及空白一律视为「非成对符号」
 * 剔除——坚果云禁止文件名以空格结尾。
 */
const PAIRED_SYMBOLS = new Set(
  Array.from("（）《》〈〉「」『』【】［］＜＞＂＇“”‘’")
);
/** 成对符号的开→闭映射；全角直引号 ＂／＇ 开闭同形，映射为自身 */
const PAIR_OPEN_TO_CLOSE: Record<string, string> = {
  "（": "）", "《": "》", "〈": "〉", "「": "」", "『": "』", "【": "】",
  "［": "］", "＜": "＞", "＂": "＂", "“": "”", "‘": "’", "＇": "＇",
};
/**
 * 扫描字符串，返回截断处尚未闭合的成对符号所对应的闭合符（按嵌套逆序）。
 * 例：「《（标题」→ "）》"；已配对或原文的 Single 单边符号不在此处理
 * （原文单边保留，只有截断路径会调用本函数）。
 */
function closingSuffixFor(value: string): string {
  const stack: string[] = [];
  for (const ch of value) {
    if (PAIR_OPEN_TO_CLOSE[ch]) {
      stack.push(PAIR_OPEN_TO_CLOSE[ch]);
    } else if (stack.length && stack[stack.length - 1] === ch) {
      stack.pop();
    }
  }
  return stack.reverse().join("");
}
/** Windows 保留设备名（大小写不敏感，含 COM1-9 / LPT1-9） */
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

/** 单个码点的 UTF-8 字节数（不依赖 Buffer，安卓可用） */
function utf8ByteLength(ch: string): number {
  const cp = ch.codePointAt(0) || 0;
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/** 按 UTF-8 字节上限截断（按码点边界，不会切坏多字节字符） */
function truncateUtf8Bytes(value: string, maxBytes: number): string {
  let bytes = 0;
  const out: string[] = [];
  for (const ch of value) {
    const b = utf8ByteLength(ch);
    if (bytes + b > maxBytes) break;
    bytes += b;
    out.push(ch);
  }
  return out.join("");
}

/** 整串的 UTF-8 字节数 */
function utf8ByteSize(value: string): number {
  let bytes = 0;
  for (const ch of value) bytes += utf8ByteLength(ch);
  return bytes;
}

/**
 * 超长截断：以半角 `...` 收尾，并把截断处未闭合的成对符号补全。
 * 两轮上限（字符数 / UTF-8 字节）都按「主体 + ... + 闭合符」的总量计算，
 * 保证最终结果不越过任何一条上限；闭合符数量变化通过迭代收敛。
 */
const ELLIPSIS = "...";
function truncateWithEllipsis(
  value: string,
  charLimit: number,
  byteLimit: number
): string {
  let body = value;
  const charCap = charLimit === Number.MAX_SAFE_INTEGER ? Infinity : charLimit;
  const byteCap = byteLimit === Number.MAX_SAFE_INTEGER ? Infinity : byteLimit;
  const ellipsisBytes = 3;

  for (let round = 0; round < 8; round += 1) {
    const closers = closingSuffixFor(body);
    const closerChars = Array.from(closers).length;
    const closerBytes = utf8ByteSize(closers);
    // 字符上限：为 ... 与闭合符留出空间
    if (Array.from(body).length + ELLIPSIS.length + closerChars > charCap) {
      const budget = Math.max(0, charCap - ELLIPSIS.length - closerChars);
      body = Array.from(body).slice(0, budget).join("");
    }
    // 字节上限：同样留出空间
    if (utf8ByteSize(body) + ellipsisBytes + closerBytes > byteCap) {
      const budget = Math.max(0, byteCap - ellipsisBytes - closerBytes);
      body = truncateUtf8Bytes(body, budget);
    }
    // 截断点可能落在符号/空格上，清理主体首尾（成对符号保留，... 由本函数拼接不受影响）
    body = trimUnpairedEdges(body);
    const finalClosers = closingSuffixFor(body);
    const totalChars = Array.from(body).length + ELLIPSIS.length + Array.from(finalClosers).length;
    const totalBytes = utf8ByteSize(body) + ellipsisBytes + utf8ByteSize(finalClosers);
    if (totalChars <= charCap && totalBytes <= byteCap) {
      return body + ELLIPSIS + finalClosers;
    }
  }
  // 极端兜底（如上限极小且闭合符很多）：按字节硬截，仍以 ... 收尾
  const closers = closingSuffixFor(body);
  return (
    truncateUtf8Bytes(body, Math.max(0, byteCap - ellipsisBytes - utf8ByteSize(closers))) +
    ELLIPSIS + closers
  );
}

/**
 * 循环剔除首尾的「非成对符号」：遇到成对符号或中英文数字即停止。
 * 按码点处理，成对符号只按类型判断、不要求实际配对。
 */
function trimUnpairedEdges(value: string): string {
  const chars = Array.from(value);
  const isPaired = (ch: string) => PAIRED_SYMBOLS.has(ch);
  // 中英文数字、成对符号算「保留」；空白与其它符号一律剔除
  // （坚果云禁止文件名以空格/英文句点结尾，首尾空白必须去掉）
  const isKeep = (ch: string) =>
    /[\p{Script=Han}a-zA-Z0-9]/u.test(ch) || isPaired(ch);
  let start = 0;
  let end = chars.length;
  while (start < end && !isKeep(chars[start])) start += 1;
  while (end > start && !isKeep(chars[end - 1])) end -= 1;
  return chars.slice(start, end).join("");
}

/**
 * 把最大长度收敛到合法范围；非法值回退到默认 60。
 * `Number.MAX_SAFE_INTEGER` 表示不截断（图片名主体交给 OS 字节上限处理）。
 */
export function clampFilenameLength(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (n === Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER;
  return Number.isFinite(n) && n >= MIN_LENGTH && n <= MAX_LENGTH
    ? Math.floor(n)
    : DEFAULT_FILENAME_LENGTH;
}

/**
 * 统一文件名清洗（笔记名 / 图片名共用）：
 * 1. 网址（http(s)/www）与邮箱整段删除，不留占位
 * 2. 半角禁用标点（坚果云/NTFS 禁止的符号）直接删除
 * 3. 白名单之外的字符（emoji / 装饰符号）直接删除
 * 4. 空白折叠为单个空格
 * 5. 超长截断（maxLength 字符 / byteLimit 字节先到者）：以半角 `...` 收尾，
 *    未闭合的成对符号补全；未超长则只清理首尾（成对符号保留，含引号）
 * 6. Windows 保留名加前缀
 *
 * maxLength / byteLimit 传 Number.MAX_SAFE_INTEGER 表示不截断，
 * 由调用方自行处理截断（如图片名要保留序号后缀并受 235 字节约束）。
 */
export function sanitizeName(
  value: string,
  maxLength = DEFAULT_FILENAME_LENGTH,
  byteLimit = NOTE_NAME_MAX_BYTES
): string {
  let s = (value || "")
    // 网址：遇到中文/中文标点即止，避免吞掉紧随其后的正文
    .replace(/https?:\/\/[^\s\p{Script=Han}，。；、！？（）《》【】：？／＼｜％＆＋＝＂＇]+/giu, "")
    .replace(/\bwww\.[\w.-]+/gi, "")
    // 邮箱整段删除
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "")
    // 半角禁用标点直接删除（坚果云/NTFS 禁止；必须在白名单过滤之前）
    .replace(FORBIDDEN_HALFWIDTH, "")
    // 白名单之外的字符直接删除（emoji、★、→ 等）
    .replace(DISALLOWED_CHARS, "")
    // 空白折叠为单个空格
    .replace(/\s+/g, " ");

  // 字符数上限（按码点）
  const limit = clampFilenameLength(maxLength);
  const overChars = limit !== Number.MAX_SAFE_INTEGER && Array.from(s).length > limit;
  const overBytes = byteLimit !== Number.MAX_SAFE_INTEGER && utf8ByteSize(s) > byteLimit;
  if (overChars || overBytes) {
    // 超长：以 ... 收尾并补全未闭合的成对符号
    s = truncateWithEllipsis(s, limit, byteLimit);
  } else {
    // 未超长：首尾清理，循环剔除首尾的非成对符号，成对符号（含引号）保留
    s = trimUnpairedEdges(s);
  }
  // Windows 保留设备名加前缀（必须放在首尾清理之后，否则 `_` 会被清掉）
  if (WINDOWS_RESERVED.test(s)) s = `_${s}`;
  return s;
}

/** 从 Markdown 正文中取前若干句（跳过标题行、图片、引用、空行） */
function leadingSentences(markdown: string, count: number, maxChars: number): string[] {
  if (!markdown || count <= 0) return [];
  const lines = markdown
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("!") && !l.startsWith(">"));
  const out: string[] = [];
  // 中文句号/叹号/问号，英文句号（后跟空格或结尾）
  const endRe = /[。！？!?]|(?:[a-zA-Z0-9]\.(?=\s|$))/g;
  for (const line of lines) {
    const plain = line.replace(/[*_`\[\]()]/g, "").trim();
    if (!plain) continue;
    let from = 0;
    let m: RegExpExecArray | null;
    endRe.lastIndex = 0;
    while ((m = endRe.exec(plain)) !== null) {
      const sentence = plain.slice(from, m.index + m[0].length).trim();
      if (sentence) out.push(Array.from(sentence).slice(0, maxChars).join(""));
      from = m.index + m[0].length;
      if (out.length >= count) return out;
    }
    const rest = plain.slice(from).trim();
    if (rest) out.push(Array.from(rest).slice(0, maxChars).join(""));
    if (out.length >= count) return out;
  }
  return out;
}

/** 从 Markdown 正文中取第一句话（跳过标题行、frontmatter、空行） */
export function firstSentence(markdown: string, maxChars = DEFAULT_FILENAME_LENGTH): string {
  return leadingSentences(markdown, 1, maxChars)[0] || "";
}

/** 句子去标点后的核心文字，用于判断文件名是否已经是这句 */
function sentenceCore(s: string): string {
  return s.replace(/[。！？!?，,、；;：:\s]/g, "");
}

/** 清理并生成笔记文件名（不含 .md 后缀） */
export function buildFilename(
  title: string | undefined,
  markdown: string,
  maxLength = DEFAULT_FILENAME_LENGTH
): string {
  const limit = clampFilenameLength(maxLength);
  let name = (title || "").trim();
  if (!name) {
    name = firstSentence(markdown, limit) || "未命名网页文章";
  }
  let cleaned = sanitizeName(name, limit);
  // 文件名太短（<5 码点）时用正文前几句补全：若当前名已是首句则跳过，避免重复。
  // 关键：拼接用「原始标题」（含被首尾剔除掉的叹号/引号符号）而非已清洗的 cleaned，
  // 这样补句后第一句末尾符号变成中间符号，不再被首尾清理误删（v1.0.18）。
  if (Array.from(cleaned).length < 5) {
    const sentences = leadingSentences(markdown, 4, limit);
    const currentCore = sentenceCore(cleaned);
    let base = name;
    for (const sentence of sentences) {
      if (Array.from(sanitizeName(base, limit)).length >= 5) break;
      const core = sentenceCore(sentence);
      // 太短的"句子"（如占位文字、单个词）不补，避免拼进无意义内容
      if (Array.from(core).length < 5 || core === currentCore) continue;
      base = `${base}${sentence}`;
      cleaned = sanitizeName(base, limit);
    }
  }
  return cleaned || "未命名网页文章";
}

/** 生成不冲突的文件路径 */
export function uniquePath(
  exists: (path: string) => boolean,
  folder: string,
  baseName: string,
  suffix = ""
): string {
  const join = (p: string, leaf: string) => (p ? `${p.replace(/\/$/, "")}/${leaf}` : leaf);
  const make = (n: string) => join(folder, `${n}${suffix}.md`);

  let path = make(baseName);
  let i = 1;
  while (exists(path)) {
    path = make(`${baseName} (${i})`);
    i += 1;
    if (i > 999) break;
  }
  return path;
}

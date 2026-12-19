/**
 * 文件名生成规则（笔记名与图片名共用同一套清洗逻辑）：
 *  - 优先用文章标题；无标题则用正文第一句话
 *  - 删除网址 / 邮箱整段（不留占位）
 *  - 半角禁用标点 → 全角等价字符（Windows / Obsidian / WebDAV / ZIP 全平台安全）
 *  - 合法字符集：中文 / 英文 / 数字 / 空格 / 安全标点（含全角标点）；
 *    emoji、装饰符号等不在白名单内的字符直接删除
 *  - 空白折叠为单个空格
 *  - 字符数截断（设置项 maxFilenameLength，默认 50）+ UTF-8 字节硬上限（笔记名 180）
 *  - 首尾只删除空白与 ASCII 标点 `.` `-` `_` `,`，保留全角标点与中英文数字
 *  - Windows 保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）加 `_` 前缀
 */

/** 默认文件名最大长度（按 Unicode 码点，仅约束笔记名；图片名另受 OS 字节上限约束） */
export const DEFAULT_FILENAME_LENGTH = 50;
/** 笔记名 UTF-8 字节硬上限：给 Windows 260 字符全路径、深层 vault 留余量 */
const NOTE_NAME_MAX_BYTES = 180;
/** 长度合法范围 */
const MIN_LENGTH = 10;
const MAX_LENGTH = 120;

/**
 * 半角禁用标点 → 全角等价字符。
 * 全角形式在 Windows/SMB、iOS/Android/鸿蒙/Linux、FTP/WebDAV/SFTP、ZIP 中均合法，
 * 且不会被 Obsidian 的 `[[...]]` / `#` / `^` 链接语法误解析。
 */
const FULLWIDTH_REPLACEMENTS: Record<string, string> = {
  "/": "／",
  "\\": "＼",
  ":": "：",
  "*": "＊",
  "?": "？",
  '"': "＂",
  "<": "＜",
  ">": "＞",
  "|": "｜",
  "#": "＃",
  "^": "＾",
  "[": "［",
  "]": "］",
  "%": "％",
  "&": "＆",
  "+": "＋",
  "=": "＝",
  "(": "（",
  ")": "）",
  "'": "＇",
  "!": "！",
  "~": "～",
  ";": "；",
  "$": "＄",
  "`": "｀",
};
/** 需要替换成全角的半角标点（先于白名单过滤执行）；保住原文标题里的常见符号 */
const FORBIDDEN_HALFWIDTH = /[\\/:*?"<>|#^\[\]%&=+()'!~;$`]/g;

/** 白名单之外的字符（emoji、★、→ 等）直接删除，不留占位 */
const DISALLOWED_CHARS =
  /[^\p{Script=Han}a-zA-Z0-9\s\-_.,@，、。；：？！（）《》＜＞／＼｜＊＃＾［］％＆＋＝＂＇＄｀·—…「」『』【】～]+/gu;
/**
 * 成对符号（按类型判断保留，不校验首尾是否真的配对）：
 * 圆括号 / 书名号 / 直角引号 / 方括号 / 尖括号 / 引号。
 * 首尾遇到这些符号时停止剔除，其余符号（。！？，、；：…—～＃＊＋＝％＆ 等）
 * 以及空白、ASCII 标点一律视为「非成对符号」剔除。
 */
const PAIRED_SYMBOLS = new Set(
  Array.from("（）《》「」『』【】［］＜＞＂＇")
);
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

/**
 * 循环剔除首尾的「非成对符号」：遇到成对符号或中英文数字即停止。
 * 按码点处理，成对符号只按类型判断、不要求实际配对。
 */
function trimUnpairedEdges(value: string): string {
  const chars = Array.from(value);
  const isPaired = (ch: string) => PAIRED_SYMBOLS.has(ch);
  // 中英文数字、空格、成对符号都算「保留」；其它一律视为符号剔除
  const isKeep = (ch: string) =>
    /[\p{Script=Han}a-zA-Z0-9\s]/u.test(ch) || isPaired(ch);
  let start = 0;
  let end = chars.length;
  while (start < end && !isKeep(chars[start])) start += 1;
  while (end > start && !isKeep(chars[end - 1])) end -= 1;
  return chars.slice(start, end).join("");
}

/**
 * 把最大长度收敛到合法范围；非法值回退到默认 50。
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
 * 2. 半角禁用标点替换为全角等价字符（保住原文标题的样子）
 * 3. 白名单之外的字符（emoji / 装饰符号）直接删除
 * 4. 空白折叠为单个空格
 * 5. 字符数截断（maxLength）+ UTF-8 字节截断（byteLimit）
 * 6. 首尾清理（保留全角标点）、Windows 保留名加前缀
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
    // 半角禁用标点 → 全角（必须在白名单过滤之前）
    .replace(FORBIDDEN_HALFWIDTH, (ch) => FULLWIDTH_REPLACEMENTS[ch] ?? "")
    // 白名单之外的字符直接删除（emoji、★、→ 等）
    .replace(DISALLOWED_CHARS, "")
    // 空白折叠为单个空格
    .replace(/\s+/g, " ");

  // 字符数截断（按码点）
  const limit = clampFilenameLength(maxLength);
  if (limit !== Number.MAX_SAFE_INTEGER) {
    s = Array.from(s).slice(0, limit).join("");
  }
  // UTF-8 字节硬上限
  if (byteLimit !== Number.MAX_SAFE_INTEGER) {
    s = truncateUtf8Bytes(s, byteLimit);
  }
  // 首尾清理：循环剔除首尾的非成对符号，成对符号（书名号/括号/引号等）保留
  s = trimUnpairedEdges(s);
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
  // 句子也经过同一套清洗，拼接后首尾符号仍会被剔除。
  if (Array.from(cleaned).length < 5) {
    const sentences = leadingSentences(markdown, 4, limit);
    const currentCore = sentenceCore(cleaned);
    for (const sentence of sentences) {
      if (Array.from(cleaned).length >= 5) break;
      const core = sentenceCore(sentence);
      // 太短的"句子"（如占位文字、单个词）不补，避免拼进无意义内容
      if (Array.from(core).length < 5 || core === currentCore) continue;
      cleaned = sanitizeName(`${cleaned}${sentence}`, limit);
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

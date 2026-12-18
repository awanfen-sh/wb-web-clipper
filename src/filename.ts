/**
 * 文件名生成规则（笔记名与图片名共用同一套清洗逻辑，v1.0.2）：
 *  - 优先用文章标题；无标题则用正文第一句话
 *  - 删除网址 / 邮箱整段（不留占位）
 *  - 成对符号（引号、书名号、括号、尖括号等）直接删除
 *  - 合法字符集：中文 / 英文 / 数字 / 空格 / `-` / `_` / `.` / `,` / `，` / `、`；其余字符直接删除，不留占位
 *  - 空白折叠为单个空格
 *  - 首尾只保留中英文数字，其余符号和空格全部去除
 *  - 默认按 Unicode 码点截断到 50（长度由设置项统一控制）
 */

/** 默认文件名最大长度（按 Unicode 码点，仅约束笔记名；图片名另受 OS 字节上限约束） */
export const DEFAULT_FILENAME_LENGTH = 50;
/** 长度合法范围 */
const MIN_LENGTH = 10;
const MAX_LENGTH = 120;

/**
 * 成对标点：引号 / 书名号 / 括号 / 尖括号等。这些符号成对出现、删除后
 * 其中文内容仍完整可读，故直接移除而不是折叠为中文逗号。
 * 说明：单双引号同时含直引号与弯引号（含全角），覆盖中英文输入。
 */
const PAIRED_PUNCTUATION =
  /[\u201C\u201D\u0022\u2018\u2019\u0027]|[\[\]{}()<>（）【】〈〉《》«»「」『』［］｛｝〕〔〖〗]/g;

/** 把最大长度收敛到合法范围；非法值回退到默认 30 */
export function clampFilenameLength(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= MIN_LENGTH && n <= MAX_LENGTH
    ? Math.floor(n)
    : DEFAULT_FILENAME_LENGTH;
}

/**
 * 统一文件名清洗（笔记名 / 图片名共用，v1.0.2）：
 * 1. 网址（http(s)/www）与邮箱整段删除，不留占位
 * 2. 成对标点（引号 / 书名号 / 括号等）直接删除，不留占位
 * 3. 合法字符集：中文 / 英文 / 数字 / 空格 / `-` / `_` / `.` / `,` / `，`；其余字符直接删除，不留占位
 * 4. 空白折叠为单个空格
 * 5. 首尾只保留中英文数字，其余符号和空格全部去除
 * maxLength 传 Number.MAX_SAFE_INTEGER 表示不截断（由调用方自行处理截断，如图片名要保留序号后缀）
 */
export function sanitizeName(
  value: string,
  maxLength = DEFAULT_FILENAME_LENGTH
): string {
  let s = (value || "")
    // 网址：遇到中文/中文标点即止，避免吞掉紧随其后的正文
    .replace(/https?:\/\/[^\s\p{Script=Han}，。；、！？（）《》【】]+/giu, "")
    .replace(/\bwww\.[\w.-]+/gi, "")
    // 邮箱整段删除
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "")
    // 成对标点直接删除：引号、书名号、括号等删掉后内容仍完整
    .replace(PAIRED_PUNCTUATION, "")
    // 合法字符集之外的字符直接删除（不留占位）；- _ . , ， 、 属合法字符，保留
    .replace(/[^\p{Script=Han}a-zA-Z0-9\s\-_.,，、]+/gu, "")
    // 空白折叠为单个空格
    .replace(/\s+/g, " ")
    // 首尾只保留中英文数字，其余符号和空格全部去除
    .replace(/^[^\p{Script=Han}a-zA-Z0-9]+|[^\p{Script=Han}a-zA-Z0-9]+$/gu, "");

  const limit = clampFilenameLength(maxLength);
  const chars = Array.from(s);
  if (chars.length > limit) {
    s = chars.slice(0, limit).join("");
    // 截断后可能停在符号/空格上，再清理一次首尾
    s = s.replace(/^[^\p{Script=Han}a-zA-Z0-9]+|[^\p{Script=Han}a-zA-Z0-9]+$/gu, "");
  }
  return s;
}

/** 从 Markdown 正文中取第一句话（跳过标题行、frontmatter、空行） */
export function firstSentence(markdown: string, maxChars = DEFAULT_FILENAME_LENGTH): string {
  if (!markdown) return "";
  const lines = markdown
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && !l.startsWith("!") && !l.startsWith(">"));

  for (const line of lines) {
    const plain = line.replace(/[*_`\[\]()]/g, "").trim();
    if (!plain) continue;
    // 中文句号/叹号/问号，英文句号（后跟空格或结尾）
    const cut = plain.search(/[。！？!?]|(?:[a-zA-Z0-9]\.(?:\s|$))/);
    const sentence = cut >= 0 ? plain.slice(0, cut + 1) : plain;
    return Array.from(sentence.trim()).slice(0, maxChars).join("");
  }
  return "";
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
  return sanitizeName(name, limit) || "未命名网页文章";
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

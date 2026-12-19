import { App, TFile, normalizePath, requestUrl } from "obsidian";
import { sanitizeName, clampFilenameLength, DEFAULT_FILENAME_LENGTH } from "./filename";
import { imageDownloadCandidates } from "./converter";
import { resolveSaveFolder } from "./settings";
import type { ToutiaoClipperSettings } from "./settings";

/**
 * 单文件名 UTF-8 字节安全上限（含扩展名）。
 * Windows NTFS / macOS APFS / 常见 ext4 单文件名上限 255 字节；
 * 预留 15 字节给唯一码后缀、若干字节给扩展名，主体控制在 235 字节内，
 * 保证「完整笔记名 + -唯一码 + 扩展名」绝大多数情况不超限。
 */
const OS_FILENAME_MAX_BYTES = 235;

/** 按 UTF-8 字节数截断（按码点切，避免把多字节字符切坏） */
function truncateUtf8Bytes(value: string, maxBytes: number): string {
  const chars = Array.from(value);
  let bytes = 0;
  let out = "";
  for (const ch of chars) {
    const b = utf8ByteLength(ch);
    if (bytes + b > maxBytes) break;
    out += ch;
    bytes += b;
  }
  return out;
}

/** 单个码点的 UTF-8 字节数 */
function utf8ByteLength(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/** 字符串的 UTF-8 字节数（不依赖 Buffer，移动端可用） */
function utf8ByteSize(value: string): number {
  let bytes = 0;
  for (const ch of value) bytes += utf8ByteLength(ch);
  return bytes;
}

/**
 * 图片保存策略（v1.0.3）：
 * - 保存目录 = Obsidian 附件目录 + 插件保存目录（含月份/多级）+（多图时）笔记名子目录
 * - 单图文件名 = 笔记名（无数字后缀）；多图 = 笔记名-1 / -2…，冲突递增不覆盖
 * - 原样下载，不做任何压缩
 */

/** 基于 URL 生成稳定的 14 位十六进制唯一码：同一图片多次剪藏文件名一致 */
export function uniqueCode(url: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < url.length; i++) {
    const c = url.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return (
    h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")
  ).slice(0, 14);
}

/**
 * 推断图片后缀。头条 CDN 的图片 URL 常以 `~tplv-tt-large.image` 结尾，
 * 其中 `.image` 是模板标记而非真实格式，直接用它当后缀会得到 `.image` 文件。
 * 处理顺序：剥离 `~tplv-*` 模板后缀 → 取真实扩展名 → 按响应 Content-Type 推断。
 */
export function imageExtension(url: string, contentType = ""): string {
  const clean = url.split(/[?#]/)[0];
  // 头条模板后缀：~tplv-tt-large.image / ~300x300.image 等
  const withoutTemplate = clean.replace(/~[^/]*$/, "");
  const m = withoutTemplate.match(/\.([a-zA-Z0-9]{2,5})$/);
  const fromUrl = m ? m[1].toLowerCase() : "";

  const types: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/svg+xml": "svg",
    "image/avif": "avif",
    "image/bmp": "bmp",
    "image/tiff": "tiff",
    "image/x-icon": "ico",
    "image/vnd.microsoft.icon": "ico",
  };
  const fromType =
    types[contentType.split(";")[0].trim().toLowerCase()] || "";

  if (fromType) return fromType;
  if (fromUrl && fromUrl !== "image" && fromUrl !== "tplv") return fromUrl;
  return "jpg";
}

/**
 * 清理文件名片段：复用笔记名的统一规则（删网址/邮箱、只留中英文数字空格中文逗号、
 * 符号折叠、首尾去符号）。不含长度截断，由 truncateImageStem 单独处理。
 */
function sanitizeFilenamePart(value: string): string {
  // 图片名不做 180 字节笔记名上限截断，由 truncateImageStem 按 235 字节统一处理
  return sanitizeName(value, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
}

/** 原始文件名（去掉 query 并清理特殊符号） */
function originalName(url: string): string {
  const last = url.split(/[?#]/)[0].split("/").pop() || "image";
  let decoded = last;
  try {
    decoded = decodeURIComponent(last);
  } catch {
    // 非法的百分号序列保留原样，交由 sanitizeFilenamePart 过滤
  }
  return sanitizeFilenamePart(decoded);
}

/** 北京时间日期戳 YYYYMMDD，用于 ${date} 变量 */
function dateStamp(): string {
  const d = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return (
    `${d.getUTCFullYear()}` +
    `${String(d.getUTCMonth() + 1).padStart(2, "0")}` +
    `${String(d.getUTCDate()).padStart(2, "0")}`
  );
}

/** 文件名长度默认上限（不含扩展名），与 settings.ts 的默认值保持一致 */
const FALLBACK_MAX_NAME_LENGTH = DEFAULT_FILENAME_LENGTH;

/** 把最大长度收敛到合法范围；非法值回退到默认 30（兼容旧导出名） */
export function clampImageNameLength(value: unknown): number {
  return clampFilenameLength(value);
}

/**
 * 拼接图片文件名主体：笔记名主体 + `-${序号}`。
 *
 * v0.0.35 起不再按笔记名的字符上限（maxFilenameLength）二次截断图片主体——
 * 这会让「笔记名 50 字、图片主体只剩 15 字」而与笔记名对不上。
 * v1.0.2 起序号替代原 URL 唯一码：从 `-1` 起递增，遇到已存在的同名文件就继续加数值，
 * 不覆盖现有文件（序号不要求连续）。
 * 这里只在整段文件名逼近文件系统单文件字节上限时，才按 UTF-8 字节截短主体，
 * 并始终保留末尾 `-${序号}` 后缀。
 *
 * 参数 maxLength 仅为兼容旧签名保留，不再用于截断主体；sequence 为序号数字字符串。
 */
export function truncateImageStem(
  stem: string,
  _maxLength: number,
  sequence: string
): string {
  // sequence 为空表示单张图片：不加数字后缀
  const suffix = sequence ? `-${sequence}` : "";
  // 若 stem 已带当前序号后缀则先剥掉，避免 -1-1；其余主体照常清洗
  const body = suffix && stem.endsWith(suffix) ? stem.slice(0, -suffix.length) : stem;
  const safeBody = sanitizeFilenamePart(body) || "image";
  // 预留序号 + 扩展名（约 8 字节）的空间
  const budget = Math.max(1, OS_FILENAME_MAX_BYTES - utf8ByteSize(suffix) - 8);
  const head = truncateUtf8Bytes(safeBody, budget).replace(/[，\s\-_.]+$/g, "");
  return head ? head + suffix : sequence || "image";
}

/**
 * 生成图片文件名，支持 Local Images Plus 的变量：
 * ${md5} ${md5:N} ${originalname} ${notename} ${date} ${unique}
 * 默认模板 ${notename}，序号由函数统一以 `-${index}` 追加。
 * `${unique}` 输出序号数字（不再是 URL 唯一码）；`${md5}` 仍基于 URL 稳定哈希。
 * 主体为完整笔记名，仅超 OS 字节上限才截断；index=0 表示单图、不加序号后缀。
 */
export function buildImageFilename(
  url: string,
  noteName: string,
  ext: string,
  template = "${notename}",
  _maxLength = FALLBACK_MAX_NAME_LENGTH,
  index = 1
): string {
  const uid = uniqueCode(url);
  // index=0 表示单张图片：不加数字后缀
  const seq = index > 0 ? String(index) : "";
  const stem = template
    .replace(/\$\{md5(:\d+)?\}/g, (_f, n: string | undefined) =>
      uid.slice(0, n ? Number(n.slice(1)) : 32)
    )
    .replace(/\$\{originalname\}/g, () =>
      originalName(url).replace(/\.[a-zA-Z0-9]{2,5}$/, "")
    )
    .replace(/\$\{notename\}/g, noteName)
    .replace(/\$\{date\}/g, dateStamp())
    .replace(/\$\{unique\}/g, seq);
  return `${truncateImageStem(stem, _maxLength, seq)}.${ext}`;
}

/**
 * 默认文件名主体（弹窗输入框的预填值，不含扩展名）。
 * index 为图片在笔记中的出现序号（从 1 起），弹窗逐张预填 `-1`、`-2`…；
 * index=0 表示单图预填（无后缀）。真正落盘序号由 resolveImageStem 按「不覆盖现有文件」重新确定。
 */
export function defaultImageStem(
  url: string,
  noteName: string,
  maxLength = FALLBACK_MAX_NAME_LENGTH,
  index = 1
): string {
  // index=0 → 单图无序号；否则 `${notename}-${index}`
  const template = index > 0 ? "${notename}-${unique}" : "${notename}";
  const filename = buildImageFilename(url, noteName, "jpg", template, maxLength, index);
  return filename.replace(/\.jpg$/, "");
}

/**
 * 解析最终文件名主体（数字序列规则）：
 * - 多图：以「笔记名主体（或用户改名主体）-N」生成，N 从期望序号起递增
 * - 单图：不带数字后缀（笔记名主体本身），遇到重名才从 -1 起递增
 * - 遇到库内已存在或本次已占用的名字，N 继续加 1，不覆盖现有文件，序号可不连续
 * - 手工改名若自带 `-N` 后缀则从 N 起；否则多图从 1 起、单图从 0 起
 * pathExists 由调用方注入（Obsidian vault 查询），便于测试。
 */
export function resolveImageStem(
  desiredStem: string,
  url: string,
  noteName: string,
  maxLength: number,
  pathExists: (filename: string) => boolean,
  used: Set<string> = new Set(),
  single = false
): string {
  // single=true（本次只下载一张）→ 默认名不带数字后缀；冲突时再从 -1 起递增
  const fallback = defaultImageStem(url, noteName, maxLength, single ? 0 : 1);
  const taken = (name: string) =>
    used.has(name.toLowerCase()) || pathExists(name);
  const bodyNote = sanitizeFilenamePart(noteName);
  // 单图场景：弹窗按出现序号预填的 `${笔记名}-N` 视为未改名，去掉后缀
  const autoIndexed =
    single && !!desiredStem &&
    desiredStem.startsWith(`${bodyNote}-`) && /-\d+$/.test(desiredStem);
  const unchanged = !desiredStem || desiredStem === fallback || autoIndexed;
  let bodySource: string;
  let start: number;
  if (unchanged) {
    bodySource = noteName;
    start = 0;
  } else {
    const m = desiredStem.match(/^(.*)-(\d+)$/);
    if (m) {
      bodySource = m[1];
      start = Number.parseInt(m[2], 10) || 0;
    } else {
      bodySource = desiredStem;
      start = 0;
    }
  }
  // 多图仍从 1 起；单图从 0（无后缀）起，冲突后 -1/-2…
  if (!single) start = Math.max(1, start);
  const body = sanitizeFilenamePart(bodySource) || "image";
  let n = start;
  let stem = truncateImageStem(body, maxLength, n > 0 ? String(n) : "");
  // 极端情况（附件目录里后续序号全被占用）设上限，避免死循环
  while (taken(stem) && n < 1000) {
    n += 1;
    stem = truncateImageStem(body, maxLength, String(n));
  }
  used.add(stem.toLowerCase());
  return stem;
}

/**
 * 读取 Obsidian 的「新附件的文件夹」设置，作为图片保存的根目录。
 * 未设置 / 根目录 / `./` 时返回空串（即库根 = Obsidian 默认附件目录），
 * 不再回退到插件保存目录——插件保存目录由 resolveImageFolder 单独拼到下一层。
 */
export function getAttachmentFolder(app: App): string {
  const cfg = (
    app as unknown as {
      vault: { config?: { attachmentFolderPath?: string } };
    }
  ).vault.config;
  const raw = cfg?.attachmentFolderPath ?? "";
  if (!raw || raw === "/" || raw === "./") return "";
  return raw.replace(/^\/+|\/+$/g, "");
}

/**
 * 图片保存目录 = Obsidian 附件目录 + 插件保存目录（含月份、可多级）
 *             +（多图时）笔记名同名子目录。单图不建笔记名子目录。
 * 各级均去掉首尾斜杠后拼接，Obsidian 附件目录未配置时直接从插件保存目录起。
 */
export function resolveImageFolder(
  app: App,
  settings: ToutiaoClipperSettings,
  noteName: string,
  multiple: boolean
): string {
  const parts = [getAttachmentFolder(app), resolveSaveFolder(settings)];
  if (multiple && noteName) parts.push(noteName);
  return parts
    .map((p) => p.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
}

/** 笔记中的一张网络图片（index 为在笔记中的出现序号，从 0 开始） */
export interface NoteImage {
  index: number;
  raw: string;
  alt: string;
  url: string;
}

/**
 * 从 Markdown 中列出所有网络图片，供「下载当前笔记中的图片」确认弹窗展示。
 * 只列 http(s) 外链；本地图片本来就不需要下载。
 */
export function findNoteImages(markdown: string): NoteImage[] {
  return Array.from(
    markdown.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)
  ).map((m) => ({
    index: m.index ?? 0,
    raw: m[0],
    alt: m[1] || "",
    url: m[2],
  }));
}

/**
 * 把图片 URL 归一化后比较：Obsidian 里长按图片拿到的 src 可能带
 * obsidian:// 代理前缀、末尾斜杠或编码差异，去掉这些差异再做包含匹配。
 */
function sameImageUrl(a: string, b: string): boolean {
  if (a === b) return true;
  const clean = (s: string) => {
    try {
      return decodeURIComponent(s).split("?")[0].replace(/\/+$/, "");
    } catch {
      return s.split("?")[0].replace(/\/+$/, "");
    }
  };
  const ca = clean(a);
  const cb = clean(b);
  return ca === cb || ca.includes(cb) || cb.includes(ca);
}

/**
 * 下载「长按图片」对应的单张网络图并替换笔记里的链接。
 * 用 URL 匹配 findNoteImages 得到的图片（而非按 index）， Obsidian 长按时
 * 得到的是 img.src，可能与笔记里的原始写法略有差异，故用 sameImageUrl 兜底。
 * 返回是否成功下载并替换。
 */
export async function downloadImageByUrl(
  app: App,
  file: TFile,
  url: string,
  settings: ToutiaoClipperSettings
): Promise<boolean> {
  const content = await app.vault.read(file);
  const images = findNoteImages(content);
  const matchedIndex = images.findIndex((img) => sameImageUrl(img.url, url));
  if (matchedIndex < 0) return false;
  const noteName = file.basename.replace(/\.md$/i, "");
  // saveImages 的 selectedIndexes 是图片序号，不是字符位置
  const updated = await saveImages(app, content, noteName, settings, [matchedIndex]);
  if (updated === content) return false;
  await app.vault.modify(file, updated);
  return true;
}

/** 逐级创建父目录（Obsidian createBinary 不会自动建目录） */
async function ensureParentFolders(app: App, folder: string): Promise<void> {
  if (!folder) return;
  let current = "";
  for (const part of folder.split("/").filter(Boolean)) {
    current = current ? `${current}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(current)) {
      await app.vault.createFolder(current);
    }
  }
}

/**
 * 下载 Markdown 中的网络图片到本地并替换链接。
 * 单张失败不中断整篇剪藏，保留该张的原外链。
 */
/** 每张图处理完（成功或失败）后的进度回调；failedNames 为当前累计失败的图片名 */
export type ImageProgressCallback = (
  done: number,
  total: number,
  failedNames: string[]
) => void;

export async function saveImages(
  app: App,
  markdown: string,
  noteName: string,
  settings: ToutiaoClipperSettings,
  selectedIndexes?: number[],
  nameOverrides?: Map<number, string>,
  onProgress?: ImageProgressCallback
): Promise<string> {
  const all = findNoteImages(markdown);
  if (!all.length) return markdown;

  // 未传 selectedIndexes 时保持旧行为（全部下载）；传入时只处理勾选的图片。
  const selected = new Set(
    selectedIndexes ?? all.map((_img, i) => i)
  );
  const targets = all.filter((_img, i) => selected.has(i));
  if (!targets.length) return markdown;

  const single = targets.length === 1;
  const folder = resolveImageFolder(app, settings, noteName, !single);

  // 按原始位置重建文本：重复 URL 也能精确替换被勾选的那一张，
  // 不会误伤未勾选的同址图片。下载失败的位置保留原外链。
  const replacements = new Map<number, string>();
  // 本次已占用的文件名（小写比较），避免两张图片改成同一个名字时互相覆盖
  const usedStems = new Set<string>();
  const maxLength = clampImageNameLength(
    settings.maxFilenameLength ??
      (settings as unknown as { maxImageNameLength?: unknown }).maxImageNameLength
  );
  // 进度：每张处理完（成功或失败）都计入 done，并累计失败图片名
  let doneCount = 0;
  const failedNames: string[] = [];
  const tick = (ok: boolean, failLabel: string): void => {
    doneCount += 1;
    if (!ok) failedNames.push(failLabel);
    onProgress?.(doneCount, targets.length, failedNames.slice());
  };
  for (const img of targets) {
    // 失败提示用的可读名字：优先用户改的名，其次图片说明，最后是 URL 尾段
    const failLabel =
      nameOverrides?.get(all.indexOf(img)) ||
      img.alt.trim() ||
      img.url.split("/").pop() ||
      `第 ${all.indexOf(img) + 1} 张`;
    let succeeded = false;
    try {
      // 图片下载 URL 候选（v1.0.14）：
      //  - 微信 /640 缩略图归一化到 /0 原图（旧行为）；
      //  - 头条 p*-sign.toutiaoimg.com 的 ~tplv-* 缩放模板换成 ~tplv-obj.image 原图；
      //    原图 URL 的签名可能失效 → 失败时逐个回退原 URL，绝不因改 URL 导致裂图。
      // 逐个尝试，第一个成功的作为实际下载 URL。
      let resp: Awaited<ReturnType<typeof requestUrl>> | null = null;
      let fetchUrl = img.url;
      for (const candidate of imageDownloadCandidates(img.url)) {
        try {
          resp = await requestUrl({ url: candidate, method: "GET" });
          fetchUrl = candidate;
          break;
        } catch {
          // 该候选失败，尝试下一个
        }
      }
      if (!resp) throw new Error("all image url candidates failed");
      const rawHeaders = (resp.headers || {}) as Record<string, string>;
      const contentType =
        rawHeaders["content-type"] || rawHeaders["Content-Type"] || "";
      const ext = imageExtension(fetchUrl, contentType);
      // nameOverrides 的 key 是图片序号（与 all 的下标一致）
      const originalIndex = all.indexOf(img);
      const desired = nameOverrides?.get(originalIndex) ?? "";
      const stem = resolveImageStem(
        desired,
        img.url,
        noteName,
        maxLength,
        (name) => {
          const p = normalizePath(folder ? `${folder}/${name}.${ext}` : `${name}.${ext}`);
          return !!app.vault.getAbstractFileByPath(p);
        },
        usedStems,
        single
      );
      const filename = `${stem}.${ext}`;
      const path = normalizePath(folder ? `${folder}/${filename}` : filename);

      if (!app.vault.getAbstractFileByPath(path)) {
        await ensureParentFolders(app, folder);
        // arrayBuffer 直接写入，保持原图字节，不做压缩
        await app.vault.createBinary(path, resp.arrayBuffer);
      }
      // 文件名已过滤特殊符号，但合法字符集保留空格（sanitizeName）。
      // CommonMark / Obsidian 的 ![](target) 语法里裸空格会截断 target，导致
      // 图片裂开、路径只显示半截（看起来像"链接被删除/文件名没用笔记名"）。
      // 用 <...> 包裹含空格的本地路径：磁盘文件名保持原样（不 %20 转码），
      // 链接引用仍能被 Obsidian 正确解析到完整路径。
      const linkTarget = /\s/.test(path) ? `<${path}>` : path;
      replacements.set(img.index, `![${img.alt}](${linkTarget})`);
      succeeded = true;
    } catch {
      // 下载失败保留原外链
    }
    tick(succeeded, failLabel);
  }
  if (!replacements.size) return markdown;

  let result = "";
  let cursor = 0;
  for (const img of all) {
    result += markdown.slice(cursor, img.index);
    result += replacements.get(img.index) ?? img.raw;
    cursor = img.index + img.raw.length;
  }
  result += markdown.slice(cursor);
  return result;
}

/**
 * 下载当前笔记中的网络图片到本地并替换链接（命令「下载当前笔记中的图片」入口）。
 * 图片保存到 Obsidian 附件目录，文件名沿用 ${notename}-${unique}，多图建同名子目录。
 * 返回下载并替换成功的图片张数（跳过下载失败的外链）。
 */
export async function downloadImagesInNote(
  app: App,
  file: TFile,
  settings: ToutiaoClipperSettings,
  selectedIndexes?: number[],
  nameOverrides?: Map<number, string>,
  onProgress?: ImageProgressCallback
): Promise<number> {
  const content = await app.vault.read(file);
  const all = findNoteImages(content);
  if (!all.length) return 0;

  // selectedIndexes 来自确认弹窗；未传时兼容旧调用（全部下载）。
  const selected = new Set(selectedIndexes ?? all.map((_img, i) => i));
  const targets = all.filter((_img, i) => selected.has(i));
  if (!targets.length) return 0;

  const noteName = file.basename.replace(/\.md$/i, "");
  const updated = await saveImages(
    app,
    content,
    noteName,
    settings,
    selectedIndexes,
    nameOverrides,
    onProgress
  );
  if (updated !== content) {
    await app.vault.modify(file, updated);
  }
  // 未勾选的外链会原样保留，需从「剩余外链」中扣除才是下载失败的张数。
  const unselected = all.length - targets.length;
  const failed = Math.max(0, findNoteImages(updated).length - unselected);
  return Math.max(0, targets.length - failed);
}

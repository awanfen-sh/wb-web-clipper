import { App, Notice, TFile, normalizePath } from "obsidian";
import { narrowMarkdownByClipboard } from "./clipboard-match";
import { articleFromPlainText, fetchArticle, formatDateTime } from "./fetcher";
import { buildFilename, uniquePath } from "./filename";
import { saveImages } from "./images";
import { resolveSaveFolder } from "./settings";
import type { ParsedArticle } from "./types";
import type { ToutiaoClipperSettings } from "./settings";

function yamlValue(v: string): string {
  // 含 YAML 特殊字符时用双引号包裹并转义
  return /[:#\[\]{}&*!|>'"%@`\n]|^\s|\s$/.test(v)
    ? `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, " ")}"`
    : v;
}

/** 官方 Web Clipper Article/Paper 模板风格的前缀属性 */
export function buildFrontmatter(
  article: ParsedArticle,
  settings: ToutiaoClipperSettings
): string[] {
  const lines: string[] = ["---"];

  lines.push(`author: ${yamlValue(article.author)}`);

  // published / created：按用户在设置面板配置的时间格式输出（北京时间）
  const timeFormat = settings.timeFormat || "YYYY-MM-DD HH:mm";
  if (article.publishedAt) {
    lines.push(
      `published: ${formatDateTime(article.publishedAt * 1000, timeFormat)}`
    );
  }
  lines.push(`created: ${formatDateTime(Date.now(), timeFormat)}`);

  lines.push(`source: ${yamlValue(article.sourceUrl)}`);

  lines.push("---");
  return lines;
}

/** 生成最终笔记内容（对齐官方 Web Clipper 输出样式） */
export function buildNoteContent(
  article: ParsedArticle,
  title: string,
  settings: ToutiaoClipperSettings,
  narrowed = false
): string {
  const parts: string[] = [];

  if (settings.addFrontmatter) {
    parts.push(buildFrontmatter(article, settings).join("\n"));
  }

  // 正文前固定留一个空行：与 frontmatter 分隔（官方 Web Clipper 样式）
  if (parts.length > 0 && parts[parts.length - 1] !== "") parts.push("");
  // 兜底笔记顶部标记：便于用户与开发者识别哪些页面自动解析失败、后续改进。
  if (article.parseFailed) {
    parts.push(
      "> [!warning] 自动解析失败",
      "> 正文抓取失败，已保存分享的原始文本与链接。请手动核对或补全正文。",
      ""
    );
  }
  // 剪贴板片段裁剪标记：让用户一眼看出正文来自复制的片段，而非整篇网页
  if (narrowed) {
    parts.push(
      "> [!info] 内容来自剪裁",
      "> 本笔记正文为你在网页上复制的片段（按剪贴板内容从原文截取），并非整篇文章。",
      ""
    );
  }
  parts.push(article.markdown);

  return parts.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

/** 确保库内目录存在（支持从库根开始的多级路径，逐级创建） */
async function ensureFolder(app: App, path: string): Promise<void> {
  if (!path) return;
  const normalized = normalizePath(path);
  const existing = app.vault.getAbstractFileByPath(normalized);
  if (existing && existing instanceof TFile) {
    throw new Error(`保存目录 ${path} 被同名文件占用`);
  }
  if (!existing) {
    let current = "";
    for (const part of normalized.split("/").filter(Boolean)) {
      current = current ? `${current}/${part}` : part;
      if (!app.vault.getAbstractFileByPath(current)) {
        await app.vault.createFolder(current);
      }
    }
  }
}

export interface ClipResult {
  file: TFile;
  article: ParsedArticle;
  title: string;
  /** 本次是否用剪贴板把全文裁剪成了片段（用于完成后消费剪贴板锚点） */
  narrowed: boolean;
  /** 正文自动解析失败，仅保存了原始分享内容 */
  parseFailed: boolean;
}

/**
 * 是否把正文图片保存到本地：
 * - 仅「隐藏分享菜单」开启时，设置项「保存笔记图片到本地」才生效
 * - 分享菜单「（下载图片）」入口始终强制开启（手动模式下菜单仍然可见）
 */
export function shouldDownloadImages(
  settings: Pick<ToutiaoClipperSettings, "hideShareMenu" | "saveImages">,
  downloadImages = false
): boolean {
  return (settings.hideShareMenu && settings.saveImages) || downloadImages;
}

/** 主流程：分享文本 → 抓取 → 生成 → 写入库 */
export async function clipToVault(
  app: App,
  settings: ToutiaoClipperSettings,
  input: string,
  replaceFile?: TFile,
  downloadImages = false,
  clipboardText = ""
): Promise<ClipResult> {
  let article: ParsedArticle;
  let parseFailed = false;
  try {
    article = await fetchArticle(input, settings.zhihuCookie || "");
  } catch (e) {
    // 最终兜底：正文抓取失败时不弹错误，改为保存分享的原始文本与链接。
    // 笔记顶部会写入「自动解析失败」标记，便于统计哪些站点需要改进。
    const reason = e instanceof Error ? e.message : String(e);
    article = articleFromPlainText(input);
    article.parseFailed = true;
    article.parseError = reason;
    parseFailed = true;
  }
  // 用户在网页上复制过正文片段时，只保留网页正文中对应的那一段。
  // 图片随网页 Markdown 一起留下；定位失败（剪贴板无关 / 读不到）时保留全文。
  let narrowed = false;
  if (clipboardText) {
    const result = narrowMarkdownByClipboard(article.markdown, clipboardText);
    if (result.matched) {
      article = { ...article, markdown: result.markdown };
      narrowed = true;
    }
  }
  const title = buildFilename(article.title, article.markdown, settings.maxFilenameLength);
  const wantImages = shouldDownloadImages(settings, downloadImages);
  const markdown = wantImages
    ? await saveImages(app, article.markdown, title, settings)
    : article.markdown;
  const content = buildNoteContent({ ...article, markdown }, title, settings, narrowed);

  const folder = resolveSaveFolder(settings);

  // 替换模式：直接改写系统分享新建的笔记并重命名到目标目录
  if (replaceFile) {
    await app.vault.modify(replaceFile, content);
    const target = uniquePath(
      (p) => {
        const f = app.vault.getAbstractFileByPath(p);
        return !!f && f !== replaceFile;
      },
      folder,
      title
    );
    if (target !== replaceFile.path) {
      await app.vault.rename(replaceFile, target);
    }
    return { file: replaceFile, article, title, narrowed, parseFailed };
  }

  await ensureFolder(app, folder);
  const path = uniquePath(
    (p) => !!app.vault.getAbstractFileByPath(p),
    folder,
    title
  );
  const file = await app.vault.create(path, content);
  return { file, article, title, narrowed, parseFailed };
}

/** 统一通知（便于全局开关） */
export function notifySuccess(
  settings: ToutiaoClipperSettings,
  title: string,
  parseFailed = false,
  narrowed = false
): void {
  if (!settings.showNotice) return;
  const suffix = parseFailed
    ? "（正文自动解析失败，已保留文本与链接）"
    : narrowed
      ? "（剪裁片段）"
      : "";
  new Notice(
    `${parseFailed ? "已保存原始内容" : "已剪藏"}：${title}${suffix}`
  );
}

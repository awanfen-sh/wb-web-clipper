import { App, Modal, Notice, Platform, Plugin, type TFile } from "obsidian";
import {
  DEFAULT_SETTINGS,
  migrateLegacySettings,
  ToutiaoClipperSettingTab,
  type ToutiaoClipperSettings,
} from "./src/settings";
import { clipToVault, notifySuccess, type ClipResult } from "./src/clipper";
import { isSupportedShare } from "./src/parser";
import { ShareMenuInjector } from "./src/share-menu";
import { fetchZhihuCookieViaWebviewer } from "./src/zhihu-cookie";
import {
  defaultImageStem,
  downloadImageByUrl,
  downloadImagesInNote,
  findNoteImages,
  type NoteImage,
} from "./src/images";
import { ImageContextMenuInjector } from "./src/image-context-menu";
import { isUrlOnlyClipboard, readClipboardText, writeClipboardText } from "./src/clipboard";

/** 输入链接的弹窗（移动端没有剪贴板命令时使用） */
class UrlInputModal extends Modal {
  constructor(app: App, private onSubmit: (url: string) => void) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: "剪藏网页文章" });
    contentEl.createEl("p", {
      cls: "wbwc-setting-note",
      text: "粘贴网页链接或分享文本（头条 / 知乎 / 微信公众号等）",
    });

    const row = contentEl.createDiv({ cls: "wbwc-setting-row" });
    const input = row.createEl("input", { type: "text", cls: "wbwc-url-input" });
    input.placeholder = "https://www.zhihu.com/answer/...";
    input.focus();

    const btn = row.createEl("button", { text: "剪藏" });
    const submit = () => {
      const v = input.value.trim();
      if (v) {
        this.close();
        this.onSubmit(v);
      }
    };
    btn.addEventListener("click", submit);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** 缩略图点击放大的预览弹窗：直接用同一 URL 在 WebView 中显示大图 */
class ImagePreviewModal extends Modal {
  constructor(
    app: App,
    private url: string,
    private caption: string
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h3", { text: this.caption });
    const img = contentEl.createEl("img", { cls: "wbwc-image-preview" });
    img.setAttribute("src", this.url);
    img.setAttribute("alt", this.caption);
    img.addEventListener("error", () => {
      img.remove();
      contentEl.createEl("p", {
        cls: "wbwc-setting-note",
        text: "原图加载失败（防盗链或网络原因），下载不受影响",
      });
    });
    contentEl.createEl("p", {
      cls: "wbwc-setting-note",
      text: "点击图片或按 Esc 关闭",
    });
    contentEl.addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** 下载图片前的确认弹窗：显示笔记名与图片清单，默认全选，可逐张勾选或一键全选/全不选，并可修改文件名 */
class ImageDownloadModal extends Modal {
  private checks: HTMLInputElement[] = [];
  private nameInputs: HTMLTextAreaElement[] = [];

  constructor(
    app: App,
    private noteName: string,
    private images: NoteImage[],
    private maxNameLength: number,
    private onSubmit: (indexes: number[], names: Map<number, string>) => void
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: "下载当前笔记中的图片" });
    contentEl.createEl("p", {
      cls: "wbwc-setting-note",
      text: `当前笔记：${this.noteName}`,
    });
    contentEl.createEl("p", {
      cls: "wbwc-setting-note",
      text: `共发现 ${this.images.length} 张网络图片，默认全部勾选；取消勾选的图片不会下载。图片保存在 Obsidian 附件目录 / 本插件保存目录下（多图再建笔记名子目录）。文件名可直接修改；单图默认不带序号，多图按 -1/-2 递增，遇到同名文件自动使用下一个序号，不覆盖已有文件。`,
    });

    const list = contentEl.createDiv({ cls: "wbwc-image-list" });
    // 「全部下载」是图片列表最上方的选择项，不是按钮。
    // 勾选它 → 勾选所有图片；取消它 → 取消所有图片勾选。
    const allRow = list.createDiv({
      cls: "wbwc-setting-row wbwc-image-row wbwc-image-select-all",
    });
    const allCb = allRow.createEl("input", { type: "checkbox" });
    allCb.checked = true;
    allRow.createEl("span", { text: "全部下载" });

    this.images.forEach((img, i) => {
      const row = list.createDiv({ cls: "wbwc-setting-row wbwc-image-row" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = true;
      this.checks.push(cb);
      // 逐张勾选/取消时，同步顶部「全部下载」选项的状态
      cb.addEventListener("change", () => {
        allCb.checked = this.checks.every((item) => item.checked);
      });
      // 缩略图 alt 用图片说明，缺省时固定为「图片 N」；弹窗不显示网络链接、也不显示序号文字
      const thumbAlt = img.alt.trim() || `图片 ${i + 1}`;

      // 缩略图：直接让 WebView 加载原图 URL（与笔记正文渲染同一通道），lazy 加载；
      // 防盗链 / 加载失败时降级为图标，不影响勾选与下载。
      // 参考 jagajaga/obsidian-file-media-gallery 的 <img src=... loading="lazy"> 做法。
      const thumb = row.createDiv({ cls: "wbwc-image-thumb" });
      const image = thumb.createEl("img", { cls: "wbwc-image-thumb-img" });
      image.setAttribute("src", img.url);
      image.setAttribute("alt", thumbAlt);
      image.setAttribute("loading", "lazy");
      image.addEventListener("error", () => {
        thumb.empty();
        thumb.createSpan({ cls: "wbwc-image-thumb-fallback", text: "🖼" });
      });
      // 点击缩略图放大预览（预览失败也不影响勾选与下载）
      thumb.addEventListener("click", () => {
        new ImagePreviewModal(
          this.app,
          img.url,
          `第 ${i + 1} 张 / 共 ${this.images.length} 张：${thumbAlt}`
        ).open();
      });

      // 每行只保留缩略图 + 可编辑文件名输入框，不再显示「N. 图片 N」说明文字。
      // 文件名输入框：预填当前默认名（不含扩展名）。多图按出现顺序用 -1/-2…，
      // 笔记只有一张图时预填笔记名本身（无数字后缀）。
      // 用 textarea 并随内容自动增高：长名字默认就能看到全文，不必手动拖拽。
      const nameInput = row.createEl("textarea", { cls: "wbwc-image-name-input" });
      nameInput.value = defaultImageStem(
        img.url,
        this.noteName,
        this.maxNameLength,
        this.images.length === 1 ? 0 : i + 1
      );
      nameInput.setAttribute("rows", "2");
      nameInput.setAttribute("spellcheck", "false");
      nameInput.setAttribute("aria-label", `第 ${i + 1} 张图片的文件名`);
      // 文件名里不允许换行：拦截回车（视觉软换行由 textarea 自动处理）
      nameInput.addEventListener("keydown", (e: KeyboardEvent) => {
        if (e.key === "Enter") e.preventDefault();
      });
      // 随内容自动增高；用 rAF 避免输入时布局抖动
      // 用 Obsidian 的 setCssStyles（动态高度），避免直接赋值 .style 触发社区审核规则
      const autoGrow = () => {
        // Obsidian 给 HTMLElement 注入的 setCssStyles：动态高度用它，
        // 避免在代码里直接赋值内联样式触发社区审核规则
        const el = nameInput as HTMLElement & {
          setCssStyles: (s: Record<string, string>) => void;
        };
        el.setCssStyles({ height: "auto" });
        el.setCssStyles({ height: `${nameInput.scrollHeight || 0}px` });
      };
      nameInput.addEventListener("input", autoGrow);
      // Node 测试环境无 rAF，直接调用即可（桩元素 scrollHeight 为空，不影响断言）
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(autoGrow);
      } else {
        autoGrow();
      }
      this.nameInputs.push(nameInput);
    });
    allCb.addEventListener("change", () => {
      this.checks.forEach((cb) => {
        cb.checked = allCb.checked;
      });
    });

    const actions = contentEl.createDiv({
      cls: "wbwc-setting-row wbwc-image-actions",
    });
    const confirmBtn = actions.createEl("button", { text: "下载" });
    confirmBtn.addEventListener("click", () => {
      const selected = this.checks
        .map((cb, i) => (cb.checked ? i : -1))
        .filter((i) => i >= 0);
      this.close();
      if (!selected.length) {
        new Notice("未勾选任何图片，未下载");
        return;
      }
      // 只传勾选图片的名字修改，key 为图片序号
      const names = new Map<number, string>();
      selected.forEach((i) => names.set(i, this.nameInputs[i]?.value ?? ""));
      this.onSubmit(selected, names);
    });

    const cancelBtn = actions.createEl("button", { text: "取消" });
    cancelBtn.addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export default class ToutiaoClipperPlugin extends Plugin {
  settings!: ToutiaoClipperSettings;
  /** 安卓分享菜单注入器（入口 4） */
  private shareMenuInjector?: ShareMenuInjector;
  /** 图片长按菜单注入器（入口 5：笔记内图片「下载此图片」，桌面/安卓通用） */
  private imageContextMenuInjector?: ImageContextMenuInjector;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new ToutiaoClipperSettingTab(this.app, this));

    // 入口 1：左侧边栏 ribbon 按钮 —— 下载当前笔记中的图片（桌面与安卓均显示）
    this.addRibbonIcon("image-down", "WB Web Clipper: 下载当前笔记中的图片", () => {
      void this.downloadCurrentNoteImages();
    });

    // 入口 2：命令面板 / 快捷键 / 移动端快捷操作
    this.addCommand({
      id: "clip-from-input",
      name: "剪藏网页文章（输入链接）",
      callback: () => {
        new UrlInputModal(this.app, (url) => void this.runClip(url)).open();
      },
    });

    this.addCommand({
      id: "clip-from-clipboard",
      name: "剪藏网页文章（从剪贴板）",
      callback: async () => {
        try {
          const text = await navigator.clipboard.readText();
          if (!text || !isSupportedShare(text)) {
            new Notice("剪贴板中没有识别到网址链接");
            return;
          }
          await this.runClip(text);
        } catch {
          new Notice("读取剪贴板失败，请使用「输入链接」命令");
        }
      },
    });

    this.addCommand({
      id: "clip-current-note",
      name: "剪藏网页文章（从当前笔记）",
      checkCallback: (checking: boolean) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) {
          void (async () => {
            const content = await this.app.vault.read(file);
            if (!isSupportedShare(content)) {
              new Notice("当前笔记中没有识别到网址链接或头条口令");
              return;
            }
            try {
              const result = await clipToVault(this.app, this.settings, content, file);
              await this.finishClip(result);
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              new Notice(`网页剪藏失败：${msg}`);
            }
          })();
        }
        return true;
      },
    });

    this.addCommand({
      id: "download-current-note-images",
      name: "下载当前笔记中的图片",
      checkCallback: (checking: boolean) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) void this.downloadCurrentNoteImages();
        return true;
      },
    });

    // 桌面端辅助命令：借助内置网页浏览器自动获取知乎 Cookie 并写入设置
    this.addCommand({
      id: "fetch-zhihu-cookie",
      name: "知乎：获取 Cookie（电脑端，用于手机剪藏）",
      callback: async () => {
        await this.fetchZhihuCookie();
      },
    });

    // 入口 3：obsidian://toutiao-clip?url=... 协议
    this.registerObsidianProtocolHandler("toutiao-clip", async (params) => {
      const url = params.url || params.text || params.u;
      if (!url) {
        new Notice("缺少 url 参数");
        return;
      }
      await this.runClip(url);
    });

    // 入口 4：安卓系统分享弹窗中注入「保存到Obsidian笔记」与「保存到Obsidian笔记（下载图片）」菜单项。
    // 注意：不再监听 vault 的 create/modify 自动剪藏——那会在 Obsidian 打开/同步时
    // 对已有笔记反复触发、弹出大量失败通知。只有显式点击菜单或命令才处理。
    if (Platform.isMobile) {
      this.shareMenuInjector = new ShareMenuInjector(this.settings, (sharedText, downloadImages) => {
        void this.runClip(sharedText, downloadImages);
      });
      this.shareMenuInjector.start();
    }

    // 入口 5：笔记内图片长按/右键菜单「下载此图片」（桌面与安卓通用）。
    // 只在网络图（http(s)）时由注入器加项；点击后下载单张并替换笔记里的链接。
    this.imageContextMenuInjector = new ImageContextMenuInjector((url) => {
      void this.downloadTappedImage(url);
    });
    this.imageContextMenuInjector.start();
  }

  onunload(): void {
    this.shareMenuInjector?.stop();
    this.imageContextMenuInjector?.stop();
  }

  /** 通用剪藏入口 */
  private async runClip(input: string, downloadImages = false): Promise<void> {
    if (!isSupportedShare(input)) {
      new Notice("未识别到可剪藏的网址链接");
      return;
    }
    try {
      // 剪贴板只做定位锚点：用户先复制网页正文片段，剪藏时只保留该片段。
      // 标准 API 在用户手势内可用；安卓「隐藏分享菜单」自动剪藏非用户手势，
      // 由 readClipboardText 回退 Capacitor 原生读取。读不到/只有网址 → 保留全文。
      const clipRead = await readClipboardText();
      const clipboardText = isUrlOnlyClipboard(clipRead.text) ? "" : clipRead.text;
      const result = await clipToVault(
        this.app,
        this.settings,
        input,
        undefined,
        downloadImages,
        clipboardText
      );
      await this.finishClip(result);
      // 片段已按剪贴板锚点裁剪成笔记：移动端清空剪贴板，防止下次分享
      // 读到同一段残留文字、把全文又裁成相同片段（桌面端不动，避免打断复制粘贴）。
      // 未发生裁剪则不写；清空失败静默处理。
      if (result.narrowed && Platform.isMobile) {
        await writeClipboardText("");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      new Notice(`网页剪藏失败：${msg}`);
    }
  }

  /** 下载当前笔记中的网络图片（侧边栏按钮 + 命令共用）：先弹确认框，确认后才下载 */
  private async downloadCurrentNoteImages(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== "md") {
      new Notice("请先打开一篇 Markdown 笔记");
      return;
    }
    let content: string;
    try {
      content = await this.app.vault.read(file);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      new Notice(`读取笔记失败：${msg}`);
      return;
    }
    const images = findNoteImages(content);
    if (!images.length) {
      new Notice("当前笔记中没有可下载的网络图片");
      return;
    }
    new ImageDownloadModal(
      this.app,
      file.basename.replace(/\.md$/i, ""),
      images,
      this.settings.maxFilenameLength ?? 30,
      (indexes, names) => void this.performImageDownload(file, indexes, names)
    ).open();
  }

  /** 确认后执行下载：只处理弹窗中勾选的图片，并应用手工改名的文件名 */
  private async performImageDownload(
    file: TFile,
    indexes: number[],
    names?: Map<number, string>
  ): Promise<void> {
    // 图多、尺寸大时下载会持续较久：常驻一条进度通知，每下载完一张原地更新，
    // 避免用户以为卡死（同一条通知，不刷屏）；结束后 hide 常驻通知，另弹一条
    // 带默认超时的结果通知，既能看到汇总又会自动消失。
    const total = indexes.length;
    const progress = new Notice(`正在下载 ${total} 张图片，请稍候…`, 0);
    const setProgress = (text: string) => {
      if (typeof progress.setMessage === "function") progress.setMessage(text);
    };
    // 完成后关闭常驻进度条（桩无 hide 时静默跳过），结果用普通 Notice 自动消失
    const finishNotice = (text: string) => {
      const p = progress as Notice & { hide?: () => void };
      if (typeof p.hide === "function") p.hide();
      new Notice(text);
    };
    let failedNames: string[] = [];
    try {
      const count = await downloadImagesInNote(
        this.app,
        file,
        this.settings,
        indexes,
        names,
        (done, all, failed) => {
          failedNames = failed;
          setProgress(`正在下载 ${done}/${all} 张图片…`);
        }
      );
      const failed = indexes.length - count;
      let text =
        count > 0
          ? `已下载 ${count} 张图片到 Obsidian 附件目录`
          : "选中的图片下载失败，原外链已保留";
      if (failed > 0) {
        const list = failedNames.length
          ? `：${failedNames.join("、")}`
          : "";
        text += `，${failed} 张失败${list}（原外链已保留）`;
      }
      finishNotice(text);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      finishNotice(`下载图片失败：${msg}`);
    }
  }

  /** 长按图片菜单「下载此图片」：下载该网络图并替换笔记里的链接 */
  private async downloadTappedImage(url: string): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== "md") {
      new Notice("请先打开一篇 Markdown 笔记");
      return;
    }
    try {
      const ok = await downloadImageByUrl(this.app, file, url, this.settings);
      if (ok) {
        new Notice("已下载此图片到本地");
      } else {
        new Notice("笔记中未找到这张图片，或下载失败，原外链已保留");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      new Notice(`下载图片失败：${msg}`);
    }
  }

  /** 剪藏完成后的统一收尾：按设置打开新笔记 + 成功通知 */
  private async finishClip(result: ClipResult): Promise<void> {
    if (this.settings.openAfterClip) {
      try {
        const leaf = this.app.workspace.getLeaf(false);
        if (leaf) await leaf.openFile(result.file);
      } catch {
        // 打开失败不影响通知与已写入的笔记
      }
    }
    notifySuccess(this.settings, result.title, result.parseFailed, result.narrowed);
  }

  /**
   * 获取知乎 Cookie 并写入设置（命令与设置面板按钮共用）。
   * 返回成功写入的 Cookie 值，失败返回空串；界面提示统一在此处理。
   */
  async fetchZhihuCookie(): Promise<string> {
    // 先给即时反馈：内部轮询最长 60 秒，没有这条提示用户会以为命令没执行
    new Notice("正在获取知乎 z_c0，请在弹出的网页浏览器中登录知乎（最长约 1 分钟）…");
    try {
      const result = await fetchZhihuCookieViaWebviewer(this.app);
      if (result.ok && result.cookie) {
        this.settings.zhihuCookie = result.cookie;
        await this.saveSettings();
        new Notice(result.message);
        return result.cookie;
      }
      new Notice(result.message);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      console.error("获取知乎 Cookie 失败", err);
      new Notice(
        `获取知乎 z_c0 失败：${detail}。可改用 tools/zhihu_clip.py --export-cookie 导出后手动填入设置。`
      );
    }
    return "";
  }

  async loadSettings(): Promise<void> {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    migrateLegacySettings(this.settings);
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }
}

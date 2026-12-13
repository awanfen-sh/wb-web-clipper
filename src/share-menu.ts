/**
 * 安卓 Obsidian 分享菜单注入器。
 *
 * 参考 Share to Save 插件（chenxiccc/Obsidian-Share-to-Save）的实现：
 * Obsidian 手机端系统分享弹窗是挂在 body 下的 `div.menu`，包含
 * data-section="title" / "options" / "danger" 三段。用 MutationObserver 监听
 * body 子节点变化，识别弹窗后注入两个菜单项：
 *  - 「保存到Obsidian笔记」：普通剪藏（图片保留外链）
 *  - 「保存到Obsidian笔记（下载图片）」：强制下载正文图片到本地
 *
 * 开启「隐藏分享菜单」设置后，识别到文章链接时不再显示上述菜单，直接执行普通剪藏；
 * 识别不出文章时仍显示菜单，避免剥夺用户选择其它原生选项的机会。
 *
 * 关键兼容点（修正记录）：
 * - 元素类型判断用 Obsidian 扩展的 instanceOf()，旧版 Obsidian 中标准 instanceof
 *   无法跨 window/realm，会导致弹窗节点匹配失败、菜单永远不出现。
 * - 菜单项无条件注入（参考插件的「保存文字」按钮即如此），不再因标题区文本
 *   识别失败而跳过；识别放到点击后进行，不影响菜单可见性。
 *
 * 注意：这是 Obsidian 内部 DOM 结构，版本升级后可能变化；失效时其他入口仍可用。
 */

import { Notice, Platform, setIcon } from "obsidian";
import { isSupportedShare } from "./parser";
import type { ToutiaoClipperSettings } from "./settings";

/** 注入按钮的专属类名（用于防重复注入与卸载清理） */
const ACTION_CLASS = "toutiao-clipper-share-action";
/** 下载图片版本的专属类名 */
const ACTION_CLASS_IMAGES = "toutiao-clipper-share-action-images";

/** 两个菜单项标题 */
const ACTION_TITLE = "保存到Obsidian笔记";
const ACTION_TITLE_IMAGES = "保存到Obsidian笔记（下载图片）";

/**
 * Obsidian 的 Node 扩展了 instanceOf()，可跨 window 判断元素类型。
 * 保留标准 instanceof 作为兜底（新版 Obsidian 已支持跨 window）。
 */
function isHtmlElement(node: Node): node is HTMLElement {
  const extended = node as Node & { instanceOf?: (type: unknown) => boolean };
  if (typeof extended.instanceOf === "function") return extended.instanceOf(HTMLElement);
  return node instanceof HTMLElement;
}

export class ShareMenuInjector {
  private observer: MutationObserver | null = null;

  /**
   * @param settings 插件设置（引用实时读取，切换开关后无需重建注入器）
   * @param onClip 接收分享文本与「是否下载图片」，进入已有剪藏流程
   */
  constructor(
    private settings: Pick<ToutiaoClipperSettings, "hideShareMenu">,
    private onClip: (sharedText: string, downloadImages: boolean) => void
  ) {}

  start(): void {
    if (!Platform.isMobile) return;

    this.observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of Array.from(mutation.addedNodes)) {
          if (!isHtmlElement(node)) continue;
          // 参考插件用 body > div.menu；放宽到 body > .menu，兼容标签差异
          if (!node.matches("body > .menu")) continue;
          if (!this.isShareMenu(node)) continue;
          this.inject(node);
        }
      }
    });

    this.observer.observe(activeDocument.body, { childList: true, subtree: false });
    // 兜底：若弹窗在插件启动前已插入 DOM，立即补扫一次
    activeDocument.querySelectorAll("body > .menu").forEach((el) => {
      if (isHtmlElement(el) && this.isShareMenu(el)) this.inject(el);
    });
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    activeDocument.querySelectorAll(`.${ACTION_CLASS}, .${ACTION_CLASS_IMAGES}`).forEach((el) => el.remove());
  }

  /** 通过 data-section 三元组识别 Obsidian 的分享弹窗 */
  private isShareMenu(menu: HTMLElement): boolean {
    return (
      menu.parentElement === activeDocument.body &&
      menu.querySelector('[data-section="title"]') !== null &&
      menu.querySelector('[data-section="options"]') !== null &&
      menu.querySelector('[data-section="danger"]') !== null
    );
  }

  private inject(menu: HTMLElement): void {
    // 防重复注入（同一弹窗可能触发多次 mutation）
    if (menu.querySelector(`.${ACTION_CLASS}`)) return;

    const titleEl = menu.querySelector('[data-section="title"] .menu-item-title');
    const titleSection = menu.querySelector('[data-section="title"]');
    // 多级兜底取分享文本：优先标题项，其次整个标题区，最后整个弹窗文本。
    let sharedText = "";
    for (const candidate of [titleEl?.textContent, titleSection?.textContent, menu.textContent]) {
      const text = (candidate ?? "").trim();
      if (!text) continue;
      if (isSupportedShare(text)) {
        sharedText = text;
        break;
      }
      if (!sharedText) sharedText = text;
    }

    // 「隐藏分享菜单」开启且识别到文章链接：直接执行普通剪藏并隐藏菜单。
    // MutationObserver 回调在 DOM 插入后、下一帧绘制前运行，先隐藏再关闭菜单可避免闪现。
    // 识别不出文章时保留菜单，让用户仍可用「插入文本至文件」等原生选项。
    if (this.settings.hideShareMenu && isSupportedShare(sharedText)) {
      menu.className = `${menu.className || ""} wbwc-share-menu-hidden`.trim();
      this.dismiss(menu);
      this.onClip(sharedText, false);
      return;
    }

    const options = menu.querySelectorAll('.menu-item.tappable[data-section="options"]');
    if (options.length === 0) return;

    const makeButton = (className: string, title: string, icon: string, downloadImages: boolean) => {
      const button = activeDocument.createElement("div");
      button.className = `menu-item tappable ${className}`;
      button.setAttribute("data-section", "options");

      const iconEl = button.createEl("div", { cls: "menu-item-icon" });
      setIcon(iconEl, icon);

      const titleSpan = button.createEl("div", { cls: "menu-item-title" });
      titleSpan.setText(title);

      button.addEventListener("click", () => {
        this.dismiss(menu);
        if (!isSupportedShare(sharedText)) {
          new Notice("未从分享内容中识别到网址链接或正文文字，请改用「插入文本至文件」或命令面板");
          return;
        }
        this.onClip(sharedText, downloadImages);
      });
      return button;
    };

    const normal = makeButton(ACTION_CLASS, ACTION_TITLE, "link", false);
    const withImages = makeButton(ACTION_CLASS_IMAGES, ACTION_TITLE_IMAGES, "image", true);
    const anchor = options[options.length - 1] as HTMLElement;
    anchor.after(normal);
    normal.after(withImages);
  }

  /** 点击弹窗的取消项来关闭菜单，避免残留遮挡 */
  private dismiss(menu: HTMLElement): void {
    const cancel = menu.querySelector('[data-section="danger"]');
    if (cancel && isHtmlElement(cancel)) cancel.click();
  }
}

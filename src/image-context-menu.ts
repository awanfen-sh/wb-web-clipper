/**
 * 笔记内图片的「下载此图片」菜单注入器。
 *
 * 实现方式对齐 Sergei-Korneev/obsidian-local-images-plus：
 *   1) document 捕获阶段监听 contextmenu，记住被长按/右键的 <img> 的 http(s) src；
 *   2) 包装 Menu.prototype.showAtMouseEvent（showAtPosition 兜底），在菜单显示
 *      之前用 Obsidian 官方 Menu.addItem() API 加入「下载此图片」；
 *   3) 点击后把 src 交给回调，由 images.ts 下载并替换笔记里的链接。
 *
 * 不再依赖 Obsidian 内部菜单 DOM（body > .menu / data-section），
 * Obsidian 升级菜单结构也不会失效；桌面右键与安卓长按走同一通道。
 *
 * 注意：包装的是公开 Menu 原型的 show 方法，卸载时必须恢复原函数。
 */

import { Menu, Notice } from "obsidian";

/** 菜单项标题 */
const ACTION_TITLE = "下载此图片";
/** contextmenu 捕获到 URL 后，多久内的菜单算「这次长按弹的菜单」（毫秒） */
const CAPTURE_TTL = 4000;

type ShowFn = (this: Menu, ...args: unknown[]) => unknown;

/** 仅 http(s) 视为网络图片；本地 / 特殊协议一律返回 false */
export function isRemoteImageUrl(src: string): boolean {
  if (!src) return false;
  try {
    const url = new URL(src, "app://obsidian.md/");
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** 从 contextmenu 的事件目标里找到 <img>（安卓可能给的是子元素） */
function findImage(target: EventTarget | null): HTMLImageElement | null {
  if (!target) return null;
  const ImageCtor =
    typeof HTMLImageElement === "undefined" ? null : HTMLImageElement;
  if (ImageCtor && target instanceof ImageCtor) return target;
  const node = target as Node & { instanceOf?: (type: unknown) => boolean };
  if (ImageCtor && typeof node?.instanceOf === "function" && node.instanceOf(ImageCtor)) {
    return node as HTMLImageElement;
  }
  if (typeof (node as HTMLElement | undefined)?.closest !== "function") return null;
  return (node as HTMLElement).closest("img") as HTMLImageElement | null;
}

export class ImageContextMenuInjector {
  private onContextMenu: ((event: Event) => void) | null = null;
  /** 最近一次长按捕获到的网络图 URL 与时间戳 */
  private capturedUrl = "";
  private capturedAt = 0;
  /** 被包装的 Menu 原型方法，stop 时恢复 */
  private origShowAtMouseEvent: ShowFn | null = null;
  private origShowAtPosition: ShowFn | null = null;

  constructor(private onDownload: (url: string) => void) {}

  start(): void {
    // 捕获阶段先于 Obsidian 处理，确保 event.target 还是图片元素
    this.onContextMenu = (event: Event) => {
      this.capturedUrl = "";
      const img = findImage(event.target);
      if (!img) return;
      const src = img.getAttribute("src") || img.src || "";
      if (isRemoteImageUrl(src)) {
        this.capturedUrl = src;
        this.capturedAt = Date.now();
      }
      // 本地图：不记录，后续菜单不会加项
    };
    activeDocument.addEventListener("contextmenu", this.onContextMenu, true);

    // 图片 widget 自建菜单，不触发 workspace 的 editor-menu，
    // 只能在 Menu.show 之前把菜单项挂到这次弹出的 Menu 实例上。
    const plugin = this;
    const proto = Menu.prototype as unknown as Record<string, ShowFn>;

    const origMouse = proto.showAtMouseEvent;
    if (typeof origMouse === "function") {
      this.origShowAtMouseEvent = origMouse;
      proto.showAtMouseEvent = function (this: Menu, ...args: unknown[]) {
        plugin.injectIntoMenu(this);
        return origMouse.apply(this, args);
      };
    }

    // 部分移动端版本长按走 showAtPosition，同样兜底挂上
    const origPos = proto.showAtPosition;
    if (typeof origPos === "function") {
      this.origShowAtPosition = origPos;
      proto.showAtPosition = function (this: Menu, ...args: unknown[]) {
        plugin.injectIntoMenu(this);
        return origPos.apply(this, args);
      };
    }
  }

  stop(): void {
    if (this.onContextMenu) {
      activeDocument.removeEventListener("contextmenu", this.onContextMenu, true);
      this.onContextMenu = null;
    }
    const proto = Menu.prototype as unknown as Record<string, ShowFn>;
    if (this.origShowAtMouseEvent) {
      proto.showAtMouseEvent = this.origShowAtMouseEvent;
      this.origShowAtMouseEvent = null;
    }
    if (this.origShowAtPosition) {
      proto.showAtPosition = this.origShowAtPosition;
      this.origShowAtPosition = null;
    }
    this.capturedUrl = "";
    this.capturedAt = 0;
  }

  /** 只给「刚长按网络图后弹出的菜单」加项，避免污染普通文本菜单 */
  private injectIntoMenu(menu: Menu): void {
    const url = this.capturedUrl;
    this.capturedUrl = "";
    if (!url) return;
    if (Date.now() - this.capturedAt > CAPTURE_TTL) return;

    menu.addItem((item) => {
      item
        .setTitle(ACTION_TITLE)
        .setSection("image")
        .setIcon("image-down")
        .onClick(() => this.onDownload(url));
    });
  }
}

/** 下载单张图片时的用户提示文案（供 main.ts 统一调用） */
export function notifyImageDownloadFailure(): void {
  new Notice("这张图片下载失败，原外链已保留");
}

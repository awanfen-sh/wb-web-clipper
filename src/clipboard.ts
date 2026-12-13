/**
 * 剪贴板纯文本读取。
 *
 * 桌面 Electron 与安卓分享菜单点击都在用户手势栈内，navigator.clipboard.readText()
 * 可直接用；但开启「隐藏分享菜单」后剪藏由 MutationObserver 触发，不属于用户手势，
 * WebView 会拒绝该 API。此时回退到 Capacitor 原生桥接 Clipboard.read()——它走原生层，
 * 不受 WebView 用户手势限制。两条路都失败则传空串，调用方保留整篇，功能不受影响。
 */

export interface ClipboardReadResult {
  text: string;
  /** 读取来源，便于真机排查；none 表示两条路都失败 */
  source: "web" | "capacitor" | "none";
}

interface CapacitorClipboardPlugin {
  read?: () => Promise<{ value?: string; type?: string }>;
}

interface CapacitorGlobal {
  Plugins?: {
    Clipboard?: CapacitorClipboardPlugin;
  };
}

/** Obsidian 安卓版基于 Capacitor，原生插件挂在全局 Capacitor.Plugins 上 */
function getCapacitorClipboardRead(): (() => Promise<{ value?: string; type?: string }>) | null {
  try {
    const capacitor = (globalThis as typeof globalThis & { Capacitor?: CapacitorGlobal })
      .Capacitor;
    const plugin = capacitor?.Plugins?.Clipboard;
    if (plugin && typeof plugin.read === "function") {
      return () => plugin.read!.call(plugin);
    }
  } catch {
    // 桌面端没有该全局对象，属正常情况
  }
  return null;
}

/** 读取剪贴板文本：标准 API 优先，Capacitor 原生桥接兜底 */
export async function readClipboardText(): Promise<ClipboardReadResult> {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  if (nav?.clipboard && typeof nav.clipboard.readText === "function") {
    try {
      const text = await nav.clipboard.readText();
      if (typeof text === "string" && text.trim()) {
        return { text, source: "web" };
      }
    } catch {
      // 安卓非用户手势场景会拒绝，继续走原生桥接
    }
  }

  const read = getCapacitorClipboardRead();
  if (read) {
    try {
      const result = await read();
      if (typeof result?.value === "string" && result.value.trim()) {
        return { text: result.value, source: "capacitor" };
      }
    } catch {
      // 插件未打包或权限受限：按整篇剪藏处理
    }
  }

  return { text: "", source: "none" };
}

/**
 * 剪贴板里只有网址时不作为定位锚点：
 * 系统分享有时会把分享链接写回剪贴板，拿它去正文里找会误裁。
 */
export function isUrlOnlyClipboard(text: string): boolean {
  const value = (text || "").trim();
  if (!value) return false;
  return /^(?:https?:\/\/|obsidian:\/\/|www\.)[^\s]+$/i.test(value);
}

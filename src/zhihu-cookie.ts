import { App, Platform } from "obsidian";

/**
 * 桌面端借助 Obsidian 内置核心插件「网页浏览器 Web viewer」打开知乎页面，
 * 从真实 WebView 的会话中读取账号登录票据 z_c0，写回插件设置。
 *
 * 参考开源插件 zimya/zhihu_obsidian 的 login_service.ts 思路：
 * - 用 @electron/remote 拿到 webview 的 webContentsId → session.cookies
 * - __zse_ck 可能晚于页面加载写入，需短轮询等待
 *
 * 重要：这些属于 Obsidian 内部 API，安卓端没有 Electron / webviewer，
 * 全部路径都做能力探测并给出可读提示，绝不 throw 到 UI 层。
 */

const WEBVIEWER_PLUGIN_ID = "webviewer";
const WEBVIEWER_VIEW_TYPE = "webviewer";
const ZHIHU_TEST_URL = "https://www.zhihu.com/question/19550225";
const WAIT_TIMEOUT_MS = 60000;

type ElectronCookieLike = { name: string; value: string };
type WebviewLike = HTMLElement & {
  getWebContentsId?: () => number;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export interface CookieFetchResult {
  ok: boolean;
  cookie: string;
  message: string;
}

/**
 * 通过内置 Web viewer 获取知乎登录票据 z_c0。
 * 成功时 cookie 为可直接填入设置的 z_c0=... 字符串。
 * 若会话里没有 z_c0（未登录），回退读取旧 __zse_ck，保证老流程可用。
 */
export async function fetchZhihuCookieViaWebviewer(
  app: App
): Promise<CookieFetchResult> {
  if (Platform.isMobile) {
    return {
      ok: false,
      cookie: "",
      message:
        "自动获取知乎 Cookie 仅电脑端可用。请在电脑上用 tools/zhihu_clip.py --export-cookie 导出后，把值填入设置。",
    };
  }

  // 动态访问 @electron/remote：本插件无 electron 静态依赖（保持双平台兼容）
  const req = (
    window as unknown as { require?: (moduleName: string) => unknown }
  ).require;
  if (typeof req !== "function") {
    return {
      ok: false,
      cookie: "",
      message: "当前环境不支持读取浏览器 Cookie，请用桌面工具导出后填入设置。",
    };
  }
  let remote: {
    webContents?: {
      fromId?: (id: number) => {
        session?: {
          cookies?: {
            get?: (filter: { url: string }) => Promise<ElectronCookieLike[]>;
          };
        };
      } | undefined;
    };
  } | undefined;
  try {
    remote = req("@electron/remote") as typeof remote;
  } catch {
    return {
      ok: false,
      cookie: "",
      message: "无法加载 @electron/remote，请用桌面工具导出 Cookie 后填入设置。",
    };
  }
  const fromId = remote?.webContents?.fromId;
  if (typeof fromId !== "function") {
    return {
      ok: false,
      cookie: "",
      message: "当前 Obsidian 版本不支持读取网页浏览器会话，请用桌面工具导出 Cookie。",
    };
  }

  // 找到内置 webviewer 核心插件；未启用则引导用户开启
  const internalPlugins = (
    app as unknown as {
      internalPlugins?: {
        getPluginById?: (id: string) =>
          | { enabled?: boolean; instance?: { openUrl?: (url: string, newWindow: boolean, focus: boolean) => void } }
          | undefined;
      };
    }
  ).internalPlugins;
  const webviewer = internalPlugins?.getPluginById?.(WEBVIEWER_PLUGIN_ID);
  if (!webviewer?.enabled || !webviewer.instance?.openUrl) {
    return {
      ok: false,
      cookie: "",
      message:
        "请先在「设置 → 核心插件」中启用「网页浏览器 (Web viewer)」，再运行此命令。",
    };
  }

  const leavesBefore = new Set(
    app.workspace.getLeavesOfType(WEBVIEWER_VIEW_TYPE)
  );
  try {
    webviewer.instance.openUrl(ZHIHU_TEST_URL, true, true);
  } catch (err) {
    return {
      ok: false,
      cookie: "",
      message: `打开网页浏览器失败：${err instanceof Error ? err.message : String(err)}。请改用桌面工具导出 Cookie。`,
    };
  }

  // 等待新开出的 webviewer leaf。标记是否是本次新开的：只有新开的 leaf
  // 才能在结束时关闭；复用用户已有标签时关闭它会丢失用户正在看的页面。
  let leaf: import("obsidian").WorkspaceLeaf | undefined;
  let openedNewLeaf = false;
  const waitStart = Date.now();
  while (Date.now() - waitStart < WAIT_TIMEOUT_MS) {
    const leaves = app.workspace.getLeavesOfType(WEBVIEWER_VIEW_TYPE);
    const fresh = leaves.find((l) => !leavesBefore.has(l));
    if (fresh) {
      leaf = fresh;
      openedNewLeaf = true;
      break;
    }
    if (leaves.length) {
      leaf = leaves[leaves.length - 1]; // 复用已有标签：读取 Cookie 但不关闭
      break;
    }
    await sleep(100);
  }
  if (!leaf) {
    return {
      ok: false,
      cookie: "",
      message: "等待网页浏览器打开超时，请确认核心插件已启用。",
    };
  }

  try {
    // 等待 <webview> 元素与其 dom-ready
    let webviewEl: WebviewLike | undefined;
    const elStart = Date.now();
    while (Date.now() - elStart < WAIT_TIMEOUT_MS) {
      const view = (leaf as unknown as { view?: { containerEl?: HTMLElement } }).view;
      webviewEl = view?.containerEl?.querySelector<WebviewLike>("webview") || undefined;
      if (webviewEl) break;
      await sleep(100);
    }
    if (!webviewEl) {
      return {
        ok: false,
        cookie: "",
        message: "未找到网页浏览器内核元素，请重试或改用桌面工具导出。",
      };
    }
    const getId = webviewEl.getWebContentsId;
    if (typeof getId !== "function") {
      return {
        ok: false,
        cookie: "",
        message: "当前 Obsidian 版本无法读取网页浏览器会话，请用桌面工具导出。",
      };
    }
    // <webview> 刚插入 DOM 时 getWebContentsId() 会抛
    // "The WebView must be attached to the DOM and the dom-ready event emitted before this method can be called."
    // 这是时机未到、不是能力缺失：轮询重试直到 dom-ready，避免误判为失败。
    // 其它错误（如方法内部异常）仍立即返回，不做无意义等待。
    let webContentsId: number | undefined;
    let lastIdError = "";
    const idStart = Date.now();
    while (Date.now() - idStart < WAIT_TIMEOUT_MS) {
      try {
        webContentsId = getId.call(webviewEl);
        if (webContentsId) break;
      } catch (err) {
        lastIdError = err instanceof Error ? err.message : String(err);
        // 只有「尚未 dom-ready / 未附加到 DOM」这类时机错误才重试
        if (!/dom-ready|attached to the DOM/i.test(lastIdError)) {
          return {
            ok: false,
            cookie: "",
            message: `读取网页浏览器会话 ID 失败：${lastIdError}。请用桌面工具导出。`,
          };
        }
      }
      await sleep(100);
    }
    if (!webContentsId) {
      return {
        ok: false,
        cookie: "",
        message: lastIdError
          ? `等待网页浏览器就绪超时：${lastIdError}。请确认网页浏览器已正常打开知乎后重试，或改用桌面工具导出。`
          : "无法获取网页浏览器会话 ID，请用桌面工具导出。",
      };
    }

    // 轮询等待登录票据：z_c0 优先（账号登录态、跨设备可用），
    // 回退 __zse_ck（旧指纹签名流程）。Cookie 可能晚于页面加载事件写入。
    let sessionCookies:
      | { get?: (filter: { url: string }) => Promise<ElectronCookieLike[]> }
      | undefined;
    try {
      sessionCookies = fromId.call(remote!.webContents!, webContentsId)?.session?.cookies;
    } catch (err) {
      return {
        ok: false,
        cookie: "",
        message: `读取浏览器会话失败：${err instanceof Error ? err.message : String(err)}。请重试或改用桌面工具导出 Cookie。`,
      };
    }
    const getCookies = sessionCookies?.get;
    if (typeof getCookies !== "function") {
      return {
        ok: false,
        cookie: "",
        message: "当前 Obsidian 版本无法读取 Cookie，请用桌面工具导出。",
      };
    }
    const cookieStart = Date.now();
    while (Date.now() - cookieStart < WAIT_TIMEOUT_MS) {
      let cookies: ElectronCookieLike[] = [];
      try {
        cookies = await getCookies.call(sessionCookies, {
          url: "https://www.zhihu.com",
        });
      } catch {
        // 会话可能仍在初始化，继续轮询
      }
      const zc0 = cookies.find((c) => c.name === "z_c0" && c.value);
      if (zc0) {
        return {
          ok: true,
          cookie: `z_c0=${zc0.value}`,
          message: "已获取知乎 z_c0 登录票据并填入设置，可在手机上直接剪藏知乎了。",
        };
      }
      // 未登录时无 z_c0：回退旧 __zse_ck，保证老的指纹签名流程仍可用
      const zse = cookies.find((c) => c.name === "__zse_ck" && c.value);
      if (zse) {
        return {
          ok: true,
          cookie: `__zse_ck=${zse.value}`,
          message: "已获取知乎 Cookie（__zse_ck）并填入设置；如需跨设备稳定使用，请先在浏览器登录知乎后重新获取 z_c0。",
        };
      }
      await sleep(800);
    }
    return {
      ok: false,
      cookie: "",
      message:
        "未获取到 z_c0。请在弹出的网页浏览器里登录知乎后，重新运行此命令；或改用桌面工具导出。",
    };
  } finally {
    // 只关闭本次新开的标签；复用用户已有标签时保持原样
    if (openedNewLeaf) {
      try {
        leaf?.detach();
      } catch {
        // 忽略关闭失败
      }
    }
  }
}

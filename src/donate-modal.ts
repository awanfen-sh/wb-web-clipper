import { App, Modal, Platform } from "obsidian";
import { DONATE_IMAGE_DATA_URI } from "./donate-image-data";

/**
 * 收款码图片已内嵌为 base64 data URI（v1.0.8 起），不再依赖插件目录下的 donate.png。
 * 桌面与移动端均可直接作为 <img src>，完全离线、无外部文件依赖。
 * 保留 app / pluginId 可选参数以兼容旧调用点，参数不再使用。
 */
export function donateImageSrc(_app?: App, _pluginId?: string): string {
  return DONATE_IMAGE_DATA_URI;
}

const DONATE_BASENAME = "wb-web-clipper-donate";
const ANDROID_PICTURES_ROOT = "/storage/emulated/0/Pictures";

/**
 * 生成不覆盖已有文件的文件名：
 * wb-web-clipper-donate.jpg / wb-web-clipper-donate-1.jpg / ...
 */
export function buildQrFilename(index = 0): string {
  const n = Number.isFinite(index) && index > 0 ? Math.floor(index) : 0;
  return n === 0 ? `${DONATE_BASENAME}.jpg` : `${DONATE_BASENAME}-${n}.jpg`;
}

/** 从 data URI 中取出纯 base64 部分 */
function dataUriBase64(uri: string): string {
  const comma = uri.indexOf(",");
  return comma >= 0 ? uri.slice(comma + 1) : uri;
}

/** 把内嵌 data URI 解成字节，供校验与桌面下载使用 */
export function dataUriToBytes(uri: string): Uint8Array {
  const b64 = dataUriBase64(uri);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

interface CapacitorFsPlugin {
  stat(options: { path: string; directory?: string | null }): Promise<{ size?: number }>;
  writeFile(options: {
    path: string;
    data: string;
    directory?: string | null;
    encoding?: "base64";
    recursive?: boolean;
  }): Promise<{ uri?: string }>;
}

interface CapacitorLike {
  isPluginAvailable?: (name: string) => boolean;
  Plugins?: { Filesystem?: CapacitorFsPlugin };
}

function capacitorBridge(): CapacitorLike | null {
  const cap = (activeWindow as unknown as { Capacitor?: CapacitorLike }).Capacitor;
  return cap || null;
}

/**
 * 安卓端通过 Obsidian 内置的 Capacitor Filesystem 原生桥写入公共 Pictures 根目录。
 * 写法对齐已在 Obsidian 1.15.1/安卓真机验证的方案：用 directory 枚举 + 相对路径
 * （而非 directory:null + 绝对路径），依次尝试 EXTERNAL_STORAGE / EXTERNAL / DOCUMENTS，
 * 哪个枚举能把相对路径 "Pictures/<文件名>" 落到公共目录就用哪个。
 * 不创建子目录（相对路径仍以 Pictures/ 开头，落在 Pictures 根目录）。
 *
 * 保存前逐候选名 stat 判断：
 *   - 不存在 → 写入；
 *   - 已存在且 size 与本收款码字节数一致 → 视为「已经是这张图」，不再写，直接成功返回该路径；
 *   - 已存在但 size 不一致 → 同名但不是我们的图，换 -1 / -2 / ... 不覆盖。
 *
 * 关键：写完立即成功返回，不再 stat 读回校验大小——安卓 FUSE 写回缓存会让刚写入的
 * 文件短暂读成 0 字节，读回校验会把成功误判为失败。
 *
 * 失败时直接返回失败，由调用方给出明确提示，不写 vault。
 */
async function writeWithFs(
  fs: CapacitorFsPlugin,
  directory: string,
  relPath: string,
  base64: string
): Promise<boolean> {
  try {
    await fs.writeFile({
      path: relPath,
      data: base64,
      directory,
      recursive: true,
    });
    return true;
  } catch {
    return false;
  }
}

export async function saveDonateImageToAndroidPictures(): Promise<{
  ok: boolean;
  path?: string;
}> {
  const cap = capacitorBridge();
  const fs = cap?.Plugins?.Filesystem;
  if (!fs || typeof fs.stat !== "function" || typeof fs.writeFile !== "function") {
    return { ok: false };
  }
  if (cap?.isPluginAvailable && cap.isPluginAvailable("Filesystem") === false) {
    return { ok: false };
  }

  const uri = donateImageSrc();
  const base64 = dataUriBase64(uri);
  const expectedSize = dataUriToBytes(uri).byteLength;
  // 真机验证过的枚举顺序；相对路径统一为 Pictures/<文件名>，落在 Pictures 根目录
  const directories = ["EXTERNAL_STORAGE", "EXTERNAL", "DOCUMENTS"];

  for (const directory of directories) {
    for (let i = 0; i < 100; i++) {
      const filename = buildQrFilename(i);
      const relPath = `Pictures/${filename}`;
      try {
        const existing = await fs.stat({ path: relPath, directory });
        // 已存在：size 一致说明是我们自己的收款码，不再写，直接成功返回该路径；
        // size 不一致是同名但非我方文件，换下一个序号，绝不覆盖。
        if (typeof existing.size === "number" && existing.size === expectedSize) {
          return { ok: true, path: `${ANDROID_PICTURES_ROOT}/${filename}` };
        }
        continue;
      } catch {
        // 不存在，尝试写入
      }

      if (await writeWithFs(fs, directory, relPath, base64)) {
        return { ok: true, path: `${ANDROID_PICTURES_ROOT}/${filename}` };
      }
      // 该枚举写入失败：换下一个枚举重试（不同系统版本映射不同）
      break;
    }
  }
  return { ok: false };
}

/**
 * 桌面端通过 <a download> 触发浏览器下载。
 * 文件名与安卓端一致，由浏览器自行处理重名。
 */
function triggerDesktopSave(filename: string): boolean {
  try {
    const bytes = dataUriToBytes(donateImageSrc());
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "image/jpeg" });
    const url = URL.createObjectURL(blob);
    const doc = activeDocument;
    const a = doc.body.createEl("a");
    a.setAttribute("download", filename);
    a.setAttribute("href", url);
    a.click();
    a.remove();
    activeWindow.setTimeout(() => URL.revokeObjectURL(url), 15000);
    return true;
  } catch (_err) {
    return false;
  }
}

/** 屏幕正中的短提示，2.5 秒后自动消失 */
function showCenterMessage(text: string): void {
  try {
    const toast = activeDocument.body.createDiv({
      cls: "wbwc-center-toast",
      text,
    });
    activeWindow.setTimeout(() => toast.remove(), 2500);
  } catch (_err) {
    // 极端情况下 DOM 不可用，忽略提示，不影响保存动作
  }
}

/** 长按节流的默认窗口（毫秒） */
export const SAVE_THROTTLE_MS = 2000;
let lastSaveAt = 0;

/**
 * 节流判定纯函数：距上次保存不足 windowMs 时返回 true（应跳过本次）。
 * 移动端长按图片会同时派发 touchstart(550ms) 与原生 contextmenu，
 * 一次操作触发两次 saveAndNotify；用窗口把重复触发合并为一次，避免保存两张。
 */
export function shouldThrottleSave(
  now: number,
  last: number,
  windowMs: number = SAVE_THROTTLE_MS
): boolean {
  if (last <= 0) return false;
  return now - last < windowMs;
}

async function saveAndNotify(): Promise<void> {
  const now = Date.now();
  if (shouldThrottleSave(now, lastSaveAt)) return;
  lastSaveAt = now;
  if (Platform.isAndroidApp) {
    const result = await saveDonateImageToAndroidPictures();
    showCenterMessage(
      result.ok
        ? `已保存至相册：${result.path?.split("/").pop() || buildQrFilename()}`
        : "保存失败：无法写入 Pictures 目录，请检查文件权限"
    );
    return;
  }
  const filename = buildQrFilename();
  const ok = triggerDesktopSave(filename);
  showCenterMessage(
    ok ? `已保存：下载目录/${filename}` : "自动保存失败，请长按图片后手动保存"
  );
}

/** 安全绑定事件：测试桩元素可能未实现 addEventListener，缺方法时静默跳过 */
function on(el: HTMLElement, ev: string, fn: (e: Event) => void, opts?: unknown): void {
  if (typeof (el as { addEventListener?: unknown }).addEventListener === "function") {
    el.addEventListener(ev, fn, opts as AddEventListenerOptions);
  }
}

/** 绑定长按（移动端 touch）与右键（桌面 contextmenu）保存 */
function bindLongPress(img: HTMLElement): void {
  on(img, "contextmenu", (ev: Event) => {
    ev.preventDefault();
    void saveAndNotify();
  });

  let timer: number | undefined;
  on(img, "touchstart", () => {
    timer = activeWindow.setTimeout(() => {
      timer = undefined;
      void saveAndNotify();
    }, 550);
  });
  const cancel = (): void => {
    if (timer !== undefined) {
      activeWindow.clearTimeout(timer);
      timer = undefined;
    }
  };
  on(img, "touchend", cancel);
  on(img, "touchmove", cancel);
  on(img, "touchcancel", cancel);
}

/** 显示微信收款码的弹窗（设置面板「支持作者」按钮调用） */
export class DonateModal extends Modal {
  // 兼容旧调用点 new DonateModal(app, "wb-web-clipper")，pluginId 不再使用
  constructor(app: App, _pluginId?: string) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: "支持作者" });
    contentEl.createEl("p", {
      cls: "wbwc-setting-note",
      text: "如果这款插件对你有帮助，欢迎扫码支持。",
    });
    contentEl.createEl("p", {
      cls: "wbwc-setting-note",
      text: "长按图片保存到相册。微信扫描二维码即可识别。",
    });
    const box = contentEl.createDiv({ cls: "wbwc-donate-qr" });
    const img = box.createEl("img", { cls: "wbwc-donate-qr-img" });
    img.setAttribute("src", donateImageSrc());
    img.setAttribute("alt", "微信收款码（长按保存到相册）");
    bindLongPress(img);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

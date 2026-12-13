import { App, Modal } from "obsidian";
import { DONATE_IMAGE_DATA_URI } from "./donate-image-data";

/**
 * 收款码图片已内嵌为 base64 data URI（v1.0.8 起），不再依赖插件目录下的 donate.png。
 * 桌面与移动端均可直接作为 <img src>，完全离线、无外部文件依赖。
 * 保留 app / pluginId 可选参数以兼容旧调用点，参数不再使用。
 */
export function donateImageSrc(_app?: App, _pluginId?: string): string {
  return DONATE_IMAGE_DATA_URI;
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
      text: "如果这款插件对你有帮助，欢迎扫码支持。微信中长按二维码即可识别。",
    });
    const box = contentEl.createDiv({ cls: "wbwc-donate-qr" });
    const img = box.createEl("img", { cls: "wbwc-donate-qr-img" });
    img.setAttribute("src", donateImageSrc());
    img.setAttribute("alt", "微信收款码");
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

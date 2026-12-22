import { App, PluginSettingTab, Setting, type TextAreaComponent, type ToggleComponent } from "obsidian";
import type ToutiaoClipperPlugin from "../main";
import { DonateModal } from "./donate-modal";
import { extractZc0 } from "./zhihu";

export interface ToutiaoClipperSettings {
  /** 保存到库内的路径（相对库根，留空表示库根），可写多级如 归档/网页剪藏 */
  saveFolder: string;
  /** frontmatter 中 published / created 的时间格式 */
  timeFormat: string;
  /** 分享到 Obsidian 时是否自动执行「保存到Obsidian笔记」并隐藏内部菜单（默认关闭） */
  hideShareMenu: boolean;
  /** 隐藏分享菜单时，自动剪藏是否顺带把正文图片下载到本地（默认不勾选） */
  saveImages: boolean;
  /** 笔记名最大长度（字符数，不含扩展名），范围 10~120，默认 60（另有 180 字节硬上限）；图片名主体用完整笔记名，仅超 OS 字节上限才截短 */
  maxFilenameLength: number;
  /** 剪藏完成后是否把新笔记打开为当前笔记 */
  openAfterClip: boolean;
  /** 是否在保存目录后追加 -YYYY-MM（按剪藏当天，格式固定） */
  folderWithMonth: boolean;
  /** 是否写入 frontmatter */
  addFrontmatter: boolean;
  /** 成功时是否弹出通知 */
  showNotice: boolean;
  /**
   * 知乎登录票据 z_c0（浏览器登录后导出，安卓端复用）。
   * z_c0 是账号登录态、不绑设备指纹，可跨设备使用，是绕开新版安全验证的核心通道。
   * 可填裸值、z_c0=... 或整段 Cookie（自动挑出 z_c0）。
   */
  zhihuCookie: string;
}

export const DEFAULT_SETTINGS: ToutiaoClipperSettings = {
  saveFolder: "剪藏",
  timeFormat: "YYYY-MM-DD HH:mm",
  hideShareMenu: false,
  saveImages: false,
  maxFilenameLength: 60,
  openAfterClip: true,
  folderWithMonth: false,
  addFrontmatter: true,
  showNotice: true,
  zhihuCookie: "",
};

/**
 * 旧版本默认值迁移：仍保留旧默认值的配置改为新默认值；用户自定义值不动。
 */
export function migrateLegacySettings(settings: ToutiaoClipperSettings): void {
  if (settings.timeFormat === "YYYY-MM-DD  HH:mm") {
    settings.timeFormat = DEFAULT_SETTINGS.timeFormat;
  }
  if (typeof settings.zhihuCookie !== "string") settings.zhihuCookie = "";
  if (typeof settings.folderWithMonth !== "boolean") settings.folderWithMonth = false;
  if (typeof settings.hideShareMenu !== "boolean") settings.hideShareMenu = false;
  if (typeof settings.saveImages !== "boolean") settings.saveImages = false;
  // v0.0.27：旧字段 maxImageNameLength（默认 80）迁移到 maxFilenameLength
  // v0.0.35：默认值从 30 提到 50；仍保留用户自定义值，仅把旧默认 30 提升到新默认
  const legacy = (settings as unknown as { maxImageNameLength?: unknown }).maxImageNameLength;
  const raw = settings.maxFilenameLength ?? legacy;
  const maxLen = Number(raw);
  settings.maxFilenameLength =
    Number.isFinite(maxLen) && maxLen >= 10 && maxLen <= 120
      ? (maxLen === 30 ? DEFAULT_SETTINGS.maxFilenameLength : Math.floor(maxLen))
      : DEFAULT_SETTINGS.maxFilenameLength;
}

/**
 * 实际保存目录：开启「目录附带月份」时，在保存目录后追加 -YYYY-MM。
 * 月份按剪藏当天的北京时间（与 image 日期戳一致），格式固定，不提供额外配置。
 */
export function resolveSaveFolder(settings: ToutiaoClipperSettings, now = Date.now()): string {
  const base = (settings.saveFolder || "").replace(/^\/+|\/+$/g, "");
  if (!settings.folderWithMonth) return base;
  const d = new Date(now + 8 * 60 * 60 * 1000);
  const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return base ? `${base}-${month}` : month;
}

export class ToutiaoClipperSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: ToutiaoClipperPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    // 捐赠入口放在设置面板最上方：仅展示随插件包分发的微信收款码，不新增任何设置项
    new Setting(containerEl)
      .setName("支持作者")
      .setDesc("如果这款插件对你有帮助，欢迎扫码支持。仅需展示二维码，不影响任何剪藏功能。")
      .addButton((button) =>
        button
          .setButtonText("显示收款码")
          .onClick(() => {
            new DonateModal(this.plugin.app, "wb-web-clipper").open();
          })
      );

    new Setting(containerEl)
      .setName("保存目录")
      .setDesc(
        "库内路径，从库根目录开始写，支持多级，例如 归档/网页剪藏/文章；留空表示库根目录。目录不存在会自动创建。"
      )
      .addText((text) =>
        text
          .setPlaceholder("剪藏（或 归档/网页剪藏）")
          .setValue(this.plugin.settings.saveFolder)
          .onChange(async (v) => {
            this.plugin.settings.saveFolder = v.trim().replace(/^\/+|\/+$/g, "");
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("保存目录附带月份")
      .setDesc(
        "开启后在实际保存目录后追加 -YYYY-MM，例如「剪藏」变为「剪藏-2026-12」。月份按剪藏当天计算，格式固定。"
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.folderWithMonth).onChange(async (v) => {
          this.plugin.settings.folderWithMonth = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("时间格式")
      .setDesc("用于 published / created。可用占位符：YYYY MM DD ddd(周几) HH mm ss，例如 YYYY-MM-DD ddd HH:mm。")
      .addText((text) =>
        text
          .setPlaceholder("YYYY-MM-DD HH:mm")
          .setValue(this.plugin.settings.timeFormat)
          .onChange(async (v) => {
            this.plugin.settings.timeFormat = v || "YYYY-MM-DD HH:mm";
            await this.plugin.saveSettings();
          })
      );

    let imageToggle: ToggleComponent | null = null;

    new Setting(containerEl)
      .setName("隐藏分享菜单")
      .setDesc(
        "开启后，分享文章到 Obsidian 时直接执行「保存到Obsidian笔记」并隐藏内部菜单，少点一次；识别不出文章时仍显示菜单供手动选择。默认关闭。"
      )
      .addToggle((t) =>
        t.setValue(this.plugin.settings.hideShareMenu).onChange(async (v) => {
          this.plugin.settings.hideShareMenu = v;
          // 关闭时「保存笔记图片到本地」不可用：清掉残留值并置灰，避免旧配置悄悄生效
          if (!v) {
            this.plugin.settings.saveImages = false;
            imageToggle?.setValue(false);
          }
          imageToggle?.setDisabled(!v);
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("保存笔记图片到本地")
      .setDesc(
        "仅在「隐藏分享菜单」开启时可用。勾选后自动剪藏会同时把正文图片下载到 Obsidian 附件目录；默认不勾选。"
      )
      .addToggle((t) => {
        imageToggle = t;
        t.setValue(this.plugin.settings.saveImages)
          .setDisabled(!this.plugin.settings.hideShareMenu)
          .onChange(async (v) => {
            this.plugin.settings.saveImages = v;
            await this.plugin.saveSettings();
          });
      });

    new Setting(containerEl)
      .setName("笔记文件名最大长度")
      .setDesc(
        "笔记文件名的最大字符数（不含扩展名），范围 10~120，默认 60。中文、英文、数字、空格各按 1 个字符计；另受 180 字节硬上限约束：纯中文最多 60 字，纯英文可达 120 字，中英混排按 UTF-8 实际字节数计算，先到者生效。超长时以 ... 收尾，并补全截断处未闭合的成对符号。网址和邮箱整段删除；半角禁用标点（/ : * ? \" < > | 等）直接删除；书名号、括号、引号等成对符号首尾保留；emoji 和装饰符号删除；Windows 保留名自动加下划线。"
      )
      .addText((text) =>
        text
          .setPlaceholder("60")
          .setValue(String(this.plugin.settings.maxFilenameLength ?? 30))
          .onChange(async (v) => {
            const n = Number.parseInt(v, 10);
            this.plugin.settings.maxFilenameLength =
              Number.isFinite(n) && n >= 10 && n <= 120
                ? n
                : DEFAULT_SETTINGS.maxFilenameLength;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("剪藏后打开笔记")
      .setDesc("开启（默认）时，剪藏完成后自动把新笔记打开为当前笔记；关闭则保持当前界面不变。")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.openAfterClip).onChange(async (v) => {
          this.plugin.settings.openAfterClip = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("写入 frontmatter")
      .setDesc("在笔记顶部加入属性（author / published / created / source）。")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.addFrontmatter).onChange(async (v) => {
          this.plugin.settings.addFrontmatter = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("成功通知")
      .setDesc("剪藏完成后在右上角显示提示。")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.showNotice).onChange(async (v) => {
          this.plugin.settings.showNotice = v;
          await this.plugin.saveSettings();
        })
      );

    let cookieArea: TextAreaComponent | undefined;

    new Setting(containerEl)
      .setName("知乎 z_c0（可选，登录票据）")
      .setDesc(
        "剪藏知乎回答时，填入账号登录票据 z_c0 可稳定绕过安全验证（安卓端同样有效，不绑设备指纹）。" +
        "支持粘贴整段 Cookie，会自动挑出 z_c0。点「获取 Cookie」按钮（仅电脑端可用）可自动填入；" +
        "也可运行 tools/zhihu_clip.py --export-cookie 导出后粘贴，手机端把导出的值手动粘进来。" +
        "等同于账号登录态，请勿外泄。留空则走默认抓取通道。"
      )
      .addButton((button) =>
        button
          .setButtonText("获取 Cookie")
          .setCta()
          .onClick(async () => {
            const cookie = await this.plugin.fetchZhihuCookie();
            // 命令填入后设置面板不会自动重绘，手动同步多行输入框
            if (cookie && cookieArea) cookieArea.setValue(cookie);
          })
      );

    new Setting(containerEl)
      .setName("z_c0 内容")
      .setDesc("可粘贴 z_c0 裸值、z_c0=... 或整段 Cookie（自动挑出）。保存时自动提取并去掉首尾空白。")
      .addTextArea((text) => {
        cookieArea = text;
        text
          .setPlaceholder("2|1:0|10:...|4:z_c0|92:Mi4x...（可粘贴整段 Cookie）")
          .setValue(this.plugin.settings.zhihuCookie || "")
          .onChange(async (v) => {
            // 粘贴整段 Cookie 时自动挑出 z_c0
            const extracted = extractZc0(v);
            this.plugin.settings.zhihuCookie = extracted ? `z_c0=${extracted}` : v.trim();
            await this.plugin.saveSettings();
          });
        // Cookie 较长，多行显示方便查看与粘贴
        text.inputEl.rows = 5;
        text.inputEl.className = "wbwc-cookie-input";
      });
  }
}

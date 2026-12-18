/** 头条移动端 info 接口返回结构（仅声明插件用到的字段） */
/** 头条认证信息：图文接口返回对象，微头条接口返回 JSON 字符串 */
export type ToutiaoUserAuthInfo =
  | { auth_info?: string; other_auth?: Record<string, string> }
  | string;

export interface ToutiaoMediaUser {
  screen_name?: string;
  avatar_url?: string;
  id?: number | string;
  user_auth_info?: ToutiaoUserAuthInfo;
}

/** 微头条（weitoutiao）正文不在顶层 content，而在 thread.thread_base */
export interface ToutiaoThreadBase {
  content?: string;
  /** 富文本版本，段落用 <br> 分隔（优先使用） */
  rich_content?: string;
  title?: string;
  create_time?: number | string;
  share_url?: string;
  user?: {
    info?: {
      name?: string;
      screen_name?: string;
      user_auth_info?: ToutiaoUserAuthInfo;
    };
  };
  large_image_list?: Array<{ url?: string; uri?: string }>;
  image_count?: number;
}

export interface ToutiaoArticle {
  gid?: string;
  title?: string;
  content?: string;
  /** 部分文章正文存于这些字段（info 接口 content 为空时的兜底） */
  article_text?: string;
  abstract?: string;
  content_html?: string;
  publish_time?: number | string;
  source?: string;
  detail_source?: string;
  media_user?: ToutiaoMediaUser;
  url?: string;
  comment_count?: number;
  digg_count?: number;
  repost_count?: number;
  /** 微头条：正文、作者、时间均嵌套在此处 */
  thread?: { thread_base?: ToutiaoThreadBase };
  biz_tag?: string;
  show_content?: boolean;
}

export interface ToutiaoInfoResponse {
  data?: ToutiaoArticle;
  success?: boolean;
}

/** 解析后的剪藏结果 */
export interface ParsedArticle {
  id: string;
  title: string;
  markdown: string;
  author: string;
  sourceName: string;
  /** 原文发布时间（Unix 秒，0 表示未知）；输出时按用户设置的时间格式渲染 */
  publishedAt: number;
  sourceUrl: string;
  wordCount: number;
  /** 自动解析失败兜底：true 表示正文抓取失败，仅保存了分享的原始内容 */
  parseFailed?: boolean;
  /** 解析失败原因（写入笔记便于后续统计与改进） */
  parseError?: string;
}

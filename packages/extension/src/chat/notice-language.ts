import { uiText } from "./ui-messages.js";
import type { UiLocale } from "./locales.js";

const englishNotices: Record<string, string> = {
  "服务地址无效, 请检查后重试.": "Invalid server address. Check it and try again.",
  "无法读取或保存服务地址, 请重试.":
    "Cannot read or save the server address. Try again.",
  "无法打开服务网站, 请手动打开配置的聊天服务地址完成访问授权.":
    "Cannot open the service website. Open the configured chat server address to authorize access.",
  "无法打开聊天连接.": "Unable to open the chat connection.",
  "无效的聊天请求.": "Invalid chat request.",
  "无法读取服务地址, 请在选项中重新保存.":
    "Cannot read the server address. Save it again in Options.",
  "收到无效的聊天响应, 请重新打开侧栏.":
    "Invalid chat response. Reopen the side panel.",
  "聊天连接已断开.": "The chat connection was disconnected.",
  "连接已断开, 请重新打开侧栏.": "Connection lost. Reopen the side panel.",
  "无法确定当前浏览器窗口.": "Cannot identify the current browser window.",
  "无法确定浏览器窗口.": "Cannot identify the browser window.",
  "无法关闭侧栏.": "Unable to close the side panel.",
  "数据读取超时, 请重试.": "Loading timed out. Try again.",
  "无法读取附件.": "Unable to read the attachment.",
  "附件读取已取消.": "Attachment read canceled.",
  "Monkeys 未返回聊天数据流.": "Monkeys did not return a chat stream.",
  "无法遮挡截图中的敏感区域.": "Could not mask sensitive screenshot regions.",
  "Monkeys 返回了无效数据.": "Monkeys returned invalid data.",
  "请先登录 Monkeys.": "Sign in to Monkeys first.",
  "登录已过期, 请重新登录 Monkeys.": "Your session expired. Sign in to Monkeys again.",
  "当前服务尚未支持 MIE 登录, 请在选项中检查聊天服务地址.":
    "This server does not support MIE sign-in yet. Check the chat server address in Options.",
  "Monkeys 返回了无效的授权地址.": "Monkeys returned an invalid authorization address.",
  "本地登录状态无效, 请重新登录.": "The saved sign-in is invalid. Sign in again.",
  "登录授权已拒绝.": "Sign-in authorization was denied.",
  "登录授权已过期, 请重试.": "Sign-in authorization expired. Try again.",
  "登录已取消.": "Sign-in canceled.",
  "Monkeys 返回了错误的登录权限.": "Monkeys returned an invalid sign-in scope.",
  "当前无法发送消息.": "Cannot send a message right now.",
  "所选模型不可用, 请重新选择.":
    "The selected model is unavailable. Choose another model.",
  "所选推理强度不可用.": "The selected reasoning effort is unavailable.",
  "当前会员等级无法使用此模型或推理强度.":
    "Your membership does not include this model or reasoning effort.",
  "请先输入消息或添加附件.": "Enter a message or add a file first.",
  "附件尚未准备好.": "Attachments are not ready yet.",
  "当前无法添加更多附件.": "Cannot add more files right now.",
  "附件大小无效.": "Invalid attachment size.",
  "账号已退出.": "You have signed out.",
  "Monkeys 已中止此次生成.": "Monkeys aborted this response.",
  "Monkeys 生成失败.": "Monkeys could not generate a response.",
  "模型生成失败, 请查看已收到的回复后重试.":
    "The model failed. Check the received reply before trying again.",
  "本次生成已取消.": "Response canceled.",
  "Monkeys 执行失败.": "Monkeys could not complete the request.",
  "Monkeys 生成了无效的工具参数.": "Monkeys returned invalid tool arguments.",
  "已有对话正在生成.": "A response is already in progress.",
  "聊天连接意外中断, 回复尚未完成.":
    "The chat stream ended before the response finished.",
  "本轮浏览器操作已达到上限, 请继续发送消息.":
    "This turn reached its browser action limit. Send another message to continue.",
  "本地操作已中止, 暂时无法确认 Monkeys 已停止. 请再次点击停止以查询状态.":
    "Local actions stopped. Monkeys has not confirmed the stop yet. Press Stop again to check.",
  "聊天数据流超出大小限制.": "The chat stream exceeded the size limit.",
  "聊天数据流包含无效事件.": "The chat stream contained an invalid event.",
  "聊天事件超出大小限制.": "A chat event exceeded the size limit.",
  "聊天数据流意外中断.": "The chat stream ended unexpectedly.",
};

export function noticeText(text: string, locale: UiLocale): string {
  if (text === "已停止.") return uiText(locale, "stop");
  if (text === "文件不能为空, 单个文件不能超过 10 MB.")
    return uiText(locale, "fileSize");
  const fileLimit = /^最多添加 (\d+) 个附件\.$/.exec(text);
  if (fileLimit) return uiText(locale, "fileLimit", { max: Number(fileLimit[1]) });
  if (
    text === "请在新开的网页完成访问授权, 然后返回 MIE 重试登录." ||
    text === "请先在服务网站完成访问授权, 然后返回重试登录."
  ) {
    return uiText(locale, "accessRequired");
  }
  if (locale === "zh-CN") return text;
  if (englishNotices[text]) return englishNotices[text];
  return text
    .replace(/^无法连接 Monkeys: /, "Cannot connect to Monkeys: ")
    .replace(/^Monkeys 请求失败 \((\d+)\): /, "Monkeys request failed ($1): ");
}

// Outer messages on the group wire. The same cases exercise projection and the write boundary.
import type { RawWeiboMsg } from "@/server/weibo/normalize";

export const reactionCases = [
  ["plain", { content: "hello" }],
  ["long", { content: "文字".repeat(2000) }],
  ["link", { content: "https://example.org", url_objects: [{ info: { url_long: "https://example.org" } }] }],
  ["bare card", { url_objects: [{ url_ori: "https://t.cn/plain" }] }],
  ["post", { url_objects: [{ url_ori: "https://t.cn/post", status: { text: "post" } }] }],
  ["ordinary path", { url_objects: [{ object: { object: { url: "https://example.org/hongbao.weibo.com" } } }] }],
  ["different host", { url_objects: [{ object: { object: { url: "https://hongbao.weibo.com.example.org" } } }] }],
  ["share", { url_objects: [{ object: { object_type: "priMessage", object: { url: "https://example.org" } } }] }],
  ["reply", { content: "reply", source_msg_id: "8" }],
  ["mention", { content: "@member reply", annotations: { source_msg_id: "8" } }],
  ["reminder", { content: "@member reply", groupNotice: "特别提醒", source_msg: { id: "8", media_type: 1, fids: ["42"] } }],
  ["airborne", { content: "message", groupNotice: "空降通知" }],
  ["packet label", { content: "message", groupNotice: "红包通知" }],
  ["image", { media_type: 1, fids: ["42"] }],
  ["album", { media_type: 15, pic_infos: [{ original_pic: "https://wx1.sinaimg.cn/large/test.png" }] }],
  ["video", { media_type: 10, fids: ["42"], annotations: { video_pic_fid: "43" } }],
  ["file", { media_type: 5, fids: ["42"] }],
  ["gif", { media_type: 9, url_objects: [{ object: { object_type: "collection", pic_ids: ["abc"] } }] }],
] satisfies [string, RawWeiboMsg][];

export const excludedCases = [
  ["system", { sub_type: 101, content: "system" }],
  ["join", { type: 322, content: "welcome" }],
  ["packet", { media_type: 13, content: "packet" }],
  ["packet flag", { is_redenvelope: 1, content: "packet" }],
  ["packet link", { url_objects: [{ object: { object: { url: "https://hongbao.weibo.com/test" } } }] }],
  ["uppercase packet", { url_objects: [{ object: { object: { url: "https://HONGBAO.WEIBO.COM/example" } } }] }],
  ["target packet", { url_objects: [{ object: { object: { target_url: "https://HONGBAO.WEIBO.COM/test" } } }] }],
  ["unknown empty card", { url_objects: [{ object: { object_type: "unknown" } }] }],
  ["card12", { media_type: 17, content: "preview" }],
  ["withdrawn", { type: 344, content: "撤回了一条消息" }],
  ["empty", { content: "  " }],
] satisfies [string, RawWeiboMsg][];

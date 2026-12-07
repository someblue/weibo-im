import { describe, expect, it } from "vitest";
import { formatGroupReply, matchesQuote, splitGroupReply } from "@/domain/im/message-quote";
import { normalizeMessage } from "@/server/weibo/normalize";

describe("quoted messages", () => {
  it("matches an exact earlier source, respects authors and gives explicit IDs priority over text", () => {
    const source = { id: "9007199254740992", content: "hello", sender_screen_name: "Alex" };
    const reply = { id: "9007199254740993", quote: { text: "hello", sender: "Alex" } };
    expect(matchesQuote(reply, source)).toBe(true);
    expect(matchesQuote(reply, { ...source, sender_screen_name: "Bob" })).toBe(false);
    expect(matchesQuote(reply, { ...source, id: "9007199254740994" })).toBe(false);
    expect(matchesQuote(reply, { ...source, content: "hello world" })).toBe(false);
    expect(matchesQuote({ ...reply, quote: { ...reply.quote, id: "2" } }, source)).toBe(false);
    expect(matchesQuote({ ...reply, quote: { ...reply.quote, id: source.id } }, { ...source, content: "" })).toBe(true);
  });

  it("separates the native DM source from the reply and keeps exact string IDs", () => {
    const original = { id: "9007199254740993", sender_screen_name: "Alex", text: "Original" };
    const reply = normalizeMessage({ id: "41", text: "Reply", source_msg_id: original.id, source_msg: original });
    expect(reply.text).toBe("Reply");
    expect(reply.quote).toEqual({ id: original.id, sender: "Alex", text: "Original" });
  });

  it("reads both mobile and web group excerpts, including replies to a reply", () => {
    const mobile = "「original」\n- - - - - - - - - - - - - - -\n@Alex reply";
    expect(normalizeMessage({ gid: "1", content: mobile }).quote).toEqual({ sender: "", text: "original" });
    const quote = { id: "7", text: mobile, sender: "Alex" };
    const wire = formatGroupReply(quote, "next");
    expect(normalizeMessage({ gid: "1", content: wire, annotations: { source_msg_id: "7" } })).toMatchObject({ quote, content: "next" });
    expect(splitGroupReply("ordinary 「quoted」 text")).toBeUndefined();
  });
});

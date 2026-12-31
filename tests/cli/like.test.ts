import { expect, it } from "vitest";
import { runCli } from "@/cli/run";
import { capabilities } from "@/domain/accounts";
import { createTestContext, startMockServer } from "./helpers";

const command = ["like", "--key=group:30", "--message-id", "20", "--uid=5566"];
const path = "/api/cli/v2/like";
const receipt = {
  ok: true,
  uid: "5566",
  profile: null,
  conversationKey: "group:30",
  messageId: "20",
  reactions: [{ name: "good", selected: true, count: 1 }],
};

it("rejects invalid or duplicate targets before connecting", async () => {
  for (const args of [
    ["--key=dm:1", "--message-id=1"],
    ["--key=group:1", "--message-id=0"],
    ["--key=group:1", "--message-id=9223372036854775808"],
    [...command.slice(1), "--message-id=21"],
  ]) {
    expect(await runCli(["like", ...args], createTestContext().context)).toBe(2);
  }
});

it("requires the optional capability and never falls back to a desktop write", async () => {
  const app = await startMockServer({});
  try {
    const io = createTestContext();
    expect(await runCli(["--server", app.url, ...command], io.context)).toBe(3);
    expect(io.stderr()).toContain("CLI_INCOMPATIBLE");
    expect(app.requests.map((r) => r.pathname)).toEqual(["/api/desktop/health"]);
  } finally {
    await app.close();
  }
});

it.each([
  { json: { ...receipt, uid: "77" } },
  { json: { ...receipt, profile: "night" } },
  { json: receipt, headers: { "X-IM-Revision": "other" } },
  { json: { ...receipt, conversationKey: "group:31" } },
  { json: { ...receipt, messageId: "21" } },
  { json: { ...receipt, reactions: [] } },
  { body: Buffer.from("{") },
])("fails closed on ambiguous receipt %# without repeating the write", async (route) => {
  const app = await startMockServer(
    { [path]: route },
    {
      health: {
        json: {
          service: "weibo-im-desktop",
          cliProtocol: 2,
          instanceId: "instance",
          capabilities: [...capabilities, "like"],
        },
      },
    },
  );
  try {
    const io = createTestContext();
    expect(await runCli(["--server", app.url, ...command], io.context)).toBe(1);
    expect(io.stderr()).toMatch(/ACCOUNT_MISMATCH|LIKE_UNKNOWN/);
    expect(io.stdout()).toBe("");
    expect(app.requestsFor(path)).toHaveLength(1);
    expect(JSON.parse(app.requestsFor(path)[0].body.toString())).toEqual({
      conversationKey: "group:30",
      messageId: "20",
      selected: true,
    });
  } finally {
    await app.close();
  }
});

import { afterEach, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/weibo/read/route";

vi.mock("@/server/weibo/session", () => ({ getServerSession: () => ({ cookie: "synthetic", accountId: "test" }) }));
vi.mock("@/server/weibo/service", () => ({ markConversationRead: vi.fn().mockResolvedValue(undefined) }));
afterEach(() => vi.unstubAllEnvs());

test("desktop read accepts the authenticated public origin despite Next internal hostname", async () => {
  vi.stubEnv("WEIBO_DESKTOP_TOKEN", "test-token");
  vi.stubEnv("PORT", "43183");
  const request = new NextRequest("http://localhost:43183/api/weibo/read", {
    method: "POST", headers: { Origin: "http://127.0.0.1:43183", "Content-Type": "application/json" },
    body: JSON.stringify({ id: "101", isGroup: true }),
  });
  const response = await POST(request);
  expect(response.status).toBe(200);
  expect((await response.json()).ok).toBe(true);
});

test("desktop read does not trust a foreign Origin even if Next internal URL matches it", async () => {
  vi.stubEnv("WEIBO_DESKTOP_TOKEN", "test-token");
  vi.stubEnv("PORT", "43183");
  const request = new NextRequest("https://example.com/api/weibo/read", {
    method: "POST", headers: { Origin: "https://example.com", "Content-Type": "application/json" },
    body: JSON.stringify({ id: "101", isGroup: true }),
  });
  expect((await POST(request)).status).toBe(403);
});

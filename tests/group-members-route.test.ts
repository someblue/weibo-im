import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/weibo/group-members/route";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("keeps pinyin and names from a partial roster, excluding only self and missing profiles", async () => {
  vi.stubEnv("WEIBO_COOKIE", "test-session");
  vi.stubEnv("WEIBO_ACCOUNT_ID", "101");
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    expect(url.pathname).toBe("/webim/query_group.json");
    expect(url.searchParams.get("query_all_member")).toBe("1");
    return Response.json({ id: "77", member_count: 5, member_infos: [
      { uid: "101", screen_name: "自己" },
      { uid: "102", screen_name: "许宁", qp: "xuning", jp: "xn" },
      { uid: "103", screen_name: "许宁" },
      { uid: "104" },
    ] });
  });
  const result = await GET(new NextRequest("http://localhost/api/weibo/group-members?accountId=uid:101&id=77"));
  expect(await result.json()).toMatchObject({ truncated: true, members: [
    { id: "102", name: "许宁", qp: "xuning", jp: "xn" },
    { id: "103", name: "许宁" },
  ] });
});

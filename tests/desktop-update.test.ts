import { expect, it } from "vitest";
import { updateErrorMessage } from "@/components/im/DesktopUpdateControl";

it.each([
  ["check_timeout", "检查更新超时，请稍后重试"],
  ["check_configuration", "更新配置不可用"],
  ["check_failed", "暂时无法读取更新信息，请稍后重试"],
  ["请重新检查更新", "请重新检查更新"],
  ["下载、签名校验或安装失败，请重新检查更新", "下载、签名校验或安装失败，请重新检查更新"],
])("shows a short message for %s", (code, expected) => {
  expect(updateErrorMessage(code)).toBe(expected);
});

it("never echoes unexpected IPC errors", () => {
  const detail = "https://example.invalid/?token=secret";
  for (const error of [detail, new Error(detail), { message: detail }, null]) {
    expect(updateErrorMessage(error)).toBe("更新暂时不可用，请稍后重试");
  }
});

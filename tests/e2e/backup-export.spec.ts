import { expect, test } from "@playwright/test";
import { setupDeterministicMocks } from "./helpers/mock-network";

test("an export error stays visible until retry, then success shows the saved ZIP", async ({ page }) => {
  await setupDeterministicMocks(page);
  let attempts = 0;
  await page.route("**/api/backup", async (route) => {
    const action = route.request().postDataJSON()?.action;
    if (action === "export") attempts++;
    const status =
      action === "export"
        ? { phase: "exporting", label: "正在读取本账号的聊天记录" }
        : attempts === 1
          ? { phase: "error", label: "磁盘空间不足，请释放空间后重试" }
          : { phase: "done", label: "已保存到下载文件夹", filename: "fixture.zip" };
    await route.fulfill({ json: { id: "fixture-job", ...status } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "通知与系统偏好设置" }).click();
  await page.getByRole("button", { name: "导出备份" }).click();
  const start = page.getByRole("button", { name: "开始导出" });
  await start.click();
  await expect(page.getByRole("alert")).toContainText("磁盘空间不足");
  await expect(start).toHaveCount(0);
  await page.getByRole("button", { name: "返回重试" }).click();
  await start.click();
  await expect(page.getByText("fixture.zip", { exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
});

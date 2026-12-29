import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { saveDialog } from "@/server/file-download/save-dialog";

const launch = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile: launch }));

it.each(["choose", "replace"] as const)("activates the macOS helper before showing %s", async mode => {
  const events: string[] = [];
  const app = {
    setActivationPolicy(policy: number) { events.push(`policy:${policy}`); },
    get finishLaunching() { events.push("launch"); return undefined; },
    activateIgnoringOtherApps() { events.push("activate"); },
  };
  const modal = {
    addButtonWithTitle() {},
    get runModal() { events.push("modal"); return 0; },
  };
  launch.mockImplementationOnce((_file, args, options, callback) => {
    const stdout = runInNewContext(args.at(-1) + "\nrun()", {
      ObjC: { import() {}, unwrap: (value: unknown) => value },
      $: {
        NSProcessInfo: { processInfo: { environment: { objectForKey: (key: string) => options.env[key] } } },
        NSURL: { fileURLWithPath: (value: string) => ({ path: value }) },
        NSApplication: { sharedApplication: app },
        NSApplicationActivationPolicyAccessory: 1,
        NSSavePanel: { savePanel: modal },
        NSAlert: { alloc: { init: modal } },
      },
    });
    callback(null, { stdout });
  });
  const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  try {
    await expect(saveDialog(mode, "fixture.txt", "/测试 & files")).resolves.toBe(mode === "choose" ? null : false);
    if (mode === "choose") expect(modal).toMatchObject({
      directoryURL: { path: "/测试 & files" }, nameFieldStringValue: "fixture.txt",
    });
    expect(events).toEqual(["policy:1", "launch", "activate", "modal"]);
  } finally {
    platform.mockRestore();
  }
});

it("passes Windows InitialDirectory separately from the name and script", async () => {
  const folder = "D:\\测试 & files";
  const platform = vi.spyOn(process, "platform", "get").mockReturnValue("win32");
  vi.stubEnv("SystemRoot", "C:\\Windows");
  launch.mockImplementationOnce((_file, args, options, callback) => {
    expect(options.env).toMatchObject({ WEIBO_DIALOG_DIRECTORY: folder, WEIBO_DIALOG_VALUE: "fixture.txt" });
    const script = Buffer.from(args.at(-1), "base64").toString("utf16le");
    expect(script).toContain("$dialog.InitialDirectory = $env:WEIBO_DIALOG_DIRECTORY");
    expect(script).not.toContain(folder);
    callback(null, { stdout: "null" });
  });
  try {
    await expect(saveDialog("choose", "fixture.txt", folder)).resolves.toBeNull();
  } finally {
    platform.mockRestore();
    vi.unstubAllEnvs();
  }
});

import { describe, expect, it } from "vitest";
import { chooseNewerCodex } from "@/server/acp/codex-runtime";

describe("Codex runtime resolution", () => {
  const cli = { command: "/bin/codex", version: "0.153.4" };

  it("prefers a newer installed runtime for the same adapter", () => {
    const desktop = { command: "/Applications/ChatGPT.app/codex", version: "0.171.0-alpha.13.2" };
    expect(chooseNewerCodex("0.153.4", [cli, desktop])).toEqual(desktop);
  });

  it("retains the bundle if installed releases are older, identical, or unrecognized", () => {
    expect(chooseNewerCodex("0.153.4", [cli, { ...cli, version: "0.153.4-alpha.1" }, { ...cli, version: "unknown" }])).toBeUndefined();
  });

  it("orders prereleases numerically and prefers a stable build of the same release", () => {
    const older = { ...cli, version: "0.171.0-alpha.9" };
    const newer = { ...cli, version: "0.171.0-alpha.13.2" };
    const stable = { ...cli, version: "0.171.0" };
    expect(chooseNewerCodex("0.153.4", [older, newer])).toEqual(newer);
    expect(chooseNewerCodex("0.153.4", [stable, newer])).toEqual(stable);
  });
});

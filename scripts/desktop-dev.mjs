import { randomUUID } from "node:crypto";
import { run } from "@tauri-apps/cli";

// Tauri and beforeDevCommand inherit the same ephemeral secrets. Never persist them in .env.
process.env.WEIBO_DESKTOP_KEY = randomUUID();
process.env.WEIBO_SHELL_KEY = randomUUID();
await run(["dev", ...process.argv.slice(2)], "tauri");


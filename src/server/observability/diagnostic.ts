type Channel = "messages" | "contacts";
type Code = "SESSION_EXPIRED" | "SESSION_MISSING" | "TIMEOUT" | "NETWORK" | "PROTOCOL" | "OTHER";
type Duration = { downForSeconds: number; failedAttempts: number };
type Diagnostic =
  | { event: "agent_exited" | "template_missing" | "environment_fallback" | "quote_save_failed" }
  | { event: "backup_failed"; exporting: boolean; code: "invalid_field" | "full" | "denied" | "failed" }
  | { event: "upstream_down"; kind: Channel; code: Code }
  | ({ event: "upstream_still_down"; kind: Channel; code: Code } & Duration)
  | ({ event: "upstream_up"; kind: Channel } & Duration);

export function failureCode(code: string): Code {
  switch (code) {
    case "SESSION_EXPIRED": case "SESSION_MISSING": return code;
    case "UPSTREAM_TIMEOUT": return "TIMEOUT";
    case "UPSTREAM_ERROR": return "NETWORK";
    case "PROTOCOL_ERROR": return "PROTOCOL";
    default: return "OTHER";
  }
}

// The Rust pipe reader validates every field independently before writing.
export function emit(record: Diagnostic): void {
  try {
    if (!process.stdout.writableNeedDrain && !process.stdout.destroyed) {
      process.stdout.write("IM1 " + JSON.stringify(record) + "\n");
    }
  } catch {
    // Diagnostics must not turn a successful request into a failed one.
  }
}

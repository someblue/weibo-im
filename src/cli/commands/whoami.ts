import type { ContactsResponse, UpstreamStatus } from "@/types/api";
import { expectNoExtraPositionals, parseCommandArgs } from "../args";
import { connectToDesktop } from "../client";
import { shouldRenderJson, writeJson, type CliContext } from "../context";
import { EXIT_SUCCESS } from "../errors";
import { WHOAMI_HELP, WHOAMI_USAGE } from "../help";
import { normalizeUpstream, reportUpstream } from "../upstream";

interface WhoamiReport {
  ok: true;
  server: string;
  service: string;
  buildId: string;
  revision: string;
  uid: string;
  profile: string | null;
  name: string | null;
  sessionValid: boolean | null;
  upstream: UpstreamStatus;
}

export async function runWhoami(context: CliContext, argv: string[]): Promise<number> {
  const parsed = parseCommandArgs(argv, {}, WHOAMI_USAGE);
  if (parsed.helpRequested) {
    context.stdout(WHOAMI_HELP);
    return EXIT_SUCCESS;
  }
  expectNoExtraPositionals(parsed.positionals, 0, WHOAMI_USAGE);

  const { client, health } = await connectToDesktop(context, parsed.global.server);

  const response = await client.getJson<ContactsResponse & { name: string | null }>("contacts", {});
  const upstream = normalizeUpstream(response.upstream);
  const report: WhoamiReport = {
    ok: true,
    ...client.identity,
    name: response.name ?? null,
    server: client.baseUrl,
    service: health.service,
    buildId: health.buildId,
    revision: health.revision,
    sessionValid: upstream.status === "ok" ? true : null,
    upstream,
  };
  const exitCode = reportUpstream(context, upstream);
  if (shouldRenderJson(context, parsed.global)) {
    writeJson(context, report);
  } else {
    context.stdout(client.heading + renderWhoamiTable(report));
  }
  return exitCode;
}

function renderWhoamiTable(report: WhoamiReport): string {
  const lines = [
    "server        " + report.server,
    "service       " + report.service,
    "buildId       " + report.buildId,
    "revision      " + report.revision,
    "name          " + (report.name ?? "-"),
    "sessionValid  " + String(report.sessionValid),
    "upstream      " + report.upstream.status + describeUpstreamError(report.upstream),
  ];
  return lines.join("\n") + "\n";
}

function describeUpstreamError(upstream: UpstreamStatus): string {
  return upstream.error ? " (" + upstream.error.code + ")" : "";
}

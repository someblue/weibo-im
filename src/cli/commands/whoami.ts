import type { ContactsResponse, UpstreamStatus } from "@/types/api";
import { expectNoExtraPositionals, parseCommandArgs } from "../args";
import { ApiClient } from "../client";
import { shouldRenderJson, writeJson, type CliContext } from "../context";
import { resolveServer } from "../discovery";
import { EXIT_SESSION_EXPIRED, EXIT_SUCCESS, SessionExpiredError } from "../errors";
import { WHOAMI_HELP, WHOAMI_USAGE } from "../help";
import { isSessionExpired, normalizeUpstream, reportUpstream } from "../upstream";

interface WhoamiReport {
  ok: true;
  server: string;
  service: string;
  buildId: string;
  revision: string;
  accountId: string | null;
  persistent: boolean;
  sessionValid: boolean;
  upstream: UpstreamStatus;
}

/**
 * `whoami` is the diagnostic command, so it prints its report even when the session is
 * gone; the exit status still reports the failure so scripts can branch on it.
 */
export async function runWhoami(context: CliContext, argv: string[]): Promise<number> {
  const parsed = parseCommandArgs(argv, {}, WHOAMI_USAGE);
  if (parsed.helpRequested) {
    context.stdout(WHOAMI_HELP);
    return EXIT_SUCCESS;
  }
  expectNoExtraPositionals(parsed.positionals, 0, WHOAMI_USAGE);

  const { baseUrl } = resolveServer(context, parsed.global.server);
  const client = new ApiClient(baseUrl);
  const health = await client.probeHealth();

  let report: WhoamiReport;
  let exitCode = EXIT_SUCCESS;

  try {
    const response = await client.getJson<ContactsResponse>("/api/weibo/contacts", {});
    const upstream = normalizeUpstream(response.upstream);
    const accountId = typeof response.accountId === "string" ? response.accountId : null;
    report = {
      ok: true,
      server: baseUrl,
      service: health.service,
      buildId: health.buildId,
      revision: health.revision,
      accountId,
      persistent: accountId !== null && accountId.startsWith("uid:"),
      sessionValid: !isSessionExpired(upstream),
      upstream,
    };
    exitCode = reportUpstream(context, upstream);
  } catch (error: unknown) {
    if (!(error instanceof SessionExpiredError)) {
      throw error;
    }
    context.stderr("warning: " + error.message + "\n");
    report = {
      ok: true,
      server: baseUrl,
      service: health.service,
      buildId: health.buildId,
      revision: health.revision,
      accountId: null,
      persistent: false,
      sessionValid: false,
      upstream: {
        status: "unreachable",
        fetchedAt: null,
        error: { code: "SESSION_EXPIRED", message: error.message },
      },
    };
    exitCode = EXIT_SESSION_EXPIRED;
  }

  if (shouldRenderJson(context, parsed.global)) {
    writeJson(context, report);
  } else {
    context.stdout(renderWhoamiTable(report));
  }
  return exitCode;
}

function renderWhoamiTable(report: WhoamiReport): string {
  const lines = [
    "server        " + report.server,
    "service       " + report.service,
    "buildId       " + report.buildId,
    "revision      " + report.revision,
    "accountId     " + (report.accountId ?? "-"),
    "persistent    " + String(report.persistent),
    "sessionValid  " + String(report.sessionValid),
    "upstream      " + report.upstream.status + describeUpstreamError(report.upstream),
  ];
  return lines.join("\n") + "\n";
}

function describeUpstreamError(upstream: UpstreamStatus): string {
  return upstream.error ? " (" + upstream.error.code + ")" : "";
}

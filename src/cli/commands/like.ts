import {
  expectNoExtraPositionals,
  parseCommandArgs,
  parseConversationKeyArgument,
  requireStringOption,
} from "../args";
import { connectToDesktop } from "../client";
import { type CliContext, writeJson } from "../context";
import { EXIT_SUCCESS, UsageError } from "../errors";
import { LIKE_HELP, LIKE_USAGE } from "../help";

export async function runLike(context: CliContext, argv: string[]): Promise<number> {
  const parsed = parseCommandArgs(
    argv,
    {
      key: { type: "string" },
      "message-id": { type: "string" },
      remove: { type: "boolean" },
    },
    LIKE_USAGE,
  );
  if (parsed.helpRequested) {
    context.stdout(LIKE_HELP);
    return EXIT_SUCCESS;
  }
  expectNoExtraPositionals(parsed.positionals, 0, LIKE_USAGE);
  for (const flag of ["--key", "--message-id", "--remove"]) {
    if (argv.filter((arg) => arg.split("=")[0] === flag).length > 1)
      throw new UsageError("duplicate " + flag, LIKE_USAGE);
  }
  const key = parseConversationKeyArgument(requireStringOption(parsed.values, "key"), LIKE_USAGE);
  const mid = requireStringOption(parsed.values, "message-id");
  if (!key.isGroup || !mid || !/^[1-9]\d{0,18}$/.test(mid) || BigInt(mid) > BigInt("9223372036854775807"))
    throw new UsageError("expected a group key and message id", LIKE_USAGE);
  const { client } = await connectToDesktop(context, parsed.global.server, "like");
  writeJson(context, await client.like(key.key, mid, !parsed.values.remove));
  return EXIT_SUCCESS;
}

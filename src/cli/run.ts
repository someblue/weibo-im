import { runProfile } from "./commands/profile";
import { runAccounts, selectArgs } from "./commands/accounts";
import { runContacts } from "./commands/contacts";
import { runLike } from "./commands/like";
import { runImage } from "./commands/image";
import { runMessages } from "./commands/messages";
import { runSearch } from "./commands/search";
import { runSend } from "./commands/send";
import { runWatch } from "./commands/watch";
import { runWhoami } from "./commands/whoami";
import type { CliContext } from "./context";
import { CliError, EXIT_REQUEST_FAILED, EXIT_SUCCESS, EXIT_USAGE } from "./errors";
import { ROOT_HELP, ROOT_USAGE } from "./help";

type CommandHandler = (context: CliContext, argv: string[]) => Promise<number>;

const COMMANDS: Record<string, CommandHandler> = {
  accounts: runAccounts,
  profile: runProfile,
  whoami: runWhoami,
  contacts: runContacts,
  messages: runMessages,
  search: runSearch,
  watch: runWatch,
  image: runImage,
  send: runSend,
  like: runLike,
};

export const COMMAND_NAMES = Object.keys(COMMANDS);

/**
 * Single entry point for both the packaged binary and the tests. It never throws and never
 * touches the process: the caller decides what to do with the exit code.
 */
export async function runCli(argv: string[], context: CliContext): Promise<number> {
  try {
    return await dispatch(argv, context);
  } catch (error: unknown) {
    const exit=reportError(error, context);
    if(!context.isTty || argv.some(arg=>["--json","watch","send","like"].includes(arg))) {
      const code=error instanceof CliError && error.code || (exit===2?"INVALID_PARAMS":"REQUEST_FAILED");
      const message=error instanceof CliError?error.message:"请求失败，请核对服务状态。";
      context.stderr(JSON.stringify({ok:false,error:{code,message}})+"\n");
    }
    return exit;
  }
}

async function dispatch(argv: string[], context: CliContext): Promise<number> {
  const { leadingOptions, commandName, commandArgs } = splitCommandLine(argv);

  if (commandName === null) {
    if (leadingOptions.some((token) => token === "--help" || token === "-h")) {
      context.stdout(ROOT_HELP);
      return EXIT_SUCCESS;
    }
    context.stderr(ROOT_USAGE + "\nRun \"weibo-im --help\" for the list of commands.\n");
    return EXIT_USAGE;
  }
  if (commandName === "help") {
    context.stdout(ROOT_HELP);
    return EXIT_SUCCESS;
  }

  const handler = COMMANDS[commandName];
  if (handler === undefined) {
    const label = commandName.startsWith("-") ? "unknown option '" : "unknown command '";
    context.stderr(
      "weibo-im: " +
        label +
        commandName +
        "'. Expected one of: " +
        COMMAND_NAMES.join(", ") +
        "\n" +
        ROOT_USAGE +
        "\n"
    );
    return EXIT_USAGE;
  }

  const {selector,rest}=selectArgs(commandArgs);
  return handler({...context,selector}, [...leadingOptions, ...rest]);
}

interface SplitCommandLine {
  leadingOptions: string[];
  commandName: string | null;
  commandArgs: string[];
}

/**
 * Global options may precede the command, because `pnpm weibo-im <command>` expands to
 * `cli.cjs --server <url> <command>`. Only the known globals are consumed here; anything
 * else stops the scan and is reported as an unknown option.
 */
function splitCommandLine(argv: string[]): SplitCommandLine {
  const leadingOptions: string[] = [];
  let index = 0;

  while (index < argv.length) {
    const token = argv[index];
    if (!token.startsWith("-")) {
      break;
    }
    if (token === "--server" && index + 1 < argv.length) {
      leadingOptions.push(token, argv[index + 1]);
      index += 2;
      continue;
    }
    if (token.startsWith("--server=") || token === "--json" || token === "--help" || token === "-h") {
      leadingOptions.push(token);
      index += 1;
      continue;
    }
    break;
  }

  if (index >= argv.length) {
    return { leadingOptions, commandName: null, commandArgs: [] };
  }
  return {
    leadingOptions,
    commandName: argv[index],
    commandArgs: argv.slice(index + 1),
  };
}

function reportError(error: unknown, context: CliContext): number {
  if (error instanceof CliError) {
    context.stderr("weibo-im: " + (error.code?error.code+" ":"") + error.message + "\n");
    if (error.usage !== null) {
      context.stderr(error.usage + "\n");
    }
    return error.exitCode;
  }
  const message = error instanceof Error ? error.message : String(error);
  context.stderr("weibo-im: unexpected failure: " + message + "\n");
  return EXIT_REQUEST_FAILED;
}

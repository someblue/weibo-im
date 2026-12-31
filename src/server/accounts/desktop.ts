import { assertView, binding, desktopView, registry } from "./registry";
import { toErrorResponse } from "@/server/weibo/http";

/**
 * The proxy authenticates the window and stamps its view. Recheck when
 * dispatching, after any asynchronous body parsing via getServerSession,
 * and before committing data. CLI handlers already have a pinned binding.
 */
export function withDesktopView<Args extends unknown[], Result extends Response | Promise<Response>>(
  handler: (...args: Args) => Result,
) {
  return (...args: Args): Result | Response => {
    const request = args[0];
    const view = request instanceof Request && request.headers.get("x-im-desktop-view");
    if (!view || binding.getStore()) return handler(...args);
    try {
      return desktopView.run(view, () => {
        assertView();
        const row = registry().current();
        if (row?.login !== "signed_in") return handler(...args);
        const { uid, revision, generation } = row;
        return binding.run({ uid, revision, credentialGeneration: generation, desktop: true }, () =>
          handler(...args),
        );
      });
    } catch (error) {
      return toErrorResponse(error);
    }
  };
}

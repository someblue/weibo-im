import { favoritePreview } from "./favorite-preview";

// Keep a rate limit across a refreshed search or a quick close/reopen.
const cooldown = new Map<string, number>();

type Tile = {
  id: string;
  order: number;
  show: (url: string | null | undefined) => void;
  objectUrl?: string;
  task?: AbortController;
};

// An instance belongs to exactly one mounted gallery. No global queue can
// continue draining with credentials from a newly selected account.
export class GalleryPreviews {
  private observer?: IntersectionObserver;
  private tiles = new Map<Element, Tile>();
  private visible = new Set<Tile>();
  private waiting = new Set<Tile>();
  private failed = new Set<string>();
  private running = 0;
  private timer?: number;
  private nextStart = 0;

  constructor(
    private accountId: string,
    private conversationKey: string,
  ) {}

  watch(node: Element, tile: Tile) {
    this.tiles.set(node, tile);
    this.observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const item = this.tiles.get(entry.target);
          if (!item) continue;
          if (!entry.isIntersecting || !entry.intersectionRatio) {
            this.release(item);
            continue;
          }
          if (this.visible.has(item)) continue;
          this.visible.add(item);
          const cached = favoritePreview(this.accountId, this.conversationKey, item.id)?.image;
          if (cached) item.show(cached);
          else if (this.failed.has(item.id)) item.show(null);
          else if (!item.task) this.waiting.add(item);
        }
        this.pump();
      },
      { root: node.closest('[data-testid="search-scroll"]'), threshold: 0.001 },
    );
    this.observer.observe(node);
    return () => {
      this.observer?.unobserve(node);
      this.tiles.delete(node);
      this.release(tile);
      tile.task?.abort();
      if (!this.tiles.size) {
        this.observer?.disconnect();
        this.observer = undefined;
        window.clearTimeout(this.timer);
        this.timer = undefined;
      }
    };
  }

  private release(tile: Tile) {
    this.waiting.delete(tile);
    if (!this.visible.delete(tile)) return;
    if (tile.objectUrl) URL.revokeObjectURL(tile.objectUrl);
    tile.objectUrl = undefined;
    tile.show(undefined);
  }

  private pump() {
    if (!this.waiting.size || this.running >= 2 || this.timer !== undefined) return;
    const resume = () => Math.max(this.nextStart, cooldown.get(this.accountId) ?? 0);
    this.timer = window.setTimeout(
      () => {
        this.timer = undefined;
        if (Date.now() < resume()) {
          this.pump();
          return;
        }
        const [next] = [...this.waiting].sort((a, b) => a.order - b.order);
        if (!next) return;
        this.waiting.delete(next);
        this.running++;
        this.nextStart = Date.now() + 65;
        const task = (next.task = new AbortController());
        void this.fetchTile(next, task.signal).finally(() => {
          this.running--;
          next.task = undefined;
          this.pump();
        });
        this.pump();
      },
      Math.max(0, resume() - Date.now()),
    );
  }

  private async fetchTile(tile: Tile, signal: AbortSignal) {
    try {
      const response = await fetch("/api/weibo/search/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          accountId: this.accountId,
          conversationKey: this.conversationKey,
          messageId: tile.id,
        }),
      });
      if (response.status === 429) {
        cooldown.set(this.accountId, Date.now() + 30000);
        this.waiting.forEach((item) => item.show(null));
      }
      if (!response.ok || !response.headers.get("content-type")?.startsWith("image/"))
        throw new Error("No preview");
      const blob = await response.blob();
      if (signal.aborted || !this.visible.has(tile)) return;
      tile.objectUrl = URL.createObjectURL(blob);
      tile.show(tile.objectUrl);
    } catch {
      if (signal.aborted) return;
      this.failed.add(tile.id);
      if (this.visible.has(tile)) tile.show(null);
    }
  }
}

// Keep only small previews of media the chat has already decoded. Opening the list
// never fetches a remote URL, starts a player or reads a downloaded video.
type Preview = { image?: string; seconds?: number };
const previews = new Map<string, Preview>();
function remember(key: string, update: Preview) {
  const previous = previews.get(key);
  previews.delete(key);
  if (previews.size >= 160) previews.delete(previews.keys().next().value!);
  previews.set(key, { ...previous, ...update });
}
export function rememberDuration(key: string, seconds: number) {
  remember(key, { seconds: Math.ceil(seconds) });
}
export function rememberThumbnail(key: string, image: HTMLImageElement) {
  if (!image.naturalWidth || !image.naturalHeight || previews.get(key)?.image) return;
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 224 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    remember(key, { image: canvas.toDataURL("image/jpeg", 0.8) });
  } catch {
    /* A protected image may not permit local canvas readback. */
  }
}
export function favoritePreview(account: string, key: string, id: string) {
  return previews.get(JSON.stringify([account, key]) + "/" + id);
}

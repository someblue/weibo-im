export const MAX_FILE_BYTES = 100 * 1024 * 1024;
// The existing protocol groups size and content failures under PROTOCOL_ERROR.
export const FILE_TOO_LARGE_MESSAGE = "File is too large to download";

export type DownloadProgress =
  | { phase: "receiving"; received: number; total: number | null }
  | { phase: "saving" };

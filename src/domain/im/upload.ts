export type UploadKind = "image" | "file";

export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const IMAGE_ACCEPT = ".jpg,.jpeg,.png,.gif,.bmp,.tiff";

export function isSupportedImage(file: Pick<File, "name">): boolean {
  return /\.(?:jpe?g|png|gif|bmp|tiff)$/i.test(file.name);
}

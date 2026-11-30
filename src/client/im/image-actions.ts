async function clipboardImage(imageUrl: string): Promise<Blob> {
  const response = await fetch(`/api/avatar?url=${encodeURIComponent(imageUrl)}`);
  if (!response.ok) throw new Error("图片加载失败");
  const original = await response.blob();
  if (original.type === "image/png") return original;

  const source = URL.createObjectURL(original);
  const canvas = document.createElement("canvas");
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法复制这张图片");
    context.drawImage(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("图片转换失败")), "image/png");
    });
  } finally {
    canvas.width = canvas.height = 0;
    URL.revokeObjectURL(source);
  }
}

export async function copyMessageImage(imageUrl: string): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    throw new Error("当前窗口无法复制图片");
  }
  // WebKit requires write() inside the gesture, even when the image still needs decoding.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": clipboardImage(imageUrl) })]);
}

async function requestImageAction(imageUrl: string, action: "saveImage" | "openImage") {
  const response = await fetch("/api/file", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, url: imageUrl }),
  });
  const result = await response.json();
  if (!response.ok || result.ok !== true) {
    throw new Error(result.error?.message || (action === "saveImage" ? "图片保存失败" : "无法打开原图"));
  }
  return result;
}

export async function openOriginalMessageImage(imageUrl: string): Promise<void> {
  await requestImageAction(imageUrl, "openImage");
}

export async function saveMessageImage(imageUrl: string): Promise<string> {
  const result = await requestImageAction(imageUrl, "saveImage");
  if (typeof result.file?.filename !== "string") throw new Error("图片保存失败");
  return result.file.filename;
}

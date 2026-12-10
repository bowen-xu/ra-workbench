export const SAMPLE_PDF_URL = "/preview/sample.pdf";

export async function readSamplePdf(): Promise<Uint8Array> {
  const response = await fetch(SAMPLE_PDF_URL);
  if (!response.ok) throw new Error("预览 PDF 静态样本无法加载");
  return new Uint8Array(await response.arrayBuffer());
}

export async function hashPreviewBytes(content: string | Uint8Array): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", typeof content === "string" ? new TextEncoder().encode(content) : Uint8Array.from(content));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

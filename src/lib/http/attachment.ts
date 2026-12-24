/**
 * Content-Disposition for a download the person asked for.
 * The filename is data (a path segment from the computer or an upload).
 * Quotes, backslashes and control characters would break out of the
 * quoted parameter, so they never reach the header.
 */
export function attachmentDisposition(filename: string) {
  const cleaned = filename
    .replace(/[\u0000-\u001f"\\]/g, "")
    .replace(/[^\p{L}\p{N}._ ()+-]/gu, "_")
    .replace(/^\.+/, "")
    .slice(0, 120);
  const name = cleaned || "datei";
  // A header holds Latin-1 only: other scripts travel in filename* alone.
  const plain = name.replace(/[^\x20-\x7e\xa0-\xff]/g, "_");
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

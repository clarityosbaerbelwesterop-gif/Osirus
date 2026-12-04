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
  return `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

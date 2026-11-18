/** A PC Drop pairing link, or null. Only http(s) links to `/r/<room>` are followed. */
export function pairingUrl(text: string): URL | null {
  try {
    const url = new URL(text.trim());
    if ((url.protocol === "https:" || url.protocol === "http:") && /^\/r\/[0-9a-f]{32}\/?$/i.test(url.pathname)) return url;
  } catch {
    /* not a URL */
  }
  return null;
}

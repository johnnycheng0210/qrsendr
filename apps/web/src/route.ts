/** `/` is the PC (receiver); `/r/<roomId>` is the phone (sender) from the QR code. */
export function route(pathname: string): { page: "receiver" } | { page: "sender"; roomId: string } | { page: "lab" } | { page: "privacy" } | { page: "not-found" } {
  if (pathname === "/" || pathname === "/index.html") return { page: "receiver" };
  if (pathname === "/lab") return { page: "lab" };
  if (pathname === "/privacy") return { page: "privacy" };
  const match = /^\/r\/([0-9a-f]{32})\/?$/i.exec(pathname);
  if (match) return { page: "sender", roomId: match[1]!.toLowerCase() };
  return { page: "not-found" };
}

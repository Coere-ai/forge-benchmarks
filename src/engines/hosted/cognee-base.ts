/** The workspace's address, only on cognee.ai: the key must never go anywhere else. Null when it is not one. */
export function cogneeBase(raw: string | undefined): string | null {
  try {
    const u = new URL((raw ?? "").trim());
    return u.protocol === "https:" && u.hostname.endsWith(".cognee.ai") && !u.port && !u.username ? `https://${u.hostname}` : null;
  } catch {
    return null;
  }
}

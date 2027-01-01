const RECOVERY_KEY = "typecraft:module-recovery";
const RETRY_WINDOW_MS = 60_000;

/** Request a fresh document without dropping the current route, search or hash. */
export function moduleRecoveryUrl(href: string, now = Date.now()): string {
  const url = new URL(href);
  url.searchParams.set("_typecraft_reload", String(now));
  return url.href;
}

/** Safari, Chromium and Firefox use different messages for a failed lazy import. */
export function isModuleLoadError(error: unknown): boolean {
  // React can wrap the actual import failure in a concurrent-rendering error.
  // Follow causes without looping on malformed/circular error objects.
  const seen = new Set<unknown>();
  let current = error;
  while (current != null && !seen.has(current)) {
    seen.add(current);
    const message = typeof current === "string" ? current
      : typeof current === "object" && "message" in current && typeof current.message === "string" ? current.message : "";
    if (/importing a module script failed|failed to fetch dynamically imported module|error loading dynamically imported module|failed to load module script|loading chunk .+ failed/i.test(message)) return true;
    current = typeof current === "object" && "cause" in current ? current.cause : undefined;
  }
  return false;
}

/** At most one reload per minute; unavailable storage must never cause a reload loop. */
export function reserveModuleReload(error: unknown, storage: Pick<Storage, "getItem" | "setItem">, now = Date.now()): boolean {
  if (!isModuleLoadError(error)) return false;
  try {
    const previous = storage.getItem(RECOVERY_KEY);
    if (previous !== null) {
      const timestamp = Number(previous);
      if (Number.isFinite(timestamp) && now - timestamp < RETRY_WINDOW_MS) return false;
    }
    storage.setItem(RECOVERY_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}
/**
 * When to ask a signed-in person to add the Aceva browser companion. A web page cannot install an extension (browsers do
 * not allow it), so the most Aceva can do by itself is ask, with a link to the store page. On company computers IT can
 * make Chrome install it without asking (browser-extension/rollout/force-install.ps1); then nobody sees the question.
 */

/** Only the browsers' own extension stores: a wrong setting can never send people anywhere else. */
const STORE_HOSTS = new Set(["chromewebstore.google.com", "microsoftedge.microsoft.com"]);

/** The store page from the setting, or null when it is not set or is not an extension store address. */
export function companionStoreUrl(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && STORE_HOSTS.has(url.hostname) && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The browser the companion works in, or null: it needs Chrome or Edge (or another Chromium) on a computer. */
export function companionBrowser(userAgent: string): "Chrome" | "Edge" | null {
  if (/Mobile|Android|iPhone|iPad|iPod|CriOS|EdgiOS|EdgA\//.test(userAgent)) return null;
  if (/OPR\/|SamsungBrowser|YaBrowser/.test(userAgent)) return null;
  if (!/Chrome\/\d+/.test(userAgent)) return null; // Firefox and Safari
  return /Edg\/\d+/.test(userAgent) ? "Edge" : "Chrome";
}

/** How long an installed companion has to answer after sign-in before it counts as not installed. */
export const COMPANION_WAIT_MS = 4_000;

/**
 * The pure rules of the Aceva browser companion (no browser calls, so they can be tested with plain Node).
 *
 * The companion reports ONE thing: the host name of the website that is in front ("github.com"). Never the page address,
 * its title, its content, or anything typed. When no ordinary website is in front it reports null.
 */

/** The same rule as the server's site host: letters, digits, dots and dashes. Anything else is not reported. */
const HOST = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The host name to report for a page address, or null when it is not an ordinary website (a browser page such as the new
 * tab page or settings, a file, an extension page, or an address with no usable host name).
 */
export function siteOf(address) {
  let url;
  try {
    url = new URL(String(address ?? ''));
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return host.length > 0 && host.length <= 253 && HOST.test(host) ? host : null;
}

/**
 * What is in front right now, from what the browser says about its focused window and that window's active tab.
 * Returns the host name, or null when another app is in front, the window is a private (incognito) window, or the
 * active tab is not an ordinary website.
 */
export function frontSite({ windowFocused, windowIncognito, tabIncognito, tabUrl }) {
  if (!windowFocused || windowIncognito || tabIncognito) return null;
  return siteOf(tabUrl);
}

/** The same rule as the server's program name: letters, digits, spaces and a few marks. A path, an address or a window title never fits. */
const APP_NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,_+()&'-]*$/u;

/**
 * The program name to report, or null when the value is not a plain program name (so that something unexpected from the
 * Windows helper, such as a path or a title, is dropped instead of being sent on).
 */
export function appNameOf(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name.length >= 1 && name.length <= 60 && APP_NAME.test(name) ? name : null;
}

/**
 * A window title from the Windows helper, kept only as plain text of a sensible length (control characters become spaces).
 * The helper has already hidden emails, links and long numbers and left browsers and password managers without a title, and
 * the server cleans every title again: this only keeps anything odd from travelling on.
 */
export function windowTitleOf(value) {
  if (typeof value !== 'string') return null;
  const title = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
  return title.length ? title : null;
}

/** A quick look at another site is not reported: a site must stay in front this long (milliseconds) before it is sent. */
export const SETTLE_MS = 4000;

/**
 * The work tools whose use counts as working although nothing is touched inside Aceva: Salesforce, HubSpot, Apollo, private
 * mail, Visual Studio and VS Code, GitHub and Claude. A website counts with all its sub-addresses; a program by its name.
 */
export const WORK_SITES = ['salesforce.com', 'force.com', 'salesforce-setup.com', 'my.site.com', 'hubspot.com', 'apollo.io', 'privateemail.com', 'privatemail.com', 'github.com', 'github.dev', 'vscode.dev', 'visualstudio.com', 'claude.ai', 'claude.com'];
const WORK_APPS = /^(visual studio code|microsoft visual studio|visual studio|github desktop|claude|microsoft outlook|outlook|thunderbird|mozilla thunderbird)\b/i;

export function isWorkSite(host) {
  return typeof host === 'string' && WORK_SITES.some((site) => host === site || host.endsWith(`.${site}`));
}

export function isWorkApp(app) {
  return typeof app === 'string' && WORK_APPS.test(app);
}

/** How long without any mouse or keyboard use, anywhere on the computer, before a work tool in front stops counting (seconds). */
export const WORK_IDLE_SECONDS = 300;

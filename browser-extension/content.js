/**
 * Aceva browser companion: runs only on the Aceva site addresses listed in manifest.json.
 *
 * It is a go-between: it passes the host name of the website in front from the background worker to the Aceva page, and the
 * page's "I took it" answer back. It reads nothing from the page and changes nothing in it.
 *
 *   page -> here   { source: "aceva-app", type: "ready" | "ack" }
 *   here -> page   { source: "aceva-companion", type: "hello" | "site" | "app" | "helper" | "working" | "ping", ... }
 */
(() => {
  const ORIGIN = window.location.origin;
  const VERSION = chrome.runtime.getManifest().version;
  /** Messages waiting for the page's "ack": id -> done(delivered). */
  const waiting = new Map();

  const post = (data) => window.postMessage({ source: 'aceva-companion', ...data }, ORIGIN);

  /** Say hello and give the page the site in front right now. Heard only if the signed-in app is already listening. */
  function announce() {
    try {
      chrome.runtime
        .sendMessage({ type: 'snapshot' })
        .then((reply) => {
          post({ type: 'hello', version: VERSION });
          post({ type: 'site', host: reply && typeof reply.host === 'string' ? reply.host : null });
          post({ type: 'helper', on: Boolean(reply && reply.helper) });
        })
        .catch(() => undefined);
    } catch {
      // the extension was reloaded or removed while this page stayed open
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== ORIGIN) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.source !== 'aceva-app') return;

    if (data.type === 'ack' && typeof data.id === 'string' && waiting.has(data.id)) {
      waiting.get(data.id)(true);
      return;
    }
    if (data.type === 'ready') announce(); // a signed-in Aceva page opened (or re-opened) and is listening
  });

  // The page may have started listening before this script loaded (its "ready" would be lost), so announce once now too.
  announce();

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === 'helper') {
      // Whether the Windows helper is connected: no answer is needed from the page.
      post({ type: 'helper', on: Boolean(message.on) });
      sendResponse({ delivered: true });
      return false;
    }
    if (message && message.type === 'working') {
      // A work tool is in front and the computer is in use: no answer is needed from the page.
      post({ type: 'working' });
      sendResponse({ delivered: true });
      return false;
    }
    if (!message || (message.type !== 'site' && message.type !== 'app' && message.type !== 'ping') || typeof message.id !== 'string') return false;
    const id = message.id;
    const timeout = setTimeout(() => {
      waiting.delete(id);
      sendResponse({ delivered: false }); // this page did not answer: it is not signed in
    }, 700);
    waiting.set(id, (delivered) => {
      clearTimeout(timeout);
      waiting.delete(id);
      sendResponse({ delivered });
    });
    if (message.type === 'site') post({ type: 'site', id, host: message.host === null ? null : String(message.host) });
    else if (message.type === 'app') post({ type: 'app', id, app: message.app === null ? null : String(message.app), ...(typeof message.title === 'string' && message.title ? { title: message.title } : {}) });
    else post({ type: 'ping', id });
    return true; // the answer comes later
  });
})();

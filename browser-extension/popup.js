// The toolbar popup: is a signed-in Aceva tab connected, and what would be reported right now.
const dot = document.getElementById('dot');
const state = document.getElementById('state');
const site = document.getElementById('site');
const helper = document.getElementById('helper');

chrome.runtime
  .sendMessage({ type: 'status' })
  .then((reply) => {
    const connected = Boolean(reply && reply.connected);
    dot.className = `dot ${connected ? 'on' : 'off'}`;
    state.textContent = connected ? 'Connected to your Aceva tab: reporting the site in front.' : 'No signed-in Aceva tab found: nothing is being sent.';
    site.textContent = reply && typeof reply.host === 'string' ? reply.host : 'another app or a browser page (not reported by name)';
    helper.textContent =
      reply && reply.helper
        ? `connected. Program in front: ${typeof reply.app === 'string' ? reply.app : 'none'}${typeof reply.title === 'string' ? ` (window title: ${reply.title})` : ''}`
        : 'not installed, so only websites are reported (see windows-helper/ in the extension folder)';
  })
  .catch(() => {
    state.textContent = 'The companion is not running. Reload the extension.';
    site.textContent = '—';
    helper.textContent = '—';
  });

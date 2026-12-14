// Loaded before the API and the website (node --require). systemd opens their ports and keeps them open while they
// restart, so a visitor who arrives during a restart waits a few seconds instead of getting "502 Bad Gateway".
'use strict';
const net = require('node:net');

const port = Number(process.env.ACEVA_LISTEN_PORT);
const handedOver = process.env.LISTEN_PID === String(process.pid) && Number(process.env.LISTEN_FDS) >= 1;

if (port && handedOver) {
  const listen = net.Server.prototype.listen;
  let taken = false;
  net.Server.prototype.listen = function (...args) {
    const [first] = args;
    const asked = Number(typeof first === 'object' && first !== null ? first.port : first);
    if (taken || asked !== port) return listen.apply(this, args);
    taken = true;
    // The API closes its database before it closes its server. On a stop it must take no new request at all:
    // systemd holds new ones for the next copy. (The website already closes its server first by itself.)
    if (process.env.ACEVA_CLOSE_ON_STOP === '1') process.prependOnceListener('SIGTERM', () => this.close());
    const callback = args.find((arg) => typeof arg === 'function');
    // 3 is the first socket systemd hands over.
    return listen.call(this, { fd: 3 }, ...(callback ? [callback] : []));
  };
}

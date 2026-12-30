// Native TypeScript observations for the media-fetch-guard WIRE rows (G-386).
// Each row enters through Image.fromUrl(...).fetchPublic() (or fetch() for an
// unguarded control) over the package's REAL transport, against the loopback
// server the entry point started for that row. The resolver answers the row's
// `answers_any` for every name it is asked. Whether anything arrived is read off
// the server; this records only WHICH refusal code stopped the fetch.
//
// The two fetches connect in different ways: fetch() goes through the global
// fetch, and fetchPublic() opens its own connection to an address that was
// checked. So the network limit sits below both, on the socket: a connection to
// anything but a 127.x literal or `localhost` ends in an error before it
// starts. A guard that admits a row's host reaches the loopback server or, when
// it goes to the resolver's answer, is stopped here with no refusal code.
// Either way the row no longer matches, and nothing leaves the machine.
import { Socket } from 'node:net';
import { pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';

const REFUSALS = ['scheme_not_allowed', 'private_address_refused', 'host_did_not_resolve', 'redirect_refused', 'too_many_redirects', 'non_ascii_host_use_punycode'];
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost)$/;

export async function observe(document, dist) {
  const sdk = await import(pathToFileURL(join(resolve(dist), 'index.js')).href);
  const realConnect = Socket.prototype.connect;
  Socket.prototype.connect = function connect(...args) {
    // net.connect() passes its arguments on as one list: [options, callback].
    const [target, host] = Array.isArray(args[0]) ? args[0] : args;
    const to = typeof target === 'object' && target !== null ? target.host : host;
    if (typeof to !== 'string' || !LOOPBACK.test(to)) {
      return this.destroy(new Error('Only a host that reaches loopback may be contacted in this corpus.'));
    }
    return realConnect.apply(this, args);
  };
  const rows = [];
  try {
    for (const entry of document.cases) {
      let refusal = null;
      try {
        const image = sdk.Image.fromUrl(entry.url);
        if (entry.guarded === false) await image.fetch();
        else await image.fetchPublic({ resolver: { resolve: host => [...(entry.resolves[host] ?? entry.answers_any)] }, timeout: 10 });
      } catch (error) {
        if (error instanceof sdk.PrismUrlRefused) refusal = REFUSALS.includes(error.code) ? error.code : `unrecognised:${error.code}`;
      }
      rows.push({ id: entry.id, refusal });
    }
  } finally {
    Socket.prototype.connect = realConnect;
  }
  return rows;
}

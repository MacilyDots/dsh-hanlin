// Process-level egress guard: the host process may only open loopback sockets.
// Loaded with --import (Node ESM) or --require (CJS bridge). Any attempt to
// resolve or connect to a non-loopback host throws EGRESS_BLOCKED before a
// packet leaves the process.
import net from 'node:net'
import dns from 'node:dns'

const LOCAL = new Set(['127.0.0.1', '::1', 'localhost', '0.0.0.0'])
const hostOf = (value) => String(value ?? '').replace(/^\[|\]$/g, '').toLowerCase()
const allowed = (value) => {
  const host = hostOf(value)
  return host === '' || LOCAL.has(host)
}

const blockError = (what) => Object.assign(new Error(`EGRESS_BLOCKED: ${what}`), { code: 'EGRESS_BLOCKED' })

const origConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function connect(...args) {
  let host
  const first = args[0]
  if (first && typeof first === 'object') host = first.host ?? first.hostname
  else if (typeof args[1] === 'string') host = args[1]
  if (host !== undefined && !allowed(host)) throw blockError(String(host))
  return origConnect.apply(this, args)
}

const origLookup = dns.lookup
dns.lookup = function lookup(hostname, options, callback) {
  if (!allowed(hostname)) {
    const cb = typeof options === 'function' ? options : callback
    const err = blockError(`dns ${hostname}`)
    if (typeof cb === 'function') { process.nextTick(() => cb(err)); return }
    throw err
  }
  return origLookup.apply(this, arguments)
}

if (typeof dns.promises?.lookup === 'function') {
  const origPromiseLookup = dns.promises.lookup
  dns.promises.lookup = function lookup(hostname, options) {
    if (!allowed(hostname)) return Promise.reject(blockError(`dns ${hostname}`))
    return origPromiseLookup.call(this, hostname, options)
  }
}

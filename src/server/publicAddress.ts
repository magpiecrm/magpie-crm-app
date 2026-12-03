// Whether an address is on the internet, for anything that connects to a
// server it was told about (a mailbox's mail server, a company's website):
// never this machine or a network behind it.

import { isIP } from 'node:net'

/** Whether an address is one that isn't on the internet (this machine, a private network, link-local, multicast). */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.toLowerCase().startsWith('::ffff:') ? ip.slice(7) : ip
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  const x = ip.toLowerCase()
  return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff')
}

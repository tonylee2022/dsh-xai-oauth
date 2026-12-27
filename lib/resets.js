import { randomUUID } from 'node:crypto'

// Undocumented ConsumerUiSvc wire format. Reject unknown inventories instead of
// confusing a protocol change or a browser challenge with an empty account.
const service = 'https://grok.com/prod_mc_billing.ConsumerUiSvc/'
function check(ok) {
  if (!ok) throw new Error('Invalid Grok reset response')
}

function* fields(bytes) {
  let offset = 0
  function readInt() {
    let n = 0
    for (let shift = 0; shift <= 49 && offset < bytes.length; shift += 7) {
      const b = bytes[offset++]
      n += (b & 127) * 2 ** shift
      if (b < 128 && Number.isSafeInteger(n)) return n
    }
    throw new Error('Invalid protobuf integer')
  }
  while (offset < bytes.length) {
    const key = readInt()
    const field = Math.floor(key / 8)
    check(field > 0)
    if (key % 8 === 0) yield [field, readInt()]
    else {
      check(key % 8 === 2)
      const length = readInt()
      check(length <= bytes.length - offset)
      const data = bytes.subarray(offset, offset + length)
      offset += length
      yield [field, data]
    }
  }
}

export function inventory(bytes) {
  const cards = []
  const ids = new Set()
  for (const [tag, data] of fields(bytes)) {
    check(tag === 10 && Buffer.isBuffer(data) && ids.size < 100)
    const card = new Map(fields(data))
    const id = card.get(10)?.toString('utf8')
    check(typeof id === 'string' && /^[!-~]{1,128}$/.test(id) && !ids.has(id))
    ids.add(id)
    let expiresAt = null
    if (card.has(30)) {
      const seconds = new Map(fields(card.get(30))).get(1)
      check(Number.isSafeInteger(seconds) && seconds <= 253402300799)
      expiresAt = seconds * 1000
      if (expiresAt <= Date.now()) continue
    }
    cards.push({ id, expiresAt, handle: randomUUID() })
  }
  return cards.sort((a, b) => (a.expiresAt ?? Infinity) - (b.expiresAt ?? Infinity))
}

async function rpc(access, method, payload, request) {
  const frame = Buffer.alloc(5 + payload.length)
  frame.writeUInt32BE(payload.length, 1)
  payload.copy(frame, 5)
  const response = await request(service + method, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(payload.length ? 30000 : 10000),
    headers: { authorization: `Bearer ${access}`, 'x-xai-token-auth': 'xai-grok-cli',
      'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1' }, body: frame,
  })
  check(response.ok && /^application\/grpc-web(?:\+proto)?(?:;|$)/i.test(response.headers.get('content-type')))
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    check(size <= 262144)
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  let status = response.headers.get('grpc-status')
  let data
  for (let i = 0; i < size;) {
    const flag = bytes[i]
    const end = i + 5 + bytes.readUInt32BE(i + 1)
    check(end <= size)
    const part = bytes.subarray(i + 5, end)
    if (flag === 128) {
      check(end === size)
      const trailer = /^grpc-status:[ \t]*(\d+)[ \t]*\r?$/im.exec(part.toString())?.[1]
      check(trailer && (!status || status === trailer))
      status = trailer
    } else {
      check(flag === 0 && data === undefined)
      data = part
    }
    i = end
  }
  check(status === '0' && data !== undefined)
  return data
}

export class ResetBank {
  #cache
  constructor(request = fetch) { this.request = request }
  clear() { this.#cache = undefined }

  async list(access, refresh = false) {
    if (!access || this.busy) return null
    if (refresh || this.#cache?.access !== access || this.#cache.until <= Date.now()) {
      this.#cache = { access, until: Date.now() + 120000,
        pending: rpc(access, 'GetRemainingResets', Buffer.alloc(0), this.request).then(inventory).catch(() => null) }
    }
    const snapshot = this.#cache
    snapshot.cards = await snapshot.pending
    if (snapshot !== this.#cache) return null
    return snapshot.cards?.filter(c => !c.expiresAt || c.expiresAt > Date.now())
      .map(({ handle, expiresAt }) => ({ handle, expiresAt })) ?? null
  }

  async redeem(access, handle) {
    const snapshot = this.#cache
    const card = snapshot?.cards?.find(c => c.handle === handle)
    if (!card || this.busy || snapshot.access !== access || snapshot.until <= Date.now()
      || (card.expiresAt && card.expiresAt <= Date.now())) return 'stale'
    // Invalidate all outstanding confirmations before dispatch. Never retry a spend.
    this.clear()
    this.busy = true
    try {
      const id = Buffer.from(card.id)
      const prefix = Buffer.from(id.length === 128 ? [82, 128, 1] : [82, id.length])
      await rpc(access, 'RedeemReset', Buffer.concat([prefix, id]), this.request)
      return 'reset'
    } catch { return 'unknown' }
    finally { this.busy = false }
  }
}

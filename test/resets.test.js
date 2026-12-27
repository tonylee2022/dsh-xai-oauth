import test from 'node:test'
import assert from 'node:assert/strict'
import { ResetBank } from '../lib/resets.js'

function frame(type, data) {
  const header = Buffer.alloc(5)
  header[0] = type
  header.writeUInt32BE(data.length, 1)
  return Buffer.concat([header, data])
}
function reply(bytes = [], status = 0) {
  return new Response(Buffer.concat([frame(0, Buffer.from(bytes)), frame(128, Buffer.from(`grpc-status: ${status}\r\n`))]),
    { headers: { 'content-type': 'application/grpc-web+proto' } })
}
const card = [82, 5, 82, 3, 65, 66, 67]
const dated = [82, 12, 82, 1, 68, 242, 1, 6, 8, 128, 128, 128, 128, 8]

test('empty success differs from challenge, bad frames, duplicate IDs and failed RPC', async () => {
  assert.deepEqual(await new ResetBank(async () => reply()).list('a'), [])
  for (const response of [new Response('challenge', {status: 403}), reply([], 16), reply([82, 8]),
    reply([...card, ...card]), reply([8, 1]), new Response('html')]) {
    assert.equal(await new ResetBank(async () => response).list('a'), null)
  }
})

test('orders cards, excludes expired cards, caches and keeps server identifiers private', async () => {
  let calls = 0
  const bank = new ResetBank(async () => {
    calls++
    return reply([...card, ...dated, 82, 8, 82, 1, 69, 242, 1, 2, 8, 1])
  })
  const cards = await bank.list('a')
  assert.deepEqual(cards.map(c => c.expiresAt), [2147483648000, null])
  assert.deepEqual(Object.keys(cards[0]), ['handle', 'expiresAt'])
  assert.deepEqual(await bank.list('a'), cards)
  assert.equal(calls, 1)
  await bank.list('a', true)
  assert.equal(await bank.redeem('a', cards[0].handle), 'stale')
  assert.equal(calls, 2)
})

test('mock redemption binds account and selection and prevents concurrent/replayed spends', async () => {
  const requests = []
  const bank = new ResetBank(async (url, opts) => {
    requests.push([url.split('/').pop(), [...opts.body]])
    return requests.length === 1 ? reply([...card, ...dated]) : reply()
  })
  const [first, second] = await bank.list('a')
  assert.equal(await bank.redeem('b', first.handle), 'stale')
  assert.deepEqual(await Promise.all([bank.redeem('a', second.handle), bank.redeem('a', first.handle)]), ['reset', 'stale'])
  assert.equal(await bank.redeem('a', second.handle), 'stale')
  assert.deepEqual(requests, [['GetRemainingResets', [0,0,0,0,0]], ['RedeemReset', [0,0,0,0,5,82,3,65,66,67]]])
})

test('unknown outcome is never retried', async () => {
  let count = 0
  const bank = new ResetBank(async () => {
    if (++count === 1) return reply(card)
    throw new Error('timeout')
  })
  const [c] = await bank.list('a')
  assert.equal(await bank.redeem('a', c.handle), 'unknown')
  assert.equal(await bank.redeem('a', c.handle), 'stale')
  assert.equal(count, 2)
})

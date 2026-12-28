import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { connect } from '@justaddmp/sdk/client'

const game = 'adapter'
const name = 'Ada'
const player = { name, id: 0, health: 100, position: [0, 0, 0], seq: 0, entity: 0, seat: 0 }
const snapshot = (revision, patch) => ({ snapshot: true, game, revision, players: [{ ...player, ...patch }] })
function next(client, event) {
  return new Promise(resolve => {
    const off = client.on(event, value => { off(); resolve(value) })
  })
}

async function listen(t, reply) {
  const sockets = new Set()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    const send = record => socket.write(JSON.stringify({ v: 1, ...record }) + '\n')
    createInterface({ input: socket }).on('line', line => {
      const data = JSON.parse(line)
      if (data.command === 'disconnect') socket.end()
      else reply(data, send, socket)
    })
  })
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { game, port: server.address().port, name }
}

test('predict the newest input and reconcile when acknowledged or rejected', { timeout: 5000 }, async t => {
  let respond
  const options = await listen(t, (data, send) => {
    if (data.command === 'connect') {
      assert.deepEqual(data, { v: 1, game, name, command: 'connect' })
      respond = send
      send({ accepted: true, id: 0 })
    } else if (data.seq === 2) {
      send(snapshot(1, { seq: 1, position: [1, 0, 0] }))
    } else if (data.seq === 3) {
      send({ error: 'Too fast' })
      send(snapshot(2, { seq: 2, position: [1.8, 0, 0] }))
    } else if (data.command === 'claim') {
      assert.deepEqual(data, { v: 1, command: 'claim', entity: 22, seat: 7 })
      send(snapshot(3, { seq: 2, entity: 22, seat: 7 }))
    } else if (data.command === 'release') {
      send(snapshot(4, { seq: 2 }))
    }
  })
  const c = await connect(options)
  assert.equal(c.id, 0)
  const first = next(c, 'snapshot')
  assert.equal(c.move([1, 0, 0]), 1)
  const pos = [2, 0, 0]
  assert.equal(c.move(pos), 2)
  pos[0] = 99
  assert.deepEqual(c.position, [2, 0, 0])
  await first
  assert.deepEqual(c.local.position, [1, 0, 0])
  assert.deepEqual(c.position, [2, 0, 0])
  const ack = next(c, 'snapshot')
  respond(snapshot(2, { seq: 2, position: [1.8, 0, 0] }))
  await ack
  assert.equal(c.pendingSeq, undefined)
  assert.deepEqual(c.position, [1.8, 0, 0])
  const rejected = next(c, 'rejected')
  const corrected = next(c, 'snapshot')
  assert.equal(c.move([999, 0, 0]), 3)
  assert.equal(await rejected, 'Too fast')
  await corrected
  assert.deepEqual(c.position, [1.8, 0, 0])
  const message = next(c, 'message')
  respond(snapshot(1, { seq: 1 }))
  respond({ message: 'Hi', id: 0 })
  assert.equal(await message, 'Hi')
  assert.equal(c.state.revision, 2)
  assert.throws(() => c.move([NaN, 0, 0]))
  assert.throws(() => c.claim(0, 1))
  assert.throws(() => c.claim(1, 8))
  const seated = next(c, 'snapshot')
  c.claim(22, 7)
  await seated
  assert.equal(c.local.seat, 7)
  const released = next(c, 'snapshot')
  c.release()
  await released
  assert.equal(c.local.entity, 0)
  await c.disconnect()
  assert.equal(c.connected, false)
  assert.throws(() => c.snapshot(), /disconnected/)
})

test('reject handshake errors, premature EOF and timeout', { timeout: 5000 }, async t => {
  await assert.rejects(connect(await listen(t, (_, send) => send({ error: 'busy' }))), /busy/)
  await assert.rejects(connect(await listen(t, (_, send, socket) => socket.end())), /before handshake/)
  await assert.rejects(connect({ ...await listen(t, () => {}), timeoutMs: 50 }), /timed out/)
})

test('drop invalid cross-game snapshot and close', { timeout: 5000 }, async t => {
  const c = await connect(await listen(t, (data, send) => {
    if (data.command === 'connect') send({ accepted: true, id: 0 })
    else send({ ...snapshot(0), game: 'other' })
  }))
  const failure = next(c, 'fault')
  c.snapshot()
  assert.match((await failure).message, /Invalid world/)
  await c.disconnect()
  assert.equal(c.state, undefined)
})

test('account token travels only on connect and commands are scoped to the socket', async t => {
  const token = 'a0'.repeat(32)
  const options = await listen(t, (data, send) => {
    if (data.command === 'connect') {
      assert.equal(data.token, token)
      send({ accepted: true, id: 4 })
    } else {
      assert.deepEqual(data, { v: 1, command: 'command', text: '/balance' })
      send({ message: '10', id: 4 })
    }
  })
  await assert.rejects(connect({ ...options, token: 'bad' }), /hexadecimal/)
  const client = await connect({ ...options, token })
  const answer = next(client, 'message')
  assert.throws(() => client.command('hi\nstop'))
  client.command('/balance')
  assert.equal(await answer, '10')
  await client.disconnect()
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { connect } from '@justaddmp/sdk/client'

const game = 'mafia-de'
const entry = fileURLToPath(new URL('../../server/server.mjs', import.meta.url))
const root = fileURLToPath(new URL('../', import.meta.url))
const sendLine = record => JSON.stringify({ v: 1, ...record }) + '\n'

function wait(client, event, match = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off()
      reject(new Error('No matching ' + event + ' for player ' + client.id))
    }, 5000)
    const off = client.on(event, data => {
      if (match(data)) {
        clearTimeout(timer)
        off()
        resolve(data)
      }
    })
  })
}

// Catch an already delivered broadcast too. The server may publish its first
// snapshot during the connection handshake.
function observe(client, match) {
  if (client.state && match(client.state)) return client.state
  return wait(client, 'snapshot', match)
}

async function start(t, extra = []) {
  const proc = spawn(process.execPath, [entry, '--port', '0', '--game', game, ...extra], {
    cwd: root, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true
  })
  const shutdown = once(proc, 'close')
  t.after(async () => {
    proc.kill()
    await shutdown
  })
  const lines = createInterface({ input: proc.stdout })
  const first = await Promise.race([
    once(lines, 'line'),
    shutdown.then(() => null)
  ])
  assert.ok(first, 'Build the sibling server before this test')
  const hello = JSON.parse(first[0])
  assert.equal(hello.v, 1)
  assert.equal(hello.game, game)
  assert.ok(hello.port > 0 && hello.port <= 65535)
  return hello.port
}

test('native authority and welcome plugin process death and respawn before snapshot', () => {
  const input = [
    { command: 'connect', id: 1, name: 'Adam' },
    { command: 'damage', id: 1, amount: 100 },
    { command: 'snapshot' }
  ].map(sendLine).join('')
  const result = spawnSync(process.execPath, [
    'bin/server.mjs', entry, 'examples/welcome.mjs', '--game', game
  ], { cwd: root, input, encoding: 'utf8', timeout: 15000, windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  const rows = result.stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.ok(rows.some(r => r.event === 'playerConnect' && r.player.id === 1))
  assert.ok(rows.some(r => r.message === 'Welcome to JustAddMP!' && r.id === 1))
  assert.ok(rows.some(r => r.event === 'playerDeath' && r.player.id === 1))
  const final = rows.findLast(r => r.snapshot)
  assert.equal(final.game, game)
  assert.equal(final.players.find(p => p.id === 1).health, 100)
})

test('two adapters reconcile, reject competing seats and release claims on disconnect', { timeout: 30000 }, async t => {
  const port = await start(t)
  await assert.rejects(connect({ game: 'different-game', name: 'Other', port }))
  const a = await connect({ game, name: 'A', port })
  const b = await connect({ game, name: 'B', port })
  try {
    assert.notEqual(a.id, b.id)
    await observe(a, state => state.players.some(p => p.id === b.id))
    await observe(b, state => state.players.length === 2)
    const predicted = [0.1, 0, 0]
    assert.equal(a.move(predicted), 1)
    assert.deepEqual(a.position, predicted)
    await observe(a, () => a.local.seq === 1)
    assert.equal(a.pendingSeq, undefined)
    const position = a.local.position
    assert.ok(Math.abs(position[0] - 0.1) < 0.0001)
    const correction = wait(a, 'rejected')
    a.move([999999, 42, -5])
    assert.equal(a.pendingSeq, 2)
    await correction
    assert.equal(a.pendingSeq, undefined)
    assert.deepEqual(a.position, position)
    a.claim(42, 0)
    await observe(b, state => state.players.some(p => p.id === a.id && p.entity === 42))
    const conflict = wait(b, 'rejected')
    b.claim(42, 0)
    await conflict
    assert.equal(b.local.entity, 0)
    b.claim(42, 1)
    await observe(b, () => b.local.entity === 42 && b.local.seat === 1)
    b.release()
    await observe(b, () => b.local.entity === 0)
    await a.disconnect()
    await observe(b, state => state.players.every(p => p.id !== a.id))
    b.claim(42, 0)
    await observe(b, () => b.local.entity === 42 && b.local.seat === 0)
  } finally {
    await Promise.all([a.disconnect(), b.disconnect()])
  }
})

test('welcome messages stay private on the wire', { timeout: 15000 }, async t => {
  const port = await start(t, ['--plugin', 'examples/welcome.mjs', '--sdk', 'src/index.mjs'])
  const raw = createConnection({ host: '127.0.0.1', port })
  t.after(() => raw.destroy())
  raw.setTimeout(5000, () => raw.destroy())
  const lines = createInterface({ input: raw })[Symbol.asyncIterator]()
  const read = async () => JSON.parse((await lines.next()).value)
  raw.write(sendLine({ command: 'connect', game, name: 'A' }))
  const hello = await read()
  assert.equal(hello.accepted, true)
  const welcome = await read()
  assert.equal(welcome.id, hello.id)
  assert.equal(welcome.message, 'Welcome to JustAddMP!')
  assert.equal((await read()).players.length, 1)
  const b = await connect({ game, name: 'B', port })
  try {
    await observe(b, state => state.players.length === 2)
    // Both plugin commands finish before publication. A must receive only
    // the roster, never B's greeting, even before SDK filtering.
    assert.equal((await read()).players.length, 2)
  } finally {
    await b.disconnect()
  }
})

test('loopback client cannot submit administrative health commands', { timeout: 15000 }, async t => {
  const port = await start(t)
  const a = await connect({ game, name: 'A', port })
  const raw = createConnection({ host: '127.0.0.1', port })
  try {
    const lines = createInterface({ input: raw })[Symbol.asyncIterator]()
    raw.write(sendLine({ command: 'connect', game, name: 'B' }))
    const hello = JSON.parse((await lines.next()).value)
    assert.equal(hello.accepted, true)
    raw.write(sendLine({ command: 'setHealth', id: a.id, health: 1 }))
    let denied = false
    for await (const line of lines) {
      const row = JSON.parse(line)
      if (row.error) {
        denied = true
        break
      }
    }
    assert.ok(denied || raw.destroyed)
    const fresh = wait(a, 'snapshot')
    a.snapshot()
    await fresh
    assert.equal(a.local.health, 100)
  } finally {
    raw.destroy()
    await a.disconnect()
  }
})

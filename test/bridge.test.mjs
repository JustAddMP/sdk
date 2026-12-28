import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { Readable } from 'node:stream'
import { records } from '../src/io.mjs'
import { request } from '../src/protocol.mjs'

const game = 'test-game'
const player = { id: 0, name: 'Zoë', health: 100 }
const connect = { v: 1, game, event: 'playerConnect', player }
function run(args, input) {
  return spawnSync(process.execPath, args, {
    cwd: new URL('../', import.meta.url),
    input, encoding: 'utf8', timeout: 10_000, windowsHide: true
  })
}
const lines = rows => rows.map(row => JSON.stringify(row)).join('\r\n')
function parsed(child) {
  assert.equal(child.status, 0, child.stderr)
  return child.stdout.trim().split('\n').map(line => JSON.parse(line))
}

test('host produces ordered JSONL and one done per event, including empty batches', () => {
  const input = [connect, { ...connect, event: 'playerUpdate' }, { ...connect, event: 'playerDeath' }]
  const result = run(['bin/host.mjs', 'examples/welcome.mjs'], lines(input))
  const done = { v: 1, done: true }
  assert.deepEqual(parsed(result), [
    { v: 1, command: 'sendMessage', id: 0, message: 'Welcome to JustAddMP!' },
    { v: 1, command: 'setHealth', id: 0, health: 100 }, done, done,
    { v: 1, command: 'respawn', id: 0 }, done
  ])
})

test('module and handler logs go to stderr', () => {
  const result = run(['bin/host.mjs', 'fixtures/noisy.mjs'], lines([connect]))
  assert.match(result.stderr, /loaded/)
  assert.match(result.stderr, /handler/)
  assert.deepEqual(parsed(result)[0], { v: 1, command: 'extension', id: 0, game, action: 'setOutfit', args: ['suit'] })
})

test('spawned server consumes plugin commands before the next user request', () => {
  const input = [
    { v: 1, command: 'connect', id: 0, name: 'Zoë' },
    { v: 1, command: 'damage', id: 0, amount: 100 },
    { v: 1, command: 'snapshot' },
    { v: 1, command: 'disconnect', id: 0 },
    { v: 1, command: 'snapshot' }
  ]
  const result = run(['bin/server.mjs', 'fixtures/server.mjs', 'examples/welcome.mjs', '--game', game], lines(input))
  const rows = parsed(result)
  assert.deepEqual(rows.map(row => row.event || row.message || row.players), [
    'playerConnect', 'Welcome to JustAddMP!', 'playerUpdate', 'playerDeath', 'playerUpdate', [player], 'playerDisconnect', []
  ])
})

test('reject invalid JSON, cross-game commands and malformed framing', async () => {
  for (const input of ['{', '{"v":2}', Buffer.from([0xff]), 'x'.repeat(65537)]) {
    const result = run(['bin/host.mjs', 'examples/welcome.mjs'], input)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
  }
  for (const command of [
    { command: 'extension', game: 'other', action: 'ping', args: [] }, { command: 'damage', amount: -1 },
    { command: 'extension', game, action: 'ping', args: [{}] }, { command: 'noop' }
  ]) assert.throws(() => request({ v: 1, id: 0, ...command }, game))
  const bytes = Buffer.from(lines([connect]))
  const split = bytes.indexOf(0xc3) + 1
  const result = []
  for await (const row of records(Readable.from([bytes.subarray(0, split), bytes.subarray(split)]))) result.push(row)
  assert.deepEqual(result, [connect])
})

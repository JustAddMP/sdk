import { createConnection } from 'node:net'
import { EventEmitter } from 'node:events'
import { records } from './io.mjs'
import { gameId, healthValue, messageText, playerId, playerName } from './protocol.mjs'

function integer(n, low, high = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(n) || n < low || n > high) throw new RangeError('Invalid integer')
  return n
}

function point(values) {
  if (!Array.isArray(values) || values.length !== 3 || !values.every(Number.isFinite)) {
    throw new TypeError('Expected a finite [x, y, z] position')
  }
  return Object.freeze([...values])
}

function world(record, game) {
  if (record.game !== game || !Array.isArray(record.players)) throw new Error('Invalid world snapshot')
  const ids = new Set()
  const players = record.players.map(player => {
    playerId(player.id)
    if (ids.has(player.id)) throw new Error('Repeated player in snapshot')
    ids.add(player.id)
    return Object.freeze({
      id: player.id, name: playerName(player.name), health: healthValue(player.health),
      seq: integer(player.seq, 0, 0xffffffff), position: point(player.position),
      entity: integer(player.entity, 0), seat: integer(player.seat, 0, 7)
    })
  })
  return Object.freeze({ game, revision: integer(record.revision, 0), players: Object.freeze(players) })
}

// The experimental adapter listens on loopback. A game module controls rendering
// and interpolation. This transport predicts only absolute local movement.
export async function connect({ port, game, name, timeoutMs = 5000 }) {
  integer(port, 1, 65535)
  integer(timeoutMs, 1, 120000)
  gameId(game)
  playerName(name)
  const events = new EventEmitter()
  const socket = createConnection({ host: '127.0.0.1', port })
  socket.setNoDelay(true)
  let id, state, local, pending, closing = false, seq = 0
  const closed = new Promise(resolve => socket.once('close', () => {
    closing = true
    pending = undefined
    resolve()
    events.emit('close')
  }))
  function send(command, fields = {}) {
    if (closing || socket.destroyed) throw new Error('Client disconnected')
    if (socket.writableNeedDrain) throw new Error('Wait for socket drain')
    socket.write(JSON.stringify({ v: 1, command, ...fields }) + '\n')
  }
  socket.on('drain', () => events.emit('drain'))

  const client = Object.freeze({
    get id() { return id },
    get state() { return state },
    get local() { return local },
    get position() { return pending?.position ?? local?.position },
    get pendingSeq() { return pending?.seq },
    get connected() { return !closing && !socket.destroyed },
    on(event, handler) {
      events.on(event, handler)
      return () => events.off(event, handler)
    },
    move(values) {
      const position = point(values)
      const next = integer(seq + 1, 1, 0xffffffff)
      send('move', { seq: next, position })
      // Absolute inputs supersede earlier targets. Keep the newest through
      // intervening broadcasts until the server acknowledges its sequence.
      pending = { seq: next, position }
      seq = next
      return next
    },
    claim(entity, seat) {
      send('claim', { entity: integer(entity, 1), seat: integer(seat, 0, 7) })
    },
    release() { send('release') },
    snapshot() { send('snapshot') },
    disconnect() {
      if (!closing && !socket.destroyed) {
        closing = true
        pending = undefined
        socket.end('{"v":1,"command":"disconnect"}\n')
        const timer = setTimeout(() => socket.destroy(), timeoutMs)
        closed.then(() => clearTimeout(timer))
      }
      return closed
    }
  })

  return await new Promise((resolve, reject) => {
    const timer = setTimeout(() => socket.destroy(new Error('Server handshake timed out')), timeoutMs)
    async function read() {
      try {
        send('connect', { game, name })
        for await (const record of records(socket, 4 * 1024 * 1024)) {
          if (closing) break
          if (id === undefined) {
            if (record.accepted !== true) throw new Error(record.error ?? 'Connection rejected')
            playerId(record.id)
            id = record.id
            clearTimeout(timer)
            resolve(client)
            continue
          }
          if (record.snapshot === true) {
            const next = world(record, game)
            if (state && next.revision < state.revision) continue
            const mine = next.players.find(p => p.id === id)
            if (!mine) throw new Error('Client missing from snapshot')
            if (local && mine.seq < local.seq) continue
            seq = Math.max(seq, mine.seq)
            if (pending && (mine.seq >= pending.seq || mine.health === 0)) pending = undefined
            state = next
            local = mine
            events.emit('snapshot', state)
          } else if (record.error !== undefined) {
            // V1 rejections carry no sequence number. Discard speculation and
            // wait for the following authoritative snapshot.
            pending = undefined
            events.emit('rejected', messageText(record.error))
          } else if (record.message !== undefined && record.id === id) {
            events.emit('message', messageText(record.message))
          } else {
            throw new Error('Unexpected server record')
          }
        }
        if (!closing && id === undefined) throw new Error('Server closed before handshake')
      } catch (error) {
        if (id === undefined) reject(error)
        else if (!closing) events.emit('fault', error)
      } finally {
        clearTimeout(timer)
        socket.destroy()
      }
    }
    void read()
  })
}

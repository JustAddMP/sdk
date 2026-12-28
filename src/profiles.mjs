import { DatabaseSync } from 'node:sqlite'
import { integer } from './protocol.mjs'

const MAX = 2_147_483_647
export function accountKey(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/.test(value)) {
    throw new TypeError('Invalid identifier')
  }
  return value
}
export function key(value) {
  if (value === '__proto__') throw new TypeError('Invalid key')
  return accountKey(value)
}

export function openProfiles(path, game) {
  const database = new DatabaseSync(path)
  const online = new Map()
  let transaction
  try {
    database.exec(`
      PRAGMA busy_timeout=1000;
      CREATE TABLE IF NOT EXISTS world (
        game TEXT NOT NULL, field TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY(game, field)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS profiles (
        game TEXT NOT NULL, account TEXT NOT NULL, name TEXT NOT NULL,
        state TEXT NOT NULL, PRIMARY KEY(game, account)
      ) STRICT;
      CREATE TEMP TABLE guests (
        game TEXT NOT NULL, account TEXT NOT NULL, name TEXT NOT NULL,
        state TEXT NOT NULL, PRIMARY KEY(game, account)
      ) STRICT;
    `)
    const tables = ['profiles', 'guests'].map(table => ({
      load: database.prepare('SELECT state FROM ' + table + ' WHERE game=? AND account=?'),
      save: database.prepare('INSERT INTO ' + table + ' VALUES (?,?,?,?) ON CONFLICT(game,account) DO UPDATE SET name=excluded.name, state=excluded.state')
    }))
    const drop = database.prepare('DELETE FROM guests WHERE game=? AND account=?')
    const get = database.prepare('SELECT value FROM world WHERE game=? AND field=?')
    const set = database.prepare('INSERT OR REPLACE INTO world VALUES (?,?,?)')
    const remove = database.prepare('DELETE FROM world WHERE game=? AND field=?')
    function begin(context) {
      if (!context.active) throw new Error('Expired transaction')
      if (!transaction) {
        database.exec('BEGIN IMMEDIATE')
        transaction = context
      }
      if (transaction !== context) throw new Error('Concurrent transaction')
    }
    function join(player, account) {
      const persisted = account !== undefined
      const token = persisted ? accountKey(account) : String(player.id)
      const table = tables[persisted ? 0 : 1]
      const prior = table.load.get(game, token)
      table.save.run(game, token, player.name, prior?.state ?? '{"balance":0,"items":{},"data":{},"role":"player"}')
      online.set(player.id, { table, token, persisted, name: player.name })
    }
    function leave(id) {
      const entry = online.get(id)
      if (entry && !entry.persisted) drop.run(game, entry.token)
      online.delete(id)
    }

    // One lazy transaction per event. Movement-only handlers incur no SQL.
    function profile(id, context) {
      const entry = online.get(id)
      if (!entry) throw new Error('Unknown profile')
      function validate() {
        if (!context.active || online.get(id) !== entry) throw new Error('Expired profile')
        begin(context)
      }
      const { table, token, name, persisted } = entry
      function read() {
        validate()
        return JSON.parse(table.load.get(game, token).state)
      }
      function write(value) {
        const state = JSON.stringify(value)
        if (Buffer.byteLength(state) > 65536) throw new Error('Profile too large')
        table.save.run(game, token, name, state)
      }
      return Object.freeze({
        persistent: persisted,
        get balance() { return read().balance },
        get role() { return read().role },
        get inventory() { return Object.freeze(read().items) },
        setRole(value) {
          const state = read()
          state.role = key(value)
          write(state)
        },
        get(field) {
          const data = read().data
          return Object.hasOwn(data, key(field)) ? data[field] : undefined
        },
        set(field, value) {
          const state = read()
          if (value === null) delete state.data[key(field)]
          else {
            if (!['boolean', 'string'].includes(typeof value) && !Number.isFinite(value)) throw new Error('Invalid value')
            state.data[key(field)] = value
          }
          write(state)
        },
        credit(amount) {
          const state = read()
          state.balance = integer(state.balance + integer(amount, 1, MAX), 0, MAX)
          write(state)
        },
        debit(amount) {
          const state = read()
          if (integer(amount, 1, MAX) > state.balance) return false
          state.balance -= amount
          write(state)
          return true
        },
        give(item, count = 1) {
          const state = read()
          const n = Object.hasOwn(state.items, key(item)) ? state.items[item] : 0
          state.items[item] = integer(n + integer(count, 1, MAX), 1, MAX)
          write(state)
        },
        take(item, count = 1) {
          const state = read()
          integer(count, 1, MAX)
          if (!Object.hasOwn(state.items, key(item)) || count > state.items[item]) return false
          if ((state.items[item] -= count) === 0) delete state.items[item]
          write(state)
          return true
        }
      })
    }
    return {
      join, leave, profile,
      world(context) {
        return Object.freeze({
          get(field) {
            begin(context)
            const row = get.get(game, key(field))
            return row && JSON.parse(row.value)
          },
          set(field, value) {
            begin(context)
            if (value === null) remove.run(game, key(field))
            else {
              if (!['boolean', 'string'].includes(typeof value) && !Number.isFinite(value)) throw new Error('Invalid value')
              const encoded = JSON.stringify(value)
              if (Buffer.byteLength(encoded) > 65536) throw new Error('World value too large')
              set.run(game, key(field), encoded)
            }
          }
        })
      },
      finish(ok) {
        if (!transaction) return
        transaction = undefined
        if (!ok) database.exec('ROLLBACK')
        else {
          try { database.exec('COMMIT') }
          catch (error) { database.exec('ROLLBACK'); throw error }
        }
      },
      close() { database.close() }
    }
  } catch (error) {
    database.close()
    throw error
  }
}

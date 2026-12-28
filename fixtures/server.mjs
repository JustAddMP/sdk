import assert from 'node:assert/strict'
import { createInterface } from 'node:readline'
const [, , flag, key, game] = process.argv
assert.equal(flag, '--stdio')
assert.equal(key, '--game')
const players = new Map()
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line)
  const { command, id } = request
  let player = players.get(id)
  const write = obj => console.log(JSON.stringify({ v: 1, ...obj }))
  const send = event => write({ event, player, game })
  switch (command) {
    case 'connect':
      player = { id, name: request.name, health: 50 }
      players.set(id, player)
      send('playerConnect')
      break
    case 'damage':
      player.health = Math.max(0, player.health - request.amount)
      send(player.health === 0 ? 'playerDeath' : 'playerUpdate')
      break
    case 'disconnect':
      send('playerDisconnect')
      players.delete(id)
      break
    case 'sendMessage':
      write({ message: request.message, id })
      break
    case 'setHealth':
    case 'respawn':
      player.health = request.health ?? 100
      send('playerUpdate')
      break
    case 'snapshot':
      write({ players: Array.from(players.values()) })
      break
    default:
      throw new Error('Invalid mock request')
  }
  write({ done: true })
}

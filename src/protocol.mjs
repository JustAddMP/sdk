function valid(condition, reason) {
  if (!condition) throw new TypeError(reason)
}

function record(value) {
  valid(value && typeof value === 'object' && !Array.isArray(value), 'Expected a record')
}

function text(value, max) {
  valid(typeof value === 'string' && value.trim() && value.isWellFormed() &&
    !/[\u0000-\u001f\u007f]/u.test(value) && Buffer.byteLength(value) <= max, 'Invalid text')
  return value
}

export function gameId(value) {
  valid(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(value), 'Invalid game ID')
  return value
}

export const messageText = value => text(value, 256)

export function healthValue(value) {
  valid(Number.isInteger(value) && value >= 0 && value <= 100, 'Invalid health')
  return value
}

function playerId(value) {
  valid(Number.isInteger(value) && value >= 0 && value <= 0xffffffff, 'Invalid player ID')
}

export function checkAction(action, args) {
  valid(typeof action === 'string' && /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(action), 'Invalid action')
  valid(Array.isArray(args) && args.length <= 16, 'Invalid argument list')
  for (const arg of args) {
    if (typeof arg === 'string') text(arg, 256)
    else valid(typeof arg === 'boolean' || Number.isFinite(arg), 'Expected a string, boolean or finite number')
  }
}

export function checkEvent(input, game) {
  record(input)
  const { v, event, player } = input
  valid(v === 1 && input.game === game, 'Protocol version or game mismatch')
  valid(['playerConnect', 'playerDisconnect', 'playerDeath', 'playerUpdate'].includes(event), 'Unknown event')
  record(player)
  playerId(player.id)
  if (event === 'playerConnect' || player.name !== undefined) text(player.name, 64)
  if (event === 'playerConnect' || player.health !== undefined) healthValue(player.health)
  return { event, player }
}

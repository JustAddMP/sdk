# JustAddMP SDK

Write a JavaScript or TypeScript gamemode once and use it with compatible JustAddMP server modules. This experimental SDK has no runtime dependencies. Use Node.js 22 or later.

```js
// welcome.mjs
export default function welcome(server) {
  server.on('playerConnect', player => {
    player.sendMessage('Welcome to JustAddMP!')
    player.setHealth(100)
  })

  server.on('playerDeath', player => {
    player.respawn()
  })
}
```

The authority owns player health and accepts or rejects commands. A plugin sees a read-only snapshot of each player. Commands take effect when the server processes them. A game adapter must implement the corresponding engine actions.

## Try it without a game

From the root of this checkout in PowerShell, send one connection event to the standalone plugin host.

```powershell
'{"v":1,"event":"playerConnect","game":"test","player":{"id":1,"name":"Adam","health":75}}' |
  node bin/host.mjs examples/welcome.mjs
```

The result contains two commands and a completion marker.

```jsonl
{"v":1,"command":"sendMessage","id":1,"message":"Welcome to JustAddMP!"}
{"v":1,"command":"setHealth","id":1,"health":100}
{"v":1,"done":true}
```

To check a complete round trip, run the sample against the included test server. The final snapshot should show Adam at full health after the death handler runs.

```powershell
@(
  '{"v":1,"command":"connect","id":1,"name":"Adam"}'
  '{"v":1,"command":"damage","id":1,"amount":100}'
  '{"v":1,"command":"snapshot"}'
) | node bin/server.mjs fixtures/server.mjs examples/welcome.mjs --game test
```

To connect the [standalone server](https://github.com/JustAddMP/server), replace `fixtures/server.mjs` with the path to its built executable and choose a supported game ID. The wrapper launches that executable with `--stdio --game <id>`. It processes plugin replies to completion before reading another caller request.

## Loopback game adapter

For the [native Mafia DE Free Ride server](https://github.com/JustAddMP/MafiaDE/tree/main/standalone),
use the server CLI's `--native` option with your plugin. The native server accepts
UDP game clients and targets commands to a specific connection.

Use the separate TCP client to connect a local game adapter to a running standalone server. The player ID comes from the server. The client can submit movement, claim or release a seat and request a snapshot. It has no scripting privileges.

```js
import { connect } from '@justaddmp/sdk/client'

const client = await connect({ port: 42000, game: 'test', name: 'Adam' })
client.on('snapshot', state => console.log(state.revision, client.local))
client.on('rejected', reason => console.warn(reason))
client.on('fault', error => console.error(error))
client.snapshot()
client.move([0.1, 0, 0])
client.claim(42, 0)
// Later, after the passenger leaves
client.release()
await client.disconnect()
```

Read `client.position` for the most recent local prediction and `client.local.position` for the server's last accepted position. Both may be undefined before the first snapshot. Movement uses absolute coordinates, so a newer target supersedes older pending targets. The client follows acknowledgements by sequence number, ignores older snapshots and abandons predictions on death or rejection. Every `on` call returns an unsubscribe function. Stop submitting commands on backpressure and resume when `drain` fires.

## Plugin API

Export a setup function as the default export of an ES module. Each host instance has its own player roster. Use a separate process per server session for isolation of plugin module globals.

| API | Meaning |
| --- | --- |
| `server.game` | Game ID supplied by the server |
| `server.on(event, handler)` | Register during setup for `playerConnect`, `playerUpdate`, `playerDeath` or `playerDisconnect` |
| `server.players` | Read-only array of current players |
| `server.player(id)` | Current player snapshot, or `undefined` |
| `player.id`, `player.name`, `player.health` | Connection ID, display name and last reported health |
| `player.position`, `player.seq` | Latest reported coordinates when available and movement sequence |
| `player.entity`, `player.seat` | Claimed entity and seat index, or entity 0 for no seat |
| `player.metadata` | Read-only game-specific scalar fields, such as `outfit` |
| `player.sendMessage(text)` | Request delivery of a message |
| `player.setHealth(value)` | Request integer health from 0 to 100 |
| `player.respawn()` | Request a respawn |
| `player.extension(action, ...args)` | Submit a command supported by the current game adapter |

Handlers can return a promise and run in registration order. Await all asynchronous work inside the handler. A disconnected player is removed from the roster before `playerDisconnect` runs. Its final snapshot is still provided to the listener. Commands to that player or to a reused connection ID through an old snapshot will fail.

Use `createHost(plugin, gameId)` from `@justaddmp/sdk` to embed the plugin runtime in a Node process. Await `host.dispatch(event)` for each server event in order. The resulting array contains the commands to submit to the authority. See the [wire contract](PROTOCOL.md) for framing, constraints and failure behaviour.

## TypeScript

Install from a local checkout with `npm install ../sdk` in the gamemode project. The package includes declarations. The [outfit example](examples/outfit.mts) shows a game-specific extension contract. The example action needs an adapter that supports it.

```ts
import { definePlugin } from '@justaddmp/sdk'

export default definePlugin<{ setOutfit: [name: string] }>(server => {
  server.on('playerConnect', player => {
    if (server.game === 'mafia-de') player.extension('setOutfit', 'tommy_suit')
  })
})
```

Compile an `.mts` plugin with TypeScript in NodeNext mode and pass its generated `.mjs` to the host. From this checkout, after installing the development tools, run `npm run build:example` to generate `dist/outfit.mjs`.

## Development

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm pack --dry-run
```

The tests use simulated events and a local test process. They need no game binaries or accounts. The framework lives in [Core](https://github.com/JustAddMP/core/tree/feat/multiplayer-first) and the game adapter lives in [MafiaDE](https://github.com/JustAddMP/MafiaDE/tree/feat/multiplayer-first).

For the optional end-to-end checks, clone the standalone server into `../server`, build its native worker, then run `npm run integration`. These checks launch the worker on temporary loopback ports and exercise the welcome plugin, movement correction, seat ownership, disconnection and control channel separation.

Only run trusted scripts. A plugin has the same filesystem and network access as its Node process. Keep the control pipe private. Exposing it to untrusted clients would let them submit server commands directly.

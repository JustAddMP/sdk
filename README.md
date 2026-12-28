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

## Gamemode resources

Use Node.js 22.13 or later for built-in SQLite. The [server setup guide](https://github.com/JustAddMP/server#host-a-persistent-gamemode) covers account registration, admin access and native UDP hosting. From this checkout, start a local TCP room against a built sibling server.

```powershell
node ../server/server.mjs --game mafia-de --port 42000 --sdk ./src/index.mjs --resource ./examples/roleplay.mjs --database profiles.sqlite --watch
```

In another terminal, use a Node ES module to connect. Pass an optional private 64-digit hexadecimal account token in `connect` to resume a saved profile. Anonymous players receive a temporary profile per connection. A player name never establishes identity.

```js
import { connect } from '@justaddmp/sdk/client'

const client = await connect({ game: 'mafia-de', port: 42000, name: 'Pilot' })
client.on('message', message => console.log(message))
client.command('/help')
client.command('/buy bandage')
client.command('/inventory')
```

The [roleplay resource](examples/roleplay.mjs) gives each new profile a starter balance and bandages. It includes a shop, a medic role and inventory checks before equipping a weapon. The [freeroam resource](examples/freeroam.mjs) adds automatic respawns, a player list, outfit changes and a saved announcement. Each file exports a setup function. Pass multiple `--resource` arguments to combine them.

```js
// repairs.mjs
export default function repairs(server) {
  server.allow('mechanic', 'shop.parts')
  server.command('parts', player => {
    const profile = server.profile(player.id)
    if (!profile.debit(5)) return player.sendMessage('Insufficient funds')
    profile.give('spare_part')
    player.sendMessage('Bought one spare part')
  }, 'shop.parts')
}
```

Run `/whoami` to see your slot, role and account mode. `/help` lists commands available to you. All resource hosts also provide `/balance`, `/inventory` and `/pay ID AMOUNT`. The roleplay resource adds `/give ID bandage COUNT`. Guests can trade with guests and verified players with other verified players. Money and item transfers share the event transaction.

| Command | Access |
| --- | --- |
| `/role ID ROLE` | Admin. Assign a registered role, or use `player` to reset it. |
| `/grant ID ITEM COUNT` and `/revoke ID ITEM COUNT` | Admin. The count defaults to one. |
| `/inspect ID` | `players.inspect` for role, health, balance and account mode |
| `/heal ID` | `players.heal` |
| `/notice TEXT` and `/notice --clear` | Freeroam, `world.notice`. New arrivals see the saved notice. |
| `/where` | Freeroam, after a position update |
| `/treat ID` | Roleplay, `medical.treat`. Use `/role 2 medic` to appoint player 2. |

Admins are verified accounts with all permissions. For narrower access, pass `grants: [{ account: 'helper', permission: 'players.inspect' }]` to `createPlatform`. The account ID is supplied separately by the trusted host, never inferred from a name or player metadata. Only the admin list grants the reserved `admin` permission. Resources can use `server.allow(role, permission)` to grant ordinary permissions through profile roles.

| Resource API | Behaviour |
| --- | --- |
| `server.command(name, handler, permission?)` | Register a lowercase name without the slash. The handler receives the player and an array of whitespace-separated arguments. |
| `server.allow(role, permission)`, `server.allowed(id, permission)` | Define role permissions during setup and check them in a handler. |
| `server.profile(id)` | Access a connected player's balance, inventory, role and persistence flag during a handler. |
| `profile.credit(n)`, `profile.debit(n)` | Add or spend positive whole units. Debit returns false for insufficient funds. |
| `profile.give(item, n)`, `profile.take(item, n)` | Add or remove positive item counts. The count defaults to one. Take returns false for insufficient stock. |
| `profile.get(key)`, `profile.set(key, value)` | Save a string, number or boolean. Set null to delete. |
| `server.world.get(key)`, `server.world.set(key, value)` | Store game-wide settings such as weather, time or a notice. Scripts must apply them to the game. |

Storage is scoped by database path and game ID. Use one file per independent world. Within each event, profile and world mutations commit together. Throwing rolls back changes and discards queued commands. Game commands run after commit, so a game adapter rejecting an action cannot undo an earlier database purchase. Keep handlers short and avoid external waits during a transaction.

To embed the resource host, call `await createPlatform({ game, resources, database, admins, watch })` from `@justaddmp/sdk`. Dispatch a connection with `await host.dispatch(event, verifiedAccountId)` only after server-side authentication. Omit the second argument for guests. Forward other events with `host.dispatch(event)` and commands with `host.command(id, '/balance')`. Apply the returned command arrays in order. Use `await host.reload()` for an explicit reload and `await host.close()` on shutdown.

### Reloading scripts

Use `defineResource` for typed resource setup. To run a single plugin without the SQLite profile layer, call `await createPluginHost({ game, plugin: './mode.mjs', watch: true })`. It accepts the same events as `createHost`, including raw `playerCommand` text. For TypeScript, use the `FilePlugin` type and compile to a JavaScript entry file before loading.

Both file-backed hosts offer `reload()` and `close()`. Register cleanup during setup, for example `server.onDispose(() => subscription.close())`. Cleanup runs in reverse order on replacement, failed setup and shutdown. A failed replacement cleans up only its own registrations. Side effects outside the SDK remain the script author's responsibility.

Automatic reload watches the entry files and swaps registrations between events. A failed setup keeps the previous generation active. Existing players stay connected and their connect handlers do not run again. Imported dependencies use Node's module cache. Restart to refresh shared dependencies or release cached module generations after extensive development. Avoid top-level timers and other unmanaged side effects in resources.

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

The tests use simulated events and a local test process. They need no game binaries or accounts. The framework lives in [Core](https://github.com/JustAddMP/core) and the game adapter lives in [MafiaDE](https://github.com/JustAddMP/MafiaDE).

For the optional end-to-end checks, clone the standalone server into `../server`, build its native worker, then run `npm run integration`. These checks launch the worker on temporary loopback ports and exercise the welcome plugin, movement correction, seat ownership, disconnection and control channel separation.

Only run trusted scripts. A plugin has the same filesystem and network access as its Node process. Keep the control pipe private. Exposing it to untrusted clients would let them submit server commands directly.

# Scripting bridge v1

Use UTF-8 JSON records separated by LF. The input reader also accepts CRLF, blank lines, and a final record without a trailing newline. Every record carries `"v":1`. Each process handles one game and one session. Console diagnostics use stderr. Keep stdout exclusively for protocol records.

## Event host

`node bin/host.mjs <plugin.mjs>` imports a trusted ES module. The first event supplies the game ID for plugin setup. Each event produces zero or more commands followed by `{"v":1,"done":true}`. Send events in server order.

```jsonl
{"v":1,"event":"playerConnect","game":"test","player":{"id":1,"name":"Adam","health":75}}
{"v":1,"event":"playerUpdate","game":"test","player":{"id":1,"health":100}}
{"v":1,"event":"playerCommand","game":"test","player":{"id":1},"text":"/help"}
{"v":1,"event":"playerDeath","game":"test","player":{"id":1}}
{"v":1,"event":"playerDisconnect","game":"test","player":{"id":1}}
```

A connection requires a previously unused ID, name and health. Later events require an active ID and inherit omitted fields. A player command delivers text to its handler using the existing player snapshot. Death sets the event snapshot's health to zero. Disconnect releases the ID. After reconnect, the old connection's player references stay invalid. Setup runs once. Dispatch is serial. A failed handler discards that batch's commands and leaves the roster at its last observed server state.

## Server wrapper

`node bin/server.mjs <server-executable> <plugin.mjs> --game <id>` starts the specified executable using `--stdio --game <id>` and no shell. A server path ending in `.mjs` runs under the current Node executable. This permits testing against `fixtures/server.mjs`.

The wrapper's stdin accepts the following command shapes. Plugins can issue the final four through player methods.

```jsonl
{"v":1,"command":"connect","id":1,"name":"Adam"}
{"v":1,"command":"move","id":1,"seq":1,"position":[0.1,0,0]}
{"v":1,"command":"claim","id":1,"entity":42,"seat":0}
{"v":1,"command":"release","id":1}
{"v":1,"command":"damage","id":1,"amount":25}
{"v":1,"command":"snapshot"}
{"v":1,"command":"disconnect","id":1}
{"v":1,"command":"sendMessage","id":1,"message":"Welcome!"}
{"v":1,"command":"setHealth","id":1,"health":100}
{"v":1,"command":"respawn","id":1}
{"v":1,"command":"extension","id":1,"game":"test","action":"setOutfit","args":["suit"]}
```

The server sends a `done` record after each individual command. The wrapper consumes that marker, dispatches event records to the plugin and forwards server data to stdout. The resulting plugin commands are queued in order and fully drained before the next caller command. On EOF the wrapper closes the child's stdin and waits for it to exit. The server may impose narrower limits and reject unsupported commands. It must emit updates to keep plugin snapshots current.

## Loopback adapter

The `@justaddmp/sdk/client` subpath uses a separate JSONL TCP connection to `127.0.0.1`. It sends a connection request with game and name. A successful reply assigns the player ID. Later commands use the socket's identity. The server reports accepted moves in snapshots and returns an error and a current snapshot on rejection.

```jsonl
{"v":1,"command":"connect","game":"test","name":"Adam"}
{"v":1,"accepted":true,"id":1}
{"v":1,"command":"move","seq":1,"position":[0.1,0,0]}
{"v":1,"snapshot":true,"game":"test","revision":2,"players":[{"id":1,"name":"Adam","health":100,"entity":0,"seat":0,"seq":1,"position":[0.1,0,0]}]}
{"v":1,"command":"claim","entity":42,"seat":0}
{"v":1,"command":"release"}
{"v":1,"command":"snapshot"}
{"v":1,"command":"disconnect"}
```

Movement sequences start at 1 and increase through the unsigned 32-bit range. Positions must have three finite numbers. Seat indices are 0 through 7. Claimed entity IDs are positive safe integers. A snapshot with entity 0 means the player has no seat. A targeted message has `message` and `id` fields. A rejection includes an `error` string. An adapter never sends a completion marker.

## Limits and errors

- Player IDs are unsigned 32-bit integers. Damage is a positive unsigned 32-bit integer. Health is an integer in the inclusive range 0 to 100.
- Game IDs and extension names use up to 64 ASCII letters, digits, underscores, hyphens and dots. Game IDs start with a letter or digit. Actions start with a letter.
- Names allow 64 UTF-8 bytes. Messages and string arguments allow 256 bytes each. Strings must be nonblank, well-formed and free of ASCII control characters.
- Extensions carry the exact session game ID and up to 16 scalar arguments. Boolean values, finite numbers and strings are allowed.
- Input records are limited to 64 KiB before LF. Individual child responses are limited to 4 MiB. Each event allows 64 commands and each caller request allows 256 total commands including the original. Avoid self-triggering update handlers.
- The child gets a ten-second response deadline per request. Use external process supervision for untrusted or potentially stalled workloads. Plugins are trusted code running in the wrapper itself.
- Invalid input, handler errors or child protocol failures end the CLI with a nonzero exit status and a diagnostic on stderr. Commands already accepted by a child stay committed. Rebuild the roster from current server events before resuming in a new process.

#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { createHost } from '../src/index.mjs'
import { emit, pluginAt, records, run } from '../src/io.mjs'
import { gameId, request } from '../src/protocol.mjs'

await run(async ([exe, path, flag, game, extra]) => {
  if (!exe || !path || flag !== '--game' || !game || extra) {
    throw new Error('Usage: justaddmp-server <server-executable> <plugin.mjs> --game <game-id>')
  }
  gameId(game)
  const host = await createHost(await pluginAt(path), game)
  const args = ['--stdio', '--game', game]
  const script = exe.endsWith('.mjs')
  const child = spawn(script ? process.execPath : resolve(exe), script ? [resolve(exe), ...args] : args, {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true
  })
  let failure
  child.once('error', error => { failure = error })
  child.stdin.on('error', error => { failure = error })
  const closed = new Promise(resolve => child.once('close', resolve))
  const output = records(child.stdout, 4 * 1024 * 1024)
  try {
    // Finish the complete causal chain from one request, including all plugin
    // responses, before reading the next request or closing on EOF.
    for await (const input of records(process.stdin)) {
      const queue = [request(input, game)]
      for (let i = 0; i < queue.length; i++) {
        if (failure) throw failure
        const timer = setTimeout(() => {
          failure = new Error('Server response exceeded 10 seconds')
          child.kill()
        }, 10_000)
        try {
          await emit(queue[i], child.stdin)
          while (true) {
            const next = await output.next()
            if (next.done) throw failure ?? new Error('Server closed before done')
            const record = next.value
            if (record.done === true) break
            if (record.event !== undefined) {
              const commands = await host.dispatch(record)
              if (queue.length + commands.length > 256) throw new Error('Plugin command loop')
              for (const cmd of commands) queue.push(request(cmd, game))
            }
            await emit(record)
          }
        } finally {
          clearTimeout(timer)
        }
      }
    }
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), 10_000)
    const code = await closed
    clearTimeout(timer)
    if (failure) throw failure
    if (code !== 0) throw new Error('Server failed to exit cleanly')
  } finally {
    if (child.exitCode === null && !child.killed) child.kill()
  }
})

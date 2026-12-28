#!/usr/bin/env node
import { createHost } from '../src/index.mjs'
import { emit, pluginAt, records, run } from '../src/io.mjs'

await run(async ([path, extra]) => {
  if (!path || extra) throw new Error('Usage: justaddmp-host <plugin.mjs>')
  const plugin = await pluginAt(path)
  let host
  for await (const event of records(process.stdin)) {
    host ??= await createHost(plugin, event.game)
    for (const command of await host.dispatch(event)) await emit(command)
    await emit({ v: 1, done: true })
  }
})

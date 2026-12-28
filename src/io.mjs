import { Console } from 'node:console'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { definePlugin } from './index.mjs'

export async function pluginAt(path) {
  // Keep stdout reserved for protocol records, even during module evaluation.
  globalThis.console = new Console(process.stderr, process.stderr)
  return definePlugin((await import(pathToFileURL(resolve(path)).href)).default)
}

export async function* records(stream, maxBytes = 65_536) {
  const decoder = new TextDecoder('utf8', { fatal: true })
  let chunks = []
  let bytes = 0
  function append(slice) {
    bytes += slice.length
    if (bytes > maxBytes) throw new RangeError('JSON line exceeds byte limit')
    if (slice.length) chunks.push(slice)
  }
  function finish() {
    const line = decoder.decode(Buffer.concat(chunks, bytes)).trim()
    chunks = []
    bytes = 0
    if (line === '') return
    const item = JSON.parse(line)
    if (item?.v !== 1) throw new TypeError('Expected a v1 record')
    return item
  }
  for await (const chunk of stream) {
    let start = 0
    for (let i = chunk.indexOf(10); i >= 0; i = chunk.indexOf(10, start)) {
      append(chunk.subarray(start, i))
      const record = finish()
      if (record) yield record
      start = i + 1
    }
    append(chunk.subarray(start))
  }
  if (bytes) {
    const record = finish()
    if (record) yield record
  }
}

export function emit(record, target = process.stdout) {
  return new Promise((resolve, reject) => {
    target.write(JSON.stringify(record) + '\n', err => err ? reject(err) : resolve())
  })
}

export async function run(main) {
  process.stdout.on('error', err => {
    process.exitCode = 1
    process.stderr.write(err.message + '\n')
  })
  try {
    await main(process.argv.slice(2))
  } catch (error) {
    process.exitCode = 1
    process.stderr.write((error?.message ?? String(error)) + '\n')
  }
}

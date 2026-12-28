import type { Metadata, PlayerState } from './index.mjs'

export type Position = readonly [number, number, number]

export interface RemotePlayer extends PlayerState {
  readonly metadata: Metadata
  readonly seq: number
  readonly position: Position
  readonly entity: number
  readonly seat: number
}

export interface Snapshot {
  readonly game: string
  readonly revision: number
  readonly players: readonly RemotePlayer[]
}

export interface ClientEvents {
  snapshot: [snapshot: Snapshot]
  message: [message: string]
  rejected: [reason: string]
  fault: [error: Error]
  drain: []
  close: []
}

export interface Client {
  readonly id: number
  readonly connected: boolean
  readonly state: Snapshot | undefined
  readonly local: RemotePlayer | undefined
  readonly position: Position | undefined
  readonly pendingSeq: number | undefined
  on<K extends keyof ClientEvents>(event: K, handler: (...args: ClientEvents[K]) => void): () => void
  move(position: Position): number
  claim(entity: number, seat: number): void
  release(): void
  snapshot(): void
  command(text: string): void
  disconnect(): Promise<void>
}

export function connect(options: {
  port: number
  game: string
  name: string
  token?: string
  timeoutMs?: number
}): Promise<Client>

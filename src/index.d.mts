export type Argument = number | boolean | string
export type Actions = Record<string, readonly Argument[]>
export type EventName = 'playerConnect' | 'playerDisconnect' | 'playerUpdate' | 'playerDeath'

export interface PlayerState {
  readonly id: number
  readonly name: string
  readonly health: number
}

export interface Player<A extends Actions = Actions> extends PlayerState {
  sendMessage(message: string): void
  setHealth(health: number): void
  respawn(): void
  extension<K extends keyof A & string>(action: K, ...args: A[K]): void
}

export interface Server<A extends Actions = Actions> {
  readonly game: string
  readonly players: readonly Player<A>[]
  player(id: number): Player<A> | undefined
  on(event: EventName, handler: (player: Player<A>) => void | Promise<void>): void
}

export type Plugin<A extends Actions = Actions> = (server: Server<A>) => void | Promise<void>
export type ServerEvent = { v: 1, game: string } & (
  { event: 'playerConnect', player: PlayerState } |
  { event: Exclude<EventName, 'playerConnect'>, player: { id: number } & Partial<PlayerState> }
)
export type Command = { v: 1, id: number } & (
  { command: 'setHealth', health: number } |
  { command: 'sendMessage', message: string } |
  { command: 'respawn' } |
  { command: 'extension', game: string, action: string, args: Argument[] }
)
export interface Host<A extends Actions = Actions> {
  readonly server: Server<A>
  dispatch(event: ServerEvent): Promise<Command[]>
}
export function definePlugin<A extends Actions = Actions>(plugin: Plugin<A>): Plugin<A>
export function createHost<A extends Actions = Actions>(plugin: Plugin<A>, game: string): Promise<Host<A>>

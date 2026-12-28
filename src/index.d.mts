export type Argument = number | boolean | string
export type Metadata = Readonly<Record<string, Argument | null | undefined>>
export type Actions = Record<string, readonly Argument[]>
export type EventName = 'playerConnect' | 'playerDisconnect' | 'playerUpdate' | 'playerDeath'

export interface PlayerState {
  readonly id: number
  readonly name: string
  readonly health: number
}

export interface Player<A extends Actions = Actions> extends PlayerState {
  readonly metadata: Metadata
  readonly position: readonly [number, number, number] | undefined
  readonly seq: number
  readonly entity: number
  readonly seat: number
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
  on(event: 'playerCommand', handler: (player: Player<A>, text: string) => void | Promise<void>): void
}

export type Plugin<A extends Actions = Actions> = (server: Server<A>) => void | Promise<void>
type PlayerFields = {
  position?: readonly [number, number, number]
  seq?: number
  seat?: number
  entity?: number
  [key: string]: unknown
}
export type ServerEvent = { v: 1, game: string } & (
  { event: 'playerCommand', player: { id: number } & PlayerFields, text: string } |
  { event: 'playerConnect', player: PlayerState & PlayerFields } |
  { event: Exclude<EventName, 'playerConnect'>, player: { id: number } & Partial<PlayerState> & PlayerFields }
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

export interface Storage {
  get(field: string): Argument | undefined
  set(field: string, value: Argument | null): void
}

export interface Profile extends Storage {
  readonly persistent: boolean
  readonly balance: number
  readonly inventory: Readonly<Record<string, number | undefined>>
  readonly role: string
  setRole(role: string): void
  credit(amount: number): void
  debit(amount: number): boolean
  give(item: string, count?: number): void
  take(item: string, count?: number): boolean
}

export interface ScriptLifecycle {
  onDispose(cleanup: () => void | Promise<void>): void
}

export type FilePlugin<A extends Actions = Actions> = (server: Server<A> & ScriptLifecycle) => void | Promise<void>
export interface PluginHost<A extends Actions = Actions> extends Host<A> {
  reload(): Promise<void>
  close(): Promise<void>
}
export function createPluginHost<A extends Actions = Actions>(options: {
  game: string
  plugin: string
  watch?: boolean
}): Promise<PluginHost<A>>

export interface ResourceServer<A extends Actions = Actions> extends ScriptLifecycle, Omit<Server<A>, 'on'> {
  readonly world: Storage
  profile(id: number): Profile
  allow(role: string, permission: string): void
  allowed(id: number, permission: string): boolean
  on(event: EventName, handler: (player: Player<A>) => void | Promise<void>): void
  command(name: string, handler: (player: Player<A>, args: string[]) => void | Promise<void>, permission?: string): void
}

export type Resource<A extends Actions = Actions> = (server: ResourceServer<A>) => void | Promise<void>
export function defineResource<A extends Actions = Actions>(setup: Resource<A>): Resource<A>
export interface Platform extends Host {
  dispatch(event: ServerEvent, trustedAccount?: string): Promise<Command[]>
  command(id: number, text: string): Promise<Command[]>
  reload(): Promise<void>
  close(): Promise<void>
}
export function createPlatform(options: {
  game: string
  resources?: string[]
  database?: string
  admins?: string[]
  grants?: { account: string; permission: string }[]
  watch?: boolean
}): Promise<Platform>

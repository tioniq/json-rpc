import { EventDispatcher, type EventObserver } from "@tioniq/eventiq"
import type { Channel, Logger } from "../src"

type SendImpl = (message: string) => void | Promise<void>

/**
 * A channel that records what the peer sends and lets the test inject raw
 * incoming messages
 */
export class TestChannel implements Channel<string> {
  readonly sent: string[] = []
  sendImpl: SendImpl | undefined
  closeImpl: (() => void | Promise<void>) | undefined
  isOpen: boolean | undefined

  private readonly _onMessage = new EventDispatcher<string>()
  private readonly _onClose = new EventDispatcher()
  private readonly _onOpen = new EventDispatcher()

  get onMessage(): EventObserver<string> {
    return this._onMessage
  }

  get onClose(): EventObserver {
    return this._onClose
  }

  get onOpen(): EventObserver {
    return this._onOpen
  }

  send(message: string): void | Promise<void> {
    this.sent.push(message)
    return this.sendImpl?.(message)
  }

  close(): void | Promise<void> {
    if (this.closeImpl) {
      return this.closeImpl()
    }
    this.dispatchClose()
  }

  dispatchClose(): void {
    this.isOpen = false
    this._onClose.dispatch()
  }

  dispatchOpen(): void {
    this.isOpen = true
    this._onOpen.dispatch()
  }

  /**
   * Deliver a message to the peer. Non-string values are JSON encoded
   */
  receive(message: unknown): void {
    this._onMessage.dispatch(
      typeof message === "string" ? message : JSON.stringify(message),
    )
  }

  /**
   * Sent messages, JSON decoded
   */
  // biome-ignore lint/suspicious/noExplicitAny: test inspection helper
  get sentMessages(): any[] {
    return this.sent.map((m) => JSON.parse(m))
  }
}

export function createLogger(): Logger & {
  error: jest.Mock
  warn: jest.Mock
  info: jest.Mock
  debug: jest.Mock
} {
  return {
    error: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
  }
}

/**
 * The value a promise rejects with; fails if it resolves
 */
export async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (e) {
    return e
  }
  throw new Error("Expected the promise to reject")
}

/**
 * Wait until pending promise callbacks and immediate timers have run
 */
export function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

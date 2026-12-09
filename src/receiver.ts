import { Disposable } from "@tioniq/disposiq"
import { EventDispatcher, type EventObserver } from "@tioniq/eventiq"
import type { Channel } from "./channel.ts"
import type { Deserializer } from "./json-rpc.ts"
import type * as rpc from "./types.ts"

export interface RpcMessageReceiverOptions {
  channel: Channel<string>
  deserializer: Deserializer
  checkIncomingVersion?: boolean
  /**
   * Receives an exception thrown while a message (or one message of a batch)
   * was handled. Nothing thrown while handling a message escapes into the
   * channel's message listener
   */
  onError: (error: unknown, message: unknown) => void
}

export interface ParseMessageFailedEvent {
  message: string
  error: unknown
}

export interface InvalidRequestEvent {
  request: unknown
  error: unknown
}

/**
 * A response with an id whose error member is not a valid error object
 */
export interface InvalidErrorResponseEvent {
  id: rpc.RequestId
  response: { error?: unknown }
}

type MessageObject = {
  id?: rpc.RequestId | null
  method?: string
  error?: rpc.Error
  params?: unknown
  result?: unknown
}

export class RpcMessageReceiver extends Disposable {
  private readonly _channel: Channel<string>
  private readonly _checkIncomingVersion: boolean
  private readonly _deserializer: Deserializer
  private readonly _onError: (error: unknown, message: unknown) => void
  private readonly _onParseMessageFailed =
    new EventDispatcher<ParseMessageFailedEvent>()
  private readonly _onInvalidRequest =
    new EventDispatcher<InvalidRequestEvent>()
  private readonly _onGeneralError = new EventDispatcher<rpc.Error>()
  private readonly _onInvalidErrorResponse =
    new EventDispatcher<InvalidErrorResponseEvent>()
  private readonly _onRequestError = new EventDispatcher<{
    id: rpc.RequestId
    error: rpc.Error
  }>()
  private readonly _onNotification = new EventDispatcher<rpc.Notification>()
  private readonly _onRequest = new EventDispatcher<rpc.Request>()
  private readonly _onResponse = new EventDispatcher<rpc.Response>()

  constructor(options: RpcMessageReceiverOptions) {
    super()
    this._channel = options.channel
    this._checkIncomingVersion = options.checkIncomingVersion ?? false
    this._deserializer = options.deserializer
    this._onError = options.onError
    this.addDisposable(
      this._channel.onMessage.subscribe((m) => this._parseMessage(m)),
    )
  }

  get onParseMessageFailed(): EventObserver<ParseMessageFailedEvent> {
    return this._onParseMessageFailed
  }

  get onInvalidRequest(): EventObserver<InvalidRequestEvent> {
    return this._onInvalidRequest
  }

  get onGeneralError(): EventObserver<rpc.Error> {
    return this._onGeneralError
  }

  get onInvalidErrorResponse(): EventObserver<InvalidErrorResponseEvent> {
    return this._onInvalidErrorResponse
  }

  get onRequestError(): EventObserver<{ id: rpc.RequestId; error: rpc.Error }> {
    return this._onRequestError
  }

  get onNotification(): EventObserver<rpc.Notification> {
    return this._onNotification
  }

  get onRequest(): EventObserver<rpc.Request> {
    return this._onRequest
  }

  get onResponse(): EventObserver<rpc.Response> {
    return this._onResponse
  }

  private _parseMessage(message: string): void {
    let data: unknown
    try {
      data = this._deserializer(message)
    } catch (e) {
      this._parseMessageFailed(message, e)
      return
    }
    if (!(data instanceof Promise)) {
      this._handleMessage(data)
      return
    }
    data.then(
      (d) => this._handleMessage(d),
      (e) => this._parseMessageFailed(message, e),
    )
  }

  private _parseMessageFailed(message: string, error: unknown): void {
    this._guard(message, () =>
      this._onParseMessageFailed.dispatch({ message, error }),
    )
  }

  private _handleMessage(data: unknown): void {
    if (Array.isArray(data) && data.length > 0) {
      // Every message of a batch is handled on its own: one that fails does
      // not keep the others from being handled
      for (const item of data) {
        this._guard(item, () => this._handleMessageObject(item))
      }
      return
    }
    this._guard(data, () => this._handleSingleMessage(data))
  }

  private _handleSingleMessage(data: unknown): void {
    if (typeof data !== "object" || data === null) {
      this._onInvalidRequest.dispatch({
        request: data,
        error: new Error("Invalid request"),
      })
      return
    }
    if (Array.isArray(data)) {
      this._onInvalidRequest.dispatch({
        request: data,
        error: new Error("Empty batch"),
      })
      return
    }
    this._handleMessageObject(data)
  }

  /**
   * Run the handling of a message, reporting what it throws to the error
   * callback instead of letting it escape
   */
  private _guard(message: unknown, action: () => void): void {
    try {
      action()
    } catch (e) {
      try {
        this._onError(e, message)
      } catch {
        // Reporting failed as well: there is nowhere left to report to
      }
    }
  }

  private _handleMessageObject(data: MessageObject): void {
    if (typeof data !== "object" || data === null) {
      this._onInvalidRequest.dispatch({
        request: data,
        error: new Error("Response is not an object"),
      })
      return
    }
    if (this._checkIncomingVersion) {
      const version = (
        data as {
          jsonrpc?: string
        }
      ).jsonrpc
      if (version !== "2.0") {
        this._onInvalidRequest.dispatch({
          request: data,
          error: new Error("Invalid JSON-RPC version"),
        })
        return
      }
    }
    const id = data.id
    if (id != null && typeof id !== "string" && typeof id !== "number") {
      this._onInvalidRequest.dispatch({
        request: data,
        error: new Error("Id is not a string, a number or null"),
      })
      return
    }
    const method = data.method
    if (method != undefined) {
      if (typeof method !== "string") {
        this._onInvalidRequest.dispatch({
          request: data,
          error: new Error("Method is not a string"),
        })
        return
      }
      const params = data.params
      if (id == null) {
        this._handleNotification(method, params)
        return
      }
      this._handleRequest(method, id, params)
      return
    }
    const error = data.error
    if (error != undefined) {
      if (!isRpcError(error)) {
        if (id != null) {
          // The peer decides: it may settle a pending request with this id
          this._onInvalidErrorResponse.dispatch({ id, response: data })
          return
        }
        this._onInvalidRequest.dispatch({
          request: data,
          error: new Error("Error object is invalid"),
        })
        return
      }
      if (id == null) {
        this._handleGeneralError(error)
        return
      }
      this._handleRequestError(id, error)
      return
    }
    if (id == null) {
      this._onInvalidRequest.dispatch({
        request: data,
        error: new Error(
          "result" in data
            ? "Result without id"
            : "Message is not a request, a notification or a response",
        ),
      })
      return
    }
    // A success response: "result" may be null or, from lenient peers, absent
    this._handleRequestResult(id, data.result ?? null)
  }

  private _handleGeneralError(error: rpc.Error): void {
    this._onGeneralError.dispatch(error)
  }

  private _handleRequestError(id: rpc.RequestId, error: rpc.Error): void {
    this._onRequestError.dispatch({ id, error })
  }

  private _handleRequestResult(id: rpc.RequestId, result: unknown): void {
    this._onResponse.dispatch({ id, result })
  }

  private _handleNotification(method: string, params: unknown): void {
    this._onNotification.dispatch({ method, params })
  }

  private _handleRequest(
    method: string,
    id: rpc.RequestId,
    params: unknown,
  ): void {
    this._onRequest.dispatch({ method, id, params })
  }
}

function isRpcError(e: unknown): e is rpc.Error {
  return typeof e === "object" && e !== null && "code" in e && "message" in e
}

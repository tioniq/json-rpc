import {
  DisposableAction,
  DisposableStore,
  type Disposiq,
  type IDisposable,
} from "@tioniq/disposiq"
import { EventObserver, EventSafeDispatcher } from "@tioniq/eventiq"
import type { Channel } from "./channel.ts"
import { INTERNAL_ERROR } from "./error-codes.ts"
import { ConnectionClosedException, Errors, RpcException } from "./errors.ts"
import type { Logger } from "./logger/logger.ts"
import { noopLogger } from "./logger/noop-logger.ts"
import {
  type InvalidErrorResponseEvent,
  type InvalidRequestEvent,
  RpcMessageReceiver,
} from "./receiver.ts"
import { RpcMessageSender } from "./sender.ts"
import { defaultTimeProvider } from "./time/default-time-provider.ts"
import type { TimeProvider } from "./time/time-provider.ts"
import type { Tracer } from "./tracer/tracer.ts"
import { TracerImpl } from "./tracer/tracer-impl.ts"
import type * as rpc from "./types.ts"
import type { RequestId } from "./types.ts"
import {
  handlePromiseOrValueFunction,
  type PromiseOrValue,
  runPromiseOrValue,
} from "./utils/async.ts"
import { Completer } from "./utils/completer.ts"
import { uuid } from "./utils/uuid.ts"

type NotificationListener = (params: unknown) => void

export type Deserializer = (data: string) => PromiseOrValue<unknown>
export type Serializer = (data: unknown) => PromiseOrValue<string>

export interface PeerOptions {
  /**
   * Peer identifier. If not provided, the random UUID will be generated
   */
  id?: string

  /**
   * Logger instance. If not provided, the no-op logger will be used
   */
  logger?: Logger

  /**
   * Time provider. If not provided, the default time provider will be used
   */
  timeProvider?: TimeProvider

  /**
   * Serializer function. If not provided, the JSON.stringify will be used
   */
  serializer?: Serializer

  /**
   * Deserializer function. If not provided, the JSON.parse will be used
   */
  deserializer?: Deserializer

  /**
   * Whenever the messages should be batched before sending. If the value is
   * provided, the messages will be batched and sent with the specified delay
   * in milliseconds. If the value is not provided, the messages will be sent
   * immediately. If the value is 0, the messages will be sent in the next
   * event loop iteration
   * @default undefined
   */
  batchDelay?: number

  /**
   * Whether to include the Json-RPC version in the messages
   * @default true
   */
  includeVersion?: boolean

  /**
   * Whether to check the incoming Json-RPC version. If the version is not
   * provided or not equal to 2.0, the message will be ignored and an error will
   * be sent
   * @default false
   */
  checkIncomingVersion?: boolean

  /**
   * Whether to close the channel when the Peer instance is disposed
   * @default false
   * @see {@link Channel.close}
   */
  closeChannelOnDispose?: boolean

  /**
   * Exception details provider. If provided, the details of the exception will
   * be passed to this function and the result will be sent as the error data.
   * If the result is undefined, the error data will be omitted
   * @example
   * ```ts
   * const peer = new Peer(channel, {
   *   exceptionDetailsProvider: (e) => {
   *     if (e instanceof Error) {
   *       return {
   *         name: e.name,
   *         message: e.message,
   *         stack: e.stack
   *       }
   *     }
   *     return {
   *        message: e.toString()
   *     }
   *   }
   * })
   * ```
   *
   * @param e
   */
  exceptionDetailsProvider?: (e: unknown) => unknown
}

let ordinal = 0

/**
 * Json-RPC 2.0 Duplex Peer implementation. Can be used for both client and server sides.
 *
 * {@link https://www.jsonrpc.org/specification}
 */
export class Peer implements IDisposable {
  /**
   * @internal
   */
  private readonly _disposables = new DisposableStore()
  /**
   * @internal
   */
  private readonly _onClose = new EventSafeDispatcher()
  /**
   * @internal
   */
  private readonly _onOpen = new EventSafeDispatcher()
  /**
   * @internal
   */
  private readonly _onGeneralError = new EventSafeDispatcher<rpc.Error>()
  /**
   * @internal
   */
  private readonly _onNotification = new Map<
    string,
    EventSafeDispatcher<unknown>
  >()
  /**
   * @internal
   */
  private readonly _pendingRequests = new Map<
    rpc.RequestId,
    Completer<unknown>
  >()
  /**
   * Ids of incoming requests that have not been answered yet
   * @internal
   */
  private readonly _unansweredRequests = new Set<rpc.RequestId>()
  /**
   * @internal
   */
  private readonly _requestHandlers = new Map<
    string,
    (request: unknown, requestId: RequestId, method: string) => void
  >()
  /**
   * @internal
   */
  private readonly _sender: RpcMessageSender
  /**
   * @internal
   */
  private readonly _receiver: RpcMessageReceiver
  /**
   * @internal
   */
  private readonly _tracer: TracerImpl
  /**
   * @internal
   */
  private readonly _channel: Channel<string>
  /**
   * @internal
   */
  private readonly _logger: Logger
  /**
   * @internal
   */
  private readonly _timeProvider: TimeProvider
  /**
   * @internal
   */
  private readonly _exceptionDetailsProvider: (e: unknown) => unknown
  /**
   * @internal
   */
  private readonly _id: string
  /**
   * @internal
   */
  private readonly _ordinal = ++ordinal
  /**
   * @internal
   */
  private _closed = false
  /**
   * The channel was not open when the peer was created and has not opened since: the peer counts as closed, but its
   * close is still to come, when the channel closes or the peer is disposed.
   * @internal
   */
  private _awaitingOpen = false
  /**
   * @internal
   */
  private _idCounter = 0

  constructor(channel: Channel<string>, options?: PeerOptions) {
    this._channel = channel
    this._id = options?.id ?? uuid()
    this._logger = options?.logger ?? noopLogger
    this._sender = new RpcMessageSender({
      serializer: options?.serializer ?? JSON.stringify,
      channel: channel,
      batchDelay: options?.batchDelay,
      includeVersion: options?.includeVersion,
    })
    this._receiver = new RpcMessageReceiver({
      deserializer: options?.deserializer ?? JSON.parse,
      channel: channel,
      checkIncomingVersion: options?.checkIncomingVersion,
      onError: (error, message) =>
        this._logger.error("Failed to handle message", { message, error }),
    })
    this._timeProvider = options?.timeProvider ?? defaultTimeProvider
    this._exceptionDetailsProvider =
      options?.exceptionDetailsProvider ?? (() => undefined)
    this._tracer = new TracerImpl(this._timeProvider)
    this._disposables.add(
      this._receiver.onParseMessageFailed.subscribe((e) => {
        this._logger.error("Failed to parse message", e)
        this._replyError(Errors.parseError)
      }),
      this._receiver.onInvalidRequest.subscribe((e) =>
        this._handleInvalidRequest(e),
      ),
      this._receiver.onInvalidErrorResponse.subscribe((e) =>
        this._handleInvalidErrorResponse(e),
      ),
    )
    this._disposables.add(
      this._receiver.onGeneralError.subscribe((e) =>
        this._handleGeneralError(e),
      ),
      this._receiver.onNotification.subscribe((n) =>
        this._handleNotification(n),
      ),
      this._receiver.onRequestError.subscribe((r) => {
        this._handleRequestError(r.id, r.error)
      }),
      this._receiver.onResponse.subscribe((r) => {
        this._handleResponse(r)
      }),
      this._receiver.onRequest.subscribe((r) => {
        this._handleRequest(r)
      }),
    )
    this._disposables.add(
      this._receiver,
      channel.onClose?.subscribe(() => this._handleClose()),
      channel.onOpen?.subscribe(() => this._handleOpen()),
      () => this._handleClose(),
    )
    if (options?.closeChannelOnDispose && typeof channel.close === "function") {
      this._disposables.add(() =>
        handlePromiseOrValueFunction(
          () => channel.close?.(),
          noop,
          (e) => this._logger.error("Failed to close the channel", e),
        ),
      )
    }
    if (this._channel.isOpen === false) {
      this._closed = true
      this._awaitingOpen = true
    }
  }

  /**
   * Peer identifier
   */
  get id(): string {
    return this._id
  }

  /**
   * Peer ordinal. The ordinal is a unique number that is assigned to each
   * instance of the Peer class. The number is incremented for each new instance.
   * The ordinal is useful for debugging and logging purposes, especially when
   * multiple instances of the Peer class are used.
   */
  get ordinal(): number {
    return this._ordinal
  }

  /**
   * Check if the connection is closed
   */
  get closed(): boolean {
    return this._closed
  }

  /**
   * Connection close event. Fired only once when connection closed or the Peer
   * instance disposed, also when the channel closes before it ever opened
   * @example
   * ```ts
   * const peer = new Peer(channel)
   * peer.onClose.subscribe(() => {
   *  console.debug("Peer was closed")
   * })
   * ```
   */
  get onClose(): EventObserver {
    return this._onClose
  }

  /**
   * General error event. Fired when received an error that is not related to the specific request
   * @example
   * ```ts
   * const peer = new Peer(channel)
   * peer.onGeneralError.subscribe((e) => {
   *  console.error("Peer general error", e)
   * })
   * ```
   */
  get onGeneralError(): EventObserver<rpc.Error> {
    return this._onGeneralError
  }

  get tracer(): Tracer {
    return this._tracer
  }

  /**
   * Dispose the Peer instance. Will unsubscribe from all events.
   * The connection will be closed if the option
   * `closeChannelOnDispose` is set to true.
   * Will throw {@link ConnectionClosedException} to all pending requests even
   * if `closeChannelOnDispose` is set to false.
   */
  dispose(): void {
    this._disposables.dispose()
  }

  /**
   * Send a request with the method and specified params
   * @param method request method
   * @param params request payload data. Must be provided
   * @return a response value if the request completed successfully
   * @throws RpcException (as a rejection) when the other side answered with an
   * error. Its `code`, `message` and `data` are those of the error object
   * @throws ConnectionClosedException (as a rejection) when the connection
   * closed during the request. Thrown synchronously when the connection is
   * already closed
   * @throws ObjectDisposedException synchronously when the peer is disposed
   * @example
   * ```ts
   * const peer = new Peer(channel)
   * // ...
   * const response = await peer.sendRequest("cart.add", {
   *  productId: productId
   * })
   * console.info("Product", productId, "is added to the card with response", response)
   * ```
   */
  sendRequest(method: string, params?: unknown): Promise<unknown> {
    this._disposables.throwIfDisposed()
    this._checkConnection()
    const id = ++this._idCounter
    const completer = new Completer<unknown>()
    this._pendingRequests.set(id, completer)
    const request: rpc.Request = {
      id: id,
      method: method,
      params: params,
    }
    return this._tracer.outcomeRequest.start(
      {
        peer: this,
        request: request,
      },
      async () => {
        handlePromiseOrValueFunction(
          () => this._sendMessage(request),
          noop,
          (e) => {
            completer.completeError(e)
            this._pendingRequests.delete(id)
          },
        )
        return await completer.promise
      },
    )
  }

  /**
   * Send a notification with the method and specified params. A notification
   * is not confirmed: if the channel fails to send it asynchronously, the
   * failure is reported to the logger only
   * @param method notification method
   * @param params notification payload
   * @throws ConnectionClosedException when the connection is closed
   */
  sendNotification(method: string, params?: unknown): void {
    this._disposables.throwIfDisposed()
    this._checkConnection()
    const notification: rpc.Notification = {
      method: method,
      params: params,
    }
    const result = this._tracer.outcomeNotification.start(
      {
        peer: this,
        notification: notification,
      },
      () => this._sendMessage(notification),
    )
    if (result instanceof Promise) {
      result.catch((e: unknown) => {
        this._logger.error("Failed to send notification", {
          notification,
          error: e,
        })
      })
    }
  }

  /**
   * Send an error
   * @param error
   * @param requestId if provided the error will associate with the request, otherwise - it will be sent as a general error (with `"id": null`)
   */
  sendError(error: rpc.Error, requestId?: rpc.RequestId | undefined): void {
    if (requestId !== undefined) {
      this._unansweredRequests.delete(requestId)
    }
    this._disposables.throwIfDisposed()
    this._checkConnection()
    const result = this._sendErrorMessage(error, requestId)
    if (result instanceof Promise) {
      result.catch((e: unknown) =>
        this._logErrorSendFailure(error, requestId, e),
      )
    }
  }

  /**
   * Send a response in a custom way
   * @param response response data. The request id and the result must be provided
   */
  sendResponse(response: rpc.Response): void {
    this._unansweredRequests.delete(response.id)
    this._disposables.throwIfDisposed()
    this._checkConnection()
    handlePromiseOrValueFunction(
      () => this._sendResponseMessage(response),
      noop,
      (e) => this._logResponseSendFailure(response, e),
    )
  }

  /**
   * Get an event observer for the specific method. The peer keeps per-method
   * state only while the method has subscribers, so subscribing to many
   * short-lived method names does not grow the peer
   * @param method notification method
   */
  onNotification(method: string): EventObserver<unknown> {
    return new NotificationObserver((action) =>
      this._subscribeNotification(method, action),
    )
  }

  /**
   * Set request handler for the method. The value returned by the handler (or
   * the value its promise resolves with) is sent as the response result; an
   * `undefined` value is sent as `null`. A thrown error (or a rejected promise)
   * is sent as an error response.
   *
   * The handler may also answer the request itself with {@link sendResponse}
   * or {@link sendError} before it returns (or before its promise settles); in
   * that case no further response is sent for the request.
   * @param method request method
   * @param handler request handler
   * @returns disposable object that will unset the handler on dispose
   */
  setRequestHandler<T>(
    method: string,
    handler: rpc.RequestHandler<T>,
  ): Disposiq {
    const internalHandler = (
      request: unknown,
      requestId: RequestId,
      method: string,
    ) => {
      handlePromiseOrValueFunction(
        () =>
          this._tracer.incomeRequest.start(
            {
              peer: this,
              request: {
                id: requestId,
                method: method,
                params: request,
              },
            },
            () =>
              runPromiseOrValue(
                () => handler(request, requestId, method),
                (response) => {
                  if (
                    response === undefined &&
                    !this._unansweredRequests.has(requestId)
                  ) {
                    // Already answered by the handler itself
                    return
                  }
                  this._replyResult({
                    id: requestId,
                    result: response ?? null,
                  })
                },
                (e) => this._replyError(this._errorFromException(e), requestId),
              ),
          ),
        noop,
        noop,
      )
    }
    this._requestHandlers.set(method, internalHandler)
    return new DisposableAction(() => {
      const currentHandler = this._requestHandlers.get(method)
      if (currentHandler === internalHandler) {
        this._requestHandlers.delete(method)
      }
    })
  }

  /**
   * Close the connection. Will throw {@link ConnectionClosedException} to all
   * pending requests
   */
  close(): PromiseOrValue<void> {
    return this._channel.close?.()
  }

  /**
   * @internal
   */
  private _sendMessage(message: JsonRpcMessage): PromiseOrValue<void> {
    return this._sender.sendMessage(message)
  }

  /**
   * @internal
   */
  private _sendErrorMessage(
    error: rpc.Error,
    requestId: rpc.RequestId | undefined,
  ): PromiseOrValue<void> {
    return this._tracer.outcomeError.start(
      {
        peer: this,
        error: error,
        requestId: requestId,
      },
      () =>
        this._sendMessage({
          error: error,
          // JSON-RPC 2.0 requires the id member, null when there is no request
          id: requestId ?? null,
        }),
    )
  }

  /**
   * @internal
   */
  private _sendResponseMessage(response: rpc.Response): PromiseOrValue<void> {
    return this._tracer.outcomeResponse.start(
      {
        peer: this,
        response: response,
      },
      () =>
        this._sendMessage({
          id: response.id,
          result: response.result,
        }),
    )
  }

  /**
   * Send an error the peer answers with by itself while it handles incoming
   * messages. Unlike {@link sendError} it never throws: a closed connection, a
   * channel that throws and a send that rejects are reported to the logger, so
   * a failure cannot escape into the handling of the incoming messages
   * @internal
   */
  private _replyError(error: rpc.Error, requestId?: rpc.RequestId): void {
    if (requestId !== undefined) {
      this._unansweredRequests.delete(requestId)
    }
    if (!this._canReply()) {
      this._logger.debug("Not sending error, the connection is closed", {
        error,
        requestId,
      })
      return
    }
    handlePromiseOrValueFunction(
      () => this._sendErrorMessage(error, requestId),
      noop,
      (e) => this._logErrorSendFailure(error, requestId, e),
    )
  }

  /**
   * Send a response the peer answers with by itself. Never throws, see
   * {@link _replyError}
   * @internal
   */
  private _replyResult(response: rpc.Response): void {
    this._unansweredRequests.delete(response.id)
    if (!this._canReply()) {
      this._logger.debug("Not sending response, the connection is closed", {
        response,
      })
      return
    }
    handlePromiseOrValueFunction(
      () => this._sendResponseMessage(response),
      noop,
      (e) => this._logResponseSendFailure(response, e),
    )
  }

  /**
   * The error object a request handler's exception is answered with. Never
   * throws: an `exceptionDetailsProvider` that throws is reported to the logger
   * and the error goes without details
   * @internal
   */
  private _errorFromException(e: unknown): rpc.Error {
    if (isRpcError(e)) {
      return {
        code: e.code,
        message: e.message,
        data: e.data,
      }
    }
    let details: unknown
    try {
      details = this._exceptionDetailsProvider(e)
    } catch (providerError) {
      this._logger.error("Exception details provider failed", {
        exception: e,
        error: providerError,
      })
      return Errors.serverError
    }
    if (details === undefined) {
      return Errors.serverError
    }
    return {
      ...Errors.serverError,
      data: details,
    }
  }

  /**
   * @internal
   */
  private _canReply(): boolean {
    return !this._closed && !this._disposables.disposed
  }

  /**
   * @internal
   */
  private _logErrorSendFailure(
    error: rpc.Error,
    requestId: rpc.RequestId | undefined,
    exception: unknown,
  ): void {
    this._logger.error("Failed to send error", {
      error,
      requestId,
      exception,
    })
  }

  /**
   * @internal
   */
  private _logResponseSendFailure(
    response: rpc.Response,
    error: unknown,
  ): void {
    this._logger.error("Failed to send response", {
      response,
      error,
    })
  }

  /**
   * @internal
   */
  private _checkConnection(): void {
    if (this._closed) {
      throw new ConnectionClosedException()
    }
  }

  /**
   * Subscribe to the notification method. The dispatcher of the method lives
   * only while it has subscribers
   * @internal
   */
  private _subscribeNotification(
    method: string,
    action: NotificationListener,
  ): Disposiq {
    let dispatcher = this._onNotification.get(method)
    if (dispatcher === undefined) {
      dispatcher = new EventSafeDispatcher<unknown>()
      this._onNotification.set(method, dispatcher)
    }
    const methodDispatcher = dispatcher
    const subscription = methodDispatcher.subscribe(action)
    return new DisposableAction(() => {
      subscription.dispose()
      if (
        !methodDispatcher.hasSubscriptions &&
        this._onNotification.get(method) === methodDispatcher
      ) {
        this._onNotification.delete(method)
      }
    })
  }

  /**
   * @internal
   */
  private _handleGeneralError(error: rpc.Error) {
    this._onGeneralError.dispatch(error, (e) =>
      this._logger.error("General error listener failed", e),
    )
  }

  /**
   * @internal
   */
  private _handleNotification(notification: rpc.Notification) {
    this._tracer.incomeNotification.start(
      {
        peer: this,
        notification: notification,
      },
      () => {
        const dispatcher = this._onNotification.get(notification.method)
        if (!dispatcher) {
          this._logger.debug("Unhandled notification", notification.method)
          return
        }
        dispatcher.dispatch(notification.params, (e) =>
          this._logger.error("Notification listener failed", {
            method: notification.method,
            error: e,
          }),
        )
      },
    )
  }

  /**
   * @internal
   */
  private _handleInvalidRequest(e: InvalidRequestEvent) {
    this._logger.error("Invalid request", e)
    this._replyError({
      ...Errors.invalidRequest,
      data: {
        details:
          (e.error as { message: string })?.message ??
          e.error?.toString() ??
          "Unknown",
      },
    })
  }

  /**
   * An error response whose error member is malformed still settles the
   * pending request it answers, with an internal error carrying the original
   * value. Without a pending request it is an invalid message
   * @internal
   */
  private _handleInvalidErrorResponse(e: InvalidErrorResponseEvent) {
    const completer = this._pendingRequests.get(e.id)
    if (completer === undefined) {
      this._handleInvalidRequest({
        request: e.response,
        error: new Error("Error object is invalid"),
      })
      return
    }
    this._logger.error(
      `Request ${e.id} answered with an invalid error object`,
      e.response,
    )
    this._pendingRequests.delete(e.id)
    completer.completeError(
      new RpcException({
        code: INTERNAL_ERROR,
        message: "Invalid error object",
        data: e.response.error,
      }),
    )
  }

  /**
   * @internal
   */
  private _handleRequestError(requestId: rpc.RequestId, error: rpc.Error) {
    const completer = this._pendingRequests.get(requestId)
    if (completer == undefined) {
      // A response is never answered, not even an unexpected one
      this._logger.error(`Request ${requestId} not found`)
      return
    }
    this._pendingRequests.delete(requestId)
    completer.completeError(new RpcException(error))
  }

  /**
   * @internal
   */
  private _handleResponse(response: rpc.Response) {
    const completer = this._pendingRequests.get(response.id)
    if (completer == null) {
      // A response is never answered, not even an unexpected one
      this._logger.error(`Request ${response.id} not found`)
      return
    }
    this._pendingRequests.delete(response.id)
    completer.complete(response.result)
  }

  /**
   * @internal
   */
  private _handleRequest(request: rpc.Request) {
    const handler = this._requestHandlers.get(request.method)
    if (!handler) {
      this._logger.error(`No request handler for ${request.method}`)
      this._replyError(Errors.methodNotFound, request.id)
      return
    }
    this._unansweredRequests.add(request.id)
    handler(request.params, request.id, request.method)
  }

  /**
   * @internal
   */
  private _handleClose() {
    if (this._closed && !this._awaitingOpen) {
      return
    }
    this._closed = true
    this._awaitingOpen = false
    this._unansweredRequests.clear()
    this._onClose.dispatch(undefined, (e) =>
      this._logger.error("Close listener failed", e),
    )
    if (this._pendingRequests.size == 0) {
      return
    }
    const pendingRequests = Array.from(this._pendingRequests.values())
    this._pendingRequests.clear()
    for (const completer of pendingRequests) {
      completer.completeError(new ConnectionClosedException())
    }
  }

  /**
   * @internal
   */
  private _handleOpen() {
    if (!this._closed) {
      return
    }
    this._closed = false
    this._awaitingOpen = false
    this._onOpen.dispatch(undefined, (e) =>
      this._logger.error("Open listener failed", e),
    )
  }
}

export type JsonRpcErrorMessage = {
  error: rpc.Error
  id: rpc.RequestId | null
}

export type JsonRpcResponseMessage = {
  id: rpc.RequestId
  result: unknown
}

export type JsonRpcRequestMessage = {
  id: rpc.RequestId
  method: string
  params?: unknown
}

export type JsonRpcNotificationMessage = {
  method: string
  params?: unknown
}

export type JsonRpcMessage =
  | JsonRpcErrorMessage
  | JsonRpcResponseMessage
  | JsonRpcRequestMessage
  | JsonRpcNotificationMessage

export function isRpcError(e: unknown): e is rpc.Error {
  return (
    typeof e === "object" &&
    e !== null &&
    "code" in e &&
    "message" in e &&
    typeof e.code === "number" &&
    typeof e.message === "string"
  )
}

/**
 * The observer returned by {@link Peer.onNotification}. It holds no state: every
 * subscription goes to the dispatcher the peer keeps for the method while the
 * method has subscribers
 */
class NotificationObserver extends EventObserver<unknown> {
  private readonly _subscribe: (action: NotificationListener) => Disposiq

  constructor(subscribe: (action: NotificationListener) => Disposiq) {
    super()
    this._subscribe = subscribe
  }

  override subscribe(action: NotificationListener): Disposiq {
    return this._subscribe(action)
  }
}

function noop() {}

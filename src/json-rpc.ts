import {
  DisposableAction,
  DisposableStore,
  type Disposiq,
  type IDisposable,
} from "@tioniq/disposiq"
import { EventObserver, EventSafeDispatcher } from "@tioniq/eventiq"
import type { Channel } from "./channel.ts"
import { INTERNAL_ERROR } from "./error-codes.ts"
import {
  ConnectionClosedException,
  Errors,
  RequestAbortedException,
  RequestTimeoutException,
  RpcException,
} from "./errors.ts"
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

/**
 * The method of the cancel notification when the `cancellation` option does
 * not name one
 */
const DEFAULT_CANCEL_METHOD = "$/cancelRequest"

/**
 * The longest timeout a timer supports. A longer request timeout never fires
 */
const MAX_TIMEOUT = 2_147_483_647

/**
 * How many ids of requests the peer gave up on it remembers, to ignore their
 * late answers quietly
 */
const MAX_CANCELLED_REQUESTS = 1024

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

  /**
   * Timeout in milliseconds of every request sent with {@link Peer.sendRequest}
   * that does not set its own `timeout`. A request not answered in time
   * rejects with {@link RequestTimeoutException}
   * @default undefined (no timeout)
   */
  requestTimeout?: number

  /**
   * Request cancellation over the protocol. JSON-RPC 2.0 has no cancellation;
   * this follows the Language Server Protocol's `$/cancelRequest`, and both
   * sides must enable it:
   * - when a request sent by this peer is aborted or times out, the peer sends
   *   the other side a notification with the params `{ id, reason? }`;
   * - when such a notification arrives for a request this peer has not
   *   answered yet, the signal of the request's handler aborts and the request
   *   is answered with the error {@link Errors.requestCancelled} (code
   *   `-32800`). The handler's own answer is then dropped.
   *
   * `true` uses the method `$/cancelRequest`. The notification is handled by
   * the peer and not delivered to `onNotification` subscribers
   * @default undefined (disabled)
   */
  cancellation?: boolean | CancellationOptions
}

export interface CancellationOptions {
  /**
   * The method of the cancel notification
   * @default "$/cancelRequest"
   */
  method?: string
}

/**
 * A request sent by the peer that waits for its answer
 */
interface PendingRequest {
  readonly completer: Completer<unknown>
  /**
   * Removes the abort listener and the timer of the request, if it has any
   */
  release?: () => void
}

/**
 * The state of an incoming request the peer has passed to a handler. It is the
 * context the handler gets
 */
class IncomingRequest implements rpc.RequestContext {
  /**
   * The request has been answered, by the handler itself or by the peer
   */
  answered = false
  private _controller: AbortController | undefined
  private _aborted = false
  private _reason: unknown

  get signal(): AbortSignal {
    // Created on first use: most handlers never look at the signal
    if (this._controller === undefined) {
      this._controller = new AbortController()
      if (this._aborted) {
        this._controller.abort(this._reason)
      }
    }
    return this._controller.signal
  }

  abort(reason: unknown): void {
    if (this._aborted) {
      return
    }
    this._aborted = true
    this._reason = reason
    this._controller?.abort(reason)
  }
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
  private readonly _pendingRequests = new Map<rpc.RequestId, PendingRequest>()
  /**
   * Ids of sent requests the peer gave up on (aborted or timed out), whose
   * late answers are ignored without an error
   * @internal
   */
  private readonly _cancelledRequests = new Set<rpc.RequestId>()
  /**
   * Incoming requests that have not been answered yet
   * @internal
   */
  private readonly _incomingRequests = new Map<rpc.RequestId, IncomingRequest>()
  /**
   * @internal
   */
  private readonly _requestHandlers = new Map<
    string,
    (
      request: unknown,
      requestId: RequestId,
      method: string,
      context: IncomingRequest,
    ) => void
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
  private readonly _requestTimeout: number | undefined
  /**
   * The method of cancel notifications; undefined when cancellation over the
   * protocol is disabled
   * @internal
   */
  private readonly _cancelMethod: string | undefined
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
    this._requestTimeout = options?.requestTimeout
    const cancellation = options?.cancellation
    this._cancelMethod =
      cancellation === true
        ? DEFAULT_CANCEL_METHOD
        : cancellation
          ? (cancellation.method ?? DEFAULT_CANCEL_METHOD)
          : undefined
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
   * @param options an abort signal and a timeout for the request
   * @return a response value if the request completed successfully
   * @throws RpcException (as a rejection) when the other side answered with an
   * error. Its `code`, `message` and `data` are those of the error object
   * @throws ConnectionClosedException (as a rejection) when the connection
   * closed during the request. Thrown synchronously when the connection is
   * already closed
   * @throws ObjectDisposedException synchronously when the peer is disposed
   * @throws RequestAbortedException (as a rejection) when `options.signal`
   * aborts before the answer arrives, or is already aborted (the request is
   * then not sent)
   * @throws RequestTimeoutException (as a rejection) when the answer does not
   * arrive within the timeout
   * @example
   * ```ts
   * const peer = new Peer(channel)
   * // ...
   * const response = await peer.sendRequest("cart.add", {
   *  productId: productId
   * }, { timeout: 5000 })
   * console.info("Product", productId, "is added to the card with response", response)
   * ```
   */
  sendRequest(
    method: string,
    params?: unknown,
    options?: rpc.RequestOptions,
  ): Promise<unknown> {
    this._disposables.throwIfDisposed()
    this._checkConnection()
    const signal = options?.signal
    if (signal?.aborted) {
      return Promise.reject(new RequestAbortedException(signal.reason))
    }
    const id = ++this._idCounter
    const pending: PendingRequest = { completer: new Completer<unknown>() }
    this._pendingRequests.set(id, pending)
    this._watchRequest(
      id,
      pending,
      signal,
      options?.timeout ?? this._requestTimeout,
    )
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
            this._takePendingRequest(id)
            pending.completer.completeError(e)
          },
        )
        return await pending.completer.promise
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
      this._markAnswered(requestId)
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
    this._markAnswered(response.id)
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
   *
   * The handler gets a {@link rpc.RequestContext} as its last argument. Its
   * `signal` aborts when the request no longer needs an answer: the connection
   * closed or, with the `cancellation` option, the other side cancelled it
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
      context: IncomingRequest,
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
                () => handler(request, requestId, method, context),
                (response) =>
                  this._replyHandlerResult(context, requestId, response),
                (e) => this._replyHandlerError(context, requestId, e),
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
  private _replyError(
    error: rpc.Error,
    requestId?: rpc.RequestId,
    request?: IncomingRequest,
  ): void {
    if (requestId !== undefined) {
      this._markAnswered(requestId, request)
    }
    if (!this._canSend()) {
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
  private _replyResult(response: rpc.Response, request: IncomingRequest): void {
    this._markAnswered(response.id, request)
    if (!this._canSend()) {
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
   * Answer a request with the value its handler returned, unless the request
   * is already answered: by the handler itself, or by the peer because it was
   * cancelled
   * @internal
   */
  private _replyHandlerResult(
    request: IncomingRequest,
    requestId: rpc.RequestId,
    result: unknown,
  ): void {
    if (request.answered) {
      // A handler that answered by itself usually returns nothing
      if (result !== undefined) {
        this._logger.debug(
          `Request ${requestId} is already answered, the handler's result is dropped`,
          result,
        )
      }
      return
    }
    this._replyResult({ id: requestId, result: result ?? null }, request)
  }

  /**
   * Answer a request with the exception its handler threw, unless the request
   * is already answered
   * @internal
   */
  private _replyHandlerError(
    request: IncomingRequest,
    requestId: rpc.RequestId,
    exception: unknown,
  ): void {
    if (request.answered) {
      this._logger.debug(
        `Request ${requestId} is already answered, the handler's exception is dropped`,
        exception,
      )
      return
    }
    this._replyError(this._errorFromException(exception), requestId, request)
  }

  /**
   * Mark an incoming request answered. With `request`, only that request is
   * forgotten, not a later one that reused its id
   * @internal
   */
  private _markAnswered(
    requestId: rpc.RequestId,
    request?: IncomingRequest,
  ): void {
    const current = this._incomingRequests.get(requestId)
    if (request !== undefined) {
      request.answered = true
      if (current !== request) {
        return
      }
    } else if (current === undefined) {
      return
    } else {
      current.answered = true
    }
    this._incomingRequests.delete(requestId)
  }

  /**
   * Abort a request sent by the peer when its signal aborts, and time it out
   * @internal
   */
  private _watchRequest(
    id: rpc.RequestId,
    pending: PendingRequest,
    signal: AbortSignal | undefined,
    timeout: number | undefined,
  ): void {
    let timer: ReturnType<typeof setTimeout> | undefined
    if (
      timeout !== undefined &&
      Number.isFinite(timeout) &&
      timeout <= MAX_TIMEOUT
    ) {
      timer = setTimeout(
        () => this._giveUpRequest(id, new RequestTimeoutException(timeout)),
        Math.max(timeout, 0),
      )
    }
    let onAbort: (() => void) | undefined
    if (signal !== undefined) {
      const abort = () =>
        this._giveUpRequest(id, new RequestAbortedException(signal.reason))
      signal.addEventListener("abort", abort, { once: true })
      onAbort = abort
    }
    if (timer === undefined && onAbort === undefined) {
      return
    }
    pending.release = () => {
      if (timer !== undefined) {
        clearTimeout(timer)
      }
      if (onAbort !== undefined) {
        signal?.removeEventListener("abort", onAbort)
      }
    }
  }

  /**
   * Remove a pending request, releasing its abort listener and timer
   * @internal
   */
  private _takePendingRequest(id: rpc.RequestId): PendingRequest | undefined {
    const pending = this._pendingRequests.get(id)
    if (pending === undefined) {
      return undefined
    }
    this._pendingRequests.delete(id)
    pending.release?.()
    return pending
  }

  /**
   * Stop waiting for the answer to a request: reject it and, with the
   * `cancellation` option, tell the other side
   * @internal
   */
  private _giveUpRequest(
    id: rpc.RequestId,
    error: RequestAbortedException | RequestTimeoutException,
  ): void {
    const pending = this._takePendingRequest(id)
    if (pending === undefined) {
      return
    }
    this._cancelledRequests.add(id)
    if (this._cancelledRequests.size > MAX_CANCELLED_REQUESTS) {
      // Forget the oldest: its late answer will be logged as unknown
      const oldest = this._cancelledRequests.values().next().value
      if (oldest !== undefined) {
        this._cancelledRequests.delete(oldest)
      }
    }
    pending.completer.completeError(error)
    this._sendCancelNotification(id, error)
  }

  /**
   * Tell the other side the peer no longer waits for a request. Never throws:
   * failures are reported to the logger
   * @internal
   */
  private _sendCancelNotification(
    id: rpc.RequestId,
    error: RequestAbortedException | RequestTimeoutException,
  ): void {
    const method = this._cancelMethod
    if (method === undefined || !this._canSend()) {
      return
    }
    const params: { id: rpc.RequestId; reason?: string } = { id }
    const reason = cancelReason(error)
    if (reason !== undefined) {
      params.reason = reason
    }
    const notification: rpc.Notification = { method, params }
    handlePromiseOrValueFunction(
      () =>
        this._tracer.outcomeNotification.start(
          {
            peer: this,
            notification: notification,
          },
          () => this._sendMessage(notification),
        ),
      noop,
      (e) =>
        this._logger.error("Failed to send notification", {
          notification,
          error: e,
        }),
    )
  }

  /**
   * Handle a cancel notification from the other side: abort the handler of
   * the request and answer it as cancelled, unless the handler answers it
   * while it aborts
   * @internal
   */
  private _handleCancelNotification(params: unknown): void {
    const id =
      typeof params === "object" && params !== null
        ? (params as { id?: unknown }).id
        : undefined
    if (typeof id !== "string" && typeof id !== "number") {
      this._logger.debug("Invalid cancel notification", params)
      return
    }
    const request = this._incomingRequests.get(id)
    if (request === undefined) {
      // Already answered, or never received
      this._logger.debug(`Cancel for unknown request ${id} ignored`)
      return
    }
    const reason = (params as { reason?: unknown }).reason
    request.abort(
      new RpcException(
        reason === undefined
          ? Errors.requestCancelled
          : { ...Errors.requestCancelled, data: reason },
      ),
    )
    if (request.answered) {
      return
    }
    this._replyError(Errors.requestCancelled, id, request)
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
  private _canSend(): boolean {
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
        if (notification.method === this._cancelMethod) {
          this._handleCancelNotification(notification.params)
          return
        }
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
    const pending = this._takePendingRequest(e.id)
    if (pending === undefined) {
      if (this._ignoreLateAnswer(e.id)) {
        return
      }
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
    pending.completer.completeError(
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
    const pending = this._takePendingRequest(requestId)
    if (pending === undefined) {
      this._handleUnknownAnswer(requestId)
      return
    }
    pending.completer.completeError(new RpcException(error))
  }

  /**
   * @internal
   */
  private _handleResponse(response: rpc.Response) {
    const pending = this._takePendingRequest(response.id)
    if (pending === undefined) {
      this._handleUnknownAnswer(response.id)
      return
    }
    pending.completer.complete(response.result)
  }

  /**
   * An answer to no pending request. A response is never answered, not even
   * an unexpected one
   * @internal
   */
  private _handleUnknownAnswer(requestId: rpc.RequestId) {
    if (this._ignoreLateAnswer(requestId)) {
      return
    }
    this._logger.error(`Request ${requestId} not found`)
  }

  /**
   * Whether an answer is the late answer to a request the peer gave up on
   * @internal
   */
  private _ignoreLateAnswer(requestId: rpc.RequestId): boolean {
    if (!this._cancelledRequests.delete(requestId)) {
      return false
    }
    this._logger.debug(`Late answer to cancelled request ${requestId} ignored`)
    return true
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
    const context = new IncomingRequest()
    this._incomingRequests.set(request.id, context)
    handler(request.params, request.id, request.method, context)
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
    const incomingRequests = Array.from(this._incomingRequests.values())
    this._incomingRequests.clear()
    this._cancelledRequests.clear()
    this._onClose.dispatch(undefined, (e) =>
      this._logger.error("Close listener failed", e),
    )
    const pendingRequests = Array.from(this._pendingRequests.values())
    this._pendingRequests.clear()
    for (const pending of pendingRequests) {
      pending.release?.()
      pending.completer.completeError(new ConnectionClosedException())
    }
    for (const request of incomingRequests) {
      request.abort(new ConnectionClosedException())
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

/**
 * The reason a cancel notification carries: a message, when there is one
 */
function cancelReason(
  error: RequestAbortedException | RequestTimeoutException,
): string | undefined {
  if (error instanceof RequestTimeoutException) {
    return error.message
  }
  const reason = error.reason
  if (typeof reason === "string") {
    return reason
  }
  if (reason instanceof Error && reason.message !== "") {
    return reason.message
  }
  return undefined
}

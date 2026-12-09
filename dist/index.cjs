"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var __publicField = (obj, key, value) => __defNormalProp(obj, typeof key !== "symbol" ? key + "" : key, value);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  ConnectionClosedException: () => ConnectionClosedException,
  Errors: () => Errors,
  INTERNAL_ERROR: () => INTERNAL_ERROR,
  INVALID_PARAMS: () => INVALID_PARAMS,
  INVALID_REQUEST: () => INVALID_REQUEST,
  METHOD_NOT_FOUND: () => METHOD_NOT_FOUND,
  PARSE_ERROR: () => PARSE_ERROR,
  Peer: () => Peer,
  RpcException: () => RpcException,
  SERVER_ERROR: () => SERVER_ERROR,
  errorName: () => errorName,
  isRpcError: () => isRpcError2
});
module.exports = __toCommonJS(index_exports);

// src/error-codes.ts
var PARSE_ERROR = -32700;
var INVALID_REQUEST = -32600;
var METHOD_NOT_FOUND = -32601;
var INVALID_PARAMS = -32602;
var INTERNAL_ERROR = -32603;
var SERVER_ERROR = -32e3;
function errorName(errorCode) {
  switch (errorCode) {
    case PARSE_ERROR:
      return "Parse error";
    case INVALID_REQUEST:
      return "Invalid request";
    case METHOD_NOT_FOUND:
      return "Method not found";
    case INVALID_PARAMS:
      return "Invalid parameters";
    case INTERNAL_ERROR:
      return "Internal error";
  }
  if (errorCode >= -32099 && errorCode <= -32e3) {
    return "Server error";
  }
  return null;
}

// src/errors.ts
var Errors = {
  parseError: {
    code: PARSE_ERROR,
    message: "Parse error"
  },
  invalidRequest: {
    code: INVALID_REQUEST,
    message: "Invalid request"
  },
  methodNotFound: {
    code: METHOD_NOT_FOUND,
    message: "Method not found"
  },
  invalidParams: {
    code: INVALID_PARAMS,
    message: "Invalid params"
  },
  internalError: {
    code: INTERNAL_ERROR,
    message: "Internal error"
  },
  serverError: {
    code: SERVER_ERROR,
    message: "Server error"
  }
};
var ConnectionClosedException = class extends globalThis.Error {
  constructor() {
    super("Connection closed");
    this.name = "ConnectionClosedException";
  }
};
var RpcException = class extends globalThis.Error {
  constructor(error) {
    super(error.message);
    __publicField(this, "code");
    __publicField(this, "data");
    this.name = "RpcException";
    this.code = error.code;
    this.data = error.data;
  }
  /**
   * The JSON-RPC error object: `{ code, message, data }`, without `data` when
   * it is undefined
   */
  toJSON() {
    if (this.data === void 0) {
      return { code: this.code, message: this.message };
    }
    return { code: this.code, message: this.message, data: this.data };
  }
};

// src/json-rpc.ts
var import_disposiq2 = require("@tioniq/disposiq");
var import_eventiq3 = require("@tioniq/eventiq");

// src/logger/noop-logger.ts
var NoopLogger = class {
  error() {
  }
  warn() {
  }
  info() {
  }
  debug() {
  }
};
var noopLogger = new NoopLogger();

// src/receiver.ts
var import_disposiq = require("@tioniq/disposiq");
var import_eventiq = require("@tioniq/eventiq");
var RpcMessageReceiver = class extends import_disposiq.Disposable {
  constructor(options) {
    super();
    __publicField(this, "_channel");
    __publicField(this, "_checkIncomingVersion");
    __publicField(this, "_deserializer");
    __publicField(this, "_onParseMessageFailed", new import_eventiq.EventDispatcher());
    __publicField(this, "_onInvalidRequest", new import_eventiq.EventDispatcher());
    __publicField(this, "_onGeneralError", new import_eventiq.EventDispatcher());
    __publicField(this, "_onInvalidErrorResponse", new import_eventiq.EventDispatcher());
    __publicField(this, "_onRequestError", new import_eventiq.EventDispatcher());
    __publicField(this, "_onNotification", new import_eventiq.EventDispatcher());
    __publicField(this, "_onRequest", new import_eventiq.EventDispatcher());
    __publicField(this, "_onResponse", new import_eventiq.EventDispatcher());
    this._channel = options.channel;
    this._checkIncomingVersion = options.checkIncomingVersion ?? false;
    this._deserializer = options.deserializer;
    this.addDisposable(
      this._channel.onMessage.subscribe((m) => this._parseMessage(m))
    );
  }
  get onParseMessageFailed() {
    return this._onParseMessageFailed;
  }
  get onInvalidRequest() {
    return this._onInvalidRequest;
  }
  get onGeneralError() {
    return this._onGeneralError;
  }
  get onInvalidErrorResponse() {
    return this._onInvalidErrorResponse;
  }
  get onRequestError() {
    return this._onRequestError;
  }
  get onNotification() {
    return this._onNotification;
  }
  get onRequest() {
    return this._onRequest;
  }
  get onResponse() {
    return this._onResponse;
  }
  _parseMessage(message) {
    let data;
    try {
      data = this._deserializer(message);
    } catch (e) {
      this._onParseMessageFailed.dispatch({ message, error: e });
      return;
    }
    if (!(data instanceof Promise)) {
      this._handleMessage(data);
      return;
    }
    data.then(
      (d) => this._handleMessage(d),
      (e) => this._onParseMessageFailed.dispatch({ message, error: e })
    );
  }
  _handleMessage(data) {
    if (typeof data !== "object" || data === null) {
      this._onInvalidRequest.dispatch({
        request: data,
        error: new Error("Invalid request")
      });
      return;
    }
    if (Array.isArray(data)) {
      if (data.length === 0) {
        this._onInvalidRequest.dispatch({
          request: data,
          error: new Error("Empty batch")
        });
        return;
      }
      for (const item of data) {
        this._handleMessageObject(item);
      }
      return;
    }
    this._handleMessageObject(data);
  }
  _handleMessageObject(data) {
    if (typeof data !== "object" || data === null) {
      this._onInvalidRequest.dispatch({
        request: data,
        error: new Error("Response is not an object")
      });
      return;
    }
    if (this._checkIncomingVersion) {
      const version = data.jsonrpc;
      if (version !== "2.0") {
        this._onInvalidRequest.dispatch({
          request: data,
          error: new Error("Invalid JSON-RPC version")
        });
        return;
      }
    }
    const id = data.id;
    if (id != null && typeof id !== "string" && typeof id !== "number") {
      this._onInvalidRequest.dispatch({
        request: data,
        error: new Error("Id is not a string, a number or null")
      });
      return;
    }
    const method = data.method;
    if (method != void 0) {
      if (typeof method !== "string") {
        this._onInvalidRequest.dispatch({
          request: data,
          error: new Error("Method is not a string")
        });
        return;
      }
      const params = data.params;
      if (id == null) {
        this._handleNotification(method, params);
        return;
      }
      this._handleRequest(method, id, params);
      return;
    }
    const error = data.error;
    if (error != void 0) {
      if (!isRpcError(error)) {
        if (id != null) {
          this._onInvalidErrorResponse.dispatch({ id, response: data });
          return;
        }
        this._onInvalidRequest.dispatch({
          request: data,
          error: new Error("Error object is invalid")
        });
        return;
      }
      if (id == null) {
        this._handleGeneralError(error);
        return;
      }
      this._handleRequestError(id, error);
      return;
    }
    if (id == null) {
      this._onInvalidRequest.dispatch({
        request: data,
        error: new Error(
          "result" in data ? "Result without id" : "Message is not a request, a notification or a response"
        )
      });
      return;
    }
    this._handleRequestResult(id, data.result ?? null);
  }
  _handleGeneralError(error) {
    this._onGeneralError.dispatch(error);
  }
  _handleRequestError(id, error) {
    this._onRequestError.dispatch({ id, error });
  }
  _handleRequestResult(id, result) {
    this._onResponse.dispatch({ id, result });
  }
  _handleNotification(method, params) {
    this._onNotification.dispatch({ method, params });
  }
  _handleRequest(method, id, params) {
    this._onRequest.dispatch({ method, id, params });
  }
};
function isRpcError(e) {
  return typeof e === "object" && e !== null && "code" in e && "message" in e;
}

// src/utils/completer.ts
var Completer = class {
  constructor(executor) {
    __publicField(this, "promise");
    __publicField(this, "resolve");
    __publicField(this, "reject");
    __publicField(this, "completed", false);
    this.promise = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
      if (executor) {
        executor();
      }
    });
  }
  complete(value) {
    if (this.completed) {
      return;
    }
    this.completed = true;
    this.resolve(value);
  }
  completeError(error) {
    if (this.completed) {
      return;
    }
    this.completed = true;
    this.reject(error);
  }
};

// src/sender.ts
var RpcMessageSender = class {
  constructor(options) {
    __publicField(this, "_serializer");
    __publicField(this, "_channel");
    __publicField(this, "_batchDelay");
    __publicField(this, "_includeVersion");
    __publicField(this, "_batch");
    this._serializer = options.serializer;
    this._channel = options.channel;
    this._batchDelay = options.batchDelay;
    this._includeVersion = options.includeVersion ?? true;
  }
  /**
   * Send a JSON-RPC message. Can throw an exception during serialization or
   * sending (e.g. if the channel is closed).
   * @param message The message to send.
   */
  sendMessage(message) {
    if (this._includeVersion) {
      ;
      message.jsonrpc = "2.0";
    }
    const serialized = this._serializer(message);
    if (serialized instanceof Promise) {
      return serialized.then((r) => this._send(r));
    }
    return this._send(serialized);
  }
  _send(data) {
    if (this._batchDelay == void 0) {
      return this._channel.send(data);
    }
    let startBatch = false;
    if (!this._batch) {
      startBatch = true;
      this._batch = [];
    }
    const completer = new Completer();
    this._batch.push({
      message: data,
      completer
    });
    if (startBatch) {
      setTimeout(() => this._sendBatch(), this._batchDelay);
    }
    return completer.promise;
  }
  _sendBatch() {
    if (!this._batch) {
      return;
    }
    const batch = this._batch;
    this._batch = void 0;
    const messages = batch.map((b) => b.message);
    const message = `[${messages.join(",")}]`;
    let sendResult;
    try {
      sendResult = this._channel.send(message);
    } catch (e) {
      for (const b of batch) {
        b.completer.completeError(e);
      }
      return;
    }
    if (!(sendResult instanceof Promise)) {
      for (const b of batch) {
        b.completer.complete();
      }
      return;
    }
    sendResult.then(
      () => {
        for (const b of batch) {
          b.completer.complete();
        }
      },
      (e) => {
        for (const b of batch) {
          b.completer.completeError(e);
        }
      }
    );
  }
};

// src/time/default-time-provider.ts
function defaultTimeProvider() {
  return globalThis.performance?.now() ?? Date.now();
}

// src/tracer/tracer-impl.ts
var import_eventiq2 = require("@tioniq/eventiq");
var TracerImpl = class {
  constructor(timeProvider) {
    __publicField(this, "outcomeRequest");
    __publicField(this, "outcomeNotification");
    __publicField(this, "outcomeError");
    __publicField(this, "outcomeResponse");
    __publicField(this, "incomeRequest");
    __publicField(this, "incomeNotification");
    this.outcomeRequest = new EventTracerImpl(timeProvider);
    this.outcomeNotification = new EventTracerImpl(
      timeProvider
    );
    this.outcomeError = new EventTracerImpl(timeProvider);
    this.outcomeResponse = new EventTracerImpl(
      timeProvider
    );
    this.incomeRequest = new EventTracerImpl(timeProvider);
    this.incomeNotification = new EventTracerImpl(
      timeProvider
    );
  }
};
var EventTracerImpl = class {
  constructor(timeProvider) {
    __publicField(this, "_onStart", new import_eventiq2.EventSafeDispatcher());
    __publicField(this, "_onEnd", new import_eventiq2.EventSafeDispatcher());
    __publicField(this, "_timeProvider");
    this._timeProvider = timeProvider;
  }
  get onStart() {
    return this._onStart;
  }
  get onEnd() {
    return this._onEnd;
  }
  start(event, runner) {
    const eventData = {
      ...event,
      startTime: this._timeProvider()
    };
    this._onStart.dispatch(eventData);
    let result;
    try {
      result = runner();
    } catch (e) {
      eventData.endTime = this._timeProvider();
      eventData.exception = e;
      this._onEnd.dispatch(eventData);
      throw e;
    }
    if (!(result instanceof Promise)) {
      eventData.endTime = this._timeProvider();
      eventData.result = result;
      this._onEnd.dispatch(eventData);
      return result;
    }
    return result.then(
      (r) => {
        eventData.endTime = this._timeProvider();
        eventData.result = r;
        this._onEnd.dispatch(eventData);
        return r;
      },
      (e) => {
        eventData.endTime = this._timeProvider();
        eventData.exception = e;
        this._onEnd.dispatch(eventData);
        throw e;
      }
    );
  }
};

// src/utils/async.ts
function handlePromiseOrValueFunction(func, callback, errorCallback) {
  let result;
  try {
    result = func();
  } catch (e) {
    errorCallback(e);
    return;
  }
  if (result instanceof Promise) {
    result.then(
      (r) => callback(r),
      (e) => errorCallback(e)
    );
  } else {
    callback(result);
  }
}
function runPromiseOrValue(action, callback, errorCallback) {
  let result;
  try {
    result = action();
  } catch (e) {
    errorCallback(e);
    throw e;
  }
  if (!(result instanceof Promise)) {
    callback(result);
    return result;
  }
  return result.then(
    (r) => {
      callback(r);
      return r;
    },
    (e) => {
      errorCallback(e);
      throw e;
    }
  );
}

// src/utils/uuid.ts
function uuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    const v = c === "x" ? r : r & 3 | 8;
    return v.toString(16);
  });
}

// src/json-rpc.ts
var ordinal = 0;
var Peer = class {
  constructor(channel, options) {
    /**
     * @internal
     */
    __publicField(this, "_disposables", new import_disposiq2.DisposableStore());
    /**
     * @internal
     */
    __publicField(this, "_onClose", new import_eventiq3.EventSafeDispatcher());
    /**
     * @internal
     */
    __publicField(this, "_onOpen", new import_eventiq3.EventSafeDispatcher());
    /**
     * @internal
     */
    __publicField(this, "_onGeneralError", new import_eventiq3.EventSafeDispatcher());
    /**
     * @internal
     */
    __publicField(this, "_onNotification", /* @__PURE__ */ new Map());
    /**
     * @internal
     */
    __publicField(this, "_pendingRequests", /* @__PURE__ */ new Map());
    /**
     * Ids of incoming requests that have not been answered yet
     * @internal
     */
    __publicField(this, "_unansweredRequests", /* @__PURE__ */ new Set());
    /**
     * @internal
     */
    __publicField(this, "_requestHandlers", /* @__PURE__ */ new Map());
    /**
     * @internal
     */
    __publicField(this, "_sender");
    /**
     * @internal
     */
    __publicField(this, "_receiver");
    /**
     * @internal
     */
    __publicField(this, "_tracer");
    /**
     * @internal
     */
    __publicField(this, "_channel");
    /**
     * @internal
     */
    __publicField(this, "_logger");
    /**
     * @internal
     */
    __publicField(this, "_timeProvider");
    /**
     * @internal
     */
    __publicField(this, "_exceptionDetailsProvider");
    /**
     * @internal
     */
    __publicField(this, "_id");
    /**
     * @internal
     */
    __publicField(this, "_ordinal", ++ordinal);
    /**
     * @internal
     */
    __publicField(this, "_closed", false);
    /**
     * The channel was not open when the peer was created and has not opened since: the peer counts as closed, but its
     * close is still to come, when the channel closes or the peer is disposed.
     * @internal
     */
    __publicField(this, "_awaitingOpen", false);
    /**
     * @internal
     */
    __publicField(this, "_idCounter", 0);
    this._channel = channel;
    this._id = options?.id ?? uuid();
    this._logger = options?.logger ?? noopLogger;
    this._sender = new RpcMessageSender({
      serializer: options?.serializer ?? JSON.stringify,
      channel,
      batchDelay: options?.batchDelay,
      includeVersion: options?.includeVersion
    });
    this._receiver = new RpcMessageReceiver({
      deserializer: options?.deserializer ?? JSON.parse,
      channel,
      checkIncomingVersion: options?.checkIncomingVersion
    });
    this._timeProvider = options?.timeProvider ?? defaultTimeProvider;
    this._exceptionDetailsProvider = options?.exceptionDetailsProvider ?? (() => void 0);
    this._tracer = new TracerImpl(this._timeProvider);
    this._disposables.add(
      this._receiver.onParseMessageFailed.subscribe((e) => {
        this._logger.error("Failed to parse message", e);
        this.sendError(Errors.parseError);
      }),
      this._receiver.onInvalidRequest.subscribe(
        (e) => this._handleInvalidRequest(e)
      ),
      this._receiver.onInvalidErrorResponse.subscribe(
        (e) => this._handleInvalidErrorResponse(e)
      )
    );
    this._disposables.add(
      this._receiver.onGeneralError.subscribe(
        (e) => this._handleGeneralError(e)
      ),
      this._receiver.onNotification.subscribe(
        (n) => this._handleNotification(n)
      ),
      this._receiver.onRequestError.subscribe((r) => {
        this._handleRequestError(r.id, r.error);
      }),
      this._receiver.onResponse.subscribe((r) => {
        this._handleResponse(r);
      }),
      this._receiver.onRequest.subscribe((r) => {
        this._handleRequest(r);
      })
    );
    this._disposables.add(
      this._receiver,
      channel.onClose?.subscribe(() => this._handleClose()),
      channel.onOpen?.subscribe(() => this._handleOpen()),
      () => this._handleClose()
    );
    if (options?.closeChannelOnDispose && typeof channel.close === "function") {
      this._disposables.add(
        () => handlePromiseOrValueFunction(
          () => channel.close?.(),
          noop,
          (e) => this._logger.error("Failed to close the channel", e)
        )
      );
    }
    if (this._channel.isOpen === false) {
      this._closed = true;
      this._awaitingOpen = true;
    }
  }
  /**
   * Peer identifier
   */
  get id() {
    return this._id;
  }
  /**
   * Peer ordinal. The ordinal is a unique number that is assigned to each
   * instance of the Peer class. The number is incremented for each new instance.
   * The ordinal is useful for debugging and logging purposes, especially when
   * multiple instances of the Peer class are used.
   */
  get ordinal() {
    return this._ordinal;
  }
  /**
   * Check if the connection is closed
   */
  get closed() {
    return this._closed;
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
  get onClose() {
    return this._onClose;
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
  get onGeneralError() {
    return this._onGeneralError;
  }
  get tracer() {
    return this._tracer;
  }
  /**
   * Dispose the Peer instance. Will unsubscribe from all events.
   * The connection will be closed if the option
   * `closeChannelOnDispose` is set to true.
   * Will throw {@link ConnectionClosedException} to all pending requests even
   * if `closeChannelOnDispose` is set to false.
   */
  dispose() {
    this._disposables.dispose();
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
  sendRequest(method, params) {
    this._disposables.throwIfDisposed();
    this._checkConnection();
    const id = ++this._idCounter;
    const completer = new Completer();
    this._pendingRequests.set(id, completer);
    const request = {
      id,
      method,
      params
    };
    return this._tracer.outcomeRequest.start(
      {
        peer: this,
        request
      },
      async () => {
        handlePromiseOrValueFunction(
          () => this._sendMessage(request),
          noop,
          (e) => {
            completer.completeError(e);
            this._pendingRequests.delete(id);
          }
        );
        return await completer.promise;
      }
    );
  }
  /**
   * Send a notification with the method and specified params. A notification
   * is not confirmed: if the channel fails to send it asynchronously, the
   * failure is reported to the logger only
   * @param method notification method
   * @param params notification payload
   * @throws ConnectionClosedException when the connection is closed
   */
  sendNotification(method, params) {
    this._disposables.throwIfDisposed();
    this._checkConnection();
    const notification = {
      method,
      params
    };
    const result = this._tracer.outcomeNotification.start(
      {
        peer: this,
        notification
      },
      () => this._sendMessage(notification)
    );
    if (result instanceof Promise) {
      result.catch((e) => {
        this._logger.error("Failed to send notification", {
          notification,
          error: e
        });
      });
    }
  }
  /**
   * Send an error
   * @param error
   * @param requestId if provided the error will associate with the request, otherwise - it will be sent as a general error (with `"id": null`)
   */
  sendError(error, requestId) {
    if (requestId !== void 0) {
      this._unansweredRequests.delete(requestId);
    }
    this._disposables.throwIfDisposed();
    this._checkConnection();
    const result = this._tracer.outcomeError.start(
      {
        peer: this,
        error,
        requestId
      },
      () => this._sendMessage({
        error,
        // JSON-RPC 2.0 requires the id member, null when there is no request
        id: requestId ?? null
      })
    );
    if (result instanceof Promise) {
      result.catch((e) => {
        this._logger.error("Failed to send error", {
          error,
          requestId,
          exception: e
        });
      });
    }
  }
  /**
   * Send a response in a custom way
   * @param response response data. The request id and the result must be provided
   */
  sendResponse(response) {
    this._unansweredRequests.delete(response.id);
    this._disposables.throwIfDisposed();
    this._checkConnection();
    handlePromiseOrValueFunction(
      () => this._tracer.outcomeResponse.start(
        {
          peer: this,
          response
        },
        () => this._sendMessage({
          id: response.id,
          result: response.result
        })
      ),
      noop,
      (e) => {
        this._logger.error("Failed to send response", {
          response,
          error: e
        });
      }
    );
  }
  /**
   * Get an event observer for the specific method. The peer keeps per-method
   * state only while the method has subscribers, so subscribing to many
   * short-lived method names does not grow the peer
   * @param method notification method
   */
  onNotification(method) {
    return new NotificationObserver(
      (action) => this._subscribeNotification(method, action)
    );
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
  setRequestHandler(method, handler) {
    const internalHandler = (request, requestId, method2) => {
      handlePromiseOrValueFunction(
        () => this._tracer.incomeRequest.start(
          {
            peer: this,
            request: {
              id: requestId,
              method: method2,
              params: request
            }
          },
          () => runPromiseOrValue(
            () => handler(request, requestId, method2),
            (response) => {
              if (response === void 0 && !this._unansweredRequests.has(requestId)) {
                return;
              }
              this.sendResponse({
                id: requestId,
                result: response ?? null
              });
            },
            (e) => {
              let error;
              if (isRpcError2(e)) {
                error = {
                  code: e.code,
                  message: e.message,
                  data: e.data
                };
              } else {
                const details = this._exceptionDetailsProvider(e);
                if (details !== void 0) {
                  error = {
                    ...Errors.serverError,
                    data: details
                  };
                } else {
                  error = Errors.serverError;
                }
              }
              this.sendError(error, requestId);
            }
          )
        ),
        noop,
        noop
      );
    };
    this._requestHandlers.set(method, internalHandler);
    return new import_disposiq2.DisposableAction(() => {
      const currentHandler = this._requestHandlers.get(method);
      if (currentHandler === internalHandler) {
        this._requestHandlers.delete(method);
      }
    });
  }
  /**
   * Close the connection. Will throw {@link ConnectionClosedException} to all
   * pending requests
   */
  close() {
    return this._channel.close?.();
  }
  /**
   * @internal
   */
  _sendMessage(message) {
    return this._sender.sendMessage(message);
  }
  /**
   * @internal
   */
  _checkConnection() {
    if (this._closed) {
      throw new ConnectionClosedException();
    }
  }
  /**
   * Subscribe to the notification method. The dispatcher of the method lives
   * only while it has subscribers
   * @internal
   */
  _subscribeNotification(method, action) {
    let dispatcher = this._onNotification.get(method);
    if (dispatcher === void 0) {
      dispatcher = new import_eventiq3.EventSafeDispatcher();
      this._onNotification.set(method, dispatcher);
    }
    const methodDispatcher = dispatcher;
    const subscription = methodDispatcher.subscribe(action);
    return new import_disposiq2.DisposableAction(() => {
      subscription.dispose();
      if (!methodDispatcher.hasSubscriptions && this._onNotification.get(method) === methodDispatcher) {
        this._onNotification.delete(method);
      }
    });
  }
  /**
   * @internal
   */
  _handleGeneralError(error) {
    this._onGeneralError.dispatch(
      error,
      (e) => this._logger.error("General error listener failed", e)
    );
  }
  /**
   * @internal
   */
  _handleNotification(notification) {
    this._tracer.incomeNotification.start(
      {
        peer: this,
        notification
      },
      () => {
        const dispatcher = this._onNotification.get(notification.method);
        if (!dispatcher) {
          this._logger.debug("Unhandled notification", notification.method);
          return;
        }
        dispatcher.dispatch(
          notification.params,
          (e) => this._logger.error("Notification listener failed", {
            method: notification.method,
            error: e
          })
        );
      }
    );
  }
  /**
   * @internal
   */
  _handleInvalidRequest(e) {
    this._logger.error("Invalid request", e);
    this.sendError({
      ...Errors.invalidRequest,
      data: {
        details: e.error?.message ?? e.error?.toString() ?? "Unknown"
      }
    });
  }
  /**
   * An error response whose error member is malformed still settles the
   * pending request it answers, with an internal error carrying the original
   * value. Without a pending request it is an invalid message
   * @internal
   */
  _handleInvalidErrorResponse(e) {
    const completer = this._pendingRequests.get(e.id);
    if (completer === void 0) {
      this._handleInvalidRequest({
        request: e.response,
        error: new Error("Error object is invalid")
      });
      return;
    }
    this._logger.error(
      `Request ${e.id} answered with an invalid error object`,
      e.response
    );
    this._pendingRequests.delete(e.id);
    completer.completeError(
      new RpcException({
        code: INTERNAL_ERROR,
        message: "Invalid error object",
        data: e.response.error
      })
    );
  }
  /**
   * @internal
   */
  _handleRequestError(requestId, error) {
    const completer = this._pendingRequests.get(requestId);
    if (completer == void 0) {
      this._logger.error(`Request ${requestId} not found`);
      return;
    }
    this._pendingRequests.delete(requestId);
    completer.completeError(new RpcException(error));
  }
  /**
   * @internal
   */
  _handleResponse(response) {
    const completer = this._pendingRequests.get(response.id);
    if (completer == null) {
      this._logger.error(`Request ${response.id} not found`);
      return;
    }
    this._pendingRequests.delete(response.id);
    completer.complete(response.result);
  }
  /**
   * @internal
   */
  _handleRequest(request) {
    const handler = this._requestHandlers.get(request.method);
    if (!handler) {
      this._logger.error(`No request handler for ${request.method}`);
      this.sendError(Errors.methodNotFound, request.id);
      return;
    }
    this._unansweredRequests.add(request.id);
    handler(request.params, request.id, request.method);
  }
  /**
   * @internal
   */
  _handleClose() {
    if (this._closed && !this._awaitingOpen) {
      return;
    }
    this._closed = true;
    this._awaitingOpen = false;
    this._unansweredRequests.clear();
    this._onClose.dispatch(
      void 0,
      (e) => this._logger.error("Close listener failed", e)
    );
    if (this._pendingRequests.size == 0) {
      return;
    }
    const pendingRequests = Array.from(this._pendingRequests.values());
    this._pendingRequests.clear();
    for (const completer of pendingRequests) {
      completer.completeError(new ConnectionClosedException());
    }
  }
  /**
   * @internal
   */
  _handleOpen() {
    if (!this._closed) {
      return;
    }
    this._closed = false;
    this._awaitingOpen = false;
    this._onOpen.dispatch(
      void 0,
      (e) => this._logger.error("Open listener failed", e)
    );
  }
};
function isRpcError2(e) {
  return typeof e === "object" && e !== null && "code" in e && "message" in e && typeof e.code === "number" && typeof e.message === "string";
}
var NotificationObserver = class extends import_eventiq3.EventObserver {
  constructor(subscribe) {
    super();
    __publicField(this, "_subscribe");
    this._subscribe = subscribe;
  }
  subscribe(action) {
    return this._subscribe(action);
  }
};
function noop() {
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ConnectionClosedException,
  Errors,
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  PARSE_ERROR,
  Peer,
  RpcException,
  SERVER_ERROR,
  errorName,
  isRpcError
});

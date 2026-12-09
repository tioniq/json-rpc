import {
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  PARSE_ERROR,
  REQUEST_CANCELLED,
  SERVER_ERROR,
} from "./error-codes.ts"
// biome-ignore lint/suspicious/noShadowRestrictedNames: This is a false positive
import type { Error } from "./types.ts"

type DefaultErrors =
  | "parseError"
  | "invalidRequest"
  | "methodNotFound"
  | "invalidParams"
  | "internalError"
  | "serverError"
  | "requestCancelled"

export const Errors: Readonly<{
  [key in DefaultErrors]: Error
}> = {
  parseError: {
    code: PARSE_ERROR,
    message: "Parse error",
  },
  invalidRequest: {
    code: INVALID_REQUEST,
    message: "Invalid request",
  },
  methodNotFound: {
    code: METHOD_NOT_FOUND,
    message: "Method not found",
  },
  invalidParams: {
    code: INVALID_PARAMS,
    message: "Invalid params",
  },
  internalError: {
    code: INTERNAL_ERROR,
    message: "Internal error",
  },
  serverError: {
    code: SERVER_ERROR,
    message: "Server error",
  },
  requestCancelled: {
    code: REQUEST_CANCELLED,
    message: "Request cancelled",
  },
}

export class ConnectionClosedException extends globalThis.Error {
  constructor() {
    super("Connection closed")
    this.name = "ConnectionClosedException"
  }
}

/**
 * {@link Peer.sendRequest} rejects with it when the `signal` passed to the
 * request aborts. `reason` is the signal's reason
 */
export class RequestAbortedException extends globalThis.Error {
  readonly reason: unknown

  constructor(reason?: unknown) {
    super("Request aborted")
    this.name = "RequestAbortedException"
    this.reason = reason
  }
}

/**
 * {@link Peer.sendRequest} rejects with it when the request is not answered
 * within its timeout. `timeout` is that timeout in milliseconds
 */
export class RequestTimeoutException extends globalThis.Error {
  readonly timeout: number

  constructor(timeout: number) {
    super(`Request timed out after ${timeout} ms`)
    this.name = "RequestTimeoutException"
    this.timeout = timeout
  }
}

/**
 * A JSON-RPC error as an exception. {@link Peer.sendRequest} rejects with it
 * when the other side answers with an error; a request handler can throw it to
 * answer with a specific error object. It satisfies {@link isRpcError}
 */
export class RpcException extends globalThis.Error implements Error {
  readonly code: number
  readonly data?: unknown

  constructor(error: Error) {
    super(error.message)
    this.name = "RpcException"
    this.code = error.code
    this.data = error.data
  }

  /**
   * The JSON-RPC error object: `{ code, message, data }`, without `data` when
   * it is undefined
   */
  toJSON(): Error {
    if (this.data === undefined) {
      return { code: this.code, message: this.message }
    }
    return { code: this.code, message: this.message, data: this.data }
  }
}

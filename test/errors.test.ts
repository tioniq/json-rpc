import {
  ConnectionClosedException,
  Errors,
  errorName,
  INTERNAL_ERROR,
  INVALID_PARAMS,
  INVALID_REQUEST,
  isRpcError,
  METHOD_NOT_FOUND,
  PARSE_ERROR,
  Peer,
  REQUEST_CANCELLED,
  RequestAbortedException,
  RequestTimeoutException,
  RpcException,
  SERVER_ERROR,
} from "../src"
import { flush, rejection, TestChannel } from "./helpers"

describe("error codes", () => {
  it("uses the codes of the specification", () => {
    expect(PARSE_ERROR).toBe(-32700)
    expect(INVALID_REQUEST).toBe(-32600)
    expect(METHOD_NOT_FOUND).toBe(-32601)
    expect(INVALID_PARAMS).toBe(-32602)
    expect(INTERNAL_ERROR).toBe(-32603)
    expect(SERVER_ERROR).toBe(-32000)
    expect(REQUEST_CANCELLED).toBe(-32800)
  })

  it("names the predefined codes", () => {
    expect(errorName(PARSE_ERROR)).toBe("Parse error")
    expect(errorName(INVALID_REQUEST)).toBe("Invalid request")
    expect(errorName(METHOD_NOT_FOUND)).toBe("Method not found")
    expect(errorName(INVALID_PARAMS)).toBe("Invalid parameters")
    expect(errorName(INTERNAL_ERROR)).toBe("Internal error")
    expect(errorName(-32000)).toBe("Server error")
    expect(errorName(-32099)).toBe("Server error")
    expect(errorName(REQUEST_CANCELLED)).toBe("Request cancelled")
    expect(errorName(-32100)).toBeNull()
    expect(errorName(1)).toBeNull()
  })

  it("provides error objects for every predefined code", () => {
    expect(Object.values(Errors).map((e) => e.code)).toEqual([
      PARSE_ERROR,
      INVALID_REQUEST,
      METHOD_NOT_FOUND,
      INVALID_PARAMS,
      INTERNAL_ERROR,
      SERVER_ERROR,
      REQUEST_CANCELLED,
    ])
  })
})

describe("exceptions", () => {
  it("RequestAbortedException carries the abort reason", () => {
    const reason = new Error("gone")
    const e = new RequestAbortedException(reason)
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe("RequestAbortedException")
    expect(e.message).toBe("Request aborted")
    expect(e.reason).toBe(reason)
  })

  it("RequestTimeoutException carries the timeout", () => {
    const e = new RequestTimeoutException(250)
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe("RequestTimeoutException")
    expect(e.message).toBe("Request timed out after 250 ms")
    expect(e.timeout).toBe(250)
  })

  it("RpcException carries the error object", () => {
    const e = new RpcException({ code: 1, message: "m", data: { a: 1 } })
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe("RpcException")
    expect(e.code).toBe(1)
    expect(e.message).toBe("m")
    expect(e.data).toEqual({ a: 1 })
    expect(isRpcError(e)).toBe(true)
  })

  it("ConnectionClosedException is an Error", () => {
    const e = new ConnectionClosedException()
    expect(e).toBeInstanceOf(Error)
    expect(e.name).toBe("ConnectionClosedException")
  })

  it("isRpcError checks the shape", () => {
    expect(isRpcError({ code: 1, message: "m" })).toBe(true)
    expect(isRpcError({ code: "1", message: "m" })).toBe(false)
    expect(isRpcError({ code: 1 })).toBe(false)
    expect(isRpcError(null)).toBe(false)
    expect(isRpcError("error")).toBe(false)
  })
})

describe("handler errors", () => {
  it("sends a thrown RpcException as the error object", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    peer.setRequestHandler("test", () => {
      throw new RpcException({ ...Errors.invalidParams, data: "bad" })
    })
    channel.receive({ jsonrpc: "2.0", id: 1, method: "test" })
    await flush()
    expect(channel.sentMessages).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        error: { code: INVALID_PARAMS, message: "Invalid params", data: "bad" },
      },
    ])
  })

  it("sends other exceptions as a server error without details by default", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    peer.setRequestHandler("test", async () => {
      throw new Error("secret")
    })
    channel.receive({ jsonrpc: "2.0", id: 1, method: "test" })
    await flush()
    expect(channel.sentMessages).toEqual([
      { jsonrpc: "2.0", id: 1, error: Errors.serverError },
    ])
  })

  it("rejects a request with the error object received", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const promise = peer.sendRequest("test")
    channel.receive({
      jsonrpc: "2.0",
      id: 1,
      error: { code: INVALID_PARAMS, message: "Invalid params" },
    })
    const e = await rejection(promise)
    expect(e).toBeInstanceOf(RpcException)
    expect((e as RpcException).toJSON()).toEqual({
      code: INVALID_PARAMS,
      message: "Invalid params",
    })
  })
})

import { ObjectDisposedException } from "@tioniq/disposiq"
import {
  ConnectionClosedException,
  Errors,
  INVALID_PARAMS,
  isRpcError,
  Peer,
  RpcException,
  SERVER_ERROR,
} from "../src"
import { rejection, TestChannel } from "./helpers"

function linkedPeers() {
  const serverChannel = new TestChannel()
  const clientChannel = new TestChannel()
  serverChannel.sendImpl = (m) => clientChannel.receive(m)
  clientChannel.sendImpl = (m) => serverChannel.receive(m)
  return {
    server: new Peer(serverChannel),
    client: new Peer(clientChannel),
    clientChannel,
  }
}

describe("RpcException", () => {
  it("is what a request rejects with when the other side answers with an error", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const promise = peer.sendRequest("test")
    channel.receive({
      jsonrpc: "2.0",
      id: 1,
      error: { code: SERVER_ERROR, message: "Boom", data: { a: 1 } },
    })
    const e = await rejection(promise)
    expect(e).toBeInstanceOf(RpcException)
    expect(e).toBeInstanceOf(Error)
    const exception = e as RpcException
    expect(exception.name).toBe("RpcException")
    expect(exception.code).toBe(SERVER_ERROR)
    expect(exception.message).toBe("Boom")
    expect(exception.data).toEqual({ a: 1 })
    expect(typeof exception.stack).toBe("string")
    expect(isRpcError(exception)).toBe(true)
  })

  it("serializes to the JSON of the error object", () => {
    const withData = { code: SERVER_ERROR, message: "Boom", data: { a: [1] } }
    const withoutData = { code: INVALID_PARAMS, message: "Invalid params" }
    expect(JSON.stringify(new RpcException(withData))).toBe(
      JSON.stringify(withData),
    )
    expect(JSON.stringify(new RpcException(withoutData))).toBe(
      JSON.stringify(withoutData),
    )
    expect(new RpcException(withoutData).toJSON()).toEqual(withoutData)
    expect("data" in new RpcException(withoutData).toJSON()).toBe(false)
  })

  it("keeps falsy data in the JSON", () => {
    const error = { code: 1, message: "m", data: null }
    expect(new RpcException(error).toJSON()).toEqual(error)
    expect(new RpcException({ ...error, data: 0 }).toJSON().data).toBe(0)
  })

  it("is forwarded unchanged by a handler that awaits another request", async () => {
    const upstream = linkedPeers()
    upstream.server.setRequestHandler("inner", () => {
      throw new RpcException({ ...Errors.invalidParams, data: "inner" })
    })
    const downstream = linkedPeers()
    downstream.server.setRequestHandler("outer", () =>
      upstream.client.sendRequest("inner"),
    )
    const e = (await rejection(
      downstream.client.sendRequest("outer"),
    )) as RpcException
    expect(e).toBeInstanceOf(RpcException)
    expect(e.toJSON()).toEqual({
      code: INVALID_PARAMS,
      message: "Invalid params",
      data: "inner",
    })
  })

  it("is not used for general errors", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const listener = jest.fn()
    peer.onGeneralError.subscribe(listener)
    channel.receive({ jsonrpc: "2.0", id: null, error: Errors.parseError })
    expect(listener).toHaveBeenCalledWith(Errors.parseError)
    expect(listener.mock.calls[0][0]).not.toBeInstanceOf(RpcException)
  })
})

describe("other request failures", () => {
  it("rejects with ConnectionClosedException when the connection closes", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const promise = peer.sendRequest("test")
    channel.dispatchClose()
    const e = await rejection(promise)
    expect(e).toBeInstanceOf(ConnectionClosedException)
    expect(e).not.toBeInstanceOf(RpcException)
  })

  it("throws synchronously when the peer is closed or disposed", () => {
    const closedChannel = new TestChannel()
    closedChannel.isOpen = false
    const closed = new Peer(closedChannel)
    expect(() => closed.sendRequest("test")).toThrow(ConnectionClosedException)

    const disposed = new Peer(new TestChannel())
    disposed.dispose()
    expect(() => disposed.sendRequest("test")).toThrow(ObjectDisposedException)
  })
})

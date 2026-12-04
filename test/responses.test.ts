import { INVALID_REQUEST, Peer, RpcException, SERVER_ERROR } from "../src"
import { createLogger, flush, rejection, TestChannel } from "./helpers"

describe("responses", () => {
  it("settles a request answered with a null result", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const promise = peer.sendRequest("test")
    channel.receive({ jsonrpc: "2.0", id: 1, result: null })
    await expect(promise).resolves.toBeNull()
    expect(channel.sent).toHaveLength(1)
  })

  it("settles a request answered without a result", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const promise = peer.sendRequest("test")
    channel.receive({ id: 1 })
    await expect(promise).resolves.toBeNull()
    expect(channel.sent).toHaveLength(1)
  })

  it("settles a request answered with a falsy result", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const zero = peer.sendRequest("test")
    const empty = peer.sendRequest("test")
    const no = peer.sendRequest("test")
    channel.receive({ jsonrpc: "2.0", id: 1, result: 0 })
    channel.receive({ jsonrpc: "2.0", id: 2, result: "" })
    channel.receive({ jsonrpc: "2.0", id: 3, result: false })
    await expect(zero).resolves.toBe(0)
    await expect(empty).resolves.toBe("")
    await expect(no).resolves.toBe(false)
  })

  it("still rejects a request answered with an error", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const promise = peer.sendRequest("test")
    const error = { code: SERVER_ERROR, message: "Boom", data: { a: 1 } }
    channel.receive({ jsonrpc: "2.0", id: 1, error })
    const e = await rejection(promise)
    expect(e).toBeInstanceOf(RpcException)
    expect((e as RpcException).toJSON()).toEqual(error)
  })

  it("answers with a null result when a sync handler returns undefined", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    peer.setRequestHandler("void", () => undefined)
    channel.receive({ jsonrpc: "2.0", id: 7, method: "void" })
    await flush()
    expect(channel.sentMessages).toEqual([
      { jsonrpc: "2.0", id: 7, result: null },
    ])
  })

  it("answers with a null result when an async handler resolves undefined", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    peer.setRequestHandler("void", async () => {
      await flush()
    })
    channel.receive({ jsonrpc: "2.0", id: "a", method: "void" })
    await flush()
    await flush()
    expect(channel.sentMessages).toEqual([
      { jsonrpc: "2.0", id: "a", result: null },
    ])
  })

  it("does not answer twice when the handler answered itself", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    peer.setRequestHandler("manual", (_, id) => {
      peer.sendResponse({ id, result: "manual" })
    })
    peer.setRequestHandler("manualError", async (_, id) => {
      peer.sendError({ code: SERVER_ERROR, message: "manual" }, id)
    })
    channel.receive({ jsonrpc: "2.0", id: 1, method: "manual" })
    channel.receive({ jsonrpc: "2.0", id: 2, method: "manualError" })
    await flush()
    expect(channel.sentMessages).toEqual([
      { jsonrpc: "2.0", id: 1, result: "manual" },
      {
        jsonrpc: "2.0",
        id: 2,
        error: { code: SERVER_ERROR, message: "manual" },
      },
    ])
  })

  it("delivers a void result between two peers as null", async () => {
    const serverChannel = new TestChannel()
    const clientChannel = new TestChannel()
    serverChannel.sendImpl = (m) => clientChannel.receive(m)
    clientChannel.sendImpl = (m) => serverChannel.receive(m)
    const server = new Peer(serverChannel)
    const client = new Peer(clientChannel)
    server.setRequestHandler("void", async () => {})
    await expect(client.sendRequest("void")).resolves.toBeNull()
  })

  it("still reports a message that is not a request or a response", async () => {
    const channel = new TestChannel()
    const logger = createLogger()
    new Peer(channel, { logger })
    channel.receive({ jsonrpc: "2.0", foo: 1 })
    channel.receive({ jsonrpc: "2.0", id: 1, method: 5 })
    channel.receive({ jsonrpc: "2.0", result: 1 })
    await flush()
    const sent = channel.sentMessages
    expect(sent).toHaveLength(3)
    for (const message of sent) {
      expect(message.error.code).toBe(INVALID_REQUEST)
    }
    expect(sent.map((m) => m.error.data.details)).toEqual([
      "Message is not a request, a notification or a response",
      "Method is not a string",
      "Result without id",
    ])
    expect(logger.error).toHaveBeenCalledTimes(3)
  })
})

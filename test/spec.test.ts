import { Errors, INVALID_REQUEST, PARSE_ERROR, Peer } from "../src"
import { createLogger, flush, TestChannel } from "./helpers"

describe("JSON-RPC 2.0 compliance", () => {
  it("answers a parse error with a null id", async () => {
    const channel = new TestChannel()
    new Peer(channel)
    channel.receive("{ not json")
    await flush()
    expect(channel.sentMessages).toEqual([
      { jsonrpc: "2.0", id: null, error: Errors.parseError },
    ])
    expect(channel.sentMessages[0].error.code).toBe(PARSE_ERROR)
  })

  it("answers an invalid request with a null id", async () => {
    const channel = new TestChannel()
    new Peer(channel)
    channel.receive(1)
    await flush()
    expect(channel.sentMessages).toHaveLength(1)
    expect(channel.sentMessages[0]).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: INVALID_REQUEST },
    })
  })

  it("sends a general error with a null id", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    peer.sendError(Errors.internalError)
    expect(channel.sentMessages).toEqual([
      { jsonrpc: "2.0", id: null, error: Errors.internalError },
    ])
  })

  it("treats an incoming error with a null id as a general error", () => {
    const channel = new TestChannel()
    const logger = createLogger()
    const peer = new Peer(channel, { logger })
    const listener = jest.fn()
    peer.onGeneralError.subscribe(listener)
    channel.receive({ jsonrpc: "2.0", id: null, error: Errors.parseError })
    expect(listener).toHaveBeenCalledWith(Errors.parseError)
    expect(channel.sent).toHaveLength(0)
  })

  it("accepts messages without a version by default", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const promise = peer.sendRequest("test")
    channel.receive({ id: 1, result: "ok" })
    await expect(promise).resolves.toBe("ok")
  })

  it("rejects messages without version 2.0 when checkIncomingVersion is set", async () => {
    const channel = new TestChannel()
    const logger = createLogger()
    const peer = new Peer(channel, { checkIncomingVersion: true, logger })
    const listener = jest.fn()
    peer.onNotification("ping").subscribe(listener)
    channel.receive({ method: "ping" })
    channel.receive({ jsonrpc: "1.0", method: "ping" })
    channel.receive({ jsonrpc: "2.0", method: "ping" })
    await flush()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(channel.sentMessages).toHaveLength(2)
    for (const message of channel.sentMessages) {
      expect(message.error.code).toBe(INVALID_REQUEST)
      expect(message.error.data.details).toBe("Invalid JSON-RPC version")
    }
  })

  it("answers an empty batch with one invalid request error", async () => {
    const channel = new TestChannel()
    new Peer(channel)
    channel.receive([])
    await flush()
    expect(channel.sentMessages).toHaveLength(1)
    expect(channel.sentMessages[0]).toMatchObject({
      id: null,
      error: { code: INVALID_REQUEST, data: { details: "Empty batch" } },
    })
  })

  it("handles every message of a batch", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const listener = jest.fn()
    peer.onNotification("ping").subscribe(listener)
    peer.setRequestHandler("sum", (params) => {
      const [a, b] = params as number[]
      return a + b
    })
    channel.receive([
      { jsonrpc: "2.0", method: "ping", params: 1 },
      { jsonrpc: "2.0", id: 1, method: "sum", params: [1, 2] },
      { jsonrpc: "2.0", method: "ping", params: 2 },
      1,
    ])
    await flush()
    expect(listener.mock.calls).toEqual([[1], [2]])
    const sent = channel.sentMessages
    expect(sent).toHaveLength(2)
    expect(sent).toContainEqual({ jsonrpc: "2.0", id: 1, result: 3 })
    expect(sent).toContainEqual(
      expect.objectContaining({
        id: null,
        error: expect.objectContaining({ code: INVALID_REQUEST }),
      }),
    )
  })

  it.each([[{}], [[1]], [true]])(
    "reports a message with the id %j as an invalid request",
    async (id) => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const handler = jest.fn()
      peer.setRequestHandler("test", handler)
      channel.receive({ jsonrpc: "2.0", id, method: "test" })
      channel.receive({ jsonrpc: "2.0", id, result: 1 })
      await flush()
      expect(handler).not.toHaveBeenCalled()
      expect(channel.sentMessages).toHaveLength(2)
      for (const message of channel.sentMessages) {
        expect(message).toMatchObject({
          id: null,
          error: {
            code: INVALID_REQUEST,
            data: { details: "Id is not a string, a number or null" },
          },
        })
      }
    },
  )

  it("accepts string and number ids", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    peer.setRequestHandler("echo", (params) => params)
    channel.receive({ jsonrpc: "2.0", id: "abc", method: "echo", params: 1 })
    channel.receive({ jsonrpc: "2.0", id: 0, method: "echo", params: 2 })
    await flush()
    expect(channel.sentMessages).toEqual([
      { jsonrpc: "2.0", id: "abc", result: 1 },
      { jsonrpc: "2.0", id: 0, result: 2 },
    ])
  })
})

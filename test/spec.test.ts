import { Errors, INVALID_REQUEST, PARSE_ERROR, Peer } from "../src"
import { TestChannel, createLogger, flush } from "./helpers"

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
})

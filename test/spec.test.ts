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
})

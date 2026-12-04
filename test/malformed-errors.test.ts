import { INTERNAL_ERROR, INVALID_REQUEST, Peer, RpcException } from "../src"
import { createLogger, flush, rejection, TestChannel } from "./helpers"

describe("malformed error responses", () => {
  it("rejects the pending request with an internal error", async () => {
    const channel = new TestChannel()
    const logger = createLogger()
    const peer = new Peer(channel, { logger })
    const first = peer.sendRequest("a")
    const second = peer.sendRequest("b")
    channel.receive({ jsonrpc: "2.0", id: 1, error: "boom" })
    channel.receive({ jsonrpc: "2.0", id: 2, error: { code: 1 } })
    const firstError = await rejection(first)
    const secondError = await rejection(second)
    expect(firstError).toBeInstanceOf(RpcException)
    expect(secondError).toBeInstanceOf(RpcException)
    expect((firstError as RpcException).toJSON()).toEqual({
      code: INTERNAL_ERROR,
      message: "Invalid error object",
      data: "boom",
    })
    expect((secondError as RpcException).toJSON()).toEqual({
      code: INTERNAL_ERROR,
      message: "Invalid error object",
      data: { code: 1 },
    })
    await flush()
    expect(channel.sent).toHaveLength(2)
    expect(logger.error).toHaveBeenCalledWith(
      "Request 1 answered with an invalid error object",
      expect.objectContaining({ error: "boom" }),
    )
  })

  it("settles the request only once", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const promise = peer.sendRequest("a")
    channel.receive({ jsonrpc: "2.0", id: 1, error: "boom" })
    await expect(promise).rejects.toMatchObject({ code: INTERNAL_ERROR })
    const pending = (
      peer as unknown as { _pendingRequests: Map<unknown, unknown> }
    )._pendingRequests
    expect(pending.size).toBe(0)
  })

  it("still reports it as invalid when no request has the id", async () => {
    const channel = new TestChannel()
    const logger = createLogger()
    new Peer(channel, { logger })
    channel.receive({ jsonrpc: "2.0", id: 5, error: "boom" })
    await flush()
    expect(channel.sentMessages).toEqual([
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: INVALID_REQUEST,
          message: "Invalid request",
          data: { details: "Error object is invalid" },
        },
      },
    ])
    expect(logger.error).toHaveBeenCalledWith(
      "Invalid request",
      expect.anything(),
    )
  })

  it("still reports it as invalid without an id", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const generalError = jest.fn()
    peer.onGeneralError.subscribe(generalError)
    channel.receive({ jsonrpc: "2.0", id: null, error: "boom" })
    channel.receive({ jsonrpc: "2.0", error: 5 })
    await flush()
    expect(generalError).not.toHaveBeenCalled()
    expect(channel.sentMessages).toHaveLength(2)
    for (const message of channel.sentMessages) {
      expect(message.error.data.details).toBe("Error object is invalid")
    }
  })
})

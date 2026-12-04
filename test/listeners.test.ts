import { ConnectionClosedException, Errors, Peer } from "../src"
import { createLogger, TestChannel } from "./helpers"

describe("listeners that throw", () => {
  it("keep delivering notifications to every listener", () => {
    const channel = new TestChannel()
    const logger = createLogger()
    const peer = new Peer(channel, { logger })
    const failure = new Error("listener failed")
    const failing = jest.fn(() => {
      throw failure
    })
    const other = jest.fn()
    peer.onNotification("ping").subscribe(failing)
    peer.onNotification("ping").subscribe(other)
    expect(() => {
      channel.receive({ jsonrpc: "2.0", method: "ping", params: 1 })
      channel.receive({ jsonrpc: "2.0", method: "ping", params: 2 })
    }).not.toThrow()
    expect(failing).toHaveBeenCalledTimes(2)
    expect(other.mock.calls).toEqual([[1], [2]])
    expect(logger.error).toHaveBeenCalledWith("Notification listener failed", {
      method: "ping",
      error: failure,
    })
  })

  it("still reject pending requests when a close listener throws", async () => {
    const channel = new TestChannel()
    const logger = createLogger()
    const peer = new Peer(channel, { logger })
    peer.onClose.subscribe(() => {
      throw new Error("listener failed")
    })
    const promise = peer.sendRequest("test")
    expect(() => channel.dispatchClose()).not.toThrow()
    await expect(promise).rejects.toBeInstanceOf(ConnectionClosedException)
    expect(logger.error).toHaveBeenCalledWith(
      "Close listener failed",
      expect.any(Error),
    )
  })

  it("keep delivering general errors", () => {
    const channel = new TestChannel()
    const logger = createLogger()
    const peer = new Peer(channel, { logger })
    peer.onGeneralError.subscribe(() => {
      throw new Error("listener failed")
    })
    const other = jest.fn()
    peer.onGeneralError.subscribe(other)
    channel.receive({ jsonrpc: "2.0", id: null, error: Errors.parseError })
    channel.receive({ jsonrpc: "2.0", id: null, error: Errors.internalError })
    expect(other).toHaveBeenCalledTimes(2)
    expect(logger.error).toHaveBeenCalledWith(
      "General error listener failed",
      expect.any(Error),
    )
  })
})

import { ObjectDisposedException } from "@tioniq/disposiq"
import {
  ConnectionClosedException,
  Errors,
  INVALID_REQUEST,
  Peer,
} from "../src"
import { TestChannel, createLogger, flush } from "./helpers"

describe("lifecycle", () => {
  describe("closeChannelOnDispose", () => {
    let unhandled: jest.Mock
    beforeEach(() => {
      unhandled = jest.fn()
      process.on("unhandledRejection", unhandled)
    })
    afterEach(() => {
      process.off("unhandledRejection", unhandled)
    })

    it("closes the channel on dispose", () => {
      const channel = new TestChannel()
      const close = jest.fn()
      channel.closeImpl = close
      new Peer(channel, { closeChannelOnDispose: true }).dispose()
      expect(close).toHaveBeenCalledTimes(1)
    })

    it("does not close the channel on dispose by default", () => {
      const channel = new TestChannel()
      const close = jest.fn()
      channel.closeImpl = close
      new Peer(channel).dispose()
      expect(close).not.toHaveBeenCalled()
    })

    it("logs a rejected close without an unhandled rejection", async () => {
      const channel = new TestChannel()
      const failure = new Error("close failed")
      channel.closeImpl = () => Promise.reject(failure)
      const logger = createLogger()
      new Peer(channel, { closeChannelOnDispose: true, logger }).dispose()
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(unhandled).not.toHaveBeenCalled()
      expect(logger.error).toHaveBeenCalledWith(
        "Failed to close the channel",
        failure,
      )
    })

    it("logs a close that throws instead of throwing from dispose", () => {
      const channel = new TestChannel()
      const failure = new Error("close failed")
      channel.closeImpl = () => {
        throw failure
      }
      const logger = createLogger()
      const peer = new Peer(channel, { closeChannelOnDispose: true, logger })
      expect(() => peer.dispose()).not.toThrow()
      expect(logger.error).toHaveBeenCalledWith(
        "Failed to close the channel",
        failure,
      )
    })
  })

  it("rejects pending requests when the channel closes", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const first = peer.sendRequest("a")
    const second = peer.sendRequest("b")
    channel.dispatchClose()
    await expect(first).rejects.toBeInstanceOf(ConnectionClosedException)
    await expect(second).rejects.toBeInstanceOf(ConnectionClosedException)
  })

  it("rejects pending requests on dispose", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const closed = jest.fn()
    peer.onClose.subscribe(closed)
    const promise = peer.sendRequest("a")
    peer.dispose()
    await expect(promise).rejects.toBeInstanceOf(ConnectionClosedException)
    expect(closed).toHaveBeenCalledTimes(1)
    expect(peer.closed).toBe(true)
  })

  it("refuses to send after dispose", () => {
    const peer = new Peer(new TestChannel())
    peer.dispose()
    expect(() => peer.sendNotification("a")).toThrow(ObjectDisposedException)
    expect(() => peer.sendError(Errors.internalError)).toThrow(
      ObjectDisposedException,
    )
    expect(() => peer.sendResponse({ id: 1, result: null })).toThrow(
      ObjectDisposedException,
    )
  })

  it("stops receiving after dispose", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const listener = jest.fn()
    peer.onNotification("ping").subscribe(listener)
    peer.dispose()
    channel.receive({ jsonrpc: "2.0", method: "ping" })
    expect(listener).not.toHaveBeenCalled()
  })

  it("refuses to send while closed", () => {
    const channel = new TestChannel()
    channel.isOpen = false
    const peer = new Peer(channel)
    expect(peer.closed).toBe(true)
    expect(() => peer.sendNotification("a")).toThrow(ConnectionClosedException)
  })

  it("can send again after the channel reopens", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    channel.dispatchClose()
    expect(peer.closed).toBe(true)
    channel.dispatchOpen()
    expect(peer.closed).toBe(false)
    peer.sendNotification("a")
    expect(channel.sentMessages).toEqual([{ jsonrpc: "2.0", method: "a" }])
  })

  it("dispatches close once", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const closed = jest.fn()
    peer.onClose.subscribe(closed)
    channel.dispatchClose()
    channel.dispatchClose()
    peer.dispose()
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it("closes through the channel", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const promise = peer.sendRequest("a")
    peer.close()
    await expect(promise).rejects.toBeInstanceOf(ConnectionClosedException)
  })

  it("answers a response for an unknown request with an invalid request error", async () => {
    const channel = new TestChannel()
    const logger = createLogger()
    new Peer(channel, { logger })
    channel.receive({ jsonrpc: "2.0", id: 42, result: 1 })
    channel.receive({ jsonrpc: "2.0", id: 43, error: Errors.internalError })
    await flush()
    expect(channel.sentMessages).toHaveLength(2)
    for (const message of channel.sentMessages) {
      expect(message).toMatchObject({
        id: null,
        error: { code: INVALID_REQUEST },
      })
    }
    expect(logger.error).toHaveBeenCalledWith("Request 42 not found")
    expect(logger.error).toHaveBeenCalledWith("Request 43 not found")
  })
})

import { ObjectDisposedException } from "@tioniq/disposiq"
import { ConnectionClosedException, Errors, Peer } from "../src"
import { createLogger, flush, TestChannel } from "./helpers"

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

  it("logs a response for an unknown request without answering it", async () => {
    const channel = new TestChannel()
    const logger = createLogger()
    new Peer(channel, { logger })
    channel.receive({ jsonrpc: "2.0", id: 42, result: 1 })
    channel.receive({ jsonrpc: "2.0", id: 43, error: Errors.internalError })
    await flush()
    expect(channel.sent).toHaveLength(0)
    expect(logger.error).toHaveBeenCalledWith("Request 42 not found")
    expect(logger.error).toHaveBeenCalledWith("Request 43 not found")
  })

  describe("a channel that is not open yet", () => {
    function notOpen(): TestChannel {
      const channel = new TestChannel()
      channel.isOpen = false
      return channel
    }

    it("counts as closed until the channel opens", () => {
      const channel = notOpen()
      const peer = new Peer(channel)
      expect(peer.closed).toBe(true)
      channel.dispatchOpen()
      expect(peer.closed).toBe(false)
    })

    it("fires onClose once when the channel closes before it ever opened", () => {
      const channel = notOpen()
      const peer = new Peer(channel)
      const closed = jest.fn()
      peer.onClose.subscribe(closed)
      channel.dispatchClose()
      channel.dispatchClose()
      expect(closed).toHaveBeenCalledTimes(1)
      expect(peer.closed).toBe(true)
    })

    it("fires onClose when the peer is disposed before the channel opened", () => {
      const peer = new Peer(notOpen())
      const closed = jest.fn()
      peer.onClose.subscribe(closed)
      peer.dispose()
      expect(closed).toHaveBeenCalledTimes(1)
    })

    it("fires onClose once after it opened and then closed", () => {
      const channel = notOpen()
      const peer = new Peer(channel)
      const closed = jest.fn()
      peer.onClose.subscribe(closed)
      channel.dispatchOpen()
      channel.dispatchClose()
      peer.dispose()
      expect(closed).toHaveBeenCalledTimes(1)
    })
  })
})

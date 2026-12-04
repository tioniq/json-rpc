import { Peer } from "../src"
import { TestChannel, createLogger } from "./helpers"

function waitForRejectionTracking(): Promise<void> {
  // Node reports unhandled rejections after the microtask queue drains
  return new Promise((resolve) => setTimeout(resolve, 10))
}

describe("send failures", () => {
  let unhandled: jest.Mock
  beforeEach(() => {
    unhandled = jest.fn()
    process.on("unhandledRejection", unhandled)
  })
  afterEach(() => {
    process.off("unhandledRejection", unhandled)
  })

  it("logs a rejected notification send without an unhandled rejection", async () => {
    const channel = new TestChannel()
    const error = new Error("send failed")
    channel.sendImpl = () => Promise.reject(error)
    const logger = createLogger()
    const peer = new Peer(channel, { logger })
    peer.sendNotification("ping", { a: 1 })
    await waitForRejectionTracking()
    expect(unhandled).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith("Failed to send notification", {
      notification: expect.objectContaining({
        method: "ping",
        params: { a: 1 },
      }),
      error,
    })
  })

  it("still throws a synchronous notification send failure to the caller", () => {
    const channel = new TestChannel()
    const error = new Error("send failed")
    channel.sendImpl = () => {
      throw error
    }
    const peer = new Peer(channel)
    expect(() => peer.sendNotification("ping")).toThrow(error)
  })

  it("reports a rejected notification send to the tracer", async () => {
    const channel = new TestChannel()
    const error = new Error("send failed")
    channel.sendImpl = () => Promise.reject(error)
    const peer = new Peer(channel)
    const onEnd = jest.fn()
    peer.tracer.outcomeNotification.onEnd.subscribe(onEnd)
    peer.sendNotification("ping")
    await waitForRejectionTracking()
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onEnd.mock.calls[0][0].exception).toBe(error)
  })

  it("logs a rejected notification send with batching enabled", async () => {
    const channel = new TestChannel()
    channel.sendImpl = () => Promise.reject(new Error("send failed"))
    const logger = createLogger()
    const peer = new Peer(channel, { logger, batchDelay: 0 })
    peer.sendNotification("a")
    peer.sendNotification("b")
    await waitForRejectionTracking()
    expect(unhandled).not.toHaveBeenCalled()
    expect(channel.sent).toHaveLength(1)
    expect(logger.error).toHaveBeenCalledTimes(2)
  })

  it("logs a rejected error send without an unhandled rejection", async () => {
    const channel = new TestChannel()
    const failure = new Error("send failed")
    channel.sendImpl = () => Promise.reject(failure)
    const logger = createLogger()
    const peer = new Peer(channel, { logger })
    const error = { code: -32000, message: "Boom" }
    peer.sendError(error, 3)
    await waitForRejectionTracking()
    expect(unhandled).not.toHaveBeenCalled()
    expect(logger.error).toHaveBeenCalledWith("Failed to send error", {
      error,
      requestId: 3,
      exception: failure,
    })
  })

  it("logs a rejected automatic error answer without an unhandled rejection", async () => {
    const channel = new TestChannel()
    channel.sendImpl = () => Promise.reject(new Error("send failed"))
    const logger = createLogger()
    const peer = new Peer(channel, { logger })
    peer.setRequestHandler("fail", () => {
      throw new Error("handler failed")
    })
    channel.receive({ jsonrpc: "2.0", id: 1, method: "missing" })
    channel.receive({ jsonrpc: "2.0", id: 2, method: "fail" })
    channel.receive("not json")
    await waitForRejectionTracking()
    expect(unhandled).not.toHaveBeenCalled()
    expect(
      logger.error.mock.calls.filter((c) => c[0] === "Failed to send error"),
    ).toHaveLength(3)
  })
})

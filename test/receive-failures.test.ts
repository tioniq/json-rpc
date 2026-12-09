import { Errors, Peer, SERVER_ERROR } from "../src"
import { createLogger, flush, TestChannel } from "./helpers"

function waitForRejectionTracking(): Promise<void> {
  // Node reports unhandled rejections after the microtask queue drains
  return new Promise((resolve) => setTimeout(resolve, 10))
}

function throwingSend(channel: TestChannel, error: Error): void {
  channel.sendImpl = () => {
    throw error
  }
}

describe("failures while handling incoming messages", () => {
  let unhandled: jest.Mock
  beforeEach(() => {
    unhandled = jest.fn()
    process.on("unhandledRejection", unhandled)
  })
  afterEach(() => {
    process.off("unhandledRejection", unhandled)
  })

  describe("a channel whose send throws", () => {
    it("still handles the rest of a batch after an automatic error answer fails", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { logger })
      const notified = jest.fn()
      peer.onNotification("tick").subscribe(notified)
      const pending = peer.sendRequest("a")
      const failure = new Error("send failed")
      throwingSend(channel, failure)

      expect(() =>
        channel.receive([
          { jsonrpc: "2.0", id: 10, method: "missing" },
          42,
          { jsonrpc: "2.0", id: 1, result: "done" },
          { jsonrpc: "2.0", method: "tick", params: 7 },
        ]),
      ).not.toThrow()

      await expect(pending).resolves.toBe("done")
      expect(notified).toHaveBeenCalledWith(7)
      expect(logger.error).toHaveBeenCalledWith("Failed to send error", {
        error: Errors.methodNotFound,
        requestId: 10,
        exception: failure,
      })
      expect(
        logger.error.mock.calls.filter((c) => c[0] === "Failed to send error"),
      ).toHaveLength(2)
    })

    it("does not throw from the message listener for a parse error", () => {
      const channel = new TestChannel()
      const logger = createLogger()
      new Peer(channel, { logger })
      throwingSend(channel, new Error("send failed"))
      expect(() => channel.receive("not json")).not.toThrow()
      expect(logger.error).toHaveBeenCalledWith(
        "Failed to send error",
        expect.objectContaining({ error: Errors.parseError }),
      )
    })

    it("does not throw from the message listener for an empty batch", () => {
      const channel = new TestChannel()
      new Peer(channel)
      throwingSend(channel, new Error("send failed"))
      expect(() => channel.receive([])).not.toThrow()
    })

    it("still handles the rest of a batch after a handler's answer fails", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { logger })
      peer.setRequestHandler("ok", () => "fine")
      peer.setRequestHandler("fail", () => {
        throw new Error("handler failed")
      })
      const pending = peer.sendRequest("a")
      throwingSend(channel, new Error("send failed"))

      channel.receive([
        { jsonrpc: "2.0", id: 10, method: "ok" },
        { jsonrpc: "2.0", id: 11, method: "fail" },
        { jsonrpc: "2.0", id: 1, result: "done" },
      ])

      await expect(pending).resolves.toBe("done")
      expect(logger.error).toHaveBeenCalledWith(
        "Failed to send response",
        expect.objectContaining({ response: { id: 10, result: "fine" } }),
      )
      expect(logger.error).toHaveBeenCalledWith(
        "Failed to send error",
        expect.objectContaining({ requestId: 11 }),
      )
    })

    it("still throws from the public sendError", () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const failure = new Error("send failed")
      throwingSend(channel, failure)
      expect(() => peer.sendError(Errors.internalError, 1)).toThrow(failure)
    })
  })

  describe("a channel whose send rejects", () => {
    it("logs failed automatic answers in a batch without an unhandled rejection", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { logger })
      peer.setRequestHandler("ok", async () => "fine")
      peer.setRequestHandler("fail", async () => {
        throw new Error("handler failed")
      })
      const pending = peer.sendRequest("a")
      channel.sendImpl = () => Promise.reject(new Error("send failed"))

      channel.receive([
        { jsonrpc: "2.0", id: 10, method: "missing" },
        "bad",
        { jsonrpc: "2.0", id: 11, method: "ok" },
        { jsonrpc: "2.0", id: 12, method: "fail" },
        { jsonrpc: "2.0", id: 1, result: "done" },
      ])
      channel.receive("not json")

      await expect(pending).resolves.toBe("done")
      await waitForRejectionTracking()
      expect(unhandled).not.toHaveBeenCalled()
      expect(
        logger.error.mock.calls.filter((c) => c[0] === "Failed to send error"),
      ).toHaveLength(4)
      expect(
        logger.error.mock.calls.filter(
          (c) => c[0] === "Failed to send response",
        ),
      ).toHaveLength(1)
    })
  })

  describe("a closed peer", () => {
    it("does not answer a handler that finishes after the close, and does not throw", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { logger })
      let finish!: (value: string) => void
      peer.setRequestHandler(
        "slow",
        () => new Promise<string>((resolve) => (finish = resolve)),
      )
      channel.receive({ jsonrpc: "2.0", id: 1, method: "slow" })
      channel.dispatchClose()
      finish("late")
      await waitForRejectionTracking()
      expect(unhandled).not.toHaveBeenCalled()
      expect(channel.sent).toHaveLength(0)
      expect(logger.debug).toHaveBeenCalledWith(
        "Not sending response, the connection is closed",
        { response: { id: 1, result: "late" } },
      )
    })

    it("does not throw for messages that arrive after the close", () => {
      const channel = new TestChannel()
      new Peer(channel)
      channel.dispatchClose()
      expect(() =>
        channel.receive([{ jsonrpc: "2.0", id: 1, method: "missing" }, 1]),
      ).not.toThrow()
      expect(() => channel.receive("not json")).not.toThrow()
      expect(channel.sent).toHaveLength(0)
    })

    it("does not throw for messages that arrive after dispose", () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { logger })
      let finish!: (value: string) => void
      peer.setRequestHandler(
        "slow",
        () => new Promise<string>((resolve) => (finish = resolve)),
      )
      channel.receive({ jsonrpc: "2.0", id: 1, method: "slow" })
      peer.dispose()
      expect(() => finish("late")).not.toThrow()
      expect(channel.sent).toHaveLength(0)
    })
  })

  describe("user code that throws", () => {
    it("still handles the rest of a batch after a request handler throws", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      peer.setRequestHandler("fail", () => {
        throw new Error("handler failed")
      })
      peer.setRequestHandler("ok", () => "fine")
      const pending = peer.sendRequest("a")

      channel.receive([
        { jsonrpc: "2.0", id: 10, method: "fail" },
        { jsonrpc: "2.0", id: 1, result: "done" },
        { jsonrpc: "2.0", id: 11, method: "ok" },
      ])

      await expect(pending).resolves.toBe("done")
      expect(channel.sentMessages.slice(1)).toEqual([
        { jsonrpc: "2.0", id: 10, error: Errors.serverError },
        { jsonrpc: "2.0", id: 11, result: "fine" },
      ])
    })

    it("still handles the rest of a batch after notification and general error listeners throw", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      peer.onNotification("tick").subscribe(() => {
        throw new Error("listener failed")
      })
      peer.onGeneralError.subscribe(() => {
        throw new Error("listener failed")
      })
      const pending = peer.sendRequest("a")

      channel.receive([
        { jsonrpc: "2.0", method: "tick" },
        { jsonrpc: "2.0", id: null, error: Errors.internalError },
        { jsonrpc: "2.0", id: 1, result: "done" },
      ])

      await expect(pending).resolves.toBe("done")
    })

    it("answers with a plain server error when the exception details provider throws", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const providerError = new Error("provider failed")
      const peer = new Peer(channel, {
        logger,
        exceptionDetailsProvider: () => {
          throw providerError
        },
      })
      peer.setRequestHandler("fail", () => {
        throw new Error("handler failed")
      })
      channel.receive({ jsonrpc: "2.0", id: 1, method: "fail" })
      await flush()
      expect(channel.sentMessages).toEqual([
        {
          jsonrpc: "2.0",
          id: 1,
          error: { code: SERVER_ERROR, message: "Server error" },
        },
      ])
      expect(logger.error).toHaveBeenCalledWith(
        "Exception details provider failed",
        expect.objectContaining({ error: providerError }),
      )
    })

    it("still handles the rest of a batch when the logger throws", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      logger.error.mockImplementation(() => {
        throw new Error("logger failed")
      })
      const peer = new Peer(channel, { logger })
      const pending = peer.sendRequest("a")

      expect(() =>
        channel.receive([
          { jsonrpc: "2.0", id: 10, method: "missing" },
          1,
          { jsonrpc: "2.0", id: 1, result: "done" },
        ]),
      ).not.toThrow()

      await expect(pending).resolves.toBe("done")
    })

    it("does not reject unhandled when the logger throws for an asynchronously parsed message", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      logger.error.mockImplementation(() => {
        throw new Error("logger failed")
      })
      new Peer(channel, {
        logger,
        deserializer: async (data) => JSON.parse(data),
      })
      channel.receive([{ jsonrpc: "2.0", id: 10, method: "missing" }])
      await waitForRejectionTracking()
      expect(unhandled).not.toHaveBeenCalled()
    })
  })
})

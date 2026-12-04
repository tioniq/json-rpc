import { Peer } from "../src"
import { TestChannel, createLogger } from "./helpers"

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
})

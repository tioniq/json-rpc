import { PARSE_ERROR, Peer } from "../src"
import { createLogger, flush, TestChannel } from "./helpers"

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe("serialization", () => {
  it("omits the version when includeVersion is false", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel, { includeVersion: false })
    peer.sendNotification("ping")
    expect(channel.sentMessages).toEqual([{ method: "ping" }])
  })

  it("supports an asynchronous serializer and deserializer", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel, {
      serializer: async (data) => JSON.stringify(data),
      deserializer: async (data) => JSON.parse(data),
    })
    const promise = peer.sendRequest("test", [1])
    await flush()
    expect(channel.sentMessages).toEqual([
      { jsonrpc: "2.0", id: 1, method: "test", params: [1] },
    ])
    channel.receive({ jsonrpc: "2.0", id: 1, result: 2 })
    await expect(promise).resolves.toBe(2)
  })

  it("answers a rejected asynchronous deserialization with a parse error", async () => {
    const channel = new TestChannel()
    const logger = createLogger()
    new Peer(channel, {
      logger,
      deserializer: () => Promise.reject(new Error("bad")),
    })
    channel.receive("anything")
    await flush()
    expect(channel.sentMessages).toHaveLength(1)
    expect(channel.sentMessages[0].error.code).toBe(PARSE_ERROR)
    expect(logger.error).toHaveBeenCalledWith(
      "Failed to parse message",
      expect.objectContaining({ message: "anything" }),
    )
  })

  it("rejects a request whose serialization throws", async () => {
    const channel = new TestChannel()
    const failure = new Error("cannot serialize")
    const peer = new Peer(channel, {
      serializer: () => {
        throw failure
      },
    })
    await expect(peer.sendRequest("test")).rejects.toBe(failure)
    expect(channel.sent).toHaveLength(0)
  })
})

describe("batching", () => {
  it("sends the messages queued within the delay as one array", async () => {
    const channel = new TestChannel()
    const peer = new Peer(channel, { batchDelay: 5 })
    peer.sendNotification("a")
    peer.sendNotification("b")
    const request = peer.sendRequest("c")
    expect(channel.sent).toHaveLength(0)
    await delay(20)
    expect(channel.sentMessages).toEqual([
      [
        { jsonrpc: "2.0", method: "a" },
        { jsonrpc: "2.0", method: "b" },
        { jsonrpc: "2.0", id: 1, method: "c" },
      ],
    ])
    channel.receive({ jsonrpc: "2.0", id: 1, result: "done" })
    await expect(request).resolves.toBe("done")
  })

  it("starts a new batch after one is sent", async () => {
    const channel = new TestChannel()
    channel.sendImpl = () => Promise.resolve()
    const peer = new Peer(channel, { batchDelay: 0 })
    peer.sendNotification("a")
    await delay(5)
    peer.sendNotification("b")
    await delay(5)
    expect(channel.sentMessages).toEqual([
      [{ jsonrpc: "2.0", method: "a" }],
      [{ jsonrpc: "2.0", method: "b" }],
    ])
  })

  it("rejects every request of a batch whose send throws", async () => {
    const channel = new TestChannel()
    const failure = new Error("send failed")
    channel.sendImpl = () => {
      throw failure
    }
    const peer = new Peer(channel, { batchDelay: 0 })
    const first = peer.sendRequest("a")
    const second = peer.sendRequest("b")
    await expect(first).rejects.toBe(failure)
    await expect(second).rejects.toBe(failure)
  })

  it("rejects every request of a batch whose send rejects", async () => {
    const channel = new TestChannel()
    const failure = new Error("send failed")
    channel.sendImpl = () => Promise.reject(failure)
    const peer = new Peer(channel, { batchDelay: 0 })
    const first = peer.sendRequest("a")
    const second = peer.sendRequest("b")
    await expect(first).rejects.toBe(failure)
    await expect(second).rejects.toBe(failure)
  })
})

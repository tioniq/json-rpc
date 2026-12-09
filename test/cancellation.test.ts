import { EventDispatcher } from "@tioniq/eventiq"
import {
  type ChannelMinimal,
  ConnectionClosedException,
  Errors,
  Peer,
  type PeerOptions,
  REQUEST_CANCELLED,
  RequestAbortedException,
  type RequestContext,
  RequestTimeoutException,
  RpcException,
} from "../src"
import { createLogger, flush, rejection, TestChannel } from "./helpers"

/**
 * Two peers connected in memory
 */
function connect(
  clientOptions?: PeerOptions,
  serverOptions?: PeerOptions,
): { client: Peer; server: Peer } {
  const a = new EventDispatcher<string>()
  const b = new EventDispatcher<string>()
  const left: ChannelMinimal<string> = {
    onMessage: a,
    send: (m) => b.dispatch(m),
  }
  const right: ChannelMinimal<string> = {
    onMessage: b,
    send: (m) => a.dispatch(m),
  }
  return {
    client: new Peer(left, clientOptions),
    server: new Peer(right, serverOptions),
  }
}

/**
 * A request handler that never settles by itself and records its context
 */
function hangingHandler(): {
  handler: (
    params: unknown,
    id: unknown,
    method: string,
    context: RequestContext,
  ) => Promise<unknown>
  contexts: RequestContext[]
  finish: (value: unknown) => void
} {
  const contexts: RequestContext[] = []
  let resolve: ((value: unknown) => void) | undefined
  return {
    contexts,
    handler: (_params, _id, _method, context) => {
      contexts.push(context)
      return new Promise((r) => {
        resolve = r
      })
    },
    finish: (value) => resolve?.(value),
  }
}

describe("request cancellation", () => {
  let unhandled: jest.Mock
  beforeEach(() => {
    unhandled = jest.fn()
    process.on("unhandledRejection", unhandled)
  })
  afterEach(() => {
    process.off("unhandledRejection", unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })

  describe("abort signal", () => {
    it("rejects without sending when the signal is already aborted", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const controller = new AbortController()
      const reason = new Error("not needed")
      controller.abort(reason)
      const error = await rejection(
        peer.sendRequest("a", 1, { signal: controller.signal }),
      )
      expect(error).toBeInstanceOf(RequestAbortedException)
      expect((error as RequestAbortedException).reason).toBe(reason)
      expect((error as Error).name).toBe("RequestAbortedException")
      expect(channel.sent).toHaveLength(0)
    })

    it("rejects a pending request when the signal aborts", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      expect(channel.sent).toHaveLength(1)
      controller.abort("user left")
      const error = await rejection(promise)
      expect(error).toBeInstanceOf(RequestAbortedException)
      expect((error as RequestAbortedException).reason).toBe("user left")
    })

    it("carries the default abort reason", async () => {
      const peer = new Peer(new TestChannel())
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      controller.abort()
      const error = (await rejection(promise)) as RequestAbortedException
      expect(error.reason).toBe(controller.signal.reason)
      expect((error.reason as Error).name).toBe("AbortError")
    })

    it("removes the abort listener when the request is answered", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const controller = new AbortController()
      const remove = jest.spyOn(controller.signal, "removeEventListener")
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      channel.receive({ jsonrpc: "2.0", id: 1, result: "done" })
      await expect(promise).resolves.toBe("done")
      expect(remove).toHaveBeenCalledWith("abort", expect.any(Function))
      // A later abort has no effect
      controller.abort()
    })

    it("removes the abort listener when the request is answered with an error", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const controller = new AbortController()
      const remove = jest.spyOn(controller.signal, "removeEventListener")
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      channel.receive({ jsonrpc: "2.0", id: 1, error: Errors.internalError })
      await expect(promise).rejects.toBeInstanceOf(RpcException)
      expect(remove).toHaveBeenCalledTimes(1)
    })

    it("removes the abort listener when the connection closes", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const controller = new AbortController()
      const remove = jest.spyOn(controller.signal, "removeEventListener")
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      channel.dispatchClose()
      await expect(promise).rejects.toBeInstanceOf(ConnectionClosedException)
      expect(remove).toHaveBeenCalledTimes(1)
    })

    it("removes the abort listener when the send fails", async () => {
      const channel = new TestChannel()
      channel.sendImpl = () => Promise.reject(new Error("send failed"))
      const peer = new Peer(channel)
      const controller = new AbortController()
      const remove = jest.spyOn(controller.signal, "removeEventListener")
      await expect(
        peer.sendRequest("a", 1, { signal: controller.signal }),
      ).rejects.toThrow("send failed")
      expect(remove).toHaveBeenCalledTimes(1)
    })

    it("ignores a response that arrives after the abort", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { logger })
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      controller.abort()
      await expect(promise).rejects.toBeInstanceOf(RequestAbortedException)
      expect(() =>
        channel.receive({ jsonrpc: "2.0", id: 1, result: "late" }),
      ).not.toThrow()
      expect(logger.error).not.toHaveBeenCalled()
      expect(logger.debug).toHaveBeenCalledWith(
        "Late answer to cancelled request 1 ignored",
      )
      // Only the first late answer is expected
      channel.receive({ jsonrpc: "2.0", id: 1, result: "again" })
      expect(logger.error).toHaveBeenCalledWith("Request 1 not found")
      expect(channel.sent).toHaveLength(1)
    })

    it("ignores an error response that arrives after the abort", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { logger })
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      controller.abort()
      await expect(promise).rejects.toBeInstanceOf(RequestAbortedException)
      channel.receive({ jsonrpc: "2.0", id: 1, error: Errors.requestCancelled })
      expect(logger.error).not.toHaveBeenCalled()
      expect(channel.sent).toHaveLength(1)
    })

    it("aborts only the request whose signal aborts", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const controller = new AbortController()
      const aborted = peer.sendRequest("a", 1, { signal: controller.signal })
      const other = peer.sendRequest("b", 2)
      controller.abort()
      await expect(aborted).rejects.toBeInstanceOf(RequestAbortedException)
      channel.receive({ jsonrpc: "2.0", id: 2, result: "ok" })
      await expect(other).resolves.toBe("ok")
    })

    it("reports the abort to the tracer", async () => {
      const peer = new Peer(new TestChannel())
      const onEnd = jest.fn()
      peer.tracer.outcomeRequest.onEnd.subscribe(onEnd)
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      controller.abort()
      await rejection(promise)
      expect(onEnd).toHaveBeenCalledTimes(1)
      expect(onEnd.mock.calls[0][0].exception).toBeInstanceOf(
        RequestAbortedException,
      )
    })
  })

  describe("timeout", () => {
    beforeEach(() => {
      jest.useFakeTimers()
    })
    afterEach(() => {
      jest.useRealTimers()
    })

    it("rejects a request that is not answered in time", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const promise = peer.sendRequest("a", 1, { timeout: 100 })
      const error = rejection(promise)
      jest.advanceTimersByTime(99)
      expect(peer.closed).toBe(false)
      jest.advanceTimersByTime(1)
      const e = (await error) as RequestTimeoutException
      expect(e).toBeInstanceOf(RequestTimeoutException)
      expect(e.name).toBe("RequestTimeoutException")
      expect(e.timeout).toBe(100)
      expect(e.message).toBe("Request timed out after 100 ms")
    })

    it("clears the timer when the request is answered", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const promise = peer.sendRequest("a", 1, { timeout: 100 })
      expect(jest.getTimerCount()).toBe(1)
      channel.receive({ jsonrpc: "2.0", id: 1, result: "done" })
      await expect(promise).resolves.toBe("done")
      expect(jest.getTimerCount()).toBe(0)
    })

    it("clears the timer when the request is aborted", async () => {
      const peer = new Peer(new TestChannel())
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, {
        timeout: 100,
        signal: controller.signal,
      })
      controller.abort()
      await expect(promise).rejects.toBeInstanceOf(RequestAbortedException)
      expect(jest.getTimerCount()).toBe(0)
    })

    it("clears the timers when the connection closes", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const first = peer.sendRequest("a", 1, { timeout: 100 })
      const second = peer.sendRequest("b", 1, { timeout: 200 })
      expect(jest.getTimerCount()).toBe(2)
      peer.dispose()
      await expect(first).rejects.toBeInstanceOf(ConnectionClosedException)
      await expect(second).rejects.toBeInstanceOf(ConnectionClosedException)
      expect(jest.getTimerCount()).toBe(0)
    })

    it("removes the abort listener when the request times out", async () => {
      const peer = new Peer(new TestChannel())
      const controller = new AbortController()
      const remove = jest.spyOn(controller.signal, "removeEventListener")
      const promise = peer.sendRequest("a", 1, {
        timeout: 10,
        signal: controller.signal,
      })
      const error = rejection(promise)
      jest.advanceTimersByTime(10)
      expect(await error).toBeInstanceOf(RequestTimeoutException)
      expect(remove).toHaveBeenCalledTimes(1)
    })

    it("applies the peer's request timeout", async () => {
      const peer = new Peer(new TestChannel(), { requestTimeout: 50 })
      const error = rejection(peer.sendRequest("a"))
      jest.advanceTimersByTime(50)
      expect(await error).toBeInstanceOf(RequestTimeoutException)
    })

    it("lets a request override the peer's timeout", async () => {
      const peer = new Peer(new TestChannel(), { requestTimeout: 50 })
      const error = rejection(peer.sendRequest("a", 1, { timeout: 500 }))
      jest.advanceTimersByTime(50)
      expect(peer.closed).toBe(false)
      jest.advanceTimersByTime(450)
      expect(((await error) as RequestTimeoutException).timeout).toBe(500)
    })

    it("lets a request disable the peer's timeout with Infinity", () => {
      const peer = new Peer(new TestChannel(), { requestTimeout: 50 })
      peer.sendRequest("a", 1, { timeout: Number.POSITIVE_INFINITY })
      expect(jest.getTimerCount()).toBe(0)
    })

    it("sets no timer by default", () => {
      const peer = new Peer(new TestChannel())
      peer.sendRequest("a")
      expect(jest.getTimerCount()).toBe(0)
    })

    it("ignores a response that arrives after the timeout", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { logger })
      const error = rejection(peer.sendRequest("a", 1, { timeout: 10 }))
      jest.advanceTimersByTime(10)
      expect(await error).toBeInstanceOf(RequestTimeoutException)
      channel.receive({ jsonrpc: "2.0", id: 1, result: "late" })
      expect(logger.error).not.toHaveBeenCalled()
    })
  })

  describe("cancel notification", () => {
    it("is not sent by default", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      controller.abort()
      await rejection(promise)
      expect(channel.sentMessages).toEqual([
        { jsonrpc: "2.0", id: 1, method: "a", params: 1 },
      ])
    })

    it("is sent when a request is aborted", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, { cancellation: true })
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      controller.abort("user left")
      await rejection(promise)
      expect(channel.sentMessages[1]).toEqual({
        jsonrpc: "2.0",
        method: "$/cancelRequest",
        params: { id: 1, reason: "user left" },
      })
    })

    it("carries the message of an error reason and omits other reasons", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, { cancellation: true })
      const first = new AbortController()
      const second = new AbortController()
      const p1 = peer.sendRequest("a", 1, { signal: first.signal })
      const p2 = peer.sendRequest("b", 1, { signal: second.signal })
      first.abort(new Error("gone"))
      second.abort({ code: 1 })
      await rejection(p1)
      await rejection(p2)
      expect(channel.sentMessages.slice(2).map((m) => m.params)).toEqual([
        { id: 1, reason: "gone" },
        { id: 2 },
      ])
    })

    it("is sent when a request times out", async () => {
      jest.useFakeTimers()
      try {
        const channel = new TestChannel()
        const peer = new Peer(channel, { cancellation: true })
        const error = rejection(peer.sendRequest("a", 1, { timeout: 10 }))
        jest.advanceTimersByTime(10)
        await error
        expect(channel.sentMessages[1]).toEqual({
          jsonrpc: "2.0",
          method: "$/cancelRequest",
          params: { id: 1, reason: "Request timed out after 10 ms" },
        })
      } finally {
        jest.useRealTimers()
      }
    })

    it("uses the configured method", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, {
        cancellation: { method: "cancel" },
      })
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      controller.abort()
      await rejection(promise)
      expect(channel.sentMessages[1].method).toBe("cancel")
    })

    it("is not sent for a request aborted before it was sent", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, { cancellation: true })
      await rejection(peer.sendRequest("a", 1, { signal: AbortSignal.abort() }))
      expect(channel.sent).toHaveLength(0)
    })

    it("is not sent for a request whose send failed", async () => {
      const channel = new TestChannel()
      channel.sendImpl = () => Promise.reject(new Error("send failed"))
      const peer = new Peer(channel, { cancellation: true })
      const controller = new AbortController()
      await rejection(peer.sendRequest("a", 1, { signal: controller.signal }))
      controller.abort()
      expect(channel.sent).toHaveLength(1)
    })

    it("is not sent once the connection is closed", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, { cancellation: true })
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      channel.dispatchClose()
      await rejection(promise)
      controller.abort()
      expect(channel.sent).toHaveLength(1)
    })

    it("logs a failed send instead of throwing from the abort", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { cancellation: true, logger })
      const controller = new AbortController()
      const promise = peer.sendRequest("a", 1, { signal: controller.signal })
      const failure = new Error("send failed")
      channel.sendImpl = () => {
        throw failure
      }
      expect(() => controller.abort()).not.toThrow()
      await expect(promise).rejects.toBeInstanceOf(RequestAbortedException)
      expect(logger.error).toHaveBeenCalledWith("Failed to send notification", {
        notification: expect.objectContaining({ method: "$/cancelRequest" }),
        error: failure,
      })
    })
  })

  describe("request handler signal", () => {
    it("is given to every handler and not aborted while the request runs", async () => {
      const { client, server } = connect()
      let signal: AbortSignal | undefined
      server.setRequestHandler("a", (_p, _id, _m, context) => {
        signal = context.signal
        return "ok"
      })
      await expect(client.sendRequest("a")).resolves.toBe("ok")
      expect(signal).toBeInstanceOf(AbortSignal)
      expect(signal?.aborted).toBe(false)
    })

    it("is aborted by a cancel notification and the request is answered with -32800", async () => {
      const options: PeerOptions = { cancellation: true }
      const { client, server } = connect(options, options)
      const hanging = hangingHandler()
      server.setRequestHandler("slow", hanging.handler)
      const controller = new AbortController()
      const responses = jest.fn()
      server.tracer.outcomeError.onEnd.subscribe(responses)
      const promise = client.sendRequest("slow", 1, {
        signal: controller.signal,
      })
      const signal = hanging.contexts[0].signal
      expect(signal.aborted).toBe(false)
      controller.abort("user left")
      await expect(promise).rejects.toBeInstanceOf(RequestAbortedException)
      expect(signal.aborted).toBe(true)
      expect(signal.reason).toBeInstanceOf(RpcException)
      expect((signal.reason as RpcException).code).toBe(REQUEST_CANCELLED)
      expect((signal.reason as RpcException).data).toBe("user left")
      expect(responses).toHaveBeenCalledTimes(1)
      expect(responses.mock.calls[0][0].error).toEqual({
        code: -32800,
        message: "Request cancelled",
      })
      expect(responses.mock.calls[0][0].requestId).toBe(1)
    })

    it("aborts a signal first read after the cancel", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, { cancellation: true })
      let context: RequestContext | undefined
      peer.setRequestHandler("slow", (_p, _id, _m, c) => {
        context = c
        return new Promise(() => {})
      })
      channel.receive({ jsonrpc: "2.0", id: 1, method: "slow" })
      channel.receive({
        jsonrpc: "2.0",
        method: "$/cancelRequest",
        params: { id: 1 },
      })
      const signal = context?.signal as AbortSignal
      expect(signal.aborted).toBe(true)
      expect((signal.reason as RpcException).toJSON()).toEqual(
        Errors.requestCancelled,
      )
    })

    it("answers -32800 on the wire and the late result is not sent", async () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { cancellation: true, logger })
      const hanging = hangingHandler()
      peer.setRequestHandler("slow", hanging.handler)
      channel.receive({ jsonrpc: "2.0", id: 7, method: "slow" })
      channel.receive({
        jsonrpc: "2.0",
        method: "$/cancelRequest",
        params: { id: 7 },
      })
      hanging.finish("late")
      await flush()
      expect(channel.sentMessages).toEqual([
        { jsonrpc: "2.0", id: 7, error: Errors.requestCancelled },
      ])
      expect(logger.debug).toHaveBeenCalledWith(
        "Request 7 is already answered, the handler's result is dropped",
        "late",
      )
    })

    it("does not answer twice when the handler rejects with the abort reason", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, { cancellation: true })
      peer.setRequestHandler(
        "slow",
        (_p, _id, _m, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason))
          }),
      )
      channel.receive({ jsonrpc: "2.0", id: 1, method: "slow" })
      channel.receive({
        jsonrpc: "2.0",
        method: "$/cancelRequest",
        params: { id: 1 },
      })
      await flush()
      expect(channel.sentMessages).toEqual([
        { jsonrpc: "2.0", id: 1, error: Errors.requestCancelled },
      ])
    })

    it("keeps the handler's own answer given while the signal aborts", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, { cancellation: true })
      peer.setRequestHandler("slow", (_p, id, _m, { signal }) => {
        signal.addEventListener("abort", () =>
          peer.sendResponse({ id, result: "partial" }),
        )
        return new Promise(() => {})
      })
      channel.receive({ jsonrpc: "2.0", id: 1, method: "slow" })
      channel.receive({
        jsonrpc: "2.0",
        method: "$/cancelRequest",
        params: { id: 1 },
      })
      expect(channel.sentMessages).toEqual([
        { jsonrpc: "2.0", id: 1, result: "partial" },
      ])
    })

    it("ignores a cancel for an answered request", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, { cancellation: true })
      let signal: AbortSignal | undefined
      peer.setRequestHandler("a", (_p, _id, _m, context) => {
        signal = context.signal
        return "ok"
      })
      channel.receive({ jsonrpc: "2.0", id: 1, method: "a" })
      channel.receive({
        jsonrpc: "2.0",
        method: "$/cancelRequest",
        params: { id: 1 },
      })
      expect(signal?.aborted).toBe(false)
      expect(channel.sentMessages).toEqual([
        { jsonrpc: "2.0", id: 1, result: "ok" },
      ])
    })

    it("ignores a cancel for an unknown id and a malformed cancel", () => {
      const channel = new TestChannel()
      const logger = createLogger()
      const peer = new Peer(channel, { cancellation: true, logger })
      const hanging = hangingHandler()
      peer.setRequestHandler("slow", hanging.handler)
      channel.receive({ jsonrpc: "2.0", id: 1, method: "slow" })
      channel.receive([
        { jsonrpc: "2.0", method: "$/cancelRequest", params: { id: 2 } },
        { jsonrpc: "2.0", method: "$/cancelRequest", params: { id: {} } },
        { jsonrpc: "2.0", method: "$/cancelRequest", params: "1" },
        { jsonrpc: "2.0", method: "$/cancelRequest" },
      ])
      expect(hanging.contexts[0].signal.aborted).toBe(false)
      expect(channel.sent).toHaveLength(0)
      expect(logger.error).not.toHaveBeenCalled()
    })

    it("does not handle cancel notifications when cancellation is disabled", () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const hanging = hangingHandler()
      peer.setRequestHandler("slow", hanging.handler)
      const listener = jest.fn()
      peer.onNotification("$/cancelRequest").subscribe(listener)
      channel.receive({ jsonrpc: "2.0", id: 1, method: "slow" })
      channel.receive({
        jsonrpc: "2.0",
        method: "$/cancelRequest",
        params: { id: 1 },
      })
      expect(hanging.contexts[0].signal.aborted).toBe(false)
      expect(listener).toHaveBeenCalledWith({ id: 1 })
      expect(channel.sent).toHaveLength(0)
    })

    it("does not deliver handled cancel notifications to subscribers", () => {
      const channel = new TestChannel()
      const peer = new Peer(channel, { cancellation: true })
      const listener = jest.fn()
      peer.onNotification("$/cancelRequest").subscribe(listener)
      channel.receive({
        jsonrpc: "2.0",
        method: "$/cancelRequest",
        params: { id: 1 },
      })
      expect(listener).not.toHaveBeenCalled()
    })

    it("is aborted when the connection closes", () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const hanging = hangingHandler()
      peer.setRequestHandler("slow", hanging.handler)
      channel.receive({ jsonrpc: "2.0", id: 1, method: "slow" })
      channel.receive({ jsonrpc: "2.0", id: 2, method: "slow" })
      const [first, second] = hanging.contexts
      expect(first.signal.aborted).toBe(false)
      channel.dispatchClose()
      expect(first.signal.aborted).toBe(true)
      expect(first.signal.reason).toBeInstanceOf(ConnectionClosedException)
      expect(second.signal.aborted).toBe(true)
      expect(channel.sent).toHaveLength(0)
    })

    it("is aborted when the peer is disposed", () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      const hanging = hangingHandler()
      peer.setRequestHandler("slow", hanging.handler)
      channel.receive({ jsonrpc: "2.0", id: 1, method: "slow" })
      const signal = hanging.contexts[0].signal
      peer.dispose()
      expect(signal.aborted).toBe(true)
      expect(signal.reason).toBeInstanceOf(ConnectionClosedException)
    })

    it("is not aborted by a close after the request was answered", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      let signal: AbortSignal | undefined
      peer.setRequestHandler("a", (_p, _id, _m, context) => {
        signal = context.signal
        return "ok"
      })
      channel.receive({ jsonrpc: "2.0", id: 1, method: "a" })
      channel.dispatchClose()
      expect(signal?.aborted).toBe(false)
    })
  })

  describe("answers", () => {
    it("never answers a request twice when its handler answered itself and returned a value", async () => {
      const channel = new TestChannel()
      const peer = new Peer(channel)
      peer.setRequestHandler("a", (_p, id) => {
        peer.sendResponse({ id, result: "own" })
        return "returned"
      })
      peer.setRequestHandler("b", (_p, id) => {
        peer.sendError(Errors.invalidParams, id)
        throw new Error("after the answer")
      })
      channel.receive({ jsonrpc: "2.0", id: 1, method: "a" })
      channel.receive({ jsonrpc: "2.0", id: 2, method: "b" })
      await flush()
      expect(channel.sentMessages).toEqual([
        { jsonrpc: "2.0", id: 1, result: "own" },
        { jsonrpc: "2.0", id: 2, error: Errors.invalidParams },
      ])
    })
  })

  describe("end to end", () => {
    it("cancels a request on the other side and both sides settle once", async () => {
      const options: PeerOptions = { cancellation: true }
      const clientLogger = createLogger()
      const serverLogger = createLogger()
      const { client, server } = connect(
        { ...options, logger: clientLogger },
        { ...options, logger: serverLogger },
      )
      const aborted = jest.fn()
      server.setRequestHandler(
        "slow",
        (_p, _id, _m, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
              aborted()
              reject(signal.reason)
            })
          }),
      )
      server.setRequestHandler("fast", () => "fast")
      const controller = new AbortController()
      const slow = client.sendRequest("slow", 1, { signal: controller.signal })
      controller.abort()
      await expect(slow).rejects.toBeInstanceOf(RequestAbortedException)
      await expect(client.sendRequest("fast")).resolves.toBe("fast")
      await flush()
      expect(aborted).toHaveBeenCalledTimes(1)
      expect(clientLogger.error).not.toHaveBeenCalled()
      expect(serverLogger.error).not.toHaveBeenCalled()
    })
  })
})

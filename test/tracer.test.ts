import {
  type EventEndData,
  type EventStartData,
  type OutcomeRequestEvent,
  Peer,
  type Tracer,
} from "../src"
import { flush, TestChannel } from "./helpers"

function linkedPeers() {
  const serverChannel = new TestChannel()
  const clientChannel = new TestChannel()
  serverChannel.sendImpl = (m) => clientChannel.receive(m)
  clientChannel.sendImpl = (m) => serverChannel.receive(m)
  let time = 0
  const timeProvider = () => ++time
  return {
    server: new Peer(serverChannel, { timeProvider }),
    client: new Peer(clientChannel, { timeProvider }),
  }
}

describe("tracer", () => {
  it("traces an outgoing request with timings and the result", async () => {
    const { server, client } = linkedPeers()
    server.setRequestHandler("echo", (params) => params)
    const tracer: Tracer = client.tracer
    const starts: (OutcomeRequestEvent & EventStartData)[] = []
    const ends: (OutcomeRequestEvent & EventStartData & EventEndData)[] = []
    tracer.outcomeRequest.onStart.subscribe((e) => starts.push(e))
    tracer.outcomeRequest.onEnd.subscribe((e) => ends.push(e))
    await client.sendRequest("echo", 5)
    expect(starts).toHaveLength(1)
    expect(starts[0].peer).toBe(client)
    expect(starts[0].request).toMatchObject({ method: "echo", params: 5 })
    expect(ends).toHaveLength(1)
    expect(ends[0].result).toBe(5)
    expect(ends[0].endTime).toBeGreaterThan(ends[0].startTime)
  })

  it("traces a failed outgoing request with the exception", async () => {
    const { client } = linkedPeers()
    const onEnd = jest.fn()
    client.tracer.outcomeRequest.onEnd.subscribe(onEnd)
    await expect(client.sendRequest("missing")).rejects.toBeDefined()
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(onEnd.mock.calls[0][0].exception).toMatchObject({ code: -32601 })
  })

  it("traces incoming requests, notifications and outgoing answers", async () => {
    const { server, client } = linkedPeers()
    server.setRequestHandler("ok", () => 1)
    server.setRequestHandler("fail", () => {
      throw new Error("fail")
    })
    server.onNotification("ping").subscribe(() => {})
    const events: string[] = []
    const tracer = server.tracer
    tracer.incomeRequest.onEnd.subscribe((e) =>
      events.push(`incomeRequest:${e.request.method}`),
    )
    tracer.incomeNotification.onEnd.subscribe((e) =>
      events.push(`incomeNotification:${e.notification.method}`),
    )
    tracer.outcomeResponse.onEnd.subscribe((e) =>
      events.push(`outcomeResponse:${e.response.result}`),
    )
    tracer.outcomeError.onEnd.subscribe((e) =>
      events.push(`outcomeError:${e.error.code}`),
    )
    client.tracer.outcomeNotification.onEnd.subscribe((e) =>
      events.push(`outcomeNotification:${e.notification.method}`),
    )
    await client.sendRequest("ok")
    await expect(client.sendRequest("fail")).rejects.toBeDefined()
    client.sendNotification("ping")
    await flush()
    expect(events).toEqual([
      "outcomeResponse:1",
      "incomeRequest:ok",
      "outcomeError:-32000",
      "incomeRequest:fail",
      "incomeNotification:ping",
      "outcomeNotification:ping",
    ])
  })

  it("survives a tracer listener that throws", async () => {
    const { server, client } = linkedPeers()
    server.setRequestHandler("ok", () => 1)
    client.tracer.outcomeRequest.onStart.subscribe(() => {
      throw new Error("listener failed")
    })
    await expect(client.sendRequest("ok")).resolves.toBe(1)
  })
})

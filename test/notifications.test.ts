import { Peer } from "../src"
import { TestChannel } from "./helpers"

function notificationMethods(peer: Peer): string[] {
  const map = (peer as unknown as { _onNotification: Map<string, unknown> })
    ._onNotification
  return Array.from(map.keys())
}

function notify(channel: TestChannel, method: string, params?: unknown) {
  channel.receive({ jsonrpc: "2.0", method, params })
}

describe("notifications", () => {
  it("delivers params to the subscriber", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const listener = jest.fn()
    peer.onNotification("ping").subscribe(listener)
    notify(channel, "ping", { a: 1 })
    expect(listener).toHaveBeenCalledWith({ a: 1 })
    expect(channel.sent).toHaveLength(0)
  })

  it("removes the method entry after the last subscriber leaves", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const subscriptions = []
    for (let i = 0; i < 100; i++) {
      subscriptions.push(
        peer.onNotification(`callback.${i}`).subscribe(jest.fn()),
      )
    }
    expect(notificationMethods(peer)).toHaveLength(100)
    for (const subscription of subscriptions) {
      subscription.dispose()
    }
    expect(notificationMethods(peer)).toEqual([])
  })

  it("does not keep an entry for an observer nobody subscribed to", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    peer.onNotification("unused")
    expect(notificationMethods(peer)).toEqual([])
  })

  it("delivers again after resubscribing to a removed method", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const observer = peer.onNotification("ping")
    const first = jest.fn()
    observer.subscribe(first).dispose()
    expect(notificationMethods(peer)).toEqual([])

    const second = jest.fn()
    observer.subscribe(second)
    const third = jest.fn()
    peer.onNotification("ping").subscribe(third)
    notify(channel, "ping", 1)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledWith(1)
    expect(third).toHaveBeenCalledWith(1)
  })

  it("keeps delivering to the remaining subscriber", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const leaving = jest.fn()
    const staying = jest.fn()
    const subscription = peer.onNotification("ping").subscribe(leaving)
    peer.onNotification("ping").subscribe(staying)
    notify(channel, "ping", 1)
    subscription.dispose()
    notify(channel, "ping", 2)
    expect(leaving.mock.calls).toEqual([[1]])
    expect(staying.mock.calls).toEqual([[1], [2]])
    expect(notificationMethods(peer)).toEqual(["ping"])
  })

  it("tolerates a subscription disposed twice", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const staying = jest.fn()
    const subscription = peer.onNotification("ping").subscribe(jest.fn())
    peer.onNotification("ping").subscribe(staying)
    subscription.dispose()
    subscription.dispose()
    notify(channel, "ping", 1)
    expect(staying).toHaveBeenCalledWith(1)
  })

  it("unsubscribes from inside a listener", () => {
    const channel = new TestChannel()
    const peer = new Peer(channel)
    const once = jest.fn()
    const subscription = peer.onNotification("ping").subscribe((params) => {
      once(params)
      subscription.dispose()
    })
    notify(channel, "ping", 1)
    notify(channel, "ping", 2)
    expect(once.mock.calls).toEqual([[1]])
    expect(notificationMethods(peer)).toEqual([])
  })

  it("never answers a notification, handled or not", () => {
    const channel = new TestChannel()
    new Peer(channel)
    notify(channel, "unknown")
    expect(channel.sent).toHaveLength(0)
  })
})

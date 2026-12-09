# JSON-RPC 2.0 duplex peer

![npm version](https://img.shields.io/npm/v/@tioniq/json-rpc)
[![npm bundle size](https://img.shields.io/bundlephobia/minzip/@tioniq/json-rpc)](https://bundlephobia.com/package/@tioniq/json-rpc)
![tree-shakeable](https://badgen.net/bundlephobia/tree-shaking/@tioniq/json-rpc)
![license](https://img.shields.io/npm/l/@tioniq/json-rpc)

A small [JSON-RPC 2.0](https://www.jsonrpc.org/specification) implementation for Node.js and browsers. A `Peer`
is both a client and a server: each side of a connection can send requests and notifications to the other and
answer the other side's requests. It works over anything that can carry strings, such as a WebSocket, a
`MessagePort`, a worker or an in-memory pipe.

## Installation

```bash
npm install @tioniq/json-rpc
```

or from [JSR](https://jsr.io/@tioniq/json-rpc):

```bash
npx jsr add @tioniq/json-rpc
```

## Channels

A peer talks through a `Channel<string>`. The minimal channel has an `onMessage` event and a `send` method:

```typescript
import type { ChannelMinimal } from "@tioniq/json-rpc"
import { EventDispatcher } from "@tioniq/eventiq"

function webSocketChannel(socket: WebSocket): ChannelMinimal<string> {
  const onMessage = new EventDispatcher<string>()
  socket.addEventListener("message", (event) =>
    onMessage.dispatch(String(event.data)),
  )
  return {
    onMessage,
    send(message) {
      socket.send(message)
    },
  }
}
```

A channel may also implement the optional `ClosableChannel` members: `onClose`, `onOpen`, `isOpen`, `close()`
and `open()`. When `onClose` fires, the peer rejects its pending requests with `ConnectionClosedException` and
refuses to send until `onOpen` fires.

## Usage

### Serving requests

```typescript
import { Errors, Peer, RpcException } from "@tioniq/json-rpc"

const peer = new Peer(webSocketChannel(socket))

// The handler gets the params, the request id and the method name.
// Its return value (or the value its promise resolves with) is the result.
peer.setRequestHandler("sum", (params) => {
  const [a, b] = params as [number, number]
  return a + b
})

// Throw an RpcException to answer with a specific error object
peer.setRequestHandler("user.get", async (params) => {
  const user = await findUser(params)
  if (!user) {
    throw new RpcException({ ...Errors.invalidParams, data: "Unknown user" })
  }
  return user
})
```

- A handler that returns `undefined` answers with `"result": null`.
- Any other exception is answered with a `-32000` "Server error". Set the `exceptionDetailsProvider` option to put
  details of the exception into the error's `data`.
- A request for a method without a handler is answered with `-32601` "Method not found".
- `setRequestHandler` returns a disposable that removes the handler.
- A handler may answer the request itself with `peer.sendResponse()` or `peer.sendError()` before it returns; the peer
  then sends nothing more for that request.
- The handler gets a context as its fourth argument. Its `signal` aborts when the request no longer needs an answer:
  the connection closed, or the other side cancelled the request (see [Cancellation](#cancellation-and-timeouts)).

### Sending requests

```typescript
const result = await peer.sendRequest("sum", [1, 2])
console.log(result) // 3
```

A response with `"result": null` (or, from lenient peers, without `result`) resolves with `null`.

### Error handling

`sendRequest` rejects with:

| Rejection                   | When                                                                                                                                                                                                     |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RpcException`              | The other side answered with an error. `code`, `message` and `data` are those of the error object. A malformed error object gives code `-32603` "Invalid error object" with the original value in `data` |
| `ConnectionClosedException` | The connection closed (or the peer was disposed) before the answer arrived                                                                                                                               |
| `RequestAbortedException`   | The request's `signal` aborted before the answer arrived; `reason` is the signal's reason                                                                                                                |
| `RequestTimeoutException`   | The answer did not arrive within the request's timeout; `timeout` is that timeout in milliseconds                                                                                                        |
| the channel's error         | The channel failed to send the request                                                                                                                                                                   |

`RpcException` is an `Error` with a stack, satisfies `isRpcError`, and `JSON.stringify` turns it into the plain
`{ code, message, data }` error object (`toJSON()`), so it can be logged or passed on as is.

`sendRequest` (like `sendNotification`, `sendResponse` and `sendError`) **throws synchronously** when the peer is
already closed (`ConnectionClosedException`) or disposed (`ObjectDisposedException` from `@tioniq/disposiq`), before
any message is sent.

```typescript
import { ConnectionClosedException, RpcException } from "@tioniq/json-rpc"

try {
  await peer.sendRequest("user.get", { id: 1 })
} catch (e) {
  if (e instanceof RpcException) {
    // The other side answered with an error object
    console.error(e.code, e.message, e.data)
  } else if (e instanceof ConnectionClosedException) {
    // The connection is closed or closed before the answer arrived
  } else {
    throw e
  }
}
```

Errors not tied to a request arrive on `onGeneralError` as plain error objects (see below).

### Cancellation and timeouts

A request can be given up with an `AbortSignal` or a timeout in milliseconds. The pending request is then rejected and
forgotten: an answer that still arrives is ignored.

```typescript
import {
  RequestAbortedException,
  RequestTimeoutException,
} from "@tioniq/json-rpc"

const controller = new AbortController()
try {
  await peer.sendRequest("search", "json", {
    signal: controller.signal,
    timeout: 5000,
  })
} catch (e) {
  if (
    e instanceof RequestAbortedException ||
    e instanceof RequestTimeoutException
  ) {
    // Given up: controller.abort() was called, or 5 seconds passed
  }
}

// Or a timeout for every request; a request's own `timeout` wins, `Infinity` disables it
const peerWithTimeout = new Peer(channel, { requestTimeout: 10_000 })
```

An already aborted signal rejects the request without sending it.

JSON-RPC 2.0 itself has no cancellation, so by default the other side keeps working on a request the peer gave up on.
With the `cancellation` option **on both peers**, the peer that gives up also sends a `$/cancelRequest` notification
with the params `{ id, reason? }` (as in the Language Server Protocol). The other peer then aborts the `signal` of the
request's handler and answers the request with `-32800` "Request cancelled" (`Errors.requestCancelled`); what the
handler returns or throws afterwards is not sent.

```typescript
const server = new Peer(serverChannel, { cancellation: true })
server.setRequestHandler("search", async (params, id, method, { signal }) => {
  const response = await fetch(searchUrl(params), { signal })
  return await response.json()
})

const client = new Peer(clientChannel, { cancellation: true })
await client.sendRequest("search", { query: "json" }, { timeout: 5000 })
```

`cancellation: { method: "..." }` uses another notification method. A handler's signal also aborts, with a
`ConnectionClosedException` as its reason, when the connection closes or the peer is disposed, with or without the
option.

### Notifications

```typescript
// Subscribe; the returned disposable unsubscribes
const subscription = peer.onNotification("chat.message").subscribe((params) => {
  console.log("message", params)
})

peer.sendNotification("chat.typing", { user: "alice" })

subscription.dispose()
```

Notifications are never answered. A failure to send one asynchronously is reported to the logger only.

### Errors not tied to a request

Errors without a request id, such as a parse error the other side reports, arrive on `onGeneralError`:

```typescript
peer.onGeneralError.subscribe((error) => console.error("peer error", error))
```

### Closing

- `peer.close()` closes the channel (when the channel has `close()`).
- `peer.dispose()` detaches the peer from the channel and rejects pending requests with `ConnectionClosedException`.
  With `closeChannelOnDispose: true` it also closes the channel.
- `peer.onClose` fires once, when the channel closes or the peer is disposed.

### Trying it in memory

```typescript
import { type ChannelMinimal, Peer } from "@tioniq/json-rpc"
import { EventDispatcher } from "@tioniq/eventiq"

function pipe(): [ChannelMinimal<string>, ChannelMinimal<string>] {
  const a = new EventDispatcher<string>()
  const b = new EventDispatcher<string>()
  return [
    { onMessage: a, send: (m) => b.dispatch(m) },
    { onMessage: b, send: (m) => a.dispatch(m) },
  ]
}

const [left, right] = pipe()
const server = new Peer(left)
const client = new Peer(right)
server.setRequestHandler("echo", (params) => params)
console.log(await client.sendRequest("echo", "hello")) // "hello"
```

## Options

| Option                     | Default           | Description                                                                                         |
| -------------------------- | ----------------- | --------------------------------------------------------------------------------------------------- |
| `id`                       | random UUID       | Peer identifier, useful in logs                                                                     |
| `logger`                   | no-op             | Receives the peer's diagnostics (`error`, `warn`, `info`, `debug`). Pass `console` while developing |
| `serializer`               | `JSON.stringify`  | Turns a message into a string; may return a promise                                                 |
| `deserializer`             | `JSON.parse`      | Turns a string into a message; may return a promise                                                 |
| `batchDelay`               | none              | Collect outgoing messages for this many milliseconds and send them as one JSON array                |
| `includeVersion`           | `true`            | Add `"jsonrpc": "2.0"` to outgoing messages                                                         |
| `checkIncomingVersion`     | `false`           | Answer incoming messages without `"jsonrpc": "2.0"` with an "Invalid request" error                 |
| `closeChannelOnDispose`    | `false`           | Close the channel when the peer is disposed                                                         |
| `exceptionDetailsProvider` | none              | Maps an exception thrown by a request handler to the `data` of the error response                   |
| `requestTimeout`           | none              | Timeout in milliseconds of requests that do not set their own `timeout`                             |
| `cancellation`             | disabled          | `true` or `{ method }`: send and handle cancel notifications (`$/cancelRequest` by default)         |
| `timeProvider`             | `performance.now` | Clock used by the tracer                                                                            |

## Tracing

`peer.tracer` exposes start and end events for outgoing requests, notifications, responses and errors and for
incoming requests and notifications, with timings and results:

```typescript
peer.tracer.outcomeRequest.onEnd.subscribe((e) => {
  console.debug(
    e.request.method,
    `${e.endTime - e.startTime}ms`,
    e.exception ?? e.result,
  )
})
```

## Protocol notes

- Incoming messages are classified by structure: a string `method` makes a request (with an `id`) or a notification
  (without one); otherwise an `id` with `error` is an error response and an `id` alone is a success response.
- Malformed JSON is answered with `-32700` "Parse error" and malformed messages, empty batches and ids that are not a
  string, a number or null with `-32600` "Invalid request"; both carry `"id": null`.
- Incoming batches (JSON arrays) are processed message by message, and a message that fails does not stop the others.
  The answers to a batch are sent as individual messages, or as one array when `batchDelay` is set.
- The answers the peer sends by itself (parse errors, invalid requests, "Method not found", the results and errors of
  request handlers) never throw: a closed connection or a channel that fails to send is reported to the logger.
- An incoming request with `"id": null` is treated as a notification.

## License

[MIT](./LICENSE)

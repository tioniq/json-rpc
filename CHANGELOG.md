# Changelog

All notable changes to this package are documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package follows
[Semantic Versioning](https://semver.org/).

## [0.1.1] - 2026-12-09

### Fixed

- A peer created on a channel that is not open yet now closes when that channel closes before it ever opened:
  `onClose` fires once and `closed` stays `true`. The close used to be ignored, so `onClose` never fired and a
  wrapper waiting for the channel to open or close waited forever. Disposing such a peer fires `onClose` as well.

## [0.1.0] - 2026-12-04

### Changed

- **`sendRequest` rejects with `RpcException` instead of the plain `{ code, message, data }` object** when the other
  side answers with an error (and for a malformed error object, see below). `RpcException` carries the same `code`,
  `message` and `data`, is an `Error` with a stack and still satisfies `isRpcError`. Breaking for code that compares
  the rejection with a plain object, for example `expect(...).rejects.toEqual({ code, message })`, or that checks
  `instanceof Error` to tell transport failures from error responses: compare `error.toJSON()` or the fields
  instead. `onGeneralError` still delivers plain error objects.
- **A request handler that returns `undefined` now answers with `"result": null`.** Previously the peer sent no
  response and the handler was expected to answer later with `sendResponse` or `sendError`. A handler can still
  answer by itself, but it must do so before it returns (or before its promise settles); an answer sent after that
  arrives after the automatic `null` and is reported by the other side as a response to an unknown request.
- `Peer.onNotification` returns a new observer on every call; the peer keeps per-method state only while the method
  has subscribers.
- Exceptions thrown by `onNotification`, `onClose` and `onGeneralError` listeners are reported to the logger instead
  of propagating into the channel's message handler.
- With `closeChannelOnDispose`, a channel `close()` that throws or rejects is reported to the logger instead of
  escaping from `dispose()` or becoming an unhandled rejection.

### Fixed

- A response with `"result": null`, or without `result`, now settles the pending request with `null`. It used to be
  reported as an invalid request and the request never settled.
- A response that answers a pending request with a malformed `error` member (for example `"error": "boom"`) now
  rejects that request with an `RpcException` with code `-32603`, message "Invalid error object" and the original
  error value as `data`. It used to be reported as an invalid request and the request never settled. Without a
  matching pending request, or without an id, it is still reported as an invalid request.
- A response or error response for an unknown request id is no longer answered with an "Invalid request" error
  (JSON-RPC 2.0 never answers responses); it is logged only.
- Subscribing to many distinct notification methods no longer grows the peer: a method's dispatcher is removed when
  its last subscriber leaves.
- A channel whose `send` rejects no longer causes an unhandled rejection from `sendNotification` or `sendError`
  (including the errors the peer sends by itself, such as "Method not found"); the failure is logged.
- A listener that throws no longer stops later events from being delivered, and a throwing `onClose` listener no
  longer keeps pending requests from being rejected.
- Errors not tied to a request (parse errors, invalid requests, `sendError` without an id) carry `"id": null` as
  JSON-RPC 2.0 requires; the member used to be omitted.
- The `checkIncomingVersion` option is honoured; it had no effect.
- An empty batch (`[]`) is answered with an "Invalid request" error, and messages whose `id` is not a string, a
  number or null are reported as invalid requests.
- The types used by the public API are exported: `Serializer`, `Deserializer`, `PromiseOrValue`, `Tracer`,
  `EventTracer`, `EventStartData`, `EventEndData` and the tracer event types.

### Added

- `exports` map with separate declarations for ESM and CommonJS, `sideEffects: false`, and the changelog in the npm
  and JSR packages.
- `RpcException.toJSON()`, returning the plain error object (`data` only when defined), so `JSON.stringify` of the
  exception gives the JSON of the error object.
- `typecheck`, `lint` and `lint:fix` scripts.

### Dependencies

- `@tioniq/eventiq` ^1.3.2 → ^1.4.1 (a subscriber that throws no longer stops later notifications) and `@tioniq/disposiq` ^1.3.5 → ^1.5.1.
- Development tooling: biome 1.9.4 → 2.6.10 (configuration migrated), jest 30.2.0 → 30.5.2, ts-jest 29.4.5 →
  29.4.15, `@types/jest` 29.5.14 → 30.0.0, `@types/node` 22.15.3 → 26.6.11, tsup 8.5.0 → 9.0.0, typescript
  5.9.3 → 6.0.3 and jsr 0.13.5 → 0.14.3. TypeScript 7 is not used yet: it ships without the JavaScript compiler API
  that the declaration build and ts-jest need. Building the package now needs Node.js 22.18, 24.11 or 26 and later
  (required by tsup 9); the published package is unaffected.

### Documentation

- README rewritten: channels, request handlers and their error mapping, notifications, closing, options, tracing
  and protocol notes, with examples that match the API.

## [0.0.5]

- Stricter check of error objects thrown by request handlers.

## [0.0.4]

- Dependency and build updates.

## [0.0.3]

- Tracer events for incoming requests and notifications.

## [0.0.2]

- Promise detection without `node:util/types`.

## [0.0.1]

- Initial release.

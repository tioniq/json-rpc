# Changelog

All notable changes to this package are documented in this file. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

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
- `typecheck`, `lint` and `lint:fix` scripts.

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

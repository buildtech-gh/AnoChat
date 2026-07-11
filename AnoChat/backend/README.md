# AnoChat Backend

Anonymous, room-based WebSocket relay. No accounts, no PII, no plaintext
room keys or messages ever touch the server.

## Layers

| Layer | File | Responsibility |
|---|---|---|
| Config | `src/config` | All tunables via env vars (retention, limits, etc.) |
| Validation | `src/validation` | Rejects malformed frames, enforces roomHash format & payload size — the only gate untrusted input passes through |
| Connection pool | `src/gateway/connectionPool.js` | Per-instance `roomHash -> Set<socket>` map for local broadcast |
| WS gateway | `src/gateway/wsGateway.js` | Connection lifecycle, heartbeat, rate limiting, frame routing |
| HTTP routes | `src/gateway/httpRoutes.js` | `/healthz`, `/readyz`, `/api/rooms/:roomHash`, `/metrics` |
| Room service | `src/services/roomService.js` | Create-on-first-join, existence checks, activity touch |
| Message service | `src/services/messageService.js` | Opaque relay + ring-buffer history + pub/sub publish |
| Storage | `src/storage/redisStore.js` | Redis: room meta, encrypted message ring buffer, stale-room index, pub/sub |
| Cleanup job | `src/jobs/cleanupScheduler.js` | Periodically purges rooms inactive > `ROOM_RETENTION_SECONDS` |
| Logger | `src/utils/logger.js` | Structured JSON logs, metadata only |

## Data model (Redis)

```
room:{roomHash}:meta      HASH   { createdAt, lastActivity, protocolVersion }
room:{roomHash}:messages  LIST   ring buffer of { payload: {ciphertext, iv?}, ts }
rooms:index                ZSET   roomHash -> lastActivity (score), used for cleanup scan
room-broadcast:{roomHash}  PUBSUB channel for cross-instance relay
```

Nothing else is ever written. `payload.ciphertext` is stored and forwarded
as an opaque string — the server never decodes it.

## Wire protocol (WebSocket, `/ws`)

Client → Server
```jsonc
{ "type": "join", "roomHash": "<sha256 hex>", "protocolVersion": 1 }
{ "type": "message", "roomHash": "<hex>", "payload": { "ciphertext": "...", "iv": "..." } }
{ "type": "ping" }
```

Server → Client
```jsonc
{ "type": "joined", "roomHash": "...", "userCount": 1, "protocolVersion": 1, "history": [...] }
{ "type": "message", "roomHash": "...", "payload": {...}, "relayedAt": 1234567890 }
{ "type": "presence", "roomHash": "...", "userCount": 2 }
{ "type": "pong" }
{ "type": "error", "code": "RATE_LIMITED", "message": "..." }
```

## Horizontal scaling

Each instance keeps connections in a local `ConnectionPool`. When a message
is relayed, it's published to a Redis pub/sub channel scoped to the
`roomHash`. Every instance with local subscribers for that room rebroadcasts
to its own sockets. Room metadata and message history live in Redis, shared
across instances — so a client can reconnect to any instance and still see
recent history.

## Security / privacy properties

- **No plaintext room keys**: validation rejects anything that isn't a
  32-128 char hex digest (`validateRoomHash`). Short numeric keys (the
  6-digit `roomKey` the UI generates) are structurally impossible to pass
  this check, so they can never reach storage even by mistake.
- **No plaintext messages**: `validateEncryptedPayload` only checks shape
  (`ciphertext` is a non-empty string); content is never parsed.
- **No PII**: no IP storage, no device IDs, no usernames. Logs contain only
  `roomHash`, connection IDs (random, ephemeral, not persisted), and counts.
- **Abuse protection**: per-connection sliding-window rate limiter
  (`RATE_LIMIT_MAX_MESSAGES` / `RATE_LIMIT_WINDOW_MS`), payload size cap
  (`MAX_PAYLOAD_BYTES`), heartbeat-based dead connection eviction.
- **Retention**: `ROOM_RETENTION_SECONDS` (default 7 days) — cleanup job
  runs every `CLEANUP_INTERVAL_SECONDS` and hard-deletes meta + message
  buffers for inactive rooms.

## Frontend integration

`client/anochatClient.js` is a new, separate file — AnoChat.jsx is
untouched. It exposes `connectRoom(roomKey, callbacks, cryptoAdapter)` and
`hashRoomKey()`. To wire it up, ChatScreen would only need to:

1. Call `hashRoomKey(roomKey)` and `connectRoom(...)` in an effect.
2. Feed `onStatusChange` → existing `setStatus`.
3. Feed `onPresence` → existing `setUserCount`.
4. Feed `onMessage`/`onHistory` → existing `setMessages` (same `{id, text,
   self, ts}` shape already used).
5. Call `sendMessage(text)` from the existing `send()` handler in addition
   to the current optimistic local append.

No JSX, styles, layout, or copy changes are required — only the data
plumbing inside the existing handlers/effects.

## Running

```bash
cp .env.example .env
npm install
npm start
```

Requires a Redis instance reachable at `REDIS_URL`.

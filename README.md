# AnoChat 💬

Anonymous, real-time, end-to-end encrypted chat rooms. No accounts. No logs. No identity.

---

## How it works

1. One person **creates a room** — gets a 6-digit key
2. They share that key with someone
3. The other person **joins with the key** — they're in
4. Messages are **E2E encrypted** in the browser before they ever touch the server
5. Close the tab — the conversation is gone

---

## Features

- 🔑 6-digit room keys — no usernames, no sign-up
- 🔒 End-to-end encrypted (AES-GCM via SubtleCrypto)
- ⚡ Real-time via WebSocket
- 👥 Live presence (user count per room)
- 🧹 Rooms auto-delete after 7 days of inactivity
- 📵 Server never sees plaintext — only encrypted blobs
- 🚫 No IPs, no device IDs, no logs of any content

---

## Project Structure

```
AnoChat/
├── frontend/
│   └── AnoChat.jsx          # React UI (single file, no dependencies)
└── backend/
    ├── src/
    │   ├── server.js         # Entry point (Express + WebSocket)
    │   ├── config/           # Env-based config
    │   ├── gateway/          # WS handler, HTTP routes, connection pool
    │   ├── services/         # Room + message logic
    │   ├── storage/          # Redis store (3 connections: main/pub/sub)
    │   ├── jobs/             # Cleanup scheduler
    │   ├── utils/            # Logger, rate limiter
    │   └── validation/       # Input validation
    ├── client/
    │   └── anochatClient.js  # Frontend integration bridge
    └── package.json
```

---

## Stack

| Layer | Tech |
|---|---|
| Frontend | React (single `.jsx`, no build step) |
| Backend | Node.js + Express + `ws` |
| Realtime | WebSocket + Redis Pub/Sub |
| Storage | Redis (ring buffer per room) |
| Crypto | SubtleCrypto (AES-GCM, in-browser) |

---

## Running the Backend

### Requirements
- Node.js 18+
- Redis

```bash
cd backend
cp .env.example .env       # configure your Redis URL etc.
npm install
npm start                  # production
npm run dev                # watch mode
```

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8080` | HTTP/WS server port |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis connection string |
| `MAX_MESSAGES_PER_ROOM` | `200` | Ring buffer cap |
| `ROOM_RETENTION_DAYS` | `7` | Inactivity TTL |
| `RATE_LIMIT_COUNT` | `20` | Max messages per window |
| `RATE_LIMIT_WINDOW_MS` | `10000` | Rate limit window (ms) |

---

## API

| Endpoint | Description |
|---|---|
| `GET /healthz` | Liveness check |
| `GET /readyz` | Readiness check (pings Redis) |
| `GET /api/rooms/:roomHash` | Check if room exists |
| `GET /metrics` | Local room/connection counts |
| `WS /` | WebSocket connection |

### WebSocket Frames

```json
// Join a room
{ "type": "join", "roomHash": "<sha256 of 6-digit key>" }

// Send a message
{ "type": "message", "roomHash": "...", "payload": { "ciphertext": "...", "iv": "..." } }

// Ping
{ "type": "ping" }
```

---

## Security Model

- Room keys are **SHA-256 hashed** before leaving the browser — the server never sees the raw key
- Message payloads are **AES-GCM encrypted** client-side — the server relays ciphertext blobs only
- No PII is ever logged or stored
- Per-connection sliding window rate limiter
- 16KB payload cap
- Heartbeat eviction for dead connections

---

## Status

| Component | Status |
|---|---|
| Frontend UI | ✅ Complete |
| Backend (WS + Redis) | ✅ Complete |
| Crypto adapter | 🔧 In progress |
| Frontend ↔ Backend integration | 🔧 In progress |

---

## License

Private. All rights reserved.


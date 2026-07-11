// src/gateway/wsGateway.js
// The WebSocket gateway: accepts connections, routes validated frames to
// the appropriate service, manages heartbeat/liveness, rate limiting,
// and local + cross-instance broadcast via the connection pool and
// Redis pub/sub.
//
// Wire protocol (client <-> server), all frames are JSON text messages:
//
//   Client -> Server
//     { type: "join", roomHash, protocolVersion }
//     { type: "message", roomHash, payload: { ciphertext, iv? } }
//     { type: "ping" }
//
//   Server -> Client
//     { type: "joined", roomHash, userCount, protocolVersion, history: [...] }
//     { type: "message", roomHash, payload, relayedAt }
//     { type: "presence", roomHash, userCount }
//     { type: "pong" }
//     { type: "error", code, message }

import { WebSocketServer } from "ws";
import { config } from "../config/index.js";
import { logger } from "../utils/logger.js";
import { validateFrame, ValidationError } from "../validation/index.js";
import { SlidingWindowLimiter } from "../utils/rateLimiter.js";

let connIdCounter = 0;

export function createWsGateway({ server, connectionPool, roomService, messageService, store }) {
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (ws) => {
    ws.id = `c${++connIdCounter}-${Date.now().toString(36)}`;
    ws.roomHash = null;
    ws.isAlive = true;
    ws.limiter = new SlidingWindowLimiter(config.rateLimitMaxMessages, config.rateLimitWindowMs);

    logger.info("ws_connected", { connId: ws.id });

    ws.on("pong", () => { ws.isAlive = true; });

    ws.on("message", async (raw) => {
      let frame;
      try {
        frame = validateFrame(raw.toString());
      } catch (err) {
        sendError(ws, err);
        return;
      }

      try {
        switch (frame.type) {
          case "join":
            await handleJoin(ws, frame);
            break;
          case "message":
            await handleMessage(ws, frame);
            break;
          case "ping":
            ws.send(JSON.stringify({ type: "pong" }));
            break;
        }
      } catch (err) {
        logger.error("frame_handling_error", { connId: ws.id, err: err.message });
        sendError(ws, new ValidationError("INTERNAL_ERROR", "failed to process frame"));
      }
    });

    ws.on("close", () => handleClose(ws));
    ws.on("error", (err) => logger.warn("ws_error", { connId: ws.id, err: err.message }));
  });

  // ── Heartbeat sweep ────────────────────────────────────────────────────
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        logger.info("ws_heartbeat_timeout", { connId: ws.id, roomHash: ws.roomHash });
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, config.heartbeatIntervalMs);

  wss.on("close", () => clearInterval(heartbeat));

  // ── Handlers ──────────────────────────────────────────────────────────

  async function handleJoin(ws, frame) {
    const { roomHash } = frame;

    // Detach from any previous room first (clients shouldn't normally
    // re-join, but handle gracefully for reconnection flows).
    if (ws.roomHash && ws.roomHash !== roomHash) {
      await leaveRoom(ws);
    }

    await roomService.joinOrCreate(roomHash);
    ws.roomHash = roomHash;

    const localCount = connectionPool.add(roomHash, ws);
    await ensureSubscription(roomHash);

    const history = await messageService.history(roomHash);

    ws.send(JSON.stringify({
      type: "joined",
      roomHash,
      userCount: localCount, // best-effort local count; see note below
      protocolVersion: config.protocolVersion,
      history,
    }));

    broadcastPresence(roomHash);
    logger.info("ws_joined_room", { connId: ws.id, roomHash, localCount });
  }

  async function handleMessage(ws, frame) {
    const { roomHash, payload } = frame;

    if (!ws.roomHash || ws.roomHash !== roomHash) {
      sendError(ws, new ValidationError("NOT_JOINED", "must join the room before sending messages"));
      return;
    }

    if (!ws.limiter.tryConsume()) {
      sendError(ws, new ValidationError("RATE_LIMITED", "message rate limit exceeded"));
      return;
    }

    await messageService.relay(roomHash, payload, ws.id);
    // NOTE: we do not send a local echo here. The Redis pub/sub subscriber
    // (below) delivers the broadcast to all local sockets, including the
    // sender, ensuring exactly-once consistent ordering across instances.
  }

  async function handleClose(ws) {
    if (ws.roomHash) {
      await leaveRoom(ws);
    }
    logger.info("ws_disconnected", { connId: ws.id });
  }

  async function leaveRoom(ws) {
    const roomHash = ws.roomHash;
    const remaining = connectionPool.remove(roomHash, ws);
    ws.roomHash = null;

    if (remaining === 0) {
      await store.unsubscribe(roomHash);
    }
    broadcastPresence(roomHash);
  }

  function broadcastPresence(roomHash) {
    const userCount = connectionPool.count(roomHash);
    connectionPool.broadcastLocal(roomHash, JSON.stringify({
      type: "presence",
      roomHash,
      userCount,
    }));
    // Note: presence is local-instance-scoped by design (no cross-instance
    // identity tracking). For accurate global counts across instances,
    // see the optional Redis-based presence counter in roomService.
  }

  // ── Cross-instance fan-out ───────────────────────────────────────────
  const subscribedRooms = new Set();

  async function ensureSubscription(roomHash) {
    if (subscribedRooms.has(roomHash)) return;
    subscribedRooms.add(roomHash);
    await store.subscribe(roomHash, (envelope) => {
      if (envelope.type === "message") {
        connectionPool.broadcastLocal(roomHash, JSON.stringify({
          type: "message",
          roomHash: envelope.roomHash,
          payload: envelope.payload,
          relayedAt: envelope.relayedAt,
        }));
      }
    });
  }

  function sendError(ws, err) {
    const code = err.code || "ERROR";
    const message = err.message || "An error occurred";
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: "error", code, message }));
    }
    logger.warn("ws_frame_rejected", { connId: ws.id, code, message });
  }

  return wss;
}

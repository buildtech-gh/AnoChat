// src/gateway/httpRoutes.js
// Minimal HTTP surface required by the frontend + ops:
//   GET  /healthz                 - liveness probe
//   GET  /readyz                  - readiness probe (checks Redis)
//   GET  /api/rooms/:roomHash     - existence check for the Join screen
//   GET  /metrics                 - basic operational counters
//
// No authentication, accounts, or PII anywhere in this surface.

import express from "express";
import { config } from "../config/index.js";
import { validateRoomHash, ValidationError } from "../validation/index.js";
import { logger } from "../utils/logger.js";

export function createHttpRouter({ store, roomService, connectionPool }) {
  const router = express.Router();

  router.use(express.json({ limit: "2kb" }));

  router.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });

  router.get("/readyz", async (_req, res) => {
    try {
      await store.redis.ping();
      res.json({ status: "ready" });
    } catch (err) {
      logger.error("readiness_check_failed", { err: err.message });
      res.status(503).json({ status: "not_ready" });
    }
  });

  // Used by the Join screen to confirm a room exists before/while
  // establishing the WebSocket connection. Only ever operates on hashes.
  router.get("/api/rooms/:roomHash", async (req, res) => {
    try {
      const roomHash = validateRoomHash(req.params.roomHash);
      const exists = await roomService.exists(roomHash);
      const meta = exists ? await roomService.getMeta(roomHash) : null;

      res.json({
        roomHash,
        exists,
        protocolVersion: meta?.protocolVersion ?? config.protocolVersion,
      });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(400).json({ code: err.code, message: err.message });
      }
      logger.error("room_lookup_error", { err: err.message });
      res.status(500).json({ code: "INTERNAL_ERROR", message: "lookup failed" });
    }
  });

  // Lightweight operational metrics (no per-user data).
  router.get("/metrics", (_req, res) => {
    let totalConnections = 0;
    let totalRooms = 0;
    for (const [, set] of connectionPool.rooms) {
      totalRooms += 1;
      totalConnections += set.size;
    }
    res.json({
      protocolVersion: config.protocolVersion,
      localRooms: totalRooms,
      localConnections: totalConnections,
      retentionSeconds: config.roomRetentionSeconds,
    });
  });

  return router;
}

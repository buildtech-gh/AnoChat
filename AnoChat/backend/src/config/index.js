// src/config/index.js
// Centralized, validated configuration. All values are sourced from
// environment variables so retention windows, limits, etc. can be tuned
// per-deployment without code changes.

import "dotenv/config";

const num = (val, fallback) => {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export const config = {
  port: num(process.env.PORT, 8080),
  host: process.env.HOST || "0.0.0.0",

  redisUrl: process.env.REDIS_URL || "redis://127.0.0.1:6379",

  // Retention / cleanup
  roomRetentionSeconds: num(process.env.ROOM_RETENTION_SECONDS, 7 * 24 * 60 * 60),
  cleanupIntervalSeconds: num(process.env.CLEANUP_INTERVAL_SECONDS, 60 * 60),

  // Message constraints
  maxMessagesPerRoom: num(process.env.MAX_MESSAGES_PER_ROOM, 200),
  maxPayloadBytes: num(process.env.MAX_PAYLOAD_BYTES, 16 * 1024),

  // Rate limiting (per-connection sliding window)
  rateLimitMaxMessages: num(process.env.RATE_LIMIT_MAX_MESSAGES, 20),
  rateLimitWindowMs: num(process.env.RATE_LIMIT_WINDOW_MS, 10_000),

  // Heartbeat / liveness
  heartbeatIntervalMs: num(process.env.HEARTBEAT_INTERVAL_MS, 30_000),
  heartbeatTimeoutMs: num(process.env.HEARTBEAT_TIMEOUT_MS, 10_000),

  // Protocol
  protocolVersion: num(process.env.PROTOCOL_VERSION, 1),

  // Validation
  roomHashPattern: /^[A-Fa-f0-9]{32,128}$/, // hex digest (sha-256/512 etc.)
};

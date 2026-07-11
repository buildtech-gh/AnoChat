// src/server.js
// Entry point. Wires together: HTTP server, WS gateway, Redis store,
// services, connection pool, and the cleanup scheduler.

import http from "node:http";
import express from "express";
import { config } from "./config/index.js";
import { logger } from "./utils/logger.js";

import { RedisStore } from "./storage/redisStore.js";
import { RoomService } from "./services/roomService.js";
import { MessageService } from "./services/messageService.js";
import { ConnectionPool } from "./gateway/connectionPool.js";
import { createWsGateway } from "./gateway/wsGateway.js";
import { createHttpRouter } from "./gateway/httpRoutes.js";
import { startCleanupScheduler } from "./jobs/cleanupScheduler.js";

async function main() {
  const store = new RedisStore();
  const roomService = new RoomService(store);
  const messageService = new MessageService(store);
  const connectionPool = new ConnectionPool();

  const app = express();
  app.use(createHttpRouter({ store, roomService, connectionPool }));

  const server = http.createServer(app);

  createWsGateway({ server, connectionPool, roomService, messageService, store });

  const stopCleanup = startCleanupScheduler(store);

  server.listen(config.port, config.host, () => {
    logger.info("server_started", { host: config.host, port: config.port });
  });

  // ── Graceful shutdown ──────────────────────────────────────────────
  const shutdown = async (signal) => {
    logger.info("shutdown_initiated", { signal });
    stopCleanup();
    server.close(() => logger.info("http_server_closed", {}));
    await store.close();
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((err) => {
  logger.error("startup_failed", { err: err.message });
  process.exit(1);
});

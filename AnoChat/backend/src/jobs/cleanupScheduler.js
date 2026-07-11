// src/jobs/cleanupScheduler.js
// Periodically deletes rooms (and their encrypted message buffers) that
// have had no activity for longer than config.roomRetentionSeconds.
// Retention and interval are both environment-configurable.

import { config } from "../config/index.js";
import { logger } from "../utils/logger.js";

export function startCleanupScheduler(store) {
  const run = async () => {
    try {
      const deleted = await store.deleteStaleRooms();
      if (deleted.length > 0) {
        logger.info("cleanup_rooms_deleted", { count: deleted.length });
      } else {
        logger.debug("cleanup_no_stale_rooms", {});
      }
    } catch (err) {
      logger.error("cleanup_error", { err: err.message });
    }
  };

  // Run once shortly after startup, then on the configured interval.
  const initialTimer = setTimeout(run, 10_000);
  const interval = setInterval(run, config.cleanupIntervalSeconds * 1000);

  logger.info("cleanup_scheduler_started", {
    intervalSeconds: config.cleanupIntervalSeconds,
    retentionSeconds: config.roomRetentionSeconds,
  });

  return () => {
    clearTimeout(initialTimer);
    clearInterval(interval);
  };
}

// src/storage/redisStore.js
// All persistence goes through this module. The only things ever written
// to Redis are:
//   room:{roomHash}:meta       -> hash { createdAt, lastActivity, protocolVersion }
//   room:{roomHash}:messages   -> list of opaque encrypted payload JSON strings
//                                  (capped ring buffer, used so late joiners
//                                  see recent history)
//   rooms:index                -> sorted set, score = lastActivity, used by
//                                  the cleanup worker to find stale rooms
//                                  without scanning the whole keyspace
//
// Nothing here ever stores plaintext room keys, message text, usernames,
// or IP addresses.

import Redis from "ioredis";
import { config } from "../config/index.js";
import { logger } from "../utils/logger.js";

const ROOM_INDEX_KEY = "rooms:index";

export class RedisStore {
  constructor() {
    this.redis = new Redis(config.redisUrl, {
      maxRetriesPerRequest: 3,
      lazyConnect: false,
    });
    // Separate connections for pub/sub since ioredis puts a connection
    // into subscriber mode exclusively.
    this.pub = new Redis(config.redisUrl);
    this.sub = new Redis(config.redisUrl);

    this.redis.on("error", (err) => logger.error("redis_error", { conn: "main", err: err.message }));
    this.pub.on("error", (err) => logger.error("redis_error", { conn: "pub", err: err.message }));
    this.sub.on("error", (err) => logger.error("redis_error", { conn: "sub", err: err.message }));
  }

  metaKey(roomHash)     { return `room:${roomHash}:meta`; }
  messagesKey(roomHash) { return `room:${roomHash}:messages`; }
  channel(roomHash)     { return `room-broadcast:${roomHash}`; }

  /**
   * Ensures a room exists, creating it with createdAt/lastActivity if not.
   * Returns { created: boolean }.
   */
  async ensureRoom(roomHash) {
    const key = this.metaKey(roomHash);
    const now = Date.now();

    // HSETNX-style: only set createdAt if the hash doesn't exist yet.
    const created = await this.redis.hsetnx(key, "createdAt", now);
    await this.redis.hset(key, {
      lastActivity: now,
      protocolVersion: config.protocolVersion,
    });
    await this.redis.zadd(ROOM_INDEX_KEY, now, roomHash);

    return { created: created === 1 };
  }

  async roomExists(roomHash) {
    return (await this.redis.exists(this.metaKey(roomHash))) === 1;
  }

  async touchActivity(roomHash) {
    const now = Date.now();
    await this.redis.hset(this.metaKey(roomHash), "lastActivity", now);
    await this.redis.zadd(ROOM_INDEX_KEY, now, roomHash);
  }

  async getMeta(roomHash) {
    const data = await this.redis.hgetall(this.metaKey(roomHash));
    if (!data || Object.keys(data).length === 0) return null;
    return {
      createdAt: Number(data.createdAt),
      lastActivity: Number(data.lastActivity),
      protocolVersion: Number(data.protocolVersion) || config.protocolVersion,
    };
  }

  /**
   * Appends an encrypted payload to the room's ring buffer and trims it
   * to maxMessagesPerRoom. The payload is stored exactly as received
   * (already validated as an opaque object) — never decrypted.
   */
  async appendMessage(roomHash, encryptedPayload) {
    const key = this.messagesKey(roomHash);
    const serialized = JSON.stringify({
      payload: encryptedPayload,
      ts: Date.now(),
    });
    await this.redis.rpush(key, serialized);
    await this.redis.ltrim(key, -config.maxMessagesPerRoom, -1);
    // Mirror message TTL with room retention so abandoned rooms expire fully.
    await this.redis.expire(key, config.roomRetentionSeconds);
  }

  async getRecentMessages(roomHash) {
    const raw = await this.redis.lrange(this.messagesKey(roomHash), 0, -1);
    return raw.map((r) => JSON.parse(r));
  }

  /**
   * Finds rooms whose lastActivity is older than the retention window and
   * permanently deletes their metadata + message buffers.
   * Returns the list of deleted roomHashes.
   */
  async deleteStaleRooms() {
    const cutoff = Date.now() - config.roomRetentionSeconds * 1000;
    const stale = await this.redis.zrangebyscore(ROOM_INDEX_KEY, 0, cutoff);

    if (stale.length === 0) return [];

    const pipeline = this.redis.pipeline();
    for (const roomHash of stale) {
      pipeline.del(this.metaKey(roomHash));
      pipeline.del(this.messagesKey(roomHash));
      pipeline.zrem(ROOM_INDEX_KEY, roomHash);
    }
    await pipeline.exec();
    return stale;
  }

  // ── Pub/Sub for horizontal scaling ──────────────────────────────────────

  /** Publish a relay message so other instances broadcast it to their local sockets. */
  async publish(roomHash, messageObj) {
    await this.pub.publish(this.channel(roomHash), JSON.stringify(messageObj));
  }

  /** Subscribe to a room's broadcast channel. handler receives the parsed message object. */
  async subscribe(roomHash, handler) {
    const channel = this.channel(roomHash);
    await this.sub.subscribe(channel);
    this._handlers = this._handlers || new Map();
    this._handlers.set(channel, handler);

    if (!this._listenerAttached) {
      this.sub.on("message", (ch, msg) => {
        const h = this._handlers.get(ch);
        if (h) {
          try { h(JSON.parse(msg)); } catch (e) {
            logger.error("pubsub_parse_error", { err: e.message });
          }
        }
      });
      this._listenerAttached = true;
    }
  }

  async unsubscribe(roomHash) {
    const channel = this.channel(roomHash);
    await this.sub.unsubscribe(channel);
    this._handlers?.delete(channel);
  }

  async close() {
    await Promise.all([this.redis.quit(), this.pub.quit(), this.sub.quit()]);
  }
}

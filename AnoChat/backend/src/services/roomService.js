// src/services/roomService.js
// Room lifecycle: existence checks, creation/attach-on-join, activity
// tracking. Operates purely on roomHash — never sees plaintext keys.

import { logger } from "../utils/logger.js";

export class RoomService {
  constructor(store) {
    this.store = store;
  }

  /**
   * Called when a client opens a WS connection with a given roomHash.
   * If the room doesn't exist it is created; otherwise the connection is
   * simply attached (handled by the gateway's connection pool).
   */
  async joinOrCreate(roomHash) {
    const { created } = await this.store.ensureRoom(roomHash);
    logger.info(created ? "room_created" : "room_joined", { roomHash });
    return { created };
  }

  async exists(roomHash) {
    return this.store.roomExists(roomHash);
  }

  async touch(roomHash) {
    await this.store.touchActivity(roomHash);
  }

  async getMeta(roomHash) {
    return this.store.getMeta(roomHash);
  }
}

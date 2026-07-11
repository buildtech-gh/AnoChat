// src/services/messageService.js
// Pure relay. Accepts an already-validated encrypted payload envelope and:
//  1. optionally persists it (opaque ring buffer, for late joiners)
//  2. publishes it to Redis so all instances broadcast to local sockets
//  3. updates room activity
//
// At no point is `payload.ciphertext` decoded, decrypted, or logged.

import { logger } from "../utils/logger.js";

export class MessageService {
  constructor(store) {
    this.store = store;
  }

  /**
   * @param roomHash   validated room hash
   * @param payload    validated opaque encrypted payload { ciphertext, iv?, ... }
   * @param senderConnId  internal connection id (not persisted, used only
   *                      so the gateway can avoid echoing back to sender
   *                      if desired — currently we broadcast to all,
   *                      including sender, matching typical chat UX where
   *                      the server confirms delivery)
   */
  async relay(roomHash, payload, senderConnId) {
    await this.store.appendMessage(roomHash, payload);
    await this.store.touchActivity(roomHash);

    const envelope = {
      type: "message",
      roomHash,
      payload,
      relayedAt: Date.now(),
      senderConnId,
    };

    await this.store.publish(roomHash, envelope);
    logger.debug("message_relayed", { roomHash, bytes: JSON.stringify(payload).length });
    return envelope;
  }

  /**
   * Returns recent encrypted message envelopes for a room, used to give
   * late-joining clients history. Still entirely opaque payloads.
   */
  async history(roomHash) {
    return this.store.getRecentMessages(roomHash);
  }
}

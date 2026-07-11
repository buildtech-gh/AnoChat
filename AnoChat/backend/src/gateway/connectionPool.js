// src/gateway/connectionPool.js
// In-memory map of roomHash -> Set<connection>. This is per-instance state
// used for fast local broadcast. Cross-instance fan-out is handled by
// Redis pub/sub (see RoomChannelManager). No connection here carries any
// persistent identity — connections are anonymous and interchangeable.

export class ConnectionPool {
  constructor() {
    /** @type {Map<string, Set<object>>} */
    this.rooms = new Map();
  }

  add(roomHash, conn) {
    let set = this.rooms.get(roomHash);
    if (!set) {
      set = new Set();
      this.rooms.set(roomHash, set);
    }
    set.add(conn);
    return set.size;
  }

  remove(roomHash, conn) {
    const set = this.rooms.get(roomHash);
    if (!set) return 0;
    set.delete(conn);
    if (set.size === 0) {
      this.rooms.delete(roomHash);
    }
    return set.size;
  }

  count(roomHash) {
    return this.rooms.get(roomHash)?.size || 0;
  }

  hasLocalConnections(roomHash) {
    return this.rooms.has(roomHash);
  }

  /** Broadcast a raw string to all local sockets in a room, optionally skipping one. */
  broadcastLocal(roomHash, rawString, skipConn = null) {
    const set = this.rooms.get(roomHash);
    if (!set) return;
    for (const conn of set) {
      if (conn === skipConn) continue;
      if (conn.readyState === conn.OPEN) {
        conn.send(rawString);
      }
    }
  }
}

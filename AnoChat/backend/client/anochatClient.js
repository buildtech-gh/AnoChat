// client/anochatClient.js
//
// Optional integration adapter. This file is NEW and SEPARATE from
// AnoChat.jsx — it does not modify any existing component, JSX, styling,
// or state management. It exists so that, when wiring is desired, the
// existing ChatScreen/JoinRoomScreen can call these functions instead of
// using purely local state, WITHOUT changing their structure: each
// function mirrors the shape ChatScreen already expects (status strings,
// message objects with {id, text, self, ts}, userCount).
//
// Wiring would be limited to (per the constraints given):
//   - replacing the local `send`/`setMessages` calls with calls into
//     this adapter
//   - feeding `status` / `userCount` from the adapter's callbacks into
//     the existing useState setters
//
// No JSX, styling, layout, or copy changes required.

const SUBTLE_HASH_NOTE = `
  hashRoomKey() below is a placeholder using SubtleCrypto (SHA-256).
  The backend only validates that roomHash looks like a hex digest of
  32-128 chars (see validation/index.js) and never receives the
  plaintext room key.
`;

export async function hashRoomKey(roomKey) {
  const enc = new TextEncoder().encode(roomKey);
  const digest = await crypto.subtle.digest("SHA-256", enc);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Opens a WebSocket connection for a room and wires up callbacks that map
 * 1:1 onto ChatScreen's existing state shape.
 *
 * @param {string} roomKey - plaintext key, hashed locally before sending
 * @param {object} callbacks
 *   onStatusChange(status: "connected"|"connecting"|"offline")
 *   onMessage({ id, text, self, ts })  // text is the PLAINTEXT after local decrypt
 *   onPresence(userCount: number)
 *   onHistory([{ id, text, self, ts }, ...])
 * @param {object} crypto
 *   encrypt(plaintext) -> { ciphertext, iv }
 *   decrypt({ ciphertext, iv }) -> plaintext
 */
export function connectRoom(roomKey, callbacks, cryptoAdapter) {
  let ws;
  let closedByClient = false;
  let reconnectAttempt = 0;

  const connect = async () => {
    callbacks.onStatusChange("connecting");
    const roomHash = await hashRoomKey(roomKey);

    const proto = window.location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${window.location.host}/ws`);

    ws.onopen = () => {
      reconnectAttempt = 0;
      ws.send(JSON.stringify({ type: "join", roomHash, protocolVersion: 1 }));
    };

    ws.onmessage = async (evt) => {
      const frame = JSON.parse(evt.data);

      switch (frame.type) {
        case "joined":
          callbacks.onStatusChange("connected");
          callbacks.onPresence(frame.userCount);
          if (frame.history?.length) {
            const decrypted = await Promise.all(
              frame.history.map(async (h) => ({
                id: h.ts,
                text: await cryptoAdapter.decrypt(h.payload),
                self: false,
                ts: new Date(h.ts),
              }))
            );
            callbacks.onHistory(decrypted);
          }
          break;

        case "message": {
          const text = await cryptoAdapter.decrypt(frame.payload);
          callbacks.onMessage({
            id: frame.relayedAt,
            text,
            self: false, // sender-side already renders its own optimistic bubble
            ts: new Date(frame.relayedAt),
          });
          break;
        }

        case "presence":
          callbacks.onPresence(frame.userCount);
          break;

        case "error":
          console.warn("AnoChat server error:", frame.code, frame.message);
          break;
      }
    };

    ws.onclose = () => {
      callbacks.onStatusChange("offline");
      if (!closedByClient) {
        const delay = Math.min(1000 * 2 ** reconnectAttempt, 15000);
        reconnectAttempt += 1;
        setTimeout(connect, delay);
      }
    };

    ws.onerror = () => {
      callbacks.onStatusChange("offline");
    };
  };

  connect();

  return {
    /** Send plaintext; encrypts locally before transmission. */
    sendMessage: async (plaintext) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      const roomHash = await hashRoomKey(roomKey);
      const payload = await cryptoAdapter.encrypt(plaintext);
      ws.send(JSON.stringify({ type: "message", roomHash, payload }));
      return true;
    },
    disconnect: () => {
      closedByClient = true;
      ws?.close();
    },
  };
}

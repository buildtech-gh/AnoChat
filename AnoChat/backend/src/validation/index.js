// src/validation/index.js
// All untrusted input (from WebSocket frames and HTTP requests) passes
// through here before touching any other layer. Responsible for:
//  - rejecting malformed payloads
//  - enforcing size limits
//  - enforcing the roomHash format (so plaintext room keys can never be
//    mistaken for / substituted as a roomHash)
//  - enforcing message envelope shape WITHOUT inspecting payload contents

import { config } from "../config/index.js";

export class ValidationError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Validates a roomHash string.
 * The backend has no way (and no need) to know what hash algorithm the
 * client used — it only enforces that the value LOOKS like a hex digest
 * of plausible length, never a short numeric "room key" (e.g. "482913").
 * This is a structural guard, not a cryptographic one.
 */
export function validateRoomHash(roomHash) {
  if (typeof roomHash !== "string") {
    throw new ValidationError("INVALID_ROOM_HASH", "roomHash must be a string");
  }
  if (!config.roomHashPattern.test(roomHash)) {
    throw new ValidationError(
      "INVALID_ROOM_HASH",
      "roomHash must be a hex digest (32-128 chars); plaintext room keys are not accepted"
    );
  }
  return roomHash.toLowerCase();
}

/**
 * Validates the top-level shape of an inbound WebSocket frame.
 * Supported frame "type" values:
 *  - "join"     { type, roomHash, protocolVersion }
 *  - "message"  { type, roomHash, payload: { ciphertext, iv, ... } }
 *  - "ping"     { type }
 * Anything else is rejected.
 */
export function validateFrame(raw) {
  if (typeof raw !== "string") {
    throw new ValidationError("INVALID_FRAME", "frame must be a UTF-8 text message");
  }

  const byteLength = Buffer.byteLength(raw, "utf8");
  if (byteLength > config.maxPayloadBytes) {
    throw new ValidationError(
      "PAYLOAD_TOO_LARGE",
      `frame exceeds maximum size of ${config.maxPayloadBytes} bytes`
    );
  }

  let frame;
  try {
    frame = JSON.parse(raw);
  } catch {
    throw new ValidationError("MALFORMED_JSON", "frame is not valid JSON");
  }

  if (typeof frame !== "object" || frame === null || Array.isArray(frame)) {
    throw new ValidationError("MALFORMED_FRAME", "frame must be a JSON object");
  }

  if (typeof frame.type !== "string") {
    throw new ValidationError("MISSING_TYPE", "frame.type is required");
  }

  switch (frame.type) {
    case "join":
      validateRoomHash(frame.roomHash);
      return frame;

    case "message":
      validateRoomHash(frame.roomHash);
      validateEncryptedPayload(frame.payload);
      return frame;

    case "ping":
      return frame;

    default:
      throw new ValidationError("UNKNOWN_TYPE", `unsupported frame type: ${frame.type}`);
  }
}

/**
 * Validates the SHAPE of an encrypted payload only. The backend treats the
 * actual ciphertext as an opaque blob — it never decodes, decrypts, or
 * interprets it. We only check that the expected envelope fields exist
 * and are strings, so we can relay it byte-for-byte to other clients.
 */
export function validateEncryptedPayload(payload) {
  if (typeof payload !== "object" || payload === null) {
    throw new ValidationError("INVALID_PAYLOAD", "payload must be an object");
  }

  // ciphertext (and optional iv / tag / alg metadata) are required as
  // opaque base64/hex strings. Field names are part of the wire protocol
  // agreed with the frontend; values are never parsed further.
  if (typeof payload.ciphertext !== "string" || payload.ciphertext.length === 0) {
    throw new ValidationError("INVALID_PAYLOAD", "payload.ciphertext must be a non-empty string");
  }
  if (payload.iv !== undefined && typeof payload.iv !== "string") {
    throw new ValidationError("INVALID_PAYLOAD", "payload.iv must be a string if present");
  }

  // Re-check overall payload size independently (defense in depth even if
  // the outer frame check above already covers it).
  const size = Buffer.byteLength(JSON.stringify(payload), "utf8");
  if (size > config.maxPayloadBytes) {
    throw new ValidationError("PAYLOAD_TOO_LARGE", "encrypted payload too large");
  }

  return true;
}

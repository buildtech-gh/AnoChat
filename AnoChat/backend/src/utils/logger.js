// src/utils/logger.js
// Minimal structured logger. Deliberately never accepts or logs plaintext
// room keys, message content, or IP addresses — only operational metadata
// (roomHash, event names, counts, timings).

const ts = () => new Date().toISOString();

function emit(level, event, fields = {}) {
  const entry = { ts: ts(), level, event, ...fields };
  const line = JSON.stringify(entry);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  info:  (event, fields) => emit("info", event, fields),
  warn:  (event, fields) => emit("warn", event, fields),
  error: (event, fields) => emit("error", event, fields),
  debug: (event, fields) => {
    if (process.env.LOG_LEVEL === "debug") emit("debug", event, fields);
  },
};

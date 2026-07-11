// src/utils/rateLimiter.js
// Simple in-memory sliding-window rate limiter, per connection.
// Each WS connection gets its own limiter instance — no cross-connection
// or IP-based tracking, so nothing identity-related is stored.

export class SlidingWindowLimiter {
  constructor(maxEvents, windowMs) {
    this.maxEvents = maxEvents;
    this.windowMs = windowMs;
    this.timestamps = [];
  }

  /** Returns true if the event is allowed, false if rate-limited. */
  tryConsume() {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    // Drop expired timestamps
    while (this.timestamps.length && this.timestamps[0] < cutoff) {
      this.timestamps.shift();
    }
    if (this.timestamps.length >= this.maxEvents) {
      return false;
    }
    this.timestamps.push(now);
    return true;
  }
}

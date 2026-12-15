"use strict";
/**
 * A Map bounded by entry count and by total weight (for example the rows an entry holds), dropping the
 * entry stored longest ago first; storing a key again makes it the newest. The newest entry always stays,
 * even when it alone is heavier than the budget.
 *
 * Caches of per-import data use it so that memory follows the number of rows kept, not the number of
 * imports: a count bound alone lets 5000-row imports fill hundreds of megabytes.
 */
class BoundedCache extends Map {
  /**
   * @param limit  most entries kept
   * @param budget most total weight kept
   * @param weigh  value -> non-negative number (read once, when the value is stored)
   */
  constructor(limit, budget = Infinity, weigh = () => 0) {
    super();
    this.limit = limit;
    this.budget = budget;
    this.weigh = weigh;
    this.weights = new Map();
    this.weight = 0;
  }
  set(key, value) {
    this.delete(key);
    const weight = Math.max(0, Number(this.weigh(value)) || 0);
    super.set(key, value);
    this.weights.set(key, weight);
    this.weight += weight;
    for (const oldest of super.keys()) {
      if (this.size <= 1 || (this.size <= this.limit && this.weight <= this.budget)) break;
      this.evict(oldest);
    }
    return this;
  }
  // Distinguish capacity pressure from explicit delete, replacement and clear.
  evict(key) { this.delete(key); }
  delete(key) {
    if (!super.has(key)) return false;
    this.weight -= this.weights.get(key);
    this.weights.delete(key);
    return super.delete(key);
  }
  clear() {
    super.clear();
    this.weights.clear();
    this.weight = 0;
  }
}

module.exports = { BoundedCache };

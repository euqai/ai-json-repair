'use strict';

class JsonRepairError extends Error {
  /**
   * @param {string} message
   * @param {object} [meta]
   */
  constructor(message, meta = {}) {
    super(message);
    this.name = 'JsonRepairError';
    this.code = meta.code || 'JSON_REPAIR_ERROR';
    this.status = meta.status ?? null;
    this.stageTrace = Array.isArray(meta.stageTrace) ? meta.stageTrace : [];
    this.quota = meta.quota || null;
    if (meta.cause !== undefined) {
      this.cause = meta.cause;
    }
  }
}

module.exports = { JsonRepairError };
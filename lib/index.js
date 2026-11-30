'use strict';

const { JsonRepairError } = require('./errors');
const { runLocalStages } = require('./localRepair');
const {
  COMMUNITY_KEY,
  DEFAULT_ENDPOINT,
  escalateToRemoteAi
} = require('./remoteRepair');

function readEnv(name) {
  if (typeof process !== 'undefined' && process.env) {
    return process.env[name];
  }
  return undefined;
}

function isProductionEnv() {
  return readEnv('NODE_ENV') === 'production';
}

function logNotices({ remoteResult, warning, silent, latencyMs }) {
  if (silent) return;

  if (remoteResult?.quota?.isCommunity) {
    const hasQuota = remoteResult.quota.remaining !== null && remoteResult.quota.limit !== null;
    const quotaNote = hasQuota
      ? `${remoteResult.quota.remaining}/${remoteResult.quota.limit} remaining in current window.`
      : 'Intended for testing and local projects.';

    console.info(
      `[ai-json-repair] Repaired via euqai European SLM (${latencyMs}ms). Reason: ${remoteResult.reason}\n` +
      `Community tier: ${quotaNote} For production use, create a free API key (pay-as-you-go usage) at https://euqai.eu`
    );
  }

  if (!isProductionEnv() && warning === 'TOKEN_EXHAUSTION_TRUNCATED') {
    console.warn(
      '[ai-json-repair] Warning: JSON output was truncated mid-generation. Incomplete tail records were discarded.'
    );
  }
}

/**
 * Synchronous local-only repair (Stages 0–2, zero network calls).
 * Throws JsonRepairError if input cannot be repaired deterministically.
 */
function parseAiJsonSync(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new JsonRepairError('Input must be a non-empty string.', { code: 'INVALID_INPUT' });
  }

  const local = runLocalStages(input, { allowMidTokenAstRepair: true });
  if (local.success) {
    return local.data;
  }

  throw new JsonRepairError(`Failed to parse or repair JSON locally: ${local.lastError}`, {
    code: 'UNREPAIRABLE_LOCAL',
    stageTrace: local.stageTrace
  });
}

/**
 * Progressive JSON parser & repair returning rich diagnostics and stage trace.
 */
async function parseAiJsonDetailed(input, options = {}) {
  const start = performance.now();

  if (typeof input !== 'string' || !input.trim()) {
    throw new JsonRepairError('Input must be a non-empty string.', { code: 'INVALID_INPUT' });
  }

  const offlineOnly = Boolean(options.offlineOnly);
  const silent = Boolean(options.silent);
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 5000;
  const endpoint = (options.endpoint || readEnv('EUQAI_REPAIR_ENDPOINT') || DEFAULT_ENDPOINT).trim();
  const apiKey = (options.apiKey || readEnv('EUQAI_API_KEY') || COMMUNITY_KEY).trim();

  // Stages 0–3: Local deterministic repair + truncation inspection
  const local = runLocalStages(input, { allowMidTokenAstRepair: offlineOnly });
  if (local.success) {
    const latencyMs = Math.round(performance.now() - start);
    logNotices({ warning: local.warning, silent, latencyMs });
    return {
      data: local.data,
      repaired: local.repaired,
      repairType: local.repairType,
      stage: local.stage,
      reason: local.reason,
      warning: local.warning,
      diagnostics: local.diagnostics,
      stageTrace: local.stageTrace,
      quota: null,
      latencyMs
    };
  }

  if (offlineOnly) {
    throw new JsonRepairError(
      `Failed to repair JSON in offlineOnly mode: ${local.lastError}`,
      {
        code: 'UNREPAIRABLE_OFFLINE',
        stageTrace: local.stageTrace
      }
    );
  }

  // Stage 4: Cloud AI escalation via api.euqai.eu
  const remoteResult = await escalateToRemoteAi({
    input,
    errorHint: local.lastError,
    template: options.template,
    apiKey,
    endpoint,
    timeoutMs,
    stageTrace: local.stageTrace
  });

  const latencyMs = Math.round(performance.now() - start);
  logNotices({ remoteResult, warning: remoteResult.warning, silent, latencyMs });

  return {
    data: remoteResult.data,
    repaired: remoteResult.repaired,
    repairType: remoteResult.repairType,
    stage: remoteResult.stage,
    reason: remoteResult.reason,
    warning: remoteResult.warning,
    diagnostics: remoteResult.diagnostics,
    stageTrace: remoteResult.stageTrace,
    quota: remoteResult.quota,
    usage: remoteResult.usage,
    latencyMs
  };
}

/**
 * Primary drop-in async parser. Returns the parsed JSON value or throws JsonRepairError.
 */
async function parseAiJson(input, options = {}) {
  const result = await parseAiJsonDetailed(input, options);
  return result.data;
}

module.exports = {
  parseAiJson,
  parseAiJsonDetailed,
  parseAiJsonSync,
  JsonRepairError,
  COMMUNITY_KEY,
  DEFAULT_ENDPOINT
};
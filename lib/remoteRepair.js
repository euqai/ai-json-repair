'use strict';

const { JsonRepairError } = require('./errors');

const DEFAULT_ENDPOINT = 'https://api.euqai.eu/v1/json/repair';
const COMMUNITY_KEY = 'q-002026601403578330390878828873242390493766';
const PACKAGE_VERSION = '1.0.0';

function buildClientHeader() {
  if (typeof process !== 'undefined' && process.versions?.node) {
    return `ai-json-repair/${PACKAGE_VERSION} node/${process.versions.node} ${process.platform}/${process.arch}`;
  }
  return `ai-json-repair/${PACKAGE_VERSION} web`;
}

function serializeTemplate(template) {
  if (template === undefined || template === null) return undefined;
  if (typeof template === 'string') return template;
  if (typeof template === 'object') {
    // Support Zod-like schema objects if passed directly
    if (typeof template.toJSONSchema === 'function') {
      try { return template.toJSONSchema(); } catch (_) {}
    }
    try {
      return JSON.parse(JSON.stringify(template));
    } catch (_) {
      return String(template);
    }
  }
  return undefined;
}

function parseQuotaHeaders(headers) {
  const isCommunity = headers.get('x-euqai-community-key') === 'true';
  const limitRaw = headers.get('x-euqai-quota-limit');
  const remainingRaw = headers.get('x-euqai-quota-remaining');
  const resetRaw = headers.get('x-euqai-quota-reset');
  const notice = headers.get('x-euqai-notice') || null;

  if (!isCommunity && limitRaw === null) {
    return null;
  }

  return {
    isCommunity,
    limit: limitRaw !== null ? Number(limitRaw) : null,
    remaining: remainingRaw !== null ? Number(remainingRaw) : null,
    resetSeconds: resetRaw !== null ? Number(resetRaw) : null,
    notice
  };
}

async function escalateToRemoteAi({
  input,
  errorHint,
  template,
  apiKey,
  endpoint = DEFAULT_ENDPOINT,
  timeoutMs = 5000,
  stageTrace = []
}) {
  const payload = {
    input,
    error_hint: errorHint
  };
const normalizedTemplate = serializeTemplate(template);
  if (normalizedTemplate !== undefined) {
    payload.template = normalizedTemplate;
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'x-euqai-client': buildClientHeader()
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    const detail = isTimeout
      ? `Remote AI repair timed out after ${timeoutMs}ms.`
      : `Remote AI repair network error: ${err?.message || 'Unknown error'}`;

    throw new JsonRepairError(detail, {
      code: isTimeout ? 'REMOTE_TIMEOUT' : 'REMOTE_NETWORK_ERROR',
      stageTrace: [...stageTrace, { stage: 'ai_synthesis', status: 'failed', detail }],
      cause: err
    });
  }

  const quota = parseQuotaHeaders(response.headers);
  const body = await response.json().catch(() => null);

if (response.status === 429) {
    const msg =
      body?.error?.message ||
      'Community tier rate limit reached. Create a free API key (pay-as-you-go usage) at https://euqai.eu and set process.env.EUQAI_API_KEY to continue.';

    throw new JsonRepairError(msg, {
      code: 'COMMUNITY_QUOTA_EXCEEDED',
      status: 429,
      quota,
      stageTrace: [...stageTrace, { stage: 'ai_synthesis', status: 'failed', detail: msg }]
    });
  }

  if (!response.ok) {
    const errMsg =
      body?.error?.message ||
      (typeof body?.error === 'string' ? body.error : null) ||
      `Remote AI repair failed with HTTP ${response.status}.`;

    throw new JsonRepairError(errMsg, {
      code: body?.error?.code || 'REMOTE_REPAIR_FAILED',
      status: response.status,
      quota,
      stageTrace: [...stageTrace, { stage: 'ai_synthesis', status: 'failed', detail: errMsg }]
    });
  }

  if (!body || !Object.prototype.hasOwnProperty.call(body, 'data')) {
    throw new JsonRepairError('Remote AI repair returned an unexpected payload.', {
      code: 'INVALID_REMOTE_RESPONSE',
      status: response.status,
      quota,
      stageTrace: [...stageTrace, { stage: 'ai_synthesis', status: 'failed', detail: 'Missing data field in response.' }]
    });
  }

  const aiReason = body.reason || body.diagnostics?.reason || 'Repaired via euqai sovereign AI synthesis.';

  return {
    data: body.data,
    repaired: body.repaired !== undefined ? Boolean(body.repaired) : true,
    repairType: body.repair_type || 'ai_synthesis',
    stage: 'ai_synthesis',
    reason: aiReason,
    warning: body.warning ?? null,
    diagnostics: body.diagnostics || {},
    usage: body.usage || null,
    quota,
    stageTrace: [
      ...stageTrace,
      { stage: 'ai_synthesis', status: 'passed', detail: aiReason }
    ]
  };
}

module.exports = {
  COMMUNITY_KEY,
  DEFAULT_ENDPOINT,
  escalateToRemoteAi
};
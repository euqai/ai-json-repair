import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  parseAiJson,
  parseAiJsonDetailed,
  parseAiJsonSync,
  JsonRepairError,
  COMMUNITY_KEY,
  DEFAULT_ENDPOINT
} from '../lib/index.mjs';

const require = createRequire(import.meta.url);

test('CommonJS require() works identically to ESM import', () => {
  const cjs = require('../lib/index.js');
  assert.equal(typeof cjs.parseAiJson, 'function');
  assert.equal(typeof cjs.parseAiJsonDetailed, 'function');
  assert.equal(typeof cjs.parseAiJsonSync, 'function');
  assert.equal(cjs.COMMUNITY_KEY, COMMUNITY_KEY);
});

test('Stage 0: parses valid JSON with zero mutation', async () => {
  const res = await parseAiJsonDetailed('{"ok": true, "count": 42}', { silent: true });
  assert.deepEqual(res.data, { ok: true, count: 42 });
  assert.equal(res.repaired, false);
  assert.equal(res.repairType, 'native');
  assert.equal(res.warning, null);
  assert.equal(res.stageTrace.length, 1);
  assert.equal(res.stageTrace[0].stage, 'native');
});

test('Stage 1: strips <think> blocks, markdown fences, and comments without corrupting URLs', async () => {
  const raw = `<think>Let me format this carefully...</think>
  \`\`\`json
  {
    // API URL must remain intact
    "url": "https://api.euqai.eu/v1/json/repair",
    "status": "ready"
  }
  \`\`\``;

  const res = await parseAiJsonDetailed(raw, { silent: true });
  assert.deepEqual(res.data, {
    url: 'https://api.euqai.eu/v1/json/repair',
    status: 'ready'
  });
  assert.equal(res.repaired, true);
  assert.equal(res.repairType, 'sanitized');
  assert.equal(res.diagnostics.stripped_thinking_tokens, true);
  assert.equal(res.diagnostics.stripped_markdown_fences, true);
  assert.equal(res.diagnostics.stripped_comments, true);
});

test('Stage 1: escapes unescaped nested quotes inside multiline JSON', async () => {
  const raw = `{
    "quote": "She said "hello" to me",
    "valid": true
  }`;
  const data = await parseAiJson(raw, { silent: true });
  assert.equal(data.quote, 'She said "hello" to me');
  assert.equal(data.valid, true);
});

test('Stage 2: repairs unquoted keys, Python literals, and trailing commas locally via jsonrepair', async () => {
  const raw = `Here is the result:\n{name: 'Eindhoven', active: True, tags: ['eu', 'ai',]}`;
  const res = await parseAiJsonDetailed(raw, { silent: true, offlineOnly: true });
  assert.deepEqual(res.data, { name: 'Eindhoven', active: true, tags: ['eu', 'ai'] });
  assert.equal(res.repaired, true);
  assert.equal(res.repairType, 'ast_patch');
});

test('Stage 2 (offlineOnly): closes truncated JSON and emits TOKEN_EXHAUSTION_TRUNCATED warning', async () => {
  const raw = '{"order_id": 10294, "items": [{"name": "Widget", "price": 19.99}, {"name": "Gadg';
  const res = await parseAiJsonDetailed(raw, { offlineOnly: true, silent: true });
  assert.equal(res.data.order_id, 10294);
  assert.equal(res.warning, 'TOKEN_EXHAUSTION_TRUNCATED');
  assert.equal(res.diagnostics.truncated, true);
});

test('parseAiJsonSync works synchronously for local repairs', () => {
  const parsed = parseAiJsonSync("```json\n{ok: True, count: 3,}\n```");
  assert.deepEqual(parsed, { ok: true, count: 3 });
});

test('Stage 4: escalates mid-token truncation to remote fetch with COMMUNITY_KEY by default', async () => {
  const originalFetch = globalThis.fetch;
  let capturedRequest = null;

  globalThis.fetch = async (url, init) => {
    capturedRequest = { url, init };
    return new Response(
      JSON.stringify({
        repaired: true,
        repair_type: 'ai_synthesis',
        warning: 'TOKEN_EXHAUSTION_TRUNCATED',
        reason: 'Discarded incomplete trailing object at items[1].name and closed array/root.',
        diagnostics: {
          truncated: true,
          unclosed_path: 'items[1].name',
          recovered_keys: ['order_id', 'items']
        },
        data: {
          order_id: 10294,
          items: [{ name: 'Widget', price: 19.99 }]
        },
        usage: { prompt_tokens: 90, completion_tokens: 35, total_tokens: 125 }
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-euqai-community-key': 'true',
          'x-euqai-quota-limit': '100',
          'x-euqai-quota-remaining': '99',
          'x-euqai-quota-reset': '86399'
        }
      }
    );

  test('Stage 1: preserves ``` inside JSON string values and ignores apostrophes in leading prose', async () => {
  const raw = `Here's the payload:\n\`\`\`json\n{\n  // keep URL and inner fences intact\n  "url": "https://euqai.eu/docs",\n  "snippet": "\`\`\`js\\nconsole.log(1)\\n\`\`\`"\n}\n\`\`\``;
  const res = await parseAiJsonDetailed(raw, { silent: true });
  assert.deepEqual(res.data, {
    url: 'https://euqai.eu/docs',
    snippet: '```js\nconsole.log(1)\n```'
  });
  assert.equal(res.diagnostics.stripped_comments, true);
  assert.equal(res.diagnostics.stripped_markdown_fences, true);
});

test('Stage 2: ignores leading/trailing prose and stray {notes} without triggering remote AI', async () => {
  const raw = `Here's a {draft note} before the data:\n{"status": "ok", "count": 2}\nHope this helps!`;
  const res = await parseAiJsonDetailed(raw, { silent: true });
  assert.deepEqual(res.data, { status: 'ok', count: 2 });
  assert.equal(res.repairType, 'ast_patch');
  assert.equal(res.warning, null);
});

test('Stage 2 (offlineOnly): repairs truncated JSON preceded by conversational prose', async () => {
  const raw = `Sure, here is the output:\n{"order_id": 10294, "name": "Gadg`;
  const res = await parseAiJsonDetailed(raw, { offlineOnly: true, silent: true });
  assert.equal(res.data.order_id, 10294);
  assert.equal(res.warning, 'TOKEN_EXHAUSTION_TRUNCATED');
  assert.equal(res.diagnostics.truncated, true);
});

test('Stage 2 (offlineOnly): rejects plain conversational refusal prose instead of wrapping as JSON string', async () => {
  await assert.rejects(
    () => parseAiJson('Sorry, I cannot assist with that request.', { offlineOnly: true, silent: true }),
    (err) => err instanceof JsonRepairError && err.code === 'UNREPAIRABLE_OFFLINE'
  );
});  
  };

  try {
    const raw = '{"order_id": 10294, "items": [{"name": "Widget", "price": 19.99}, {"name": "Gadg';
    const res = await parseAiJsonDetailed(raw, { silent: true });

    assert.equal(capturedRequest.url, DEFAULT_ENDPOINT);
    assert.equal(capturedRequest.init.headers.Authorization, `Bearer ${COMMUNITY_KEY}`);
    assert.equal(res.repairType, 'ai_synthesis');
    assert.equal(res.warning, 'TOKEN_EXHAUSTION_TRUNCATED');
    assert.equal(res.reason, 'Discarded incomplete trailing object at items[1].name and closed array/root.');
    assert.equal(res.quota.remaining, 99);
    assert.deepEqual(res.data, {
      order_id: 10294,
      items: [{ name: 'Widget', price: 19.99 }]
    });
    assert.equal(res.stageTrace.at(-1).stage, 'ai_synthesis');
    assert.equal(res.stageTrace.at(-1).status, 'passed');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Stage 4: respects process.env.EUQAI_API_KEY and surfaces HTTP 429 cleanly', async () => {
  const originalFetch = globalThis.fetch;
  const prevKey = process.env.EUQAI_API_KEY;
  process.env.EUQAI_API_KEY = 'q-custom-env-key';

  let sentAuth = null;
  globalThis.fetch = async (_url, init) => {
    sentAuth = init.headers.Authorization;
    return new Response(
      JSON.stringify({
        error: {
          message: 'Community daily limit (100 repairs) reached.',
          code: 'community_quota_exceeded'
        }
      }),
      {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'x-euqai-community-key': 'true',
          'x-euqai-quota-limit': '100',
          'x-euqai-quota-remaining': '0'
        }
      }
    );
  };

  try {
    await assert.rejects(
      () => parseAiJson('{"items": [{"name": "cut', { silent: true }),
      (err) => {
        assert.ok(err instanceof JsonRepairError);
        assert.equal(err.code, 'COMMUNITY_QUOTA_EXCEEDED');
        assert.equal(err.status, 429);
        assert.equal(err.quota.remaining, 0);
        return true;
      }
    );
    assert.equal(sentAuth, 'Bearer q-custom-env-key');
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey === undefined) delete process.env.EUQAI_API_KEY;
    else process.env.EUQAI_API_KEY = prevKey;
  }
});
# euqai-json-repair

**Local-first JSON parser and repair engine for LLM outputs**, with optional sovereign European AI escalation via `euqai` when deterministic recovery isn't enough.

Built for **Node.js 22+**, TypeScript, ESM, and CommonJS—using native `fetch` and minimal dependencies.

---

## Why This Exists

This library was hardened over **more than two years of struggling with real-world LLM output in production**.

If you run multi-step AI pipelines long enough, you see every failure mode:
- `<think>`, `<thought>`, and `<thinking>` reasoning blocks leaking before the JSON payload
- Markdown code fences (` ```json ... ``` `) and nested double fences—including JSON payloads that legitimately contain ` ``` ` inside string values
- `//` and `/* */` comments breaking parsers—while naive comment regexes accidentally destroy `"https://..."` URLs inside strings or misfire on apostrophes in prose (`Here's the JSON:`)
- Unescaped double quotes inside long text fields
- Trailing commas, single quotes, unquoted keys, and Python `True`/`False`/`None`
- **Mid-token truncation** when a model hits `max_tokens` halfway through an array or string

Instead of calling an LLM to fix every stray comma, `euqai-json-repair` wraps Jos de Jong's battle-tested `jsonrepair` inside a multi-stage sanitizer that catches **95–99% of broken payloads locally in under a millisecond**. Only when deterministic repair genuinely fails—or when a payload is cut off mid-token—does it escalate to `https://api.euqai.eu/v1/json/repair`.

Plain conversational refusals with no JSON structure (e.g. `"Sorry, I cannot assist with that request."`) are rejected with `JsonRepairError` rather than coerced into fake JSON strings.

---

## How the Progressive Pipeline Works

```text
Raw LLM Output
   │
   ├─► Stage 0: Native JSON.parse() ───────────────────► 0ms, local
   │
   ├─► Stage 1: LLM Sanitizer ─────────────────────────► <1ms, local
   │     • Strips <think>/<thought>/<thinking> tags & nested ```json fences
   │     • Protects ``` inside JSON string values
   │     • Strips // and /* */ comments (string-aware: preserves URLs & prose apostrophes)
   │     • Normalizes smart quotes & escapes unescaped inner quotes
   │
   ├─► Stage 2: Deterministic AST Repair (jsonrepair) ─► ~1ms, local
   │     • Fixes unquoted keys, trailing commas, Python literals
   │     • Two-pass extraction of valid/repaired balanced JSON blocks from prose
   │     • Rejects non-JSON conversational prose instead of wrapping as strings
   │
   ├─► Stage 3: Truncation Diagnostics ────────────────► local inspection
   │     • Detects unclosed brackets/strings & exact unclosed path
   │     • Escalates mid-token truncation to Stage 4 (or closes cleanly in offline mode)
   │
   └─► Stage 4: Sovereign AI Escalation (euqai.eu) ────► EU SLM fallback
         • Drops incomplete truncated tail items without inventing data
         • Strictly strips any LLM chatter & round-trip validates JSON before returning
         • Returns validated JSON, warning flags & AI-written reason
```

---

## Installation

Requires **Node.js >= 22.0.0**.

```bash
npm install euqai-json-repair
```

---

## Quick Start

### ESM / TypeScript
```js
import { parseAiJson, parseAiJsonDetailed } from 'euqai-json-repair';

const brokenLlmOutput = `<think>Thinking...</think>
\`\`\`json
{"order_id": 10294, "items": [{"name": "Widget", "price": 19.99}, {"name": "Gadg
\`\`\``;

// 1. Simple drop-in usage (returns parsed object/array directly)
const data = await parseAiJson(brokenLlmOutput);

// 2. Detailed usage with diagnostics, stage trace, and truncation warnings
const result = await parseAiJsonDetailed(brokenLlmOutput, {
  template: { order_id: 0, items: [{ name: '', price: 0 }] }
});

console.log(result.data);       // { order_id: 10294, items: [{ name: 'Widget', price: 19.99 }] }
console.log(result.repairType); // 'ai_synthesis'
console.log(result.warning);    // 'TOKEN_EXHAUSTION_TRUNCATED'
console.log(result.reason);     // AI explanation of what was fixed
console.log(result.stageTrace); // Step-by-step log of Stages 0–4
```

### CommonJS
```js
const { parseAiJson, parseAiJsonSync } = require('euqai-json-repair');

async function main() {
  const obj = await parseAiJson(rawOutput);
  console.log(obj);
}

// Synchronous local-only repair (Stages 0–3, zero network calls)
const fastLocal = parseAiJsonSync("{name: 'Ada', active: True,}");
```

---

## Best Practices

### 1. Define Your Template Once Outside the Prompt
Define your expected JSON shape as a JavaScript object outside your prompt, stringify it into your LLM prompt, **and** pass the exact same object (or a Zod schema / string) as `template` to `parseAiJsonDetailed`. If your LLM breaks syntax or drops brackets, Stage 4 has the exact schema to recover against.

```js
import { parseAiJsonDetailed } from 'euqai-json-repair';

// Define the schema/example once and reuse it for both prompting and repair
const outputTemplate = {
  title: 'Title - max 65 characters',
  blurb: 'SEO description - max 140 characters',
  article: [
    { subtitle: 'Section Header', content: 'Paragraph content...' }
  ],
  references: [
    { id: 1, title: 'Source Title', url: 'https://example.com' }
  ]
};

async function generateStructuredArticle(callLlm, draftHtml, sources) {
  const prompt = `
    Re-assemble the edited draft into this exact JSON structure:
    ${JSON.stringify(outputTemplate, null, 2)}

    # DRAFT
    ${draftHtml}

    # SOURCES
    ${sources}
  `;

  // Keep temperature low and enable JSON mode where your provider supports it
  const rawResponseText = await callLlm(prompt, {
    temperature: 0.2,
    response_format: { type: 'json_object' }
  });

  // Pass the exact same outputTemplate as structural guidance
  const result = await parseAiJsonDetailed(rawResponseText, {
    template: outputTemplate
  });

  if (result.warning === 'TOKEN_EXHAUSTION_TRUNCATED') {
    console.warn('Output hit token limit and was truncated:', result.reason);
  } else if (result.warning === 'SCHEMA_DEVIATION') {
    console.warn('Output deviated from template and invalid keys were dropped:', result.reason);
  }

  return result.data;
}
```

### 2. Treat `TOKEN_EXHAUSTION_TRUNCATED` & `SCHEMA_DEVIATION` Explicitly
If a model stops mid-array because it ran out of `max_tokens`, the repair engine closes the JSON safely and discards the incomplete trailing element rather than inventing fake data. Use `parseAiJsonDetailed` and check `result.warning`:
- `'TOKEN_EXHAUSTION_TRUNCATED'`: Output was cut off before completion; trailing incomplete items were discarded.
- `'SCHEMA_DEVIATION'`: Stage 4 dropped invalid or hallucinated keys to match your provided `template`.

### 3. Watch `stageTrace` to Improve Your Prompts
If `result.stageTrace` shows you are repeatedly hitting `sanitized` (e.g., nested unescaped quotes) or `ai_synthesis`, tighten your system prompt or increase `max_tokens` so your upstream model wastes fewer retries and tokens.

### 4. Use `offlineOnly: true` for Strict Air-Gapped Data
If a specific pipeline must never send malformed snippets over the network, pass `{ offlineOnly: true }` (or call `parseAiJsonSync`). Only local Stages 0–3 will run.

---

## API Keys & Transparent Usage Model

* **Built-in Community Key:** `euqai-json-repair` includes an embedded community key out of the box. It is rate-limited (limits vary depending on load) and intended to be **enough for testing, evaluation, and small local projects**—not production traffic.
* **Your Own `euqai` Key:** Creating an account and generating an API key at **[https://euqai.eu](https://euqai.eu)** is free. **API usage itself is paid** (pay-as-you-go per token—local Stages 0–3 remain free and never touch the API).

Set your key using Node's native environment variables:

```bash
export EUQAI_API_KEY="q-your-key-here"
```

Or using Node 22's built-in `.env` loader (no `dotenv` dependency needed):
```bash
node --env-file=.env app.js
```

Or pass it directly per call:
```js
const data = await parseAiJson(rawOutput, {
  apiKey: process.env.EUQAI_API_KEY
});
```

---

## API Reference

### `parseAiJson<T>(input: string, options?: RepairOptions): Promise<T>`
Parses and repairs `input`, returning the parsed JavaScript value `T`. Throws `JsonRepairError` if unrepairable.

### `parseAiJsonDetailed<T>(input: string, options?: RepairOptions): Promise<RepairResult<T>>`
Returns `{ data, repaired, repairType, stage, reason, warning, diagnostics, stageTrace, quota, usage, latencyMs }`.

### `parseAiJsonSync<T>(input: string): T`
Runs local repair (Stages 0–3, including deterministic closing of truncated payloads) synchronously with zero network calls. Throws `JsonRepairError` (`INVALID_INPUT` or `UNREPAIRABLE_LOCAL`) if the input cannot be repaired locally.

### `RepairOptions`
| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `apiKey` | `string` | `process.env.EUQAI_API_KEY` or `COMMUNITY_KEY` | API key for Stage 4 cloud escalation. |
| `template` | `object \| string` | `undefined` | Optional example object, JSON schema, Zod schema, or string to guide AI repair. |
| `offlineOnly` | `boolean` | `false` | Never perform network calls; local repair only (closes truncated payloads deterministically). |
| `silent` | `boolean` | `false` | Suppress console quota and truncation notices. |
| `timeoutMs` | `number` | `5000` | Request timeout in milliseconds for Stage 4 cloud escalation. |
| `endpoint` | `string` | `DEFAULT_ENDPOINT` | Custom endpoint override (also via `EUQAI_REPAIR_ENDPOINT`). |

### `JsonRepairError`
All failures throw `JsonRepairError`, which extends `Error` with:
- `code`: `'INVALID_INPUT' | 'UNREPAIRABLE_LOCAL' | 'UNREPAIRABLE_OFFLINE' | 'COMMUNITY_QUOTA_EXCEEDED' | 'REMOTE_TIMEOUT' | 'REMOTE_NETWORK_ERROR' | 'REMOTE_REPAIR_FAILED' | 'INVALID_REMOTE_RESPONSE'`
- `status`: `number | null` (HTTP status from remote escalation, if applicable)
- `stageTrace`: `StageTraceEntry[]` (step-by-step execution trace up to failure)
- `quota`: `QuotaInfo | null` (community/tier rate-limit metadata if returned by the API)

### Exported Constants
- `COMMUNITY_KEY`: Built-in community tier API key.
- `DEFAULT_ENDPOINT`: `'https://api.euqai.eu/v1/json/repair'`.

---

## Privacy & European Sovereignty

Local stages (0–3) never leave your machine. When Stage 4 escalation is triggered, payloads are processed on **European Union infrastructure** operated by **euqai bv** (Netherlands) with Zero Data Retention.

## License

MIT © [euqai bv](https://euqai.eu)
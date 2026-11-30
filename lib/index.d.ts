import cjs from './index.js';

export const {
  parseAiJson,
  parseAiJsonDetailed,
  parseAiJsonSync,
  JsonRepairError,
  COMMUNITY_KEY,
  DEFAULT_ENDPOINT
} = cjs;

export default cjs;export type RepairType = 'native' | 'sanitized' | 'ast_patch' | 'ai_synthesis';
export type RepairWarning = 'TOKEN_EXHAUSTION_TRUNCATED' | 'SCHEMA_DEVIATION' | null;

export interface StageTraceEntry {
  stage: 'native' | 'sanitized' | 'ast_patch' | 'ai_synthesis';
  status: 'passed' | 'failed' | 'skipped';
  detail: string;
}

export interface QuotaInfo {
  isCommunity: boolean;
  limit: number | null;
  remaining: number | null;
  resetSeconds: number | null;
  notice: string | null;
}

export interface RepairDiagnostics {
  stripped_thinking_tokens?: boolean;
  stripped_markdown_fences?: boolean;
  stripped_comments?: boolean;
  truncated?: boolean;
  unclosed_path?: string | null;
  recovered_keys?: string[];
  stage?: string;
  reason?: string;
  latency_ms?: number;
}

export interface RepairOptions {
  /** Override API key (defaults to process.env.EUQAI_API_KEY, then built-in community key). */
  apiKey?: string;
  /** Optional schema, Zod shape, or example object to guide AI repair. */
  template?: object | string;
  /** Disable remote escalation completely (local deterministic repair only). */
  offlineOnly?: boolean;
  /** Suppress console quota and truncation warnings. */
  silent?: boolean;
  /** Timeout in milliseconds for remote AI escalation (default: 5000). */
  timeoutMs?: number;
  /** Override endpoint URL (defaults to process.env.EUQAI_REPAIR_ENDPOINT or https://api.euqai.eu/v1/json/repair). */
  endpoint?: string;
}

export interface RepairResult<T = any> {
  data: T;
  repaired: boolean;
  repairType: RepairType;
  stage: RepairType;
  reason: string;
  warning: RepairWarning;
  diagnostics: RepairDiagnostics;
  stageTrace: StageTraceEntry[];
  quota: QuotaInfo | null;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  } | null;
  latencyMs: number;
}

export declare class JsonRepairError extends Error {
  code: string;
  status: number | null;
  stageTrace: StageTraceEntry[];
  quota: QuotaInfo | null;
  constructor(message: string, meta?: Record<string, any>);
}

export declare const COMMUNITY_KEY: string;
export declare const DEFAULT_ENDPOINT: string;

export declare function parseAiJson<T = any>(input: string, options?: RepairOptions): Promise<T>;
export declare function parseAiJsonDetailed<T = any>(input: string, options?: RepairOptions): Promise<RepairResult<T>>;
export declare function parseAiJsonSync<T = any>(input: string): T;
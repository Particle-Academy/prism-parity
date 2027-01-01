export type Language = 'php' | 'ts' | 'py';

export const LANGUAGES: readonly Language[];

export class CorpusError extends Error {
  readonly code: string;
  constructor(code: string, message: string);
}

export interface Expectation {
  body_json?: string;
  result_json?: string;
  serialized_json?: string;
  rehydrates?: boolean;
  error_code?: string;
}

export interface BuilderStep {
  call: string;
  args?: unknown[];
}

export interface FailureUsagePayload {
  usage: { prompt_tokens: number; completion_tokens: number;
    cache_write_input_tokens: number | null; cache_read_input_tokens: number | null;
    thought_tokens: number | null; cost: number | null;
    cache_write_5m_input_tokens: number | null; cache_write_1h_input_tokens: number | null };
  status: 'provisional';
  scope: 'attempt';
  step_index: number;
  reported_fields: Array<keyof FailureUsagePayload['usage']>;
  includes_completed_steps: false;
}

export interface FailureUsageAttemptProperties {
  requests: number;
  terminal: 'raised' | 'returned';
  transport_identity: boolean | null;
  error_events: number;
  stream_ends: number;
  failure_usage: FailureUsagePayload | null;
  channels: Array<'event' | 'exception'>;
  owned_tool_calls: number;
  normal_completion?: true;
  final_usage?: {prompt_tokens: number; completion_tokens: number; cost: null};
}

export interface FailureUsageProperties {
  contract: 'failure-usage';
  requests: number;
  attempts: FailureUsageAttemptProperties[];
  privacy_sentinels: string[];
  native_outcomes?: Partial<Record<Language, Partial<Pick<FailureUsageAttemptProperties,
    'terminal' | 'transport_identity' | 'error_events' | 'stream_ends' | 'channels'>>>>;
  native_differences?: { php: { gap: 'G-214'; exception: 'TypeError'; transport_identity: false }
    | { gap: 'decode-error-without-usage'; reason: string; exception: 'Prism\\Prism\\Exceptions\\PrismStreamDecodeException'; failure_usage: null } };
  native_gaps?: {ts: 'G-215'; py: 'G-215'};
  serialization?: {reported: boolean; failure_usage: FailureUsagePayload | null};
  telemetry?: {terminal: string};
}

export interface FailureStreamInput {
  provider: 'anthropic' | 'openai' | 'mistral';
  mode: 'single' | 'reuse' | 'interleave' | 'continuation' | 'serialization' | 'telemetry';
  attempts?: Array<{responses: Array<{encoding: 'base64'; chunks: string[]; fault: 'none' | 'transport'}>}>;
  owned_tool?: {name: 'owned_echo'; result: 'owned-constant-result'};
  serialization?: 'legacy-error' | 'reported-zero-cost';
}

export interface ConformanceCase {
  id: string;
  title: string;
  /** The corpus version this case was added in. */
  since: string;
  /** What this case exists to catch. Mandatory: a case without a stated purpose gets deleted by someone later. */
  notes: string;
  builder?: BuilderStep[];
  response?: unknown;
  stream?: { encoding: 'base64'; chunks: string[] };
  failure_stream?: FailureStreamInput;
  properties?: {
    text: string;
    normal_completion: boolean;
    error_observable: boolean;
    terminal_events: 1;
    no_completed_tools: true;
    usage_known?: boolean;
    final_usage?: Record<string, number>;
    error_codes?: string[];
    error_nonrecoverable?: true;
  } | FailureUsageProperties;
  subject?: Record<string, unknown>;
  expect: Expectation;
  /**
   * Opt-in, per-row, and visible in the row it applies to. Absent means EXACT
   * comparison, which covers every case in the corpus today.
   */
  tolerance?: number;
  /** A MAP keyed by language, never a scalar. Reasons are mandatory and non-empty. */
  skip?: Partial<Record<Language, string>>;
}

export interface ResolvedCase extends ConformanceCase {
  skipped: boolean;
  skipReason: string | null;
}

export interface SuiteManifest {
  id: string;
  title: string;
  /**
   * The five golden-based kinds, plus `security-corpus`.
   *
   * A `security-corpus` suite has no `expect`: each row records what every
   * language PRODUCED, per language, so it is compared in the family's own
   * three repositories rather than by the central runners, which skip it by
   * this field.
   *
   * `container-identity` and `security-corpus` were both missing here while the
   * corpus already shipped suites using them, which made a consumer narrowing
   * on `kind` a type error against real data.
   */
  kind:
    | 'request-payload'
    | 'response-parse'
    | 'stream-parse'
    | 'roundtrip'
    | 'error-code'
    | 'container-identity'
    | 'security-corpus';
  pins: string;
  pattern_doc?: string;
  reference: Language;
  comparison: { mode: 'canonical-json-string' | 'stream-properties' | 'embedding-behavior'; exact_trace_gap?: string; decision?: string };
  discrimination?: { status: 'probed' | 'unprobed'; gap?: string };
  implementations: Record<string, { status: 'full' | 'partial' | 'absent'; gap?: string; runner?: string }>;
}

export interface Probe {
  id: string;
  kind: 'control' | 'mutant';
  summary: string;
  hazard: string;
  scope?: string;
  languages: Language[];
  must_fail: Record<string, string[]>;
}

export class Suite {
  readonly id: string;
  readonly manifest: SuiteManifest;
  cases(language: Language): ResolvedCase[];
  skippedIds(language: Language): string[];
}

export class Corpus {
  readonly root: string;
  readonly version: string;
  static open(root?: string): Corpus;
  suiteIds(): string[];
  suite(id: string): Suite;
  /** A content hash of every shipped fixture: `sha256:` followed by 64 lowercase hex characters. */
  digest(): string;
  probes(): { documentation: string; probes: Probe[] };
  expectedProbeFailures(probeId: string, language: Language): Record<string, string[]>;
}

export function compare(expected: string, actual: string, tolerance?: number): boolean;
export function discoverRoot(from?: string): string;

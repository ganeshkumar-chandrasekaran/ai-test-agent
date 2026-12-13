/**
 * Shared AI service (slide 4: "online AI model or optional local model").
 *
 * All model access goes through one small interface so the rest of the agent
 * does not care which model is used:
 *   - anthropic : Claude via the Messages API (online)
 *   - openai    : any OpenAI-compatible /chat/completions endpoint (online)
 *   - ollama    : local model through Ollama's OpenAI-compatible endpoint (optional, offline)
 *
 * Every call is logged (tokens + latency) so the evaluation can report
 * "AI usage cost per test" (slide 8).
 */

export interface CompletionRequest {
  system: string;
  user: string;
  maxTokens?: number;
  /** used only for the usage log, e.g. "plan:TC_001" */
  purpose: string;
}

export interface CompletionResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

export interface AiProvider {
  readonly name: string;
  readonly model: string;
  complete(req: CompletionRequest): Promise<CompletionResponse>;
}

export interface UsageEntry {
  provider: string;
  model: string;
  purpose: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
}

/** Collects every AI call made during a run. */
export class UsageLog {
  readonly entries: UsageEntry[] = [];
  add(e: UsageEntry) {
    this.entries.push(e);
  }
  totals() {
    return this.entries.reduce(
      (t, e) => ({ calls: t.calls + 1, inputTokens: t.inputTokens + e.inputTokens, outputTokens: t.outputTokens + e.outputTokens, latencyMs: t.latencyMs + e.latencyMs }),
      { calls: 0, inputTokens: 0, outputTokens: 0, latencyMs: 0 },
    );
  }
}

/** Wraps a provider so every call is timed and logged. */
export function withUsageLog(provider: AiProvider, log: UsageLog): AiProvider {
  return {
    name: provider.name,
    model: provider.model,
    async complete(req) {
      const start = Date.now();
      try {
        const res = await provider.complete(req);
        log.add({ provider: provider.name, model: provider.model, purpose: req.purpose, inputTokens: res.inputTokens, outputTokens: res.outputTokens, latencyMs: Date.now() - start, ok: true });
        return res;
      } catch (err) {
        log.add({ provider: provider.name, model: provider.model, purpose: req.purpose, inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - start, ok: false, error: String(err) });
        throw err;
      }
    },
  };
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctrl.signal });
    const text = await res.text();
    if (!res.ok) throw new Error(`AI request failed (${res.status}): ${text.slice(0, 400)}`);
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic';
  constructor(
    private readonly apiKey: string,
    readonly model: string = 'claude-sonnet-5-5',
    private readonly baseUrl = 'https://api.anthropic.com',
    private readonly timeoutMs = 60000,
  ) {
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');
  }
  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const data = await postJson(
      `${this.baseUrl}/v1/messages`,
      { 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
      { model: this.model, max_tokens: req.maxTokens ?? 2000, temperature: 0, system: req.system, messages: [{ role: 'user', content: req.user }] },
      this.timeoutMs,
    );
    const text = (data.content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('');
    return { text, inputTokens: data.usage?.input_tokens ?? 0, outputTokens: data.usage?.output_tokens ?? 0 };
  }
}

export class OpenAICompatibleProvider implements AiProvider {
  constructor(
    readonly name: string,
    private readonly baseUrl: string,
    readonly model: string,
    private readonly apiKey?: string,
    private readonly timeoutMs = 120000,
  ) {}
  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    const data = await postJson(
      `${this.baseUrl.replace(/\/$/, '')}/chat/completions`,
      this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {},
      {
        model: this.model,
        temperature: 0,
        max_tokens: req.maxTokens ?? 2000,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: req.user },
        ],
      },
      this.timeoutMs,
    );
    return {
      text: data.choices?.[0]?.message?.content ?? '',
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    };
  }
}

export type ProviderName = 'rule-based' | 'anthropic' | 'openai' | 'ollama';

/**
 * Builds a provider from environment variables (see .env.example).
 * Returns null for "rule-based": the deterministic planner is used and no model is called.
 */
export function createProviderFromEnv(name: ProviderName, env: NodeJS.ProcessEnv = process.env): AiProvider | null {
  switch (name) {
    case 'rule-based':
      return null;
    case 'anthropic':
      return new AnthropicProvider(env.ANTHROPIC_API_KEY ?? '', env.ANTHROPIC_MODEL || undefined, env.ANTHROPIC_BASE_URL || undefined);
    case 'openai':
      if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not set');
      return new OpenAICompatibleProvider('openai', env.OPENAI_BASE_URL || 'https://api.openai.com/v1', env.OPENAI_MODEL || 'gpt-4o-mini', env.OPENAI_API_KEY);
    case 'ollama':
      return new OpenAICompatibleProvider('ollama', env.OLLAMA_BASE_URL || 'http://localhost:11434/v1', env.OLLAMA_MODEL || 'llama3.1:8b');
    default:
      throw new Error(`Unknown AI provider "${name}"`);
  }
}

/** Extracts the first JSON object from a model reply (handles ```json fences and prose). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON object found in AI response');
  return JSON.parse(candidate.slice(start, end + 1));
}

/**
 * The small AI checks (moderation.ts, cityask.ts, storm.ts): one request shape, one strict reader.
 * claude-opus-5-6 rejects a forced tool_choice (400), so the JSON comes from output_config.format instead.
 */
import type Anthropic from '@anthropic-ai/sdk';

export const AI_MODEL = 'claude-opus-5-6';

/** Everything but the prompt. Thinking is always on and counts toward max_tokens, so the limit leaves room for it.
 *  `fallbacks`: a safety refusal is answered by another model in the same call. */
export const aiJson = (schema: Record<string, unknown>, model: string = AI_MODEL) => ({
  model, max_tokens: 16_000,
  ...(model.startsWith('claude-haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }), // Haiku has none
  output_config: { effort: 'low', format: { type: 'json_schema', schema } },
} satisfies Partial<Anthropic.Beta.MessageCreateParamsNonStreaming>);

/** The reply's JSON object. Throws on anything but a finished answer (refusal, cut off, schema not met): "no answer"
 *  must never read as "nothing wrong" — the callers send a failure to a person. */
export function readAiJson(r: Pick<Anthropic.Beta.BetaMessage, 'stop_reason' | 'content'>): Record<string, unknown> {
  if (r.stop_reason !== 'end_turn') throw new Error(`AI reply unusable: ${r.stop_reason}`);
  const out: unknown = JSON.parse(r.content.map((b) => (b.type === 'text' ? b.text : '')).join(''));
  if (!out || typeof out !== 'object' || Array.isArray(out)) throw new Error('AI reply unusable: not an object');
  return out as Record<string, unknown>;
}

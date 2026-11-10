import Anthropic from '@anthropic-ai/sdk';
import { Logger } from '@nestjs/common';
import { AssistantModel, ModelRequest, ModelResult } from './model';

const MODEL = 'claude-opus-5-5';

/**
 * E32: Claude through the Anthropic API. One request per question, answered as JSON matching the
 * caller's schema (structured outputs). A safety decline is retried server-side on Anthropic's
 * recommended fallback model (`fallbacks: "default"`); a decline that stands is reported as refused.
 */
export class ClaudeAssistantModel extends AssistantModel {
  readonly name = MODEL;
  private readonly logger = new Logger('Assistant');
  private readonly client: Anthropic;

  constructor(apiKey: string) {
    super();
    this.client = new Anthropic({ apiKey, timeout: 60_000, maxRetries: 2 });
  }

  async complete(request: ModelRequest): Promise<ModelResult> {
    try {
      const response = await this.client.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium', format: { type: 'json_schema', schema: request.schema } },
        system: [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: request.user }],
      });
      if (response.stop_reason === 'refusal') return { kind: 'refused', model: response.model, category: response.stop_details?.category ?? null };
      if (response.stop_reason === 'max_tokens') return { kind: 'unavailable', reason: 'truncated' };
      const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      try {
        return { kind: 'ok', json: JSON.parse(text) as unknown, model: response.model };
      } catch {
        return { kind: 'unavailable', reason: 'unparseable' };
      }
    } catch (error) {
      if (error instanceof Anthropic.RateLimitError) return { kind: 'unavailable', reason: 'rate_limited' };
      if (error instanceof Anthropic.AuthenticationError) return { kind: 'unavailable', reason: 'not_authorized' };
      if (error instanceof Anthropic.APIConnectionError) return { kind: 'unavailable', reason: 'unreachable' };
      if (error instanceof Anthropic.APIError) {
        this.logger.warn(`assistant model error status=${error.status}`);
        return { kind: 'unavailable', reason: 'model_error' };
      }
      throw error;
    }
  }
}

/**
 * E32: the one seam between UFE and a language model. The model sees text and returns JSON that a
 * schema describes; it is handed no tools, no database and no way to act. Whatever it returns is
 * checked by the caller before a person sees it.
 */
export interface ModelRequest {
  /** Fixed instructions — stable, so they can be cached. */
  system: string;
  /** The records and the question, as text. */
  user: string;
  /** JSON Schema the reply must match. */
  schema: Record<string, unknown>;
}

export type ModelResult =
  | { kind: 'ok'; json: unknown; model: string }
  | { kind: 'refused'; model: string; category: string | null }
  | { kind: 'unavailable'; reason: string };

export abstract class AssistantModel {
  /** The model's name for the record of the interaction; null when there is none. */
  abstract readonly name: string | null;
  abstract complete(request: ModelRequest): Promise<ModelResult>;
}

/** No model configured: the assistant says so, and nothing is guessed. */
export class NoAssistantModel extends AssistantModel {
  readonly name = null;
  async complete(): Promise<ModelResult> {
    return { kind: 'unavailable', reason: 'not_configured' };
  }
}

/** Tests: replies are scripted in order; every request is kept to be inspected. */
export class FakeAssistantModel extends AssistantModel {
  readonly name = 'fake-model';
  readonly requests: ModelRequest[] = [];
  private readonly queue: (ModelResult | ((request: ModelRequest) => Record<string, unknown>))[] = [];

  /** Scripted replies: a result, a JSON body, or a function of the request that returns the body. */
  reply(...results: (ModelResult | Record<string, unknown> | ((request: ModelRequest) => Record<string, unknown>))[]): void {
    for (const r of results) {
      if (typeof r === 'function') this.queue.push(r);
      else this.queue.push('kind' in r && typeof r.kind === 'string' && ['ok', 'refused', 'unavailable'].includes(r.kind) ? (r as ModelResult) : { kind: 'ok', json: r, model: this.name });
    }
  }

  async complete(request: ModelRequest): Promise<ModelResult> {
    this.requests.push(request);
    const next = this.queue.shift();
    if (!next) return { kind: 'unavailable', reason: 'no_scripted_reply' };
    return typeof next === 'function' ? { kind: 'ok', json: next(request), model: this.name } : next;
  }
}

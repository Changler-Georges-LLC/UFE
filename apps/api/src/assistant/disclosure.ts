import { ASSISTANT_CANNOT, ASSISTANT_SEES } from '@ufe/shared';
import type { AssistantModel } from './model';

export interface Disclosure {
  /** FR-316: always true — the person is told they are reading an assistant. */
  isAssistant: true;
  available: boolean;
  model: string | null;
  sees: readonly string[];
  cannot: readonly string[];
}

/** FR-316: what the assistant is, what it sees and what it cannot do — on every answer. */
export function disclosureOf(model: AssistantModel): Disclosure {
  return { isAssistant: true, available: model.name !== null, model: model.name, sees: ASSISTANT_SEES, cannot: ASSISTANT_CANNOT };
}

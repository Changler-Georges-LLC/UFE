import { SetMetadata } from '@nestjs/common';
import type { Capability } from '@ufe/shared';

export const REQUIRES = 'ufe:requires';

/**
 * E14 / FR-153: this route changes something only a plan with `capability` may change. Reads are never
 * gated — a person always sees their own data (FR-154) — so the guard applies to writes only.
 */
export const Requires = (capability: Capability) => SetMetadata(REQUIRES, capability);

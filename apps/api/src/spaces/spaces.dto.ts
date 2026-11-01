import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * POST /v1/spaces. A personal space is only ever created at sign-up (FR-004).
 * US-004 opens household spaces; business spaces arrive with US-005.
 */
export const CreateSpaceSchema = z.object({
  kind: z.literal('household'),
  name: z.string().trim().min(1).max(80),
});
export class CreateSpaceDto extends createZodDto(CreateSpaceSchema) {}

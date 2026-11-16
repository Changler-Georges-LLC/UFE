import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

/**
 * POST /v1/spaces. A personal space is only ever created at sign-up (FR-004).
 * US-004 opens household spaces, US-005 business spaces.
 */
export const CreateSpaceSchema = z.object({
  kind: z.enum(['household', 'business']),
  name: z.string().trim().min(1).max(80),
});
export class CreateSpaceDto extends createZodDto(CreateSpaceSchema) {}

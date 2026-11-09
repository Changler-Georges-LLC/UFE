/**
 * E26 / US-117 / FR-268: how sure an import's reading was, recorded on every import.
 * `typed`: a person entered each field. `mapped`: a person confirmed which column held what.
 * `template_full`: a registered template read every line. `template_partial`: it read some, and named the rest.
 */
export const PARSE_CONFIDENCES = ['typed', 'mapped', 'template_full', 'template_partial'] as const;
export type ParseConfidence = (typeof PARSE_CONFIDENCES)[number];

/** FR-266: the choice for an institution with no template — the file is read as a plain CSV, or typed in. */
export const OTHER_INSTITUTION = 'other' as const;

/**
 * FR-266: why a statement is not read by a template. `unsupported_institution`: no template exists for it.
 * `format_not_recognised`: templates exist, but this file matches none of their versions.
 */
export const IMPORT_FALLBACK_REASONS = ['unsupported_institution', 'format_not_recognised'] as const;
export type ImportFallbackReason = (typeof IMPORT_FALLBACK_REASONS)[number];

/** FR-266, FR-267: the two ways in that never depend on a template. */
export const IMPORT_FALLBACK_PATHS = ['csv', 'manual'] as const;
export type ImportFallbackPath = (typeof IMPORT_FALLBACK_PATHS)[number];

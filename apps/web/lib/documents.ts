/** US-062: a document attached to an entry, with every version it has had. */
export interface VersionView {
  version: number;
  documentId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  uploadedAt: string;
  current: boolean;
}

export interface AttachmentView {
  id: string;
  entryId: string | null;
  label: string | null;
  createdAt: string;
  current: VersionView;
  versions: VersionView[];
}

export interface StorageUsage {
  usedBytes: number;
  limitBytes: number;
  maxFileBytes: number;
}

/** Bytes as a person reads them: 5 MB, 840 KB. */
export function sizeText(bytes: number, locale: string): string {
  const fmt = (n: number, unit: string) => `${new Intl.NumberFormat(locale === 'es' ? 'es-DO' : locale, { maximumFractionDigits: 1 }).format(n)} ${unit}`;
  if (bytes >= 1024 * 1024) return fmt(bytes / (1024 * 1024), 'MB');
  if (bytes >= 1024) return fmt(bytes / 1024, 'KB');
  return fmt(bytes, 'B');
}

export const fileUrl = (spaceId: string, attachmentId: string, version: number) => `/v1/spaces/${spaceId}/attachments/${attachmentId}/versions/${version}/file`;

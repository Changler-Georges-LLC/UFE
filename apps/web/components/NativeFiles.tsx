'use client';

import { useEffect } from 'react';
import { installFilePicker } from '@/lib/native';

/** US-072: in the desktop shell, file inputs open the system's dialog. Elsewhere this renders nothing and does nothing. */
export function NativeFiles({ tooLarge }: { tooLarge: string }) {
  useEffect(() => installFilePicker(document, undefined, (name) => window.alert(tooLarge.replace('{name}', name))), [tooLarge]);
  return null;
}

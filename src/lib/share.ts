// Hand files to the iPad/Android share sheet (Save to Files, AirDrop, Mail,
// Print, ...). Where the browser can't share files, download them instead.

export type ShareOutcome = 'shared' | 'cancelled' | 'downloaded';

export async function shareFiles(files: File[], title: string): Promise<ShareOutcome> {
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (typeof nav.share === 'function' && nav.canShare?.({ files })) {
    try {
      await nav.share({ files, title });
      return 'shared';
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return 'cancelled';
      // NotAllowedError and friends: fall back to downloading.
    }
  }
  for (const f of files) downloadFile(f);
  return 'downloaded';
}

export function downloadFile(file: File) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

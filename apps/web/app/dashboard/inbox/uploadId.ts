/**
 * AU-10: the upload id of a file is derived from its bytes, so the same file is the same stored
 * object and never a second invoice. The server derives it too and refuses another name
 * (`packages/api/src/ingest/looseRef.ts` `uploadIdOfSha`); both sides test the same vector.
 */
export function uploadIdOfSha(sha256: string): string {
  const h = sha256.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** sha256 (hex) of the file as it was chosen, before any shrinking. */
export async function shaOfFile(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

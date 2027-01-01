import { describe, expect, it } from 'vitest';
import { shaOfFile, uploadIdOfSha } from '../uploadId';

describe('AU-10: the upload id of a file', () => {
  it('is derived from its bytes, as the server derives it (one vector on both sides)', async () => {
    const sha = await shaOfFile(new Blob(['abc']));
    expect(sha).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(uploadIdOfSha(sha)).toBe('ba7816bf-8f01-4fea-8141-40de5dae2223');
  });
});

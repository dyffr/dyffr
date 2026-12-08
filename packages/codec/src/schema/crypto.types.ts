export interface CryptoProvider {
  readonly hmac: (value: string, fieldPath?: string) => string;
  readonly versionId?: ((value: string) => string) | undefined;
}

export type Blake3Hasher = (data: Uint8Array) => Uint8Array;

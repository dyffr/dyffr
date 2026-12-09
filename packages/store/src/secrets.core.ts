import { type CryptoProvider, UnimplementedError } from "@dyffr/contracts";

export function resolveSecretKeyPathCore(_binName: string, _stateHome?: string): string {
  throw new UnimplementedError("resolveSecretKeyPath");
}

export function formatSecretHmacCore(_key: Uint8Array, _value: string, _fieldPath?: string): string {
  throw new UnimplementedError("formatSecretHmac");
}

export function createDefaultCryptoProviderCore(_binName: string, _stateHome?: string): CryptoProvider {
  throw new UnimplementedError("createDefaultCryptoProvider");
}

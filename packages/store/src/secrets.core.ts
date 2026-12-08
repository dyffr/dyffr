import { type CryptoProvider, UnimplementedError } from "@dyffr/codec";

export function resolveSecretKeyPath(_binName: string, _stateHome?: string): string {
  throw new UnimplementedError("resolveSecretKeyPath");
}

export function formatSecretHmac(_key: Uint8Array, _value: string, _fieldPath?: string): string {
  throw new UnimplementedError("formatSecretHmac");
}

export function createDefaultCryptoProvider(_binName: string, _stateHome?: string): CryptoProvider {
  throw new UnimplementedError("createDefaultCryptoProvider");
}

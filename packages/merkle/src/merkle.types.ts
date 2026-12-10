import type { JsonObject, ProtocolVersion } from "@dyffr/contracts";

export interface Radix16Node {
  readonly prefix: string;
  readonly hash: string;
  readonly count: number;
  readonly children: readonly (Radix16Node | null)[];
  readonly entities?: readonly JsonObject[] | undefined;
}

export interface MerkleTrie {
  readonly protocolVer: ProtocolVersion;
  readonly root: string;
  readonly count: number;
  readonly head: Radix16Node;
  readonly keyField: string;
}

export interface MerkleAttestation {
  readonly root: string;
  readonly count: number;
}

export interface MerkleRepairResult {
  readonly prefix: string;
  readonly entities: readonly JsonObject[];
  readonly attestation: MerkleAttestation;
}

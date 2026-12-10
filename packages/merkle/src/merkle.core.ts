import {
  type Blake3Hasher,
  DyffrDomainError,
  type JsonObject,
  type JsonValue,
  type ProtocolVersion,
  type ViewSig,
  WIRE_PREFIX_CHARS,
  blake3Digest,
  compareUtf8,
  concatBytes,
  encodeBase64Url,
  encodeUtf8,
  toHex,
} from "@dyffr/contracts";
import type { MerkleAttestation, MerkleRepairResult, MerkleTrie, Radix16Node } from "./merkle.types";

type EncodeCborFn = (value: JsonValue) => Uint8Array;

const EMPTY_ROOT = "00000000";
const COUNT_RE = /^(0|[1-9][0-9]*)$/;

interface IndexedEntry {
  readonly key: string;
  readonly hexPath: string;
  readonly leafHash: string;
  readonly entity: JsonObject;
}

function hashDigestPrefix(data: Uint8Array, hasher?: Blake3Hasher): string {
  const bytes = hasher ? hasher(data) : blake3Digest(data, 16);
  return encodeBase64Url(bytes).slice(0, WIRE_PREFIX_CHARS);
}

function hashLeaf(protocolVer: ProtocolVersion, key: string, entity: JsonObject, encodeCbor: EncodeCborFn, hasher?: Blake3Hasher): string {
  const verBytes = new Uint8Array(2);
  new DataView(verBytes.buffer).setUint16(0, protocolVer, false);
  const data = concatBytes([encodeUtf8("dyffr:merkle:v1:leaf:"), verBytes, encodeCbor(key), encodeCbor(entity)]);
  return hashDigestPrefix(data, hasher);
}

function buildRadixNode(prefix: string, entries: readonly IndexedEntry[], encodeCbor: EncodeCborFn, hasher?: Blake3Hasher): Radix16Node {
  if (entries.length === 0) {
    return { prefix, hash: EMPTY_ROOT, count: 0, children: new Array<Radix16Node | null>(16).fill(null), entities: [] };
  }
  const first = entries[0];
  if (entries.length === 1 && first !== undefined) {
    return {
      prefix,
      hash: first.leafHash,
      count: 1,
      children: new Array<Radix16Node | null>(16).fill(null),
      entities: [first.entity],
    };
  }
  if (prefix.length >= 64) {
    const leafHashes = entries.map((e) => e.leafHash);
    const hash = hashDigestPrefix(concatBytes([encodeUtf8("dyffr:merkle:v1:node:"), encodeCbor([prefix, leafHashes])]), hasher);
    return {
      prefix,
      hash,
      count: entries.length,
      children: new Array<Radix16Node | null>(16).fill(null),
      entities: entries.map((e) => e.entity),
    };
  }
  const buckets: IndexedEntry[][] = Array.from({ length: 16 }, () => []);
  const terminal: IndexedEntry[] = [];
  for (const entry of entries) {
    if (entry.hexPath.length <= prefix.length) {
      terminal.push(entry);
      continue;
    }
    const nib = Number.parseInt(entry.hexPath.charAt(prefix.length), 16);
    buckets[nib]?.push(entry);
  }
  const children: (Radix16Node | null)[] = [];
  const childPairs: (readonly [number, string])[] = [];
  const terminalHashes = terminal.map((t) => t.leafHash);
  for (let i = 0; i < 16; i++) {
    const bucket = buckets[i] ?? [];
    if (bucket.length === 0) {
      children.push(null);
      continue;
    }
    const child = buildRadixNode(`${prefix}${i.toString(16)}`, bucket, encodeCbor, hasher);
    children.push(child);
    childPairs.push([i, child.hash]);
  }
  const payload = terminalHashes.length > 0 ? [prefix, childPairs, terminalHashes] : [prefix, childPairs];
  const nodeHash = hashDigestPrefix(concatBytes([encodeUtf8("dyffr:merkle:v1:node:"), encodeCbor(payload)]), hasher);
  return { prefix, hash: nodeHash, count: entries.length, children, entities: terminal.map((t) => t.entity) };
}

function collectNodeEntities(node: Radix16Node): readonly JsonObject[] {
  const out: JsonObject[] = node.entities !== undefined ? [...node.entities] : [];
  for (const child of node.children) {
    if (child !== null) out.push(...collectNodeEntities(child));
  }
  return out;
}

export function parseHaveAttestationCore(raw: string): MerkleAttestation {
  const colonIdx = raw.indexOf(":");
  if (colonIdx <= 0 || raw.indexOf(":", colonIdx + 1) !== -1) {
    throw new DyffrDomainError("MerkleError", "INVALID_ATTESTATION", `Invalid --have attestation "${raw}"`);
  }
  const root = raw.slice(0, colonIdx);
  const countStr = raw.slice(colonIdx + 1);
  if (root.length === 0 || !COUNT_RE.test(countStr)) {
    throw new DyffrDomainError("MerkleError", "INVALID_ATTESTATION", `Invalid --have attestation "${raw}"`);
  }
  return { root, count: Number(countStr) };
}

export function buildMerkleTrieCore(
  protocolVer: ProtocolVersion,
  entities: readonly JsonObject[],
  keyField: string,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): MerkleTrie {
  const entries: IndexedEntry[] = [];
  for (const entity of entities) {
    const keyVal = entity[keyField];
    if (typeof keyVal !== "string" || keyVal.length === 0) {
      throw new DyffrDomainError("MerkleError", "INVALID_ENTITY_KEY", `Merkle entity missing string key "${keyField}"`);
    }
    entries.push({
      key: keyVal,
      hexPath: toHex(encodeUtf8(keyVal)),
      leafHash: hashLeaf(protocolVer, keyVal, entity, encodeCbor, hasher),
      entity,
    });
  }
  const sorted = entries.toSorted((a, b) => compareUtf8(a.key, b.key));
  const head = buildRadixNode("", sorted, encodeCbor, hasher);
  return { protocolVer, root: head.hash, count: head.count, head, keyField };
}

export function computeAttestationCore(
  protocolVer: ProtocolVersion,
  sliceEntities: readonly JsonObject[],
  keyField: string,
  _viewSig: ViewSig | null | undefined,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): MerkleAttestation {
  const trie = buildMerkleTrieCore(protocolVer, sliceEntities, keyField, encodeCbor, hasher);
  return { root: trie.root, count: trie.count };
}

export function verifyHaveAttestationCore(expected: MerkleAttestation, actual: MerkleAttestation): boolean {
  return expected.count === actual.count && expected.root === actual.root;
}

export function extractRepairSubtreeCore(
  trie: MerkleTrie,
  prefix: string,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): MerkleRepairResult {
  const hexPrefix = toHex(encodeUtf8(prefix));
  let curr: Radix16Node | null = trie.head;
  for (const ch of hexPrefix) {
    if (curr === null || curr.children.every((c) => c === null)) break;
    curr = curr.children[Number.parseInt(ch, 16)] ?? null;
  }
  const candidates = curr !== null ? collectNodeEntities(curr) : [];
  const entities = candidates.filter((e) => {
    const k = e[trie.keyField];
    return typeof k === "string" && k.startsWith(prefix);
  });
  const attestation = computeAttestationCore(trie.protocolVer, entities, trie.keyField, null, encodeCbor, hasher);
  return { prefix, entities, attestation };
}

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertRoundTrip } from "../../../scripts/test-invariants";
import {
  DyffrDomainError,
  type JsonValue,
  ViewSigError,
  blake3Digest,
  bytesEqual,
  decodeBase64Url,
  decodeCbor,
  decodeUtf8,
  encodeBase64Url,
  encodeCbor,
  encodeUtf8,
  fromHex,
  isJsonArray,
  isJsonObject,
  normalizeDotPath,
  parseDurationMs,
  parseJsonValue,
  sanitizeJsonValue,
  toHex,
  validateAxisRequest,
} from "../src/index";

function assertBase64UrlVector(item: JsonValue): void {
  if (!isJsonObject(item)) return;
  const hex = item["hex"];
  const encoded = item["encoded"];
  if (typeof hex !== "string" || typeof encoded !== "string") return;
  const bytes = fromHex(hex);
  expect(bytes !== null).toBe(true);
  if (bytes === null) return;
  expect(encodeBase64Url(bytes)).toBe(encoded);
  const decoded = decodeBase64Url(encoded);
  expect(decoded !== null && bytesEqual(decoded, bytes)).toBe(true);
  expect(toHex(bytes)).toBe(hex);
}

describe("@dyffr/contracts primitives", () => {
  test("errors inherit Error and carry domain fields", () => {
    const domainErr = new ViewSigError("CAS_CONFLICT", "stale", { details: { expected: "v1", actual: "v2" } });
    expect(domainErr instanceof Error).toBe(true);
    expect(domainErr instanceof DyffrDomainError).toBe(true);
    expect(domainErr.code).toBe("CAS_CONFLICT");
    expect(domainErr.retryable).toBe(true);
    expect(domainErr.details.expected).toBe("v1");
  });

  test("base64url and hex vectors from core-v1.json", () => {
    const vectorsRaw = readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8");
    const vectors = parseJsonValue(vectorsRaw);
    expect(vectors !== null && isJsonObject(vectors)).toBe(true);
    if (vectors === null || !isJsonObject(vectors)) return;
    const b64List = vectors["base64Url"];
    expect(b64List !== undefined && isJsonArray(b64List)).toBe(true);
    if (b64List === undefined || !isJsonArray(b64List)) return;

    for (const item of b64List) assertBase64UrlVector(item);

    expect(decodeBase64Url("A")).toBe(null);
    expect(decodeBase64Url("ab$d")).toBe(null);
    expect(fromHex("0")).toBe(null);
    expect(fromHex("zz")).toBe(null);
  });

  test("utf8 round-trip and json sanitization", () => {
    assertRoundTrip(encodeUtf8, decodeUtf8, { text: "dyffr-utf8-✓" }.text);
    const parsed = parseJsonValue('{"a":1,"b":[true,null,"x"],"c":{"d":2}}');
    expect(parsed).toStrictEqual({ a: 1, b: [true, null, "x"], c: { d: 2 } });
    expect(parseJsonValue('{"__proto__":{}}')).toBe(null);
    expect(parseJsonValue("{bad json")).toBe(null);
    expect(sanitizeJsonValue(Number.NaN)).toBe(null);
  });

  test("blake3 matches official vectors and multi-chunk determinism", () => {
    const emptyDigest = blake3Digest(new Uint8Array(0), 32);
    expect(toHex(emptyDigest)).toBe("af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262");
    const abcDigest = blake3Digest(encodeUtf8("abc"), 32);
    expect(toHex(abcDigest)).toBe("6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85");

    const big = new Uint8Array(3100);
    for (let i = 0; i < big.length; i++) big[i] = i & 255;
    const h1 = blake3Digest(big, 16);
    const h2 = blake3Digest(big, 16);
    expect(h1.length).toBe(16);
    expect(bytesEqual(h1, h2)).toBe(true);
    big[2500] = (big[2500] ?? 0) ^ 1;
    expect(bytesEqual(h1, blake3Digest(big, 16))).toBe(false);
  });

  test("cbor subnormal float16, negative int bounds, and shared helpers", () => {
    const subnormal = 2 ** -24;
    const enc = encodeCbor(subnormal);
    expect(toHex(enc)).toBe("f90001");
    expect(decodeCbor(enc)).toBe(subnormal);
    expect(toHex(encodeCbor(-0.0))).toBe("00");
    expect(toHex(encodeCbor({ b: 1, aa: 2 }))).toBe("a262616102616201");
    expect(() => encodeCbor(Number.NaN)).toThrow();
    expect(() => decodeCbor(fromHex("3b001fffffffffffff") ?? new Uint8Array())).toThrow();

    expect(parseDurationMs("15s")).toBe(15_000);
    expect(parseDurationMs("bad")).toBe(null);
    expect(normalizeDotPath("/ship/city")).toBe("ship.city");
    expect(() => normalizeDotPath("/items/0", true)).toThrow();
    expect(validateAxisRequest({ baseline: true, merkle: false, wal: false, gate: false }, "query", { ifState: "a:v1" })?.code).toBe(
      "AXIS_VIOLATION",
    );
  });
});

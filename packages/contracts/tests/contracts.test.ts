import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertDomainErrorCode, assertIdempotent, assertProperty, assertRoundTrip } from "../../../scripts/test-invariants";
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
  if (!isJsonObject(item)) throw new TypeError("expected object in base64Url vector list");
  const hex = item["hex"];
  const encoded = item["encoded"];
  if (typeof hex !== "string" || typeof encoded !== "string") throw new TypeError("invalid hex/encoded in vector item");
  const bytes = fromHex(hex);
  if (bytes === null) throw new TypeError(`fromHex failed on ${hex}`);
  expect(encodeBase64Url(bytes)).toBe(encoded);
  const decoded = decodeBase64Url(encoded);
  if (decoded === null) throw new TypeError(`decodeBase64Url failed on ${encoded}`);
  expect(bytesEqual(decoded, bytes)).toBe(true);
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
    if (vectors === null || !isJsonObject(vectors)) throw new TypeError("corrupt core-v1.json");
    const b64List = vectors["base64Url"];
    if (b64List === undefined || !isJsonArray(b64List)) throw new TypeError("missing base64Url vector array");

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

  test("cbor float encodings pick the shortest form and reject non-canonical wire data", async () => {
    const half = encodeCbor(1.5);
    expect(toHex(half)).toBe("f93e00");
    expect(decodeCbor(half)).toBe(1.5);

    const f32 = encodeCbor(1.00048828125);
    expect(toHex(f32)).toBe("fa3f801000");
    expect(decodeCbor(f32)).toBe(1.00048828125);

    const f64 = encodeCbor(0.1);
    expect(toHex(f64).slice(0, 2)).toBe("fb");
    expect(decodeCbor(f64)).toBe(0.1);

    const infErr = await assertDomainErrorCode(() => {
      decodeCbor(fromHex("f97c00") ?? new Uint8Array());
    }, "INVALID_CBOR");
    expect(infErr.message).toBe("Non-canonical float encoding");
    const nanErr = await assertDomainErrorCode(() => {
      decodeCbor(fromHex("f97e00") ?? new Uint8Array());
    }, "INVALID_CBOR");
    expect(nanErr.message).toBe("Non-canonical float encoding");
    const orderErr = await assertDomainErrorCode(() => {
      decodeCbor(fromHex("a2616201616102") ?? new Uint8Array());
    }, "INVALID_CBOR");
    expect(orderErr.message).toBe("Map keys not in strict UTF-8 byte order");
    const majorErr = await assertDomainErrorCode(() => {
      decodeCbor(fromHex("c0") ?? new Uint8Array());
    }, "INVALID_CBOR");
    expect(majorErr.message).toBe("Unsupported CBOR major type 6");
    const simpleErr = await assertDomainErrorCode(() => {
      decodeCbor(fromHex("f3") ?? new Uint8Array());
    }, "INVALID_CBOR");
    expect(simpleErr.message).toBe("Unsupported simple or float value");
  });

  test("property round-trips CBOR, base64url, hex, and blake3 sensitivity", async () => {
    await assertProperty(
      "cbor-b64-blake3",
      101,
      40,
      (rng) => ({
        id: rng.nextString("abcxyz_-", 1, 10),
        count: rng.nextInt(-5000, 5000),
        flag: rng.nextBool(),
        raw: Uint8Array.from({ length: rng.nextInt(0, 96) }, () => rng.nextInt(0, 256)),
      }),
      async (sample) => {
        assertRoundTrip(encodeBase64Url, (s) => decodeBase64Url(s) ?? new Uint8Array(), sample.raw);
        assertRoundTrip(toHex, (h) => fromHex(h) ?? new Uint8Array(), sample.raw);
        const doc = { b: sample.flag, a: sample.count, k: sample.id };
        assertRoundTrip(encodeCbor, decodeCbor, doc);
        const reordered = { k: sample.id, a: sample.count, b: sample.flag };
        expect(toHex(encodeCbor(reordered))).toBe(toHex(encodeCbor(doc)));
        const digest = await assertIdempotent((bytes: Uint8Array) => toHex(blake3Digest(bytes, 16)), sample.raw);
        const mutated = new Uint8Array(Math.max(1, sample.raw.length));
        mutated.set(sample.raw);
        mutated[0] = (mutated[0] ?? 0) ^ 1;
        expect(toHex(blake3Digest(mutated, 16))).not.toBe(digest);
      },
    );
  });
});

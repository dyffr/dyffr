import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { assertDomainErrorCode, assertIdempotent, assertProperty, assertRoundTrip } from "../../../scripts/test-invariants";
import {
  BIN_FORMAT_VERSION,
  DYFI_MAGIC,
  DYFR_MAGIC,
  DyffrDomainError,
  type EntityPolicyIr,
  type ExitCode,
  type JsonObject,
  type JsonValue,
  OUTCOME_TO_EXIT_CODE,
  PROTOCOL_VERSION,
  StoreError,
  type StoreErrorCode,
  type TransportOutcome,
  ViewSigError,
  type ViewSigErrorCode,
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

function assertSchemaShape(schemaObj: JsonObject, ir: JsonObject): string | null {
  const req = schemaObj["required"];
  if (req !== undefined && isJsonArray(req)) {
    for (const key of req) {
      if (typeof key === "string" && !(key in ir)) return `missing required property ${key}`;
    }
  }
  const props = schemaObj["properties"];
  if (props !== undefined && isJsonObject(props)) {
    for (const key of Object.keys(ir)) {
      if (schemaObj["additionalProperties"] === false && !(key in props)) return `unexpected property ${key}`;
    }
    const verSchema = props["version"];
    if (verSchema !== undefined && isJsonObject(verSchema) && "const" in verSchema && ir["version"] !== verSchema["const"]) {
      return "invalid version";
    }
  }
  return null;
}

function assertFieldListPaths(ir: JsonObject): string | null {
  for (const fieldListKey of ["identity", "volatile", "writableVolatile", "secret", "noise", "knownPaths"]) {
    const val = ir[fieldListKey];
    if (val === undefined || !isJsonArray(val)) return `${fieldListKey} must be array`;
    for (const item of val) {
      if (typeof item !== "string" || item.length === 0 || /^\/\w+\/\d+$/.test(item) || /\.\d+(\.|$)/.test(item)) {
        return `invalid field path in ${fieldListKey}`;
      }
    }
  }
  return null;
}

function assertPolicyIrAgainstSchema(schemaObj: JsonObject, ir: JsonObject): string | null {
  const shape = assertSchemaShape(schemaObj, ir);
  if (shape !== null) return shape;
  const paths = assertFieldListPaths(ir);
  if (paths !== null) return paths;
  if (typeof ir["key"] !== "string" || ir["key"].length === 0) return "missing key";
  return null;
}

describe("CONTRACTS-IR-AND-MAPPINGS", () => {
  test("[CONTRACT-001] OUTCOME_TO_EXIT_CODE enforces canonical exit lattice without codes 2 or 3", () => {
    const expected: Readonly<Record<TransportOutcome, ExitCode>> = {
      OK: 0,
      ERROR: 1,
      CONFLICT: 4,
      GATE_TIMEOUT: 5,
      AMBIGUOUS_COMMIT: 6,
    };
    expect(OUTCOME_TO_EXIT_CODE).toStrictEqual(expected);
    const mappedCodes = new Set<number>(Object.values(OUTCOME_TO_EXIT_CODE));
    expect(mappedCodes.has(2)).toBe(false);
    expect(mappedCodes.has(3)).toBe(false);
  });

  test("[CONTRACT-002] ViewSigError codes carry typed metadata without transport exits", () => {
    const viewSigCodes: readonly ViewSigErrorCode[] = [
      "HIDDEN_TARGET",
      "FIELD_MASKED",
      "SCOPE_MISMATCH",
      "CAS_CONFLICT",
      "INVALID_TOKEN",
      "INVALID_VIEWSIG",
      "UNKNOWN_FIELDS_DIGEST",
    ];
    for (const code of viewSigCodes) {
      const err = new ViewSigError(code, `err:${code}`, { details: { expected: "v1", actual: "v2", hint: "refresh" } });
      expect(err instanceof Error).toBe(true);
      expect(err instanceof DyffrDomainError).toBe(true);
      expect(err.name).toBe("ViewSigError");
      expect(err.code).toBe(code);
      expect(err.retryable).toBe(code === "CAS_CONFLICT");
      expect(Object.hasOwn(err, "exitCode")).toBe(false);
      expect(JSON.parse(JSON.stringify({ name: err.name, code: err.code, details: err.details }))).toStrictEqual({
        name: "ViewSigError",
        code,
        details: { expected: "v1", actual: "v2", hint: "refresh" },
      });
    }
  });

  test("[CONTRACT-002] StoreError codes inherit DyffrDomainError with retryable metadata", () => {
    const storeCodes: readonly StoreErrorCode[] = ["CORRUPT_RECORD", "AMBIGUOUS_PREFIX", "LOCK_CONTENTION", "IO_ERROR", "UNSUPPORTED"];
    for (const code of storeCodes) {
      const err = new StoreError(code, `store:${code}`, { retryable: code === "LOCK_CONTENTION" });
      expect(err instanceof Error).toBe(true);
      expect(err instanceof DyffrDomainError).toBe(true);
      expect(err.name).toBe("StoreError");
      expect(err.code).toBe(code);
      expect(err.retryable).toBe(code === "LOCK_CONTENTION");
    }
  });

  test("[CONTRACT-003] DYFR / DYFI binary magic and ProtocolVersion=1 constants match spec", () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(BIN_FORMAT_VERSION).toBe(1);
    expect(DYFR_MAGIC).toBe("DYFR");
    expect(DYFI_MAGIC).toBe("DYFI");
    expect(encodeUtf8(DYFR_MAGIC)).toStrictEqual(new Uint8Array([0x44, 0x59, 0x46, 0x52]));
    expect(encodeUtf8(DYFI_MAGIC)).toStrictEqual(new Uint8Array([0x44, 0x59, 0x46, 0x49]));
  });

  test("[CONTRACT-004] EntityPolicyIr validates deterministically against spec/v1/policy.schema.json", () => {
    const schemaPath = join(import.meta.dir, "../../../spec/v1/policy.schema.json");
    expect(existsSync(schemaPath)).toBe(true);
    const parsedSchema = parseJsonValue(readFileSync(schemaPath, "utf8"));
    expect(parsedSchema !== null && isJsonObject(parsedSchema)).toBe(true);
    if (parsedSchema === null || !isJsonObject(parsedSchema)) return;
    const validIr: EntityPolicyIr = {
      version: 1,
      name: "order",
      key: "id",
      identity: ["id", "tenantId"],
      volatile: ["etaMin"],
      writableVolatile: ["note"],
      secret: ["cardToken"],
      noise: ["reqId"],
      keyedMaps: { items: "sku" },
      knownPaths: ["id", "tenantId", "status", "etaMin", "note", "cardToken", "reqId", "items"],
      isClosedSchema: true,
      priorityRanks: [{ path: "tier", map: { vip: 0, std: 1 }, defaultRank: 2 }],
    };
    const validRaw = parseJsonValue(JSON.stringify(validIr));
    expect(validRaw !== null && isJsonObject(validRaw)).toBe(true);
    if (validRaw !== null && isJsonObject(validRaw)) {
      expect(assertPolicyIrAgainstSchema(parsedSchema, validRaw)).toBeNull();
    }
    const missingKey = parseJsonValue(JSON.stringify({ ...validIr, key: "" }));
    const arrayIndexPath = parseJsonValue(JSON.stringify({ ...validIr, volatile: ["/items/0"] }));
    const unknownClass = parseJsonValue(JSON.stringify({ ...validIr, bogusClass: ["x"] }));
    if (missingKey !== null && isJsonObject(missingKey)) expect(assertPolicyIrAgainstSchema(parsedSchema, missingKey)).not.toBeNull();
    if (arrayIndexPath !== null && isJsonObject(arrayIndexPath)) {
      expect(assertPolicyIrAgainstSchema(parsedSchema, arrayIndexPath)).not.toBeNull();
    }
    if (unknownClass !== null && isJsonObject(unknownClass)) {
      expect(assertPolicyIrAgainstSchema(parsedSchema, unknownClass)).not.toBeNull();
    }
  });
});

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

  test("[ARCH-001] enforces pure-core zero-IO and transport DAG import boundaries", () => {
    const pkgsDir = join(import.meta.dir, "../..");
    const listSrc = (pkg: string): string[] =>
      readdirSync(join(pkgsDir, pkg, "src"), { recursive: true })
        .map((p) => String(p))
        .filter((p) => p.endsWith(".ts"));
    const extractSpecs = (text: string): string[] => [...text.matchAll(/\b(?:from|import)\s+["']([^"']+)["']/g)].map((m) => m[1] ?? "");

    for (const purePkg of ["contracts", "viewsig", "codec", "merkle"]) {
      for (const file of listSrc(purePkg)) {
        const src = readFileSync(join(pkgsDir, purePkg, "src", file), "utf8");
        const specs = extractSpecs(src);
        const badSpec = specs.find((s) => /^(?:node:|bun(?::|$)|fs$|path$|crypto$|child_process$)/.test(s));
        expect(badSpec).toBeUndefined();
        expect(/\b(?:fetch|setTimeout|setInterval)\s*\(/.test(src)).toBe(false);
      }
    }

    const forbiddenForTransport = /^@dyffr\/(?:codec|viewsig|merkle|sdk|store|wal|gate)$/;
    for (const transportPkg of ["cli", "mcp"]) {
      for (const file of listSrc(transportPkg)) {
        const specs = extractSpecs(readFileSync(join(pkgsDir, transportPkg, "src", file), "utf8"));
        expect(specs.some((s) => forbiddenForTransport.test(s))).toBe(false);
      }
    }
    for (const file of listSrc("contracts")) {
      const specs = extractSpecs(readFileSync(join(pkgsDir, "contracts", "src", file), "utf8"));
      expect(specs.some((s) => s.startsWith("@dyffr/"))).toBe(false);
    }
  });
});

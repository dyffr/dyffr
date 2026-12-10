import { describe, expect, test } from "bun:test";
import { matchesDigestPrefix } from "@dyffr/contracts";

describe("@dyffr/contracts digest prefix matching", () => {
  test("[VSIG-005] matchesDigestPrefix supports 8-char wire prefixes against 22-char Base64url digests", () => {
    expect(matchesDigestPrefix("k7m2p9x1", "k7m2p9x1ABCDEF12345678")).toBe(true);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1")).toBe(true);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1ABCDEF12345678")).toBe(true);
  });

  test("[VSIG-005] distinct 22-char digests sharing an 8-char prefix do not match", () => {
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1ZZZZZZ98765432")).toBe(false);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "n8c4q2z0ABCDEF12345678")).toBe(false);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1ABCDEF99999999")).toBe(false);
  });

  test("[VSIG-005] strings shorter than 8 chars or empty never match", () => {
    expect(matchesDigestPrefix("k7m2p9x", "k7m2p9x1ABCDEF12345678")).toBe(false);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x")).toBe(false);
    expect(matchesDigestPrefix("", "k7m2p9x1ABCDEF12345678")).toBe(false);
    expect(matchesDigestPrefix("k7m2p9x1", "")).toBe(false);
    expect(matchesDigestPrefix("k7", "k7")).toBe(true);
    expect(matchesDigestPrefix("k7m2p9x1", "k7m2p9x")).toBe(false);
  });
});

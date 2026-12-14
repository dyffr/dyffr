import { createHmac } from "node:crypto";
import { type CompiledEntityPolicy, type CryptoProvider, type EntityRecord, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";
import { bindEntityPolicy } from "../src/index";

function hmacProvider(key: Uint8Array): CryptoProvider {
  return {
    hmac: (val: string, fieldPath = ""): string => {
      const mac = new Uint8Array(
        createHmac("sha256", key)
          .update(encodeUtf8(`dyffr:v1:${fieldPath}\0${val}`))
          .digest(),
      );
      return `hmac:${encodeBase64Url(mac.subarray(0, 16))}`;
    },
  };
}

export function makeCodecCrypto(keyLabel = "diff-framer-test-key-32-bytes-01"): CryptoProvider {
  return hmacProvider(encodeUtf8(keyLabel));
}

export function makeShopPolicy(): CompiledEntityPolicy<EntityRecord> {
  return bindEntityPolicy(
    "order",
    {
      key: "id",
      volatile: ["etaMin", "updatedAt"],
      noise: ["reqId"],
      secret: ["cardToken"],
      keyedMaps: { items: "sku" },
      priorityRanks: [{ path: "tier", map: { vip: 0, std: 1 }, defaultRank: 2 }],
    },
    ["id", "tier", "status", "ship", "items", "etaMin", "updatedAt", "reqId", "cardToken"],
  );
}

export function makeOrder(id: string, tier: "vip" | "std", status: string, etaMin: number, updatedAt: number): EntityRecord {
  return {
    id,
    tier,
    status,
    ship: `addr-${id}-payload-padding-to-size-window-cleanly`,
    items: [{ sku: `sku-${id}`, qty: 1 }],
    etaMin,
    updatedAt,
    reqId: `req-${id}`,
    cardToken: `sec-${id}`,
  };
}

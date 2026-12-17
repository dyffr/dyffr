#!/usr/bin/env bash
# QA agent-04: Pure-core mutation gate per demo.md §4 checkWritePrecondition throws
# ViewSigError { code: "UNKNOWN_FIELDS_DIGEST", "Cannot invert fieldsTag ..." } instead of the
# documented typed codes FIELD_MASKED / HIDDEN_TARGET, because bindEntityPolicy (the only
# pure-core policy constructor) cannot produce a closed schema (knownPaths silently ignored)
# and the codec therefore always emits d<Fields4> digest tags that @dyffr/viewsig cannot
# invert without an undocumented FieldsRegistry wiring.
# Exit 0 = reproduced. Exit 1 = clean.
set -u
W=/tmp/qa-sessions/landing-qa/world-04
PACK=/tmp/qa-sessions/landing-qa/world/npm-pack
WORK=$(mktemp -d /tmp/lqa-agent04-gate.XXXX)
cd "$WORK"

cat > package.json <<EOF
{
  "name": "repro-gate", "type": "module",
  "dependencies": {
    "@dyffr/codec": "1.0.0", "@dyffr/viewsig": "1.0.0", "@dyffr/contracts": "1.0.0"
  },
  "overrides": {
    "@dyffr/contracts": "file:$PACK/dyffr-contracts.tgz",
    "@dyffr/viewsig": "file:$PACK/dyffr-viewsig.tgz",
    "@dyffr/codec": "file:$PACK/dyffr-codec.tgz"
  }
}
EOF
export XDG_CACHE_HOME="$WORK/xdg-cache" XDG_STATE_HOME="$WORK/xdg-state" DYFFR_QA_DB="$WORK/db" DYFFR_QA_WORLD="$W" TZ=UTC
mkdir -p "$WORK/xdg-cache" "$WORK/xdg-state" "$WORK/db"
bun install --offline >/dev/null 2>&1 || { echo "INSTALL FAILED"; exit 1; }

cat > repro.mjs <<'EOF'
import { createCodec, computeScope, bindEntityPolicy, exportPolicyIr } from "@dyffr/codec";
import { parseToken, assertVisible } from "@dyffr/viewsig";
import { ViewSigError } from "@dyffr/contracts";

let failed = 0;
const check = (name, cond) => { console.log((cond ? "REPRODUCED" : "clean") + ": " + name); if (cond) failed++; };

// Policy built the only pure-core way, with the demo.md §1 field classes incl. knownPaths
const policy = bindEntityPolicy("Order", {
  key: "id", identity: ["customer", "tier"], volatile: ["etaMin", "updatedAt"],
  secret: ["cardToken"], noise: ["reqId"], keyedMaps: { items: "sku" },
  knownPaths: ["cardToken", "customer", "etaMin", "id", "items", "reqId", "status", "tier", "updatedAt"],
});
const ir = exportPolicyIr(policy);
console.log("bindEntityPolicy IR: isClosedSchema =", ir.isClosedSchema, "| knownPaths =", JSON.stringify(ir.knownPaths));
check("bindEntityPolicy silently drops knownPaths and never yields a closed schema", ir.isClosedSchema !== true && Array.isArray(ir.knownPaths) && ir.knownPaths.length === 0);

const codec = createCodec(policy, { crypto: { hmac: (v) => "hmac:x" } });
const e1 = { id: "o1", customer: "alice", tier: "vip", status: "pending", etaMin: 25, updatedAt: 111, cardToken: "t1", items: { "sku-9": { qty: 1 } } };
const scope = computeScope(1, "orders", {}, { principal: "staff-default", scope: "fulfillment" }, codec.schemaHash);
const snap = codec.frame({ scope, prev: null, curr: { state: codec.hashState(1, [e1]), cas: "v1", entities: [e1], upstreamTruncated: false }, view: { fields: ["status"] } });
const tok = parseToken(snap.token);
console.log("frame token:", snap.token, "| fieldsTag:", tok.viewSig.fieldsTag);

// demo.md:359-367 checkWritePrecondition shape: assertVisible(policy, viewSig, { targetKey, requiredFields, inWindow })
// Doc (:367): "Throws typed ViewSigError { code: "HIDDEN_TARGET" | "FIELD_MASKED" }"
let got = null;
try {
  assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true }); // customer NOT in fields -> FIELD_MASKED per docs
} catch (e) { got = e; }
console.log("assertVisible(requiredFields=[customer]) threw:", got?.constructor.name, "code:", got?.code, "|", got?.message);
check("FIELD_MASKED promised (demo.md:367, architecture.md:82) but got UNKNOWN_FIELDS_DIGEST",
  got instanceof ViewSigError && got.code === "UNKNOWN_FIELDS_DIGEST");

let got2 = null;
try {
  assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true }); // status IS in fields -> should pass
} catch (e) { got2 = e; }
console.log("assertVisible(requiredFields=[status]) threw:", got2?.constructor.name, "code:", got2?.code);
check("even the UNMASKED required field is rejected with UNKNOWN_FIELDS_DIGEST (gate unusable)", got2 instanceof ViewSigError && got2.code === "UNKNOWN_FIELDS_DIGEST");

process.exit(failed >= 2 ? 0 : 1);
EOF
bun repro.mjs
RC=$?
echo "repro exit: $RC (0 = reproduced)"
exit $RC

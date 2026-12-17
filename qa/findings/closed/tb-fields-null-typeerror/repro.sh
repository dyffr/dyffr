#!/usr/bin/env bash
# tb-fields-null-typeerror: @dyffr/codec's canTryUnchanged accepts view.fields === null but
# tryFrameUnchanged crashes with an unguarded TypeError ("null is not an object evaluating
# 'fields.length'") instead of a typed CodecError. JS consumers passing null (a common JS
# idiom) hit a raw crash; the gate and the core disagree on null handling.
set -u
set -a; source /home/z/my-project/qa-sessions/sdk-01-tarball-consumer-abuse/agents/01/env.sh; set +a
cd /home/z/my-project/qa-sessions/sdk-01-tarball-consumer-abuse/agents/01/work || exit 2

out=$(bun -e '
import { bindEntityPolicy, createCodec } from "@dyffr/codec";
const policy = bindEntityPolicy("Order", { key: "id", volatile: ["etaMin"] } as never);
const codec = createCodec(policy as never, { crypto: { hmac: (v) => "hmac:" + v } });
const ents = [{ id: "a", etaMin: 1 }];
const state = codec.hashState(1, ents);
const since = { scope: "SC", state, cas: "v1", viewSig: null };
console.error("gate:", codec.canTryUnchanged({ scope: "SC", since, view: { fields: null } }));
const r = codec.tryFrameUnchanged({ scope: "SC", since, currState: state, currCas: "v1", view: { fields: null } });
console.log("result:", r ? String(r.text) : "null");
' 2>&1)
echo "$out" | head -8

if echo "$out" | grep -qiE "TypeError|null is not an object"; then
  echo "BUG REPRODUCED: view.fields:null crashes codec with raw TypeError instead of typed error"
  exit 0
fi
echo "NOT REPRODUCED"
exit 1

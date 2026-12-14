# --format json (pi_render) exposes the deterministic HMAC digest for secret fields instead of a Masked value

**Severity:** minor
**Area:** shop CLI — field-class pipeline for `--format json`

## DOC PREMISE
- `dyffr.architecture.md:60` (P1 field-class table) — row `secret`: $\pi_{\text{sync}}$ = HMAC, $\pi_{\text{render}}$ = **Masked**.
- `dyffr.architecture.md:67` — "$\pi_{\text{render}}$: **Feeds human/JSON output** so operators retain `volatile` and `noise` debugging fields." (JSON output is a $\pi_{\text{render}}$ product, so `secret` class must be Masked there.)
- `dyffr.architecture.md:68` — "standard format is `"hmac:" + Base64url_16(...)`" — i.e. the HMAC form belongs to $\pi_{\text{sync}}$/cache, not the render pipeline.

## OBSERVED
```
$ shop orders --format human   (pipe)  -> cardToken column shows [REDACTED]   (correct masking)
$ shop orders --format json            -> "cardToken":"hmac:sFU4_9WP7PEv1WMDSB6iGQ"
```
The JSON render path emits the same deterministic `hmac:<base64url16>` digest that compact $\pi_{\text{sync}}$ frames carry, instead of a masked placeholder. The two render pipelines disagree (`human` masks, `json` doesn't), so the class-table contract "Masked in $\pi_{\text{render}}$" is violated on the JSON branch. No plaintext leak was found anywhere (cache/state/stdout scans for the canary and all 20 seed tokens came back clean), so this is a contract/consistency violation, not a secret disclosure — but it does expose an offline-verifiable digest (dictionary attack against guessed card tokens) on a path the docs designate as Masked.

## IMPACT
Low-moderate: weakens the documented secret-class invariant and gives operators/LLMs a stable cross-invocation correlatable identifier for the same secret on the render path.

## REPRO
`repro.sh` in this directory (exits 0 = bug reproduced).

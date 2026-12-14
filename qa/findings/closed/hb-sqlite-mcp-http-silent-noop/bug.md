# stateful-sqlite `mcp --http` is a silent noop; binary exits 0 on stdin EOF

**Severity:** major (harness / shipped-binary contract)
**Surface:** stateful-sqlite compiled binary, `qa/bin/world-seed.ts` `startMcpHttpReplicas`
**Found by:** orchestrator during SDK sweep session setup (2026-12-12)

## Expectation
- `qa/qa-map.json` mission `e2e-sqlite-zero-polyfill` lists surface `stateful-sqlite-mcp-http`;
  `qa/bin/world-seed.ts` `startMcpHttpReplicas()` spawns `stateful-sqlite mcp --http --port <p>`
  twice and waits for the port, intending to populate `endpoints.json` `sqlite_http_urls`.

## Actual
1. The `stateful-sqlite` binary accepts `mcp --http --port N` but **never binds the port** —
   it silently serves stdio MCP only (answers a stdio `initialize` on stdin with
   `serverInfo: stateful-sqlite` while the HTTP port stays closed; `curl` gets connection refused).
2. When stdin reaches EOF (`/dev/null`, Bun.spawn default `stdin: "ignore"`), the binary
   **exits 0 with empty stdout/stderr** — no error, no message.
3. With a held-open pipe on stdin, it hangs forever waiting on the stdio loop, never binding HTTP.

## Consequence for the harness
`qa/runner.ts` sessions are flaky: `startMcpHttpReplicas` either throws
`mcp http exited early (0)` (stdin EOF path, ~deterministic) or blocks in `waitPort` until the
5 s deadline (open-stdin path). `endpoints.json` `sqlite_http_urls` can never be populated
by this binary, so the documented `stateful-sqlite-mcp-http` surface is untestable as shipped.

## Evidence (manual, no source read)
```
$ ./bin/stateful-sqlite mcp --http --port 18801 ... < /dev/null   # exits 0, no output
$ (sleep 30 | ./bin/stateful-sqlite mcp --http --port 18808 ...) &  # alive, port never binds
$ printf '<stdio initialize>\n' | ./bin/stateful-sqlite mcp --http --port 18809
  -> answers stdio initialize over stdout; port 18809 still refused
$ echo '' | ./bin/stateful-sqlite --help   # works (drains stdin before dispatch)
```

## Minimal fix directions
- Either implement HTTP transport in `stateful-sqlite`'s mcp mode, or remove the
  `stateful-sqlite-mcp-http` surface from the QA map and stop spawning sqlite HTTP replicas.
- The compiled binaries should not exit 0 silently on stdin EOF when an explicit
  `mcp --http` was requested; print a diagnostic and exit non-zero.

## Repro
Run `repro.sh` in this directory (exits 0 when the bug is reproduced).

# pkg-cli-tty-ansi-never-emitted — `@dyffr/cli` TTY "ANSI table" renderer contains zero ANSI logic; human output is always plain text

## (a) Doc/spec expectation

`dyffr.architecture.md` §5.1 ("CLI Adapter", line 222) promises ANSI-decorated tables on a TTY:

> **TTY Auto-Switch:** `isatty(stdout) == true` defaults to `--format human` rendered from $\pi_{\text{render}}$ (**ANSI tables** retaining `volatile` and `noise`). Headless pipes force `--format compact` rendered from $\pi_{\text{sync}}$ with zero ANSI.

`dyffr.demo.md` §1 (line 89) repeats it: "**Human in Terminal (`isatty == true`)**: Renders $\pi_{\text{render}}$ ..." with the ANSI table as the documented TTY output.

## (b) Actual observed behavior

TTY mode (`isTty: true`) renders the correct human table **with zero ANSI escape bytes** — identical (modulo columns) to piped plain text. The shipped renderer contains no ANSI code paths at all:

```
$ cat -A /tmp/qa2b/tty.txt      # serveCli(app, { argv: ['nodes'], isTty: true }) stdout
 ID    STATUS    TEMPC  TRACEID $
 n-01  degraded  88     req_a81f$
exit 0$
```

No `\x1b` bytes anywhere in the frame. Byte-level proof on the shipped artifact and renderer:

```
$ bun -e "import { renderHumanTable } from '@dyffr/cli'; console.log(JSON.stringify(renderHumanTable([{id:'n-01',status:'degraded'}], ['id','status'])));"
" ID    STATUS  \n n-01  degraded"

$ grep -c $'\x1b' node_modules/@dyffr/cli/dist/render.core.js
0
$ grep -rn "u001b\|\\x1b\|\\033" node_modules/@dyffr/cli/dist/*.js
(no output — zero ANSI escape logic in the entire published @dyffr/cli dist)
```

The π_render half of the promise holds (volatile `tempC` and `noise` `traceId` are retained in the TTY table), but an integrator keying UI behavior off ANSI styling — or an agent using escape sequences as a TTY-marker — gets byte-identical plain text on TTY and pipe (the pipe still emits compact frames, so only the human mode is affected).

## (c) Severity

**minor** — TTY consumers receive a plain table instead of the documented ANSI-styled one; the published CLI cannot emit ANSI in any mode.

## (d) Minimal explanation

`renderHumanTable`/`render.core.ts` implements only fixed-width column padding; no color/escape emission exists in the shipped `@dyffr/cli` dist, contradicting the documented "ANSI tables" TTY contract.

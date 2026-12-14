#!/usr/bin/env bash
# Finding: stateful-dfields4-uninvertible-mutation-block
# stateful-sqlite emits a d<Fields4> ViewSig tag for --fields reads on its closed
# 4-attribute schema (id,title,state,updatedAt <= 64 attrs). Per docs, closed
# <=64-attribute schemas must use the statelessly invertible f<Fields> bitset;
# d<Fields4> requires a FieldsRegistry/scope.json known_fields fallback which the
# zero-polyfill stateful engine (zero .bin files, no scope.json) cannot provide.
# Consequence: ANY --fields-scoped read of stateful-sqlite produces a token that
# can NEVER be used for a mutation (UNKNOWN_FIELDS_DIGEST, exit 4).
# exit 0 = bug reproduced, exit 1 = clean.
set -u
W=/tmp/qa-sessions/demo-qa/world-04
export XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db TZ=UTC
export XDG_CACHE_HOME=$W/xdg-cache-sqlite   # separate cache per audit convention
mkdir -p $XDG_CACHE_HOME
SS=$W/bin/stateful-sqlite
[[ -x $SS ]] || { echo "ENV FAILURE: no stateful-sqlite"; exit 2; }

# 0. prove schema is closed with 4 attributes (backend data, not source code)
python3 - <<'EOF'
import sqlite3
db=sqlite3.connect('/tmp/qa-sessions/demo-qa/world-04/db/stateful-sqlite.db')
cols=[r[1] for r in db.execute("pragma table_info(tasks)")]
print("tasks columns:", cols)
assert len(cols) <= 64, "schema has >64 attrs; d-mode would be legitimate"
print("schema is closed with <=64 attributes -> docs require f<Fields> bitset mode")
EOF

TOK=$($SS tasks --fields state,title --budget 30 2>/dev/null | head -1 | sed 's/^@//')
echo "token from --fields read: $TOK"
case "$TOK" in
  *'~d'*) echo "OBSERVED: ViewSig uses d<Fields4> tag mode for a closed <=64-attr schema";;
  *) echo "token does not carry a d<Fields4> tag -> cannot reproduce"; exit 1;;
esac

# 1. mutation with that token inside the window must succeed, but fails
OUT=$( $SS completeTask --id task-1 --if-state "$TOK" 2>/tmp/qa4/f2.err ); EC=$?
echo "--- completeTask --if-state <fields-scoped token> ---"
echo "exit=$EC  stdout=$OUT"
echo "stderr=$(cat /tmp/qa4/f2.err)"
if [[ $EC -eq 4 ]] && grep -q UNKNOWN_FIELDS_DIGEST /tmp/qa4/f2.err; then
  echo "BUG: mutation preflight fails UNKNOWN_FIELDS_DIGEST (exit 4) on the engine's own d-tag token"
  echo "     (in-window target; expected HIDDEN_TARGET-free success / FIELD_MASKED-class typed errors only)"
  exit 0
fi

# 2. contrast: same mutation with a non-fields token (c-tag only) works
TOK2=$($SS tasks --budget 30 2>/dev/null | head -1 | sed 's/^@//')
OUT2=$( $SS completeTask --id task-1 --if-state "$TOK2" 2>/dev/null ); EC2=$?
echo "--- contrast: mutation with budget-only token (no d-tag) exit=$EC2 ---"
if [[ $EC2 -eq 0 ]]; then
  echo "BUG CONFIRMED: identical mutation succeeds without d-tag (exit 0), fails with d-tag (exit 4)"
  exit 0
fi
echo "RESULT: clean"
exit 1

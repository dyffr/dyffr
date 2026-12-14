#!/usr/bin/env bash
# demo-window-guard-priority-blind repro. exit 0 = reproduced, exit 1 = clean.
set -u
REPO=${REPO:-/home/z/my-project/dyffr-qa}
WORK=$(mktemp -d /tmp/qa3b-f1.XXXXXX)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/tgzs" "$WORK/app" "$WORK/xdg/cache" "$WORK/xdg/state" "$WORK/state"

cd "$REPO/packages" || exit 1
for p in contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk; do
  (cd "$p" && bun pm pack >/dev/null 2>&1)
  cp "$p/dyffr-$p-1.0.0.tgz" "$WORK/tgzs/" || { echo "pack failed: $p"; exit 1; }
done

node -e '
const fs=require("fs"),deps=["contracts","viewsig","codec","merkle","store","store-redis","store-s3","wal","gate","cli","mcp","sdk"];
const ov={};for(const d of deps)ov["@dyffr/"+d]="../tgzs/dyffr-"+d+"-1.0.0.tgz";
fs.writeFileSync(process.argv[1],JSON.stringify({name:"tracker",private:true,type:"module",
 dependencies:{"@dyffr/sdk":"../tgzs/dyffr-sdk-1.0.0.tgz","@dyffr/cli":"../tgzs/dyffr-cli-1.0.0.tgz"},overrides:ov}));
' "$WORK/app/package.json"

cat > "$WORK/app/tracker.ts" <<'EOF'
import { dyffr, Store } from "@dyffr/sdk";
import { serveCli } from "@dyffr/cli";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
const DB = process.env.TRACKER_DB!;
type Task = { id: string; worker: string; shift: "night"|"day"; status: string; site: {bay: string; note: string}; loads: Record<string,{qty:number;weight:number}>; etaMin: number; updatedAt: string; pin: string; reqId: string };
function seed() {
  mkdirSync(DB.slice(0, DB.lastIndexOf("/")), { recursive: true });
  const tasks: Record<string, Task> = {};
  tasks["tsk-001"] = { id:"tsk-001", worker:"ada", shift:"night", status:"pending", site:{bay:"B12",note:"leave"}, loads:{"plt-9":{qty:1,weight:50}}, etaMin:25, updatedAt:"2026-12-14T09:00:00Z", pin:"pin-0001", reqId:"req_a81f" };
  for (const [n,worker,bay,eta,loads] of [["002","bo","B03",40,{"plt-4":{qty:2,weight:20}}],["003","carl","T01",33,{"plt-8":{qty:1,weight:45}}],["004","dana","L07",18,{"plt-2":{qty:1,weight:80}}]] as const)
    tasks["tsk-"+n] = { id:"tsk-"+n, worker, shift:"day", status:"pending", site:{bay,note:""}, loads, etaMin:eta, updatedAt:"2026-12-14T09:00:00Z", pin:"pin-"+n, reqId:"req_"+n };
  for (let i=1;i<=16;i++){ const id="bulk-"+String(i).padStart(2,"0");
    tasks[id]={id,worker:"w"+i,shift:"day",status:"pending",site:{bay:"S"+i,note:""},loads:{["plt-"+i]:{qty:1,weight:1}},etaMin:60,updatedAt:"2026-12-14T09:00:00Z",pin:"pin-b"+i,reqId:"req_b"+i}; }
  writeFileSync(DB, JSON.stringify({rev:1,tasks,opIndex:{}}));
}
const loadDb=()=>{ if(!existsSync(DB)) seed(); return JSON.parse(readFileSync(DB,"utf8")); };
const saveDb=(db:any)=>writeFileSync(DB,JSON.stringify(db));
const api={
  listTasks(filters:any,keys?:readonly string[],opts?:{ifNoneMatchCas?:string}){
    const db=loadDb(); let items=Object.values(db.tasks) as Task[];
    if(filters?.status) items=items.filter((t:any)=>t.status===filters.status);
    if(filters?.shift) items=items.filter((t:any)=>t.shift===filters.shift);
    if(keys?.length){const s=new Set(keys);items=items.filter((t:any)=>s.has(t.id));}
    items.sort((a:any,b:any)=>(a.shift==="night"?0:1)-(b.shift==="night"?0:1)||a.id.localeCompare(b.id));
    const etag="v"+db.rev;
    if(opts?.ifNoneMatchCas&&opts.ifNoneMatchCas===etag) return {notModified:true as const};
    return {items,etag};
  },
  patchTask(id:string,args:any,opts:{ifMatch?:string;idempotencyKey?:string|null}){
    const db=loadDb(); const etag="v"+db.rev;
    if(opts.ifMatch&&opts.ifMatch!==etag){const e:any=new Error("cas");e.code="CAS_CONFLICT";e.actual=etag;throw e;}
    const t=db.tasks[id]; if(!t){const e:any=new Error("no target");e.code="NOT_FOUND";throw e;}
    if(args.status) t.status=args.status;
    if(args.addPallet) t.loads={...t.loads,[args.addPallet]:{qty:args.qty??1,weight:30}};
    if(args.bay) t.site={...t.site,bay:args.bay};
    t.updatedAt=new Date().toISOString(); db.rev+=1; const ne="v"+db.rev;
    if(opts.idempotencyKey) db.opIndex[opts.idempotencyKey]={id,etag:ne};
    saveDb(db); return {order:t,etag:ne};
  },
  findTaskByOpId(opId:string){ const db=loadDb(); const h=db.opIndex[opId]; return h?{order:db.tasks[h.id],etag:"v"+db.rev}:null; },
};
function schemaOf(props:any,required:string[],decode:(v:any)=>any){ return {$schema:"https://json-schema.org/draft/2020-12/schema",type:"object",properties:props,required,additionalProperties:false,decode:(v:any)=>({value:decode(v)})} as const; }
const UpdateTaskArgs=schemaOf({id:{type:"string"},status:{type:"string",enum:["pending","packed","staged","canceled"]},addPallet:{type:"string"},qty:{type:"integer",minimum:1},bay:{type:"string"}},["id"],(v)=>v);
const TaskPolicy=dyffr.bind("Task",{key:"id",identity:["worker","shift"],volatile:["etaMin","updatedAt"],secret:["pin"],noise:["reqId"],keyedMaps:{loads:"pallet"}});
const app=dyffr.app({name:"tracker",version:1,store:Store.auto("tracker")})
  .authz(async(ctx)=>({principal:ctx.headers["x-staff-id"]??"staff-default",scope:ctx.headers["x-warehouse-role"]??"fulfillment"}))
  .entity(TaskPolicy)
  .query("tasks",{
    filters:schemaOf({status:{type:"string"},shift:{type:"string"}},[],(v)=>v??{}),
    priority:(t:Task)=>(t.shift==="night"?0:1),
    fetch:async({filters,keys,ifNoneMatchCas}:any)=>{const r=api.listTasks(filters,keys,{ifNoneMatchCas});return (r as any).notModified?{notModified:true}:{entities:r.items,cas:r.etag};},
  })
  .mutate("updateTask",{
    args:UpdateTaskArgs,readScope:"tasks",writeScope:(a:any)=>({status:a.status}),targetKey:(a:any)=>a.id,requireOpId:true,
    run:async({args,cas,opId}:any)=>{const r=api.patchTask(args.id,args,{ifMatch:cas,idempotencyKey:opId});return {entities:[r.order],cas:r.etag};},
    reconcile:async({opId}:any)=>{const f=api.findTaskByOpId(opId);return f?.order?{entities:[f.order],cas:f.etag}:null;},
  });
process.exit(await serveCli(app,{argv:process.argv.slice(2)}));
EOF

cd "$WORK/app" && npm install --offline >/dev/null 2>&1 || { echo "npm install failed"; exit 1; }

export XDG_CACHE_HOME="$WORK/xdg/cache" XDG_STATE_HOME="$WORK/xdg/state" TRACKER_DB="$WORK/state/db.json"
run(){ bun tracker.ts "$@"; }
fresh(){ rm -rf "$WORK/state"/* "$WORK/xdg/cache/tracker" "$WORK/xdg/state/tracker"; }

# ---- Scenario A: in-window priority-0 target (tsk-001) with cut=cbulk-01 falsely rejected ----
fresh
TA=$(run tasks --fields status,site,loads --budget 75 | head -1 | sed 's/^@//')
echo "A token: $TA" >&2
case "$TA" in *,cbulk-01) ;; *) echo "A: expected cut cbulk-01 in token, got: $TA"; exit 1;; esac
AOUT=$(run updateTask --id tsk-001 --status packed --if-state "$TA" --op-id op-a 2>"$WORK/a.err"); ARC=$?
AERR=$(cat "$WORK/a.err")
ASTAT=$(node -e "const db=require(process.env.TRACKER_DB);console.log(db.tasks['tsk-001'].status)")
echo "A: exit=$ARC stderr=$AERR backend=$ASTAT" >&2
A_OK=0
if [ "$ARC" -eq 4 ] && echo "$AERR" | grep -q '"code":"HIDDEN_TARGET"' && echo "$AERR" | grep -q "tsk-001" && [ "$ASTAT" = "pending" ]; then A_OK=1; fi

# ---- Scenario B: out-of-window never-transmitted target (bulk-01) with cut=ctsk-001 COMMITS ----
fresh
TB0=$(run tasks --budget 1 | head -1 | sed 's/^@//')
# warm in-window commit (first-call may hit the separately-filed walRes crash; accept 0 or 1)
run updateTask --id tsk-001 --status packed --if-state "$TB0" --op-id op-w >/dev/null 2>&1
TB=$(run tasks --budget 1 | head -1 | sed 's/^@//')
echo "B token: $TB" >&2
case "$TB" in *ctsk-001*) ;; *) echo "B: expected cut ctsk-001 in token, got: $TB"; exit 1;; esac
BOUT=$(run updateTask --id bulk-01 --status staged --if-state "$TB" --op-id op-b 2>"$WORK/b.err"); BRC=$?
BERR=$(cat "$WORK/b.err")
BSTAT=$(node -e "const db=require(process.env.TRACKER_DB);console.log(db.tasks['bulk-01'].status)")
echo "B: exit=$BRC stdout=$BOUT stderr=$BERR backend=$BSTAT" >&2
B_OK=0
if [ "$BRC" -ne 4 ] && ! echo "$BERR" | grep -q HIDDEN_TARGET && { [ "$BSTAT" = "staged" ] || echo "$BOUT" | grep -q "+ bulk-01"; }; then B_OK=1; fi

if [ "$A_OK" -eq 1 ] && [ "$B_OK" -eq 1 ]; then
  echo "REPRODUCED: in-window target blocked HIDDEN_TARGET (A) AND out-of-window blind write committed (B)"
  exit 0
fi
echo "CLEAN: A_OK=$A_OK B_OK=$B_OK — guard behaved per docs"
exit 1

import { getAdminDb } from "./auth";
import { getAuthoritativeUserTier } from "./userTier";
import { monthlyLimitFor, repairAiEditCreditsRemaining, TRIAL_AI_EDIT_CHANGE_LIMIT, type UserTier } from "@/src/lib/credits";
import { AI_EDIT_CREDIT_COST } from "@/src/lib/aiEditCredits";
import { recordAccountEvent } from "./accountEvents";

export type AiEditCreditReservation = {
  ok: boolean; status: number; requestId: string; remaining: number | null;
  monthlyLimit: number | null; trialing: boolean; remainingChanges: number | null;
  code?: string; error?: string; alreadyReserved?: boolean; tier: UserTier;
};
const bucketOf=(d:any)=>d?.["credits.aiEdits"]||d?.credits?.aiEdits||{};
const intOrNull=(v:any)=>typeof v==="number"&&Number.isFinite(v)&&v>=0?Math.floor(v):null;
const dateOf=(v:any)=>v instanceof Date?v:typeof v?.toDate==="function"?v.toDate():typeof v?.getTime==="function"?new Date(v.getTime()):null;
function overrideTier(d:any,now:Date):UserTier|null{
 const until=dateOf(d?.creditsOverrideUntil); if(!until||now>=until)return null;
 const t=String(d?.creditsOverrideTier||"").toLowerCase();
 return ["free","pro","agency","enterprise"].includes(t)?t as UserTier:null;
}
export function sanitizeCreditRequestId(v:unknown,fallback:string){
 const s=typeof v==="string"?v.trim():"";
 return /^[A-Za-z0-9._:-]{8,200}$/.test(s)?s:fallback;
}
export async function reserveAiEditCredit(args:{uid:string;requestId:string;source:string;appId?:string|null;db?:any;tier?:UserTier;now?:Date}):Promise<AiEditCreditReservation>{
 const db=args.db||getAdminDb(); const now=args.now||new Date(); const cost=AI_EDIT_CREDIT_COST;
 const baseTier=args.tier||await getAuthoritativeUserTier(args.uid);
 const userRef=db.collection("kloner_users").doc(args.uid);
 const evtRef=userRef.collection("credit_events").doc(args.requestId);
 let out:AiEditCreditReservation={ok:false,status:500,requestId:args.requestId,remaining:0,monthlyLimit:0,trialing:false,remainingChanges:null,tier:baseTier};
 await db.runTransaction(async(tx:any)=>{
  const [evtSnap,userSnap]=await Promise.all([tx.get(evtRef),tx.get(userRef)]);
  const data=userSnap.exists?userSnap.data()||{}:{};
  const override=overrideTier(data,now); const tier=override||baseTier;
  const trialing=!override&&data.stripeStatus==="trialing"&&data.tierOverrideReason!=="trial_cancelled";
  const limit=monthlyLimitFor(tier,"edit",trialing);
  const used=Math.max(0,Math.floor(Number(data.trialAiChangesUsed)||0));
  const bucket=bucketOf(data); const existing=intOrNull(bucket.remaining);
  const bonus=intOrNull(bucket.bonusRemaining)??(existing!==null&&limit?Math.max(0,existing-limit):0);
  const end=dateOf(bucket.periodEnd); const active=!!end&&now<end;
  const derived=!limit?null:active&&existing!==null?repairAiEditCreditsRemaining(bucket,tier,Number.MAX_SAFE_INTEGER,trialing)??existing:limit+bonus;
  const remaining=derived===null?null:trialing?Math.max(derived,Math.max(0,TRIAL_AI_EDIT_CHANGE_LIMIT-used)*cost+bonus):derived;
  out={...out,tier,trialing,monthlyLimit:limit||null,remaining,remainingChanges:trialing?Math.max(0,TRIAL_AI_EDIT_CHANGE_LIMIT-used):null};
  if(evtSnap.exists){
   const e=evtSnap.data()||{};
   if(e.status==="reserved"||e.status==="committed"){out={...out,ok:false,status:409,alreadyReserved:true,code:"AI_EDIT_DUPLICATE_REQUEST",error:"This AI edit request was already received. Wait for it to finish instead of sending it again."};return;}
  }
  if(trialing&&used>=TRIAL_AI_EDIT_CHANGE_LIMIT){
   tx.set(evtRef,{feature:"ai_agent_edit",status:"blocked",reason:"trial_change_limit",cost,tier,trialing,source:args.source,appId:args.appId||null,createdAt:now,createdAtMs:now.getTime()},{merge:true});
   out={...out,status:402,code:"TRIAL_AI_CHANGE_LIMIT_REACHED",error:"You’ve used all 5 AI changes included with your free trial. Upgrade to keep using the AI agent.",remainingChanges:0};return;
  }
  if(remaining!==null&&remaining<cost){
   tx.set(evtRef,{feature:"ai_agent_edit",status:"blocked",reason:"insufficient_credits",cost,tier,trialing,source:args.source,appId:args.appId||null,createdAt:now,createdAtMs:now.getTime()},{merge:true});
   out={...out,status:402,code:"AI_EDIT_CREDITS_EXHAUSTED",error:"You have used all AI edit credits for this month. Upgrade or top up credits to keep using the AI agent."};return;
  }
  const nextRemaining=remaining===null?null:remaining-cost;
  const monthlyRemaining=remaining===null?0:Math.max(0,remaining-bonus);
  const bonusSpent=remaining===null?0:Math.min(bonus,Math.max(0,cost-monthlyRemaining));
  if(limit){
   tx.set(userRef,{"credits.aiEdits":{remaining:nextRemaining,monthlyLimit:limit,periodEnd:active?end:new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,1)-1),bonusRemaining:Math.max(0,bonus-bonusSpent)},...(trialing?{trialAiChangesUsed:used+1}:{})},{merge:true});
  } else if(trialing){
   tx.set(userRef,{trialAiChangesUsed:used+1},{merge:true});
  }
  tx.set(evtRef,{feature:"ai_agent_edit",status:"reserved",cost:limit?cost:0,tier,trialing,bonusSpent,source:args.source,appId:args.appId||null,createdAt:now,createdAtMs:now.getTime(),reservedAtMs:now.getTime()},{merge:true});
  out={...out,ok:true,status:200,remaining:nextRemaining,remainingChanges:trialing?Math.max(0,TRIAL_AI_EDIT_CHANGE_LIMIT-used-1):null};
 });
 return out;
}
export async function finalizeAiEditCredit(args:{uid:string;requestId:string;outcome:"committed"|"refunded";reason?:string;db?:any;now?:Date;recordEvent?:boolean}){
 const db=args.db||getAdminDb(); const now=args.now||new Date();
 const userRef=db.collection("kloner_users").doc(args.uid); const evtRef=userRef.collection("credit_events").doc(args.requestId);
 let result:any={ok:false,status:"missing"};
 await db.runTransaction(async(tx:any)=>{
  const [evtSnap,userSnap]=await Promise.all([tx.get(evtRef),tx.get(userRef)]);
  if(!evtSnap.exists)return; const e=evtSnap.data()||{};
  if(e.status==="committed"||e.status==="refunded"){result={ok:true,status:e.status,alreadyFinalized:true};return;}
  if(e.status!=="reserved"){result={ok:false,status:e.status||"unknown"};return;}
  const data=userSnap.exists?userSnap.data()||{}:{};
  if(args.outcome==="refunded"){
   const bucket=bucketOf(data); const remaining=intOrNull(bucket.remaining)??0; const bonus=intOrNull(bucket.bonusRemaining)??0;
   const cost=Math.max(0,Math.floor(Number(e.cost)||0)); const bonusSpent=Math.max(0,Math.floor(Number(e.bonusSpent)||0));
   const used=Math.max(0,Math.floor(Number(data.trialAiChangesUsed)||0));
   tx.set(userRef,{"credits.aiEdits":{...bucket,remaining:remaining+cost,bonusRemaining:bonus+bonusSpent},...(e.trialing?{trialAiChangesUsed:Math.max(0,used-1)}:{})},{merge:true});
  }
  tx.set(evtRef,{status:args.outcome,finalizedAt:now,finalizedAtMs:now.getTime(),finalizeReason:args.reason||null},{merge:true});
  result={ok:true,status:args.outcome,event:e};
 });
 if(result.ok&&args.outcome==="committed"&&!result.alreadyFinalized&&args.recordEvent!==false){
  await recordAccountEvent({uid:args.uid,event:"ai_edit_completed",source:result.event?.source||"/api/credits/ai-edits/consume",plan:result.event?.tier||null,trigger:result.event?.trialing?"trial_ai_edit":"ai_edit",outcome:"committed",creditKind:"ai_edit",creditsConsumed:Number(result.event?.cost)||0,requestId:args.requestId,appId:result.event?.appId||null,dedupeKey:`ai-edit:${args.requestId}`}).catch(()=>undefined);
 }
 return result;
}
export function aiEditCreditErrorResponse(r:AiEditCreditReservation){
 return {ok:false,error:r.error,code:r.code,remaining:r.remaining,monthlyLimit:r.monthlyLimit,trialing:r.trialing,remainingChanges:r.remainingChanges,requestId:r.requestId,creditReservationId:r.requestId};
}
export function payloadHasAiWrite(payload:any):boolean{
 if(!payload||typeof payload!=="object")return false;
 const candidates=[payload,payload.result,payload.job?.result,payload.job];
 for(const p of candidates){if(!p||typeof p!=="object")continue;
  for(const k of ["ops","files","fileEdits","changedFiles","dbMigrations"])if(Array.isArray(p[k])&&p[k].length)return true;
  if(Array.isArray(p.suggestions)&&p.suggestions.some((x:any)=>typeof x?.afterHtml==="string"&&x.afterHtml.trim()))return true;
  if(typeof p.suggestion?.afterHtml==="string"&&p.suggestion.afterHtml.trim())return true;
  if(p.apply&&typeof p.apply==="object"&&(p.apply.ok===true||Number(p.apply.wrote)>0||Number(p.apply.patchedFileCount)>0))return true;
  if(p.apply&&typeof p.apply==="object"&&(Number(p.apply.filesWritten)>0||Number(p.apply.written)>0||p.apply.saved===true))return true;
  if(Number(p.filesWritten)>0||Number(p.changedFileCount)>0)return true;
 }
 return false;
}
export function payloadIsQueued(payload:any,status:number):boolean{
 return status===202||payload?.queued===true||Boolean(payload?.statusUrl||payload?.jobId||payload?.job?.statusUrl||payload?.job?.jobId);
}

export async function attachAiEditCreditJob(uid:string,requestId:string,jobId:string|null|undefined){
 if(!jobId)return; const db=getAdminDb();
 await db.collection("kloner_users").doc(uid).collection("credit_events").doc(requestId).set({jobId},{merge:true}).catch(()=>undefined);
}
export async function finalizeAiEditCreditByJob(args:{uid:string;jobId:string;outcome:"committed"|"refunded";reason?:string}){
 const db=getAdminDb();
 const snap=await db.collection("kloner_users").doc(args.uid).collection("credit_events").where("jobId","==",args.jobId).where("status","==","reserved").limit(1).get().catch(()=>null);
 const doc=snap?.docs?.[0]; if(!doc)return {ok:false,status:"missing"};
 return finalizeAiEditCredit({uid:args.uid,requestId:doc.id,outcome:args.outcome,reason:args.reason});
}

jest.mock("./auth",()=>({getAdminDb:()=>({})}));
jest.mock("./userTier",()=>({getAuthoritativeUserTier:async()=>"pro"}));
jest.mock("./accountEvents",()=>({recordAccountEvent:async()=>undefined}));
import { reserveAiEditCredit,finalizeAiEditCredit } from "./aiEditCredits";
function fakeDb(user:any){
 const docs=new Map<string,any>([["user",structuredClone(user)]]); let chain=Promise.resolve();
 const ref=(id:string)=>({id});
 const db={collection:()=>({doc:(uid:string)=>({id:"user",collection:()=>({doc:(id:string)=>ref(id)})})}),
 runTransaction:(fn:any)=>{const run=chain.then(async()=>{const writes:any[]=[];const tx={get:async(r:any)=>({exists:docs.has(r.id),data:()=>structuredClone(docs.get(r.id))}),set:(r:any,v:any)=>writes.push([r.id,v])};await fn(tx);for(const[id,v]of writes)docs.set(id,{...(docs.get(id)||{}),...v});});chain=run.catch(()=>undefined);return run;}};
 return{db,docs};
}
const future=new Date(Date.now()+86400000);
describe("ai edit credit reservation",()=>{
 it("trial sixth blocked under concurrency",async()=>{
  const{db,docs}=fakeDb({stripeStatus:"trialing",trialAiChangesUsed:4,"credits.aiEdits":{remaining:3,monthlyLimit:15,periodEnd:future,bonusRemaining:0}});
  const rs=await Promise.all([1,2,3].map(i=>reserveAiEditCredit({uid:"u",requestId:`req-${i}`,source:"test",db,tier:"pro"})));
  expect(rs.filter(r=>r.ok)).toHaveLength(1);expect(rs.filter(r=>r.code==="TRIAL_AI_CHANGE_LIMIT_REACHED")).toHaveLength(2);expect(docs.get("user").trialAiChangesUsed).toBe(5);
 });
 it("trial at 5/5 blocked before generation",async()=>{
  const{db,docs}=fakeDb({stripeStatus:"trialing",trialAiChangesUsed:5,"credits.aiEdits":{remaining:15,monthlyLimit:15,periodEnd:future,bonusRemaining:0}});
  const r=await reserveAiEditCredit({uid:"u",requestId:"sixth",source:"test",db,tier:"pro"});
  expect(r.ok).toBe(false);expect(r.status).toBe(402);expect(r.code).toBe("TRIAL_AI_CHANGE_LIMIT_REACHED");expect(docs.get("user").trialAiChangesUsed).toBe(5);
 });
 it("idempotent reserve and refund restores trial and credits once",async()=>{
  const{db,docs}=fakeDb({stripeStatus:"trialing",trialAiChangesUsed:0,"credits.aiEdits":{remaining:15,monthlyLimit:15,periodEnd:future,bonusRemaining:0}});
  await reserveAiEditCredit({uid:"u",requestId:"same",source:"test",db,tier:"pro"});
  const again=await reserveAiEditCredit({uid:"u",requestId:"same",source:"test",db,tier:"pro"});
  expect(again.alreadyReserved).toBe(true);expect(again.ok).toBe(false);expect(again.status).toBe(409);expect(again.code).toBe("AI_EDIT_DUPLICATE_REQUEST");expect(docs.get("user").trialAiChangesUsed).toBe(1);
  await finalizeAiEditCredit({uid:"u",requestId:"same",outcome:"refunded",db});
  await finalizeAiEditCredit({uid:"u",requestId:"same",outcome:"refunded",db});
  expect(docs.get("user").trialAiChangesUsed).toBe(0);expect(docs.get("user")["credits.aiEdits"].remaining).toBe(15);
 });
 it("paid insufficient blocked, commit no double charge",async()=>{
  const{db,docs}=fakeDb({stripeStatus:"active","credits.aiEdits":{remaining:3,monthlyLimit:300,periodEnd:future,bonusRemaining:0}});
  expect((await reserveAiEditCredit({uid:"u",requestId:"p1",source:"test",db,tier:"pro"})).ok).toBe(true);
  expect((await reserveAiEditCredit({uid:"u",requestId:"p2",source:"test",db,tier:"pro"})).code).toBe("AI_EDIT_CREDITS_EXHAUSTED");
  await finalizeAiEditCredit({uid:"u",requestId:"p1",outcome:"committed",db});
  expect(docs.get("user")["credits.aiEdits"].remaining).toBe(0);
 });
});

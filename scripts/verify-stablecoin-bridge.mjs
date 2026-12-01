import assert from "node:assert/strict";
import { BRIDGE, stablecoinBridgeActivity } from "../src/services/stablecoin-bridge.js";
import { ETH_RPC_FALLBACKS } from "../src/lib/constants.js";
import { writeFile } from "node:fs/promises";
async function rpc(method,params){
 for(const url of ETH_RPC_FALLBACKS){
  try{
   const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params}),signal:AbortSignal.timeout(15000)});
   const j=await r.json();if(r.ok&&!j.error&&j.result!=null)return j.result;
  }catch{}
 }
 throw Error("RPC unavailable: "+method);
}
const hex=n=>"0x"+n.toString(16);
assert.equal(await rpc("eth_chainId",[]),"0x1");
const head=await rpc("eth_getBlockByNumber",["finalized",false]);
const end=Number(BigInt(head.number));
let lo=0,hi=end;
assert.notEqual(await rpc("eth_getCode",[BRIDGE,hex(end)]),"0x");
while(lo<hi){
 const mid=Math.floor((lo+hi)/2);
 const code=await rpc("eth_getCode",[BRIDGE,hex(mid)]);
 assert.match(code,/^0x[0-9a-f]*$/i);
 if(code==="0x")lo=mid+1;else hi=mid;
}
const deployment=lo;
const events=[];
let net=0n;
for(let start=deployment;start<=end;start+=2000){
 const page=await stablecoinBridgeActivity({fromBlock:start,toBlock:Math.min(start+1999,end)});
 events.push(...page.events);
 net+=BigInt(page.totals.netIssuanceZchfRaw);
 assert.equal(net,BigInt(page.mintedAtEndRaw),"Issuance mismatch at block "+page.toBlock);
}
const result={deploymentBlock:deployment,finalizedBlock:end,netIssuanceRaw:String(net),eventCount:events.length,events};
await writeFile("bridge-history.json",JSON.stringify(result,null,2));
console.log(JSON.stringify({...result,events:undefined}));

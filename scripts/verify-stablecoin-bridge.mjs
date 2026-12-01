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
// Explorer creation transaction avoids historical eth_getCode archive requirements.
const explorer=await fetch("https://eth.blockscout.com/api/v2/addresses/"+BRIDGE,{signal:AbortSignal.timeout(15000)});
if(!explorer.ok) throw Error("Explorer creation lookup failed");
const address=await explorer.json();
assert.match(address.creation_transaction_hash,/^0x[0-9a-f]{64}$/i);
const receipt=await rpc("eth_getTransactionReceipt",[address.creation_transaction_hash]);
assert.equal(receipt.contractAddress?.toLowerCase(),BRIDGE);
const deployment=Number(BigInt(receipt.blockNumber));
assert.ok(deployment>0&&deployment<=end);
const events=[];
let net=0n;
for(let start=deployment;start<=end;start+=2000){
 const page=await stablecoinBridgeActivity({fromBlock:start,toBlock:Math.min(start+1999,end)});
 events.push(...page.events);
 net+=BigInt(page.totals.netIssuanceZchfRaw);
 if(page.mintedAtEndRaw!==null) assert.equal(net,BigInt(page.mintedAtEndRaw),"Issuance mismatch at block "+page.toBlock);
 console.log("Scanned",page.toBlock,"events",events.length,"net",String(net));
}
const finalMinted=await rpc("eth_call",[{to:BRIDGE,data:"0x4f02c420"},head.number]);
assert.match(finalMinted,/^0x[0-9a-f]{64}$/i);
assert.equal(net,BigInt(finalMinted),"Final issuance mismatch");
const result={deploymentBlock:deployment,finalizedBlock:end,netIssuanceRaw:String(net),eventCount:events.length,events};
await writeFile("bridge-history.json",JSON.stringify(result,null,2));
console.log(JSON.stringify({...result,events:undefined}));

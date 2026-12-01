import test from "node:test";
import assert from "node:assert/strict";
import { BRIDGE, TOPICS, decodeBridgeLog, summarizeBridgeEvents } from "../src/services/stablecoin-bridge.js";
const log = (event, amount) => ({
 address:BRIDGE, removed:false, topics:[Object.keys(TOPICS).find(k=>TOPICS[k]===event),"0x"+"0".repeat(24)+"a".repeat(40)],
 data:"0x"+amount.toString(16).padStart(64,"0"), transactionHash:"0x"+"1".repeat(64),
 blockHash:"0x"+"2".repeat(64), blockNumber:"0x123",logIndex:"0x1"
});
test("bridge accounting excludes deferred settlement from issuance",()=>{
 const rows=[decodeBridgeLog(log("Mint",100n*10n**18n)),decodeBridgeLog(log("Burn",30n*10n**18n)),decodeBridgeLog(log("Credit",30n*10n**6n)),decodeBridgeLog(log("Payout",30n*10n**6n))];
 assert.equal(rows[2].decimals,6);
 assert.equal(rows[0].decimals,18);
 assert.equal(summarizeBridgeEvents(rows).netIssuanceZchfRaw,String(70n*10n**18n));
 assert.equal(summarizeBridgeEvents(rows).paidOutChfauRaw,"30000000");
});
test("reject removed and foreign logs",()=>{
 assert.throws(()=>decodeBridgeLog({...log("Mint",1n),removed:true}));
 assert.throws(()=>decodeBridgeLog({...log("Mint",1n),address:"0x"+"b".repeat(40)}));
});

test("canonical ABI topics match independent known vectors",()=>{
 assert.equal(TOPICS["0x0f6798a560793a54c3bcfe86a93cde1e73087d944c0ea20544137d4121396885"],"Mint");
 assert.equal(TOPICS["0xcc16f5dbb4873280815c1ee09dbd06736cffcc184412cf7a71a0fdb75d397ca5"],"Burn");
 assert.equal(TOPICS["0x1bbf55d483639f8103dc4e035af71a4fbdb16c80be740fa3eef81198acefa094"],"Credit");
 assert.equal(TOPICS["0x5afeca38b2064c23a692c4cf353015d80ab3ecc417b4f893f372690c11fbd9a6"],"Payout");
});
test("bounded window includes timestamps and canonical minted state",async()=>{
 const {setFetchImpl}=await import("../src/upstream/client.js");
 const {stablecoinBridgeActivity}=await import("../src/services/stablecoin-bridge.js");
 const hash="0x"+"2".repeat(64);
 const block={number:"0x123",hash,timestamp:"0x69000000"};
 setFetchImpl(async (_url,opts)=>{
  const req=typeof opts.body==="string"?JSON.parse(opts.body):opts.body;
  const result=({eth_chainId:"0x1",eth_getBlockByNumber:block,eth_getBlockByHash:block,eth_getLogs:[log("Mint",100n)],eth_call:"0x"+(100n).toString(16).padStart(64,"0")})[req.method];
  return {ok:true,status:200,headers:{get:()=>null},body:null,text:async()=>JSON.stringify({jsonrpc:"2.0",id:1,result})};
 });
 const result=await stablecoinBridgeActivity({fromBlock:291,toBlock:291});
 assert.equal(result.mintedAtEndRaw,"100");
 assert.equal(result.events[0].timestamp,Number(BigInt(block.timestamp)));
 assert.equal(result.nextFromBlock,null);
});

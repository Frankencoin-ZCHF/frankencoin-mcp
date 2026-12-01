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

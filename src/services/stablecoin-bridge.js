import { fetchJson } from "../upstream/client.js";
import { ETH_RPC_FALLBACKS } from "../lib/constants.js";
import { UpstreamError, ValidationError } from "../lib/errors.js";
import { getOrLoad } from "../cache.js";

// Canonical Ethereum deployment: Frankencoin exports/address.config.ts.
// Event signatures: StablecoinBridge V2 ABI. Not a CCIP bridge.
export const BRIDGE = "0x3e445ff4dddf0ff8ae7458c9746ed80bd664f6c1";
export const TOPICS = Object.freeze({
  "0x0f6798a560793a54c3bcfe86a93cde1e73087d944c0ea20544137d4121396885": "Mint",
  "0xcc16f5dbb4873280815c1ee09dbd06736cffcc184412cf7a71a0fdb75d397ca5": "Burn",
  "0x1bbf55d483639f8103dc4e035af71a4fbdb16c80be740fa3eef81198acefa094": "Credit",
  "0x5afeca38b2064c23a692c4cf353015d80ab3ecc417b4f893f372690c11fbd9a6": "Payout",
});
const PROVIDERS = [...ETH_RPC_FALLBACKS, "https://eth-mainnet.public.blastapi.io", "https://ethereum.publicnode.com"];
const word = /^0x[0-9a-f]{64}$/i;
const quantity = /^0x[0-9a-f]+$/i;
const hex = n => "0x" + n.toString(16);
export function decodeBridgeLog(log) {
  const event = TOPICS[log?.topics?.[0]?.toLowerCase()];
  if (!event || log.address?.toLowerCase() !== BRIDGE || log.removed !== false ||
      log.topics.length !== 2 || !/^0x0{24}[0-9a-f]{40}$/i.test(log.topics[1]) ||
      !word.test(log.data) || !word.test(log.transactionHash) || !word.test(log.blockHash) ||
      !quantity.test(log.blockNumber) || !quantity.test(log.logIndex))
    throw new UpstreamError("eth");
  const issuance = event === "Mint" || event === "Burn";
  return { event, address: "0x" + log.topics[1].slice(-40).toLowerCase(),
    amountRaw: BigInt(log.data).toString(), decimals: issuance ? 18 : 6,
    asset: issuance ? "ZCHF" : "CHFAU", txHash: log.transactionHash,
    blockHash: log.blockHash, blockNumber: Number(BigInt(log.blockNumber)),
    logIndex: Number(BigInt(log.logIndex)) };
}
async function rpc(url, method, params) {
  let r;
  try { r = await fetchJson(url, {source:"eth",timeout:8000,retries:0,method:"POST",
    headers:{"Content-Type":"application/json"},body:{jsonrpc:"2.0",id:1,method,params}}); } catch(e) { console.error("[bridge RPC]",new URL(url).hostname,method,e.code ?? "transport",e.upstreamStatus ?? ""); throw e; }
  if (r?.error || r?.result == null) { console.error("[bridge RPC]",new URL(url).hostname,method,Number.isInteger(r?.error?.code)?r.error.code:"missing result"); throw new UpstreamError("eth"); }
  return r.result;
}
// Explorer fallback uses bounded block filters and rejects truncated pages.
async function explorerLogs(start,end,url) {
  const result=[];
  for(const topic of Object.keys(TOPICS)){
    const params=new URLSearchParams({module:"logs",action:"getLogs",fromBlock:String(start),toBlock:String(end),address:BRIDGE,topic0:topic});
    const reply=await fetchJson("https://eth.blockscout.com/api?"+params,{source:"blockscout",timeout:8000,retries:0});
    if(reply?.status==="0" && reply.message==="No logs found" && Array.isArray(reply.result) && !reply.result.length) continue;
    if(reply?.status!=="1" || !Array.isArray(reply.result) || reply.result.length>=1000) throw new UpstreamError("blockscout");
    for(const row of reply.result){
      // Verify against the actual transaction receipt, not explorer-supplied amounts.
      if(!word.test(row.transactionHash)||!quantity.test(row.logIndex)) throw new UpstreamError("blockscout");
      const receipt=await rpc(url,"eth_getTransactionReceipt",[row.transactionHash]);
      const match=receipt?.logs?.find(l=>quantity.test(l.logIndex)&&BigInt(l.logIndex)===BigInt(row.logIndex));
      if(!match || match.topics?.[0]?.toLowerCase()!==topic || match.transactionHash?.toLowerCase()!==row.transactionHash.toLowerCase()) throw new UpstreamError("blockscout");
      result.push({...match,removed:false});
    }
  }
  return result;
}
export function summarizeBridgeEvents(events) {
  const sum = kind => events.filter(e=>e.event===kind).reduce((n,e)=>n+BigInt(e.amountRaw),0n);
  const mint = sum("Mint"), burn = sum("Burn");
  return {mintedZchfRaw:String(mint),burnedZchfRaw:String(burn),netIssuanceZchfRaw:String(mint-burn),
    creditedChfauRaw:String(sum("Credit")),paidOutChfauRaw:String(sum("Payout"))};
}
export async function stablecoinBridgeActivity({fromBlock,toBlock,from,to}) {
  if (from !== undefined || to !== undefined) {
    if (fromBlock !== undefined || toBlock !== undefined || from === undefined || to === undefined || from >= to)
      throw new ValidationError("Supply either block bounds or an increasing Unix-second window");
    for (const url of PROVIDERS) {
      try {
        if (await rpc(url,"eth_chainId",[]) !== "0x1") throw new UpstreamError("eth");
        const head=await rpc(url,"eth_getBlockByNumber",["finalized",false]);
        if (!quantity.test(head?.number) || !quantity.test(head?.timestamp)) throw new UpstreamError("eth");
        if (to > Number(BigInt(head.timestamp))) throw new ValidationError("Time window exceeds finalized head");
        const lower=async t=>{
          let lo=0,hi=Number(BigInt(head.number));
          while(lo<hi){
            const mid=Math.floor((lo+hi)/2);
            const b=await rpc(url,"eth_getBlockByNumber",[hex(mid),false]);
            if(!quantity.test(b?.timestamp)) throw new UpstreamError("eth");
            if(Number(BigInt(b.timestamp))<t) lo=mid+1; else hi=mid;
          }
          return lo;
        };
        const [start,stop]=await Promise.all([lower(from),lower(to)]);
        if(start===stop) return {chainId:1,bridge:BRIDGE,from,to,events:[],totals:summarizeBridgeEvents([]),nextFromBlock:null,source:"Ethereum finalized block timestamps"};
        const page=await stablecoinBridgeActivity({fromBlock:start,toBlock:Math.min(stop-1,start+1999)});
        return {...page,from,to,requestedToBlock:stop-1,nextFromBlock:page.toBlock<stop-1?page.toBlock+1:null};
      } catch(e){if(e instanceof ValidationError) throw e; console.error("[bridge window]",new URL(url).hostname,e.code ?? e.name); }
    }
    throw new UpstreamError("eth");
  }
  if (!Number.isSafeInteger(fromBlock) || fromBlock < 0 ||
      (toBlock !== undefined && (!Number.isSafeInteger(toBlock) || toBlock < fromBlock || toBlock-fromBlock >= 2000)))
    throw new ValidationError("Use an inclusive block window of at most 2000 blocks");
  return getOrLoad("stablecoin-bridge:"+fromBlock+":"+toBlock, 15_000, async()=>{
    for (const url of PROVIDERS) {
      try {
        const chain=await rpc(url,"eth_chainId",[]);
        const head=await rpc(url,"eth_getBlockByNumber",["finalized",false]);
        if(chain!=="0x1" || !quantity.test(head?.number) || !word.test(head?.hash)) throw new UpstreamError("eth");
        const finalized=Number(BigInt(head.number));
        if(fromBlock>finalized || (toBlock!==undefined && toBlock>finalized)) throw new ValidationError("Window exceeds finalized Ethereum head");
        const end=toBlock ?? Math.min(fromBlock+1999,finalized);
        let logs;
        try { logs=await rpc(url,"eth_getLogs",[{address:BRIDGE,fromBlock:hex(fromBlock),toBlock:hex(end),topics:[Object.keys(TOPICS)]}]); }
        catch { logs=await explorerLogs(fromBlock,end,url); }
        if(!Array.isArray(logs)) throw new UpstreamError("eth");
        const events=logs.map(decodeBridgeLog).sort((a,b)=>a.blockNumber-b.blockNumber||a.logIndex-b.logIndex);
        const seen=new Set();
        for(const e of events){
          const key=e.blockHash+":"+e.logIndex;
          if(e.blockNumber<fromBlock||e.blockNumber>end||seen.has(key)) throw new UpstreamError("eth");
          seen.add(key);
        }
        const blocks=new Map();
        // Bound parallelism; every timestamp is checked against the log block hash.
        for(const e of events){
          if(!blocks.has(e.blockHash)){
            const b=await rpc(url,"eth_getBlockByHash",[e.blockHash,false]);
            if(b?.hash?.toLowerCase()!==e.blockHash.toLowerCase() || !quantity.test(b.timestamp) || Number(BigInt(b.number))!==e.blockNumber) throw new UpstreamError("eth");
            blocks.set(e.blockHash,Number(BigInt(b.timestamp)));
          }
          e.timestamp=blocks.get(e.blockHash);
        }
        const endBlock=await rpc(url,"eth_getBlockByNumber",[hex(end),false]);
        if(!word.test(endBlock?.hash)) throw new UpstreamError("eth");
        let minted=null;
        try { const value=await rpc(url,"eth_call",[{to:BRIDGE,data:"0x4f02c420"},{blockHash:endBlock.hash,requireCanonical:true}]); if(word.test(value)) minted=BigInt(value).toString(); } catch { /* historical state may require archive access; logs remain usable */ }
        return {chainId:1,bridge:BRIDGE,fromBlock,toBlock:end,finalizedBlock:finalized,mintedAtEndRaw:minted,endBlockHash:endBlock.hash,
          nextFromBlock:end<finalized?end+1:null,events,totals:summarizeBridgeEvents(events),
          retrievedAt:new Date().toISOString(),source:"Ethereum finalized eth_getLogs",
          scope:"Totals cover only the requested block window. Credit and Payout are CHFAU settlement events, not additional ZCHF burns. Address is the event target/holder, not necessarily transaction sender. Timestamps are Unix seconds; mintedAtEndRaw is the outstanding issuance at the ending block, not the window net flow; null means historical state unavailable."};
      } catch(e){if(e instanceof ValidationError) throw e; console.error("[bridge window]",new URL(url).hostname,e.code ?? e.name); }
    }
    throw new UpstreamError("eth");
  });
}

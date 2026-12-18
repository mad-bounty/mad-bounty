import subprocess, unittest
from pathlib import Path

class BrowserStartup(unittest.TestCase):
    def test_deferred_and_loading_cards(self):
        subprocess.run(['node','-e',r"""
const fs=require('fs'), vm=require('vm'), assert=require('assert/strict');
const html=fs.readFileSync('site/r/48/index.html','utf8');
const dataset=Object.fromEntries([...html.matchAll(/data-([a-z-]+)="([^"]+)"/g)].map(m=>[m[1].replace(/-([a-z])/g,(_,l)=>l.toUpperCase()),m[2]]));
const script=fs.readFileSync('site/r/card-gate.js','utf8');
async function check(readyState,delta,versions,eligible){
 const node=()=>({textContent:'',appendChild(c){this.textContent+=c.textContent}});
 const box={...node(),dataset};let start,calls=0;
 const document={readyState,addEventListener:(ev,cb)=>{assert.equal(ev,'DOMContentLoaded');start=cb},querySelectorAll:()=>[box],createElement:node,createTextNode:textContent=>({textContent})};
 const now=Number(dataset.openUntil)+delta;
 const bounties=versions.map(coreVersion=>({id:48,coreVersion,specHash:dataset.specHash,openUntil:Number(dataset.openUntil),asset:'USDC',reward:dataset.reward,deposit:dataset.deposit,requiresClaimSignature:false,claimAuthorizer:null}));
 const feed={chainId:8453,generatedAt:new Date(now*1000).toISOString(),count:bounties.length,bounties};
 vm.runInNewContext(script,{document,Date:class extends Date {static now(){return now*1000}},fetch:async url=>{calls++;assert.equal(url,'/explorer/open.json');return {ok:true,json:async()=>feed}}});
 if(readyState==='loading')start();
 await new Promise(setImmediate);assert.equal(calls,1);
 assert.equal(box.textContent.includes('Approve the deposit.'),eligible,box.textContent);
 assert.equal(box.textContent.includes('No claim instructions'),!eligible,box.textContent);
}
(async()=>{for(const state of ['loading','interactive']){
 await check(state,-120,[2],true);await check(state,1,[2],false);
 await check(state,-120,[1,2],true);await check(state,-120,[2,2],false);
}})().catch(e=>{console.error(e);process.exitCode=1});
"""],cwd=Path(__file__).resolve().parents[1],check=True)

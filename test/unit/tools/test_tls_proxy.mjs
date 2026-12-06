import assert from "node:assert/strict";
import https from "node:https";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../../..");
const ca=fs.readFileSync(path.join(root,".local-tls/root-ca.crt"));
const backend=http.createServer((req,res)=>{res.writeHead(req.headers["x-device-key"]==="unit-test-device"?200:401,{"Content-Type":"application/json"});req.pipe(res);});
await new Promise(resolve=>backend.listen(18800,"127.0.0.1",resolve));
const proxy=spawn(process.execPath,[path.join(root,"tools/tls-proxy.mjs"),"--port=18843","--backend-port=18800","--ntp-port=18823"],{cwd:root,stdio:["ignore","pipe","pipe"]});
function request(options={}){return new Promise((resolve,reject)=>{const req=https.request({host:"127.0.0.1",port:18843,path:"/solarMoving/backfill",method:"POST",ca,headers:{"X-Device-Key":"unit-test-device"},...options},res=>{let body="";res.on("data",part=>body+=part);res.on("end",()=>resolve({status:res.statusCode,body,tls:res.socket?.getProtocol()}));});req.on("error",reject);req.end('{"sample":"unchanged"}');});}
try{
 await new Promise((resolve,reject)=>{proxy.stdout.once("data",resolve);proxy.once("exit",code=>reject(Error(`TLS proxy exited ${code}`)));});
 const valid=await request();assert.equal(valid.status,200);assert.equal(valid.body,'{"sample":"unchanged"}');
 assert.equal((await request({headers:{"X-Device-Key":"wrong"}})).status,401);
 await assert.rejects(request({ca:undefined}),error=>/CERT|VERIFY|ISSUER/.test(error.code));
 await assert.rejects(request({servername:"wrong.example"}),error=>error.code==="ERR_TLS_CERT_ALTNAME_INVALID");
 console.log("PASS: production TLS proxy accepts trusted certificate, preserves payload/auth header, rejects wrong device key, untrusted CA and wrong hostname.");
}finally{proxy.kill();await new Promise(resolve=>backend.close(resolve));}

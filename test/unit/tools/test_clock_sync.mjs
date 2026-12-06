import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";
import {responsePacket} from "../../../tools/ntp-server.mjs";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../../..");
const source=fs.readFileSync(path.join(root,"hardware/LightGateway/ClockSync.h"),"utf8");
const start=source.indexOf("inline bool decode("),open=source.indexOf("{",start);let end=open+1,depth=1;
for(;depth;end++){if(source[end]==="{")depth++;if(source[end]==="}")depth--;}
let body=source.slice(open+1,end-1).replace(/const uint32_t (seconds|fraction) = ([\s\S]*?);/g,(_,name,value)=>`const ${name} = (${value}) >>> 0;`)
 .replaceAll("uint32_t(","Number(").replaceAll("memcmp(packet + 24, nonce, 8)","Buffer.compare(packet.subarray(24,32),nonce)")
 .replace(/value.tv_usec = [^;]+;/,"value.tv_usec = Math.floor(fraction * 1000000 / 2**32);").replace(/(\d+)U?LL?\b/g,"$1");
const decode=new Function("packet","size","nonce","value",body);
const nonce=Buffer.from([1,2,3,4,5,6,7,8]),request=Buffer.alloc(48);request[0]=0x23;nonce.copy(request,40);
const now=Date.now(),packet=responsePacket(request,now,now),clock={};
assert(decode(packet,48,nonce,clock));assert.equal(clock.tv_sec,Math.floor(now/1000));assert(Math.abs(clock.tv_usec-(now%1000)*1000)<2);
for(const mutate of [p=>p[24]^=1,p=>p[0]=0x23,p=>p[0]=0xe4,p=>p[0]=4,p=>p[1]=0,p=>p[1]=16,p=>p.writeUInt32BE(1,40)]){
 const invalid=Buffer.from(packet);mutate(invalid);assert.equal(decode(invalid,48,nonce,{}),false);
}
assert.equal(decode(packet,47,nonce,{}),false);
assert(source.includes("socket.remoteIP() == address"));assert(source.includes("socket.remotePort() == kPort"));assert(source.includes("now - sentAt < 5000"));
console.log("PASS: production ESP32 clock decoder accepts notebook time; rejects wrong nonce, mode/version, unsynchronized/invalid stratum, bad epoch and packet size; validates source and age.");

import assert from "node:assert/strict";
import dgram from "node:dgram";
import {responsePacket,startNtpServer} from "../../../tools/ntp-server.mjs";
const request=Buffer.alloc(48);request[0]=0x23;request.writeBigUInt64BE(123456789n,40);
const now=Date.now(),reply=responsePacket(request,now,now+1);
assert.equal(reply.length,48);assert.equal(reply[0]&7,4);assert.equal(reply[1],1);
assert.deepEqual(reply.subarray(24,32),request.subarray(40,48));
assert(Math.abs((reply.readUInt32BE(40)-2208988800)*1000+reply.readUInt32BE(44)/2**32*1000-(now+1))<1);
assert.equal(responsePacket(Buffer.alloc(10)),null);
assert.equal(responsePacket(Buffer.alloc(48)),null);
const server=startNtpServer({host:"127.0.0.1",port:18824});
await new Promise(resolve=>server.once("listening",resolve));
const client=dgram.createSocket("udp4");
try{
 const response=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error("local NTP timed out")),2000);client.once("message",data=>{clearTimeout(timer);resolve(data);});client.send(request,18824,"127.0.0.1");});
 assert.deepEqual(response.subarray(24,32),request.subarray(40,48));
 assert(Math.abs(response.readUInt32BE(40)-2208988800-Date.now()/1000)<2);
 console.log("PASS: real UDP local NTP reply, source timestamp echo, correct current time, malformed/client-mode rejection.");
}finally{client.close();server.close();}

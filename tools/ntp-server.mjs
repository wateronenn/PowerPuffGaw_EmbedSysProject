// Minimal local SNTP clock source for ESP32. PC clock is the reference.
// Packet fields follow RFC 5905 section 7.3; this is not a public NTP service.
import dgram from "node:dgram";
const NTP_EPOCH=2208988800;
function timestamp(packet,offset,millis){
  packet.writeUInt32BE((Math.floor(millis/1000)+NTP_EPOCH)>>>0,offset);
  packet.writeUInt32BE(Math.floor((millis%1000)/1000*2**32)>>>0,offset+4);
}
export function responsePacket(request,receivedAt=Date.now(),sentAt=Date.now()){
  if(request.length<48 || (request[0]&7)!==3 || ![3,4].includes((request[0]>>3)&7))return null;
  const reply=Buffer.alloc(48);
  reply[0]=0x24;reply[1]=1;reply[2]=6;reply.writeInt8(-10,3);
  reply.writeUInt32BE(6554,8);reply.write("LOCL",12,"ascii");
  timestamp(reply,16,receivedAt-1000);
  request.copy(reply,24,40,48); // Echo the client's transmit timestamp exactly.
  timestamp(reply,32,receivedAt);timestamp(reply,40,sentAt);
  return reply;
}
export function startNtpServer({port=9123,host="0.0.0.0",allowed=["192.168.137.10","127.0.0.1","192.168.137.1"]}={}){
  const socket=dgram.createSocket("udp4"),limits=new Map();
  socket.on("error",error=>{console.error(`NTP_ERROR ${error.code}: local time service unavailable on UDP ${port}`);socket.close();});
  socket.on("message",(packet,remote)=>{
    if(!allowed.includes(remote.address))return;
    const now=Date.now(),previous=limits.get(remote.address)??0;
    if(now-previous<200)return;limits.set(remote.address,now);
    const reply=responsePacket(packet,now,Date.now());
    if(reply)socket.send(reply,remote.port,remote.address,()=>{});
  });
  socket.bind(port,host,()=>console.log(`NTP_READY udp=${port}; local PC time for Gateway; TLS certificate verification stays enabled`));
  return socket;
}

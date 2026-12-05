// E5: TLS terminates on this computer; forward only to loopback FastAPI.
import {startNtpServer} from "./ntp-server.mjs";
import https from "node:https";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const options=Object.fromEntries(process.argv.slice(2).map(arg=>arg.split("=")));
const folder=options["--cert-dir"]??path.join(root,".local-tls");
const port=Number(options["--port"]??8443);
const backendPort=Number(options["--backend-port"]??8000);
const server=https.createServer({key:fs.readFileSync(path.join(folder,"server.key")),cert:fs.readFileSync(path.join(folder,"server.crt")),minVersion:"TLSv1.2"},(req,res)=>{
  const headers={...req.headers,host:`127.0.0.1:${backendPort}`};
  delete headers["x-forwarded-for"];delete headers["x-forwarded-host"];delete headers["x-forwarded-proto"];
  const upstream=http.request({host:"127.0.0.1",port:backendPort,path:req.url,method:req.method,headers},reply=>{
    res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
  });
  upstream.on("error",()=>{if(!res.headersSent)res.writeHead(502,{"Content-Type":"application/json"});res.end('{"detail":"Local backend is unavailable"}');});
  req.on("aborted",()=>upstream.destroy());res.on("close",()=>upstream.destroy());req.pipe(upstream);
});
server.on("tlsClientError",()=>{}); // No keys, payloads or authentication headers in logs.
server.listen(port,"0.0.0.0",()=>console.log(`HTTPS_READY port=${port} backend=loopback:${backendPort}; verified clients must trust root-ca.crt`));
const clock=startNtpServer({port:Number(options["--ntp-port"]??9123)});
for(const signal of ["SIGINT","SIGTERM"])process.on(signal,()=>{try{clock.close();}catch{}server.close(()=>process.exit());});

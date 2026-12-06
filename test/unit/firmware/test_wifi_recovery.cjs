const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../../hardware/LightGateway/CloudLink.h'),'utf8');
function body(name){const start=source.indexOf(name+'('),open=source.indexOf('{',start);assert(start>=0);let d=1,i=open+1;for(;d;i++){if(source[i]==='{')d++;if(source[i]==='}')d--;}return source.slice(open+1,i-1);}
const due=new Function('now','startedAt','connected',`const kWifiRetryMs=30000,uint32_t=x=>x>>>0;${body('wifiRetryDue')}`);
assert.equal(due(29999,0,false),false,'do not interrupt normal DHCP before timeout');
assert.equal(due(30000,0,false),true,'recover an initial connection stuck with no IP');
assert.equal(due(60000,30000,false),true,'another failed attempt can retry');
assert.equal(due(60000,0,true),false,'never reconnect a working connection');
assert.equal(due(0x20,0xfffffff0,false),false,'millis wrap cannot trigger premature retry');
assert.equal(due(0x7530,0xfffffff0,false),true,'millis wrap still allows eventual recovery');
const reason=new Function('status',`const WL_IDLE_STATUS=0,WL_NO_SSID_AVAIL=1,WL_CONNECT_FAILED=4,WL_CONNECTION_LOST=5;${body('wifiWaitReason')}`);
assert.match(reason(0),/does not prove a password error/);assert.match(reason(1),/not found/);assert.match(reason(4),/authentication/);
assert(source.includes('WiFi.disconnect(false, false)'),'recovery must preserve credentials');
assert(source.includes('WIFI_LINK_UP') && source.includes('WIFI_GOT_IP') && source.includes('WIFI_LOST_IP'));
assert(source.includes('WiFi.config(ip, gateway, subnet, dns)'));
assert(source.includes('const IPAddress automaticIp(0, 0, 0, 0)'));
assert(source.includes('WIFI_IP_CONFIG_FAILED'));
console.log('PASS: initial IP timeout recovery, connected inhibition, retry cadence, millis wrap and honest Wi-Fi status diagnostics.');

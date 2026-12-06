const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const root=path.resolve(__dirname,'../../..'),source=fs.readFileSync(path.join(root,'hardware/LightGateway/LightGateway.ino'),'utf8');
function body(name){const start=source.indexOf('void '+name+'('),open=source.indexOf('{',source.indexOf('void '+name+'(',source.indexOf('void '+name+'(')+1)>=0?source.lastIndexOf('void '+name+'('):start);let i=open+1,d=1;for(;d;i++){if(source[i]==='{')d++;if(source[i]==='}')d--;}return source.slice(open+1,i-1);}
const isr=body('stopInputIsr');assert(isr.includes('vTaskNotifyGiveFromISR'));assert(!/Serial|writeMicroseconds|delay\(/.test(isr));
assert(source.includes('kStopPin = 27'));assert(source.includes('INPUT_PULLUP'));assert(source.includes('FALLING'));
const task=body('motorControlTask').replace('for (;;)','for(let turn=0;turn<1;turn++)').replace('const uint32_t now','const now');
const run=new Function('notification',`let emergencyLatched=false,automatic=true,approved=true,trackingStarted=true,operatingMode='MOVING',manualEnabled=true,lastLog=0,kLogMs=300,controlCalls=0,manualCalls=0,stops=0;const pdTRUE=true,pdMS_TO_TICKS=x=>x,millis=()=>100,ulTaskNotifyTake=()=>notification,Serial={println:()=>{}},stopServos=()=>stops++,receiveLight=()=>{},readCommands=()=>{},receiveControlState=()=>{},receiveCloudDecision=()=>{},control=()=>controlCalls++,controlManual=()=>manualCalls++,report=()=>{};${task};return {emergencyLatched,automatic,approved,trackingStarted,operatingMode,controlCalls,manualCalls,stops};`);
let r=run(1);assert.equal(r.emergencyLatched,true);assert.equal(r.automatic,false);assert.equal(r.approved,false);assert.equal(r.manualCalls,0);assert.equal(r.controlCalls,0);assert.equal(r.operatingMode,'LOCAL_STOP');assert(r.stops>=1);
r=run(0);assert.equal(r.manualCalls,1);
const cloud=fs.readFileSync(path.join(root,'hardware/LightGateway/CloudLink.h'),'utf8');
assert.match(source,/3, &controlTaskHandle, 1/);
const sensors=fs.readFileSync(path.join(root,'hardware/LightGateway/GatewaySensors.h'),'utf8');
assert.match(sensors,/4096, nullptr, 2, nullptr, 0/);
assert(cloud.includes('!TRACKER_ALLOW_INSECURE_HTTP'));assert(!cloud.includes('setInsecure('));
const replay=cloud.slice(cloud.indexOf('inline void replayArchive'),cloud.indexOf('// Independent task'));
assert(!replay.includes('publish('));assert(replay.includes('status == 201'));assert(replay.includes('reply["stored"] == true'));assert(replay.includes('outbox::acknowledge(item)'));
console.log('PASS: production ISR defers work, notification latches neutral outputs, no Auto/Manual movement after stop, TLS is required by default, archive ACKs cannot grant movement.');

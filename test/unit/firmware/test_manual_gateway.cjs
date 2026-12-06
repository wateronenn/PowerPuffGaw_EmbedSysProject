const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const source=fs.readFileSync(path.resolve(__dirname,'../../../hardware/LightGateway/LightGateway.ino'),'utf8');
function body(name){const start=source.indexOf('void '+name+'('),open=source.indexOf('{',start);assert(start>=0);let d=1,i=open+1;for(;d;i++){if(source[i]==='{')d++;if(source[i]==='}')d--;}return source.slice(open+1,i-1);}
function js(name){return body(name).replace(/\(float\)/g,'').replace(/const uint32_t /g,'const ').replace(/const char\* /g,'let ').replace(/const bool /g,'const ').replace(/const int /g,'const ').replace(/\bint h =/g,'let h =').replace(/v = 0;/g,'v = 0;').replace(/(\d+\.\d+)f\b/g,'$1').replace(/\bnullptr\b/g,'null').replace(/cloud::/g,'cloud.').replace(/cloud\.ManualDirection::/g,'cloud.ManualDirection.').replace('cloud.ControlState state;','const state = nextControl();').replace('!cloud.nextControl(state)','!state').replace('strlcpy(lastManualCommandId, state.commandId, sizeof(lastManualCommandId));','lastManualCommandId = state.commandId;').split('\n').map(line=>line.includes('lastManualCommandId[0] =')?'lastManualCommandId = "";':line).join('\n');}
new Function('assert',`
let now=1000,manualEnabled=false,manualState={},manualStartedAt=0,lastManualCommandId='',automatic=true,pwmFailed=false,emergencyLatched=false,approved=true,trackingStarted=true,driving=true,newSample=true,lastMove=0,lastTiltEstimate=1000,estimatedTiltDeg=90,pan=1700,tilt=1500,horizontalCommand='RIGHT',verticalCommand='HOLD',operatingMode='MOVING',connected=true,pending=[];
const cloud={ManualDirection:{Stop:0,Up:1,Down:2,Left:3,Right:4},kManualPulseMs:100,kManualControlFreshMs:1500},WiFi={status:()=>connected?1:0},WL_CONNECTED=1;
const kPanStopUs=1500,kTiltStopUs=1500,kPanDriveUs=200,kTiltDriveUs=200,kPanDirection=1,kTiltDirection=1,kTiltMinDeg=70,kTiltMaxDeg=130,kTiltEstimatedDegPerSec=180,kTiltUpBurstMs=300,kTiltDownBurstMs=50;
const servosReady=true;
const panServo={writeMicroseconds:x=>{}},tiltServo={writeMicroseconds:x=>{}},Serial={println:()=>{}},millis=()=>now,printAction=()=>{},strcmp=(a,b)=>a===b?0:1,constrain=(x,a,b)=>Math.min(b,Math.max(a,x)),nextControl=()=>pending.shift();
function updateTiltEstimate(now){${js('updateTiltEstimate')}}
function stopServos(){${js('stopServos')}}
function receiveControlState(){${js('receiveControlState')}}
function controlManual(now){${js('controlManual')}}
function command(id,direction,extra={}){pending.push({manual:true,stopped:false,leaseValid:true,commandValid:true,commandId:id,direction,at:now,...extra});receiveControlState();}
function reset(){now=1000;manualEnabled=false;manualState={};manualStartedAt=0;lastManualCommandId='';automatic=true;pwmFailed=emergencyLatched=false;approved=trackingStarted=driving=true;newSample=true;lastMove=0;lastTiltEstimate=1000;estimatedTiltDeg=90;pan=1700;tilt=1500;horizontalCommand='RIGHT';verticalCommand='HOLD';operatingMode='MOVING';connected=true;pending=[];}
reset();command('',0,{commandValid:false});assert.equal(manualEnabled,true);assert.equal(approved,false);assert.equal(pan,1500,'enter Manual stops Auto');
for(const [d,p,t] of [[cloud.ManualDirection.Right,1700,1500],[cloud.ManualDirection.Left,1300,1500],[cloud.ManualDirection.Up,1500,1700],[cloud.ManualDirection.Down,1500,1300]]){
 reset();command('one',d);assert.equal(pan,p);assert.equal(tilt,t);assert.equal(operatingMode,'MANUAL_MOVING');now+=(d===cloud.ManualDirection.Up?300:d===cloud.ManualDirection.Down?50:100)-1;controlManual(now);assert.equal(driving,true);now+=1;controlManual(now);assert.equal(driving,false);assert.equal(pan,1500);assert.equal(tilt,1500);
 command('one',d);assert.equal(driving,false,'same command ID cannot replay');
}
reset();command('go',4);command('stop',0);assert.equal(driving,false);assert.equal(pan,1500);
reset();estimatedTiltDeg=220;command('up',1);assert.equal(tilt,1700,'Manual UP works beyond 130/180');now+=300;controlManual(now);assert(estimatedTiltDeg>220);assert.equal(tilt,1500,'pulse timeout remains');
reset();estimatedTiltDeg=-20;command('down',2);assert.equal(tilt,1300,'Manual DOWN works below old minimum');now+=100;controlManual(now);assert(estimatedTiltDeg < -20);assert.equal(tilt,1500);
reset();command('one',4);manualState.at=now-1500;controlManual(now);assert.equal(driving,false,'missing heartbeat stops');
reset();command('one',4);connected=false;controlManual(now);assert.equal(driving,false);
reset();command('one',4);command('',0,{leaseValid:false,commandValid:false});assert.equal(driving,false);
reset();command('one',4);command('',0,{stopped:true,commandValid:false});assert.equal(emergencyLatched,true);assert.equal(driving,false);
reset();command('one',4);command('',0,{manual:false,commandValid:false});assert.equal(manualEnabled,false);assert.equal(driving,false);assert.equal(approved,false,'Auto waits for refreshed AI permission');
reset();automatic=false;command('go',4);assert.equal(driving,false,'serial stop still inhibits Manual');
`)(assert);
console.log('PASS: production Manual control: all four directions, Up 300ms / Down 50ms / pan 100ms stop, duplicate suppression, mode changes, no angle limits, lease/heartbeat/Wi-Fi loss and emergency/manual stops.');


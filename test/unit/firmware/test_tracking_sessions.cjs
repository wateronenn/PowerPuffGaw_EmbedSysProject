const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const root=path.resolve(__dirname,'../../..');
const source=fs.readFileSync(path.join(root,'hardware/LightGateway/LightGateway.ino'),'utf8');
function body(name){const start=source.indexOf('void '+name+'(');assert(start>=0);const open=source.indexOf('{',start);let d=1,i=open+1;for(;d;i++){if(source[i]==='{')d++;if(source[i]==='}')d--;}return source.slice(open+1,i-1);}
function js(name){return body(name).replace(/\(float\)/g,'').replace(/const uint32_t /g,'const ').replace(/const char\* /g,'let ').replace(/const bool /g,'const ').replace(/const int /g,'const ').replace(/(\d+\.\d+)f\b/g,'$1').replace(/\bnullptr\b/g,'null').replace(/cloud::/g,'cloud.').replace(/cloud\.Action::/g,'cloud.Action.').replace('cloud.Decision decision;','const decision = nextDecision();').replace('!cloud.next(decision)','!decision').replace('strlcpy(lastDecisionId, decision.id, sizeof(lastDecisionId));','lastDecisionId = decision.id;');}
const run=new Function('assert',`
let now=1000,automatic=true,pwmFailed=false,servosReady=true,driving=false,newSample=true,haveSample=true,approved=false,trackingStarted=false,trackingTimedOut=false,emergencyLatched=false;
let lastMove=0,lastReceived=1000,lastTiltEstimate=1000,trackingStartedAt=0,lastDecisionId='',estimatedTiltDeg=90,pan=1500,tilt=1500;
let horizontalCommand='HOLD',verticalCommand='HOLD',operatingMode='WAIT_NODE',diffH=1000,diffV=0,averageRaw=1000,spreadRaw=2000;
let approval={},sample={boot:1},connected=true,pending=[],manualEnabled=false;
const cloud={Action:{Track:1,Hold:0,EmergencyStop:2},kWorkStateMaxAgeMs:15000},WiFi={status:()=>connected?1:0},WL_CONNECTED=1;
const kTolerance=80,kHoldSpreadRaw=250,kDarkRawThreshold=3945,kPanStopUs=1500,kTiltStopUs=1500,kPanDriveUs=200,kTiltDriveUs=200,kPanDirection=1,kTiltDirection=1,kBurstMs=100,kRestMs=400,kTrackingMaxMs=30000,kTiltMinDeg=70,kTiltMaxDeg=130,kTiltEstimatedDegPerSec=180,kTiltUpBurstMs=300,kTiltDownBurstMs=50;
const pulses=[],panServo={writeMicroseconds:x=>pulses.push(['pan',x])},tiltServo={writeMicroseconds:x=>pulses.push(['tilt',x])};
const Serial={println:()=>{}},printAction=()=>{},strcmp=(a,b)=>a===b?0:1,constrain=(x,a,b)=>Math.min(b,Math.max(a,x)),abs=Math.abs,millis=()=>now;
const fresh=t=>haveSample && t-lastReceived<800,direction=x=>x>kTolerance?1:x < -kTolerance?-1:0,nextDecision=()=>pending.shift();
function updateTiltEstimate(now){${js('updateTiltEstimate')}}
function stopServos(){${js('stopServos')}}
function receiveCloudDecision(){${js('receiveCloudDecision')}}
function control(now){${js('control')}}
function tick(ms=0,freshData=true){now+=ms;if(freshData){lastReceived=now;newSample=true;}control(now);}
function grant(id,action=cloud.Action.Track){pending.push({id,action,at:now,sample:{boot:1}});receiveCloudDecision();}
function reset(){now=1000;automatic=servosReady=newSample=haveSample=connected=true;pwmFailed=driving=approved=trackingStarted=trackingTimedOut=emergencyLatched=false;lastMove=0;lastReceived=lastTiltEstimate=1000;trackingStartedAt=0;lastDecisionId='';estimatedTiltDeg=90;pan=tilt=1500;horizontalCommand=verticalCommand='HOLD';operatingMode='WAIT_NODE';diffH=1000;diffV=0;averageRaw=1000;spreadRaw=2000;approval={};sample={boot:1};pending=[];}
reset();tick();assert.equal(driving,false,'no AI permission');
reset();grant('a');tick();assert.equal(driving,true);assert.equal(pan,1700);const started=trackingStartedAt;
for(let i=0;i<5;i++){
 tick(100);assert.equal(driving,false);assert.equal(approved,true);assert.equal(operatingMode,'MOVING');
 grant('a');assert.equal(trackingStartedAt,started,'cached permission cannot restart session clock');
 tick(400);assert.equal(driving,true,'same decision must allow repeated bursts beyond 850 ms');
}
spreadRaw=kHoldSpreadRaw;tick(1);assert.equal(driving,false);assert.equal(pan,1500);assert.equal(tilt,1500);assert.equal(approved,true,'balance must retain WORK');assert.equal(operatingMode,'BALANCED_HOLD');
spreadRaw=kHoldSpreadRaw+1;tick(500);assert.equal(driving,true,'imbalance resumes WITHOUT another AI reply');
grant('a');assert.equal(driving,true,'same WORK id renews permission');
grant('rest',cloud.Action.Hold);assert.equal(driving,false);assert.equal(approved,false);assert.equal(operatingMode,'AI_REST');tick(500);assert.equal(driving,false,'REST forbids motion despite imbalance');
grant('work');tick();assert.equal(driving,true);
reset();grant('c');tick();diffH=-1000;tick(10);assert.equal(driving,false);assert.equal(approved,true);tick(400);assert.equal(pan,1300,'follow changed light direction while WORK');
for(const condition of ['link','wifi','manual','emergency','dark']){
 reset();grant('s');tick();
 if(condition==='link')haveSample=false;if(condition==='wifi')connected=false;if(condition==='manual')automatic=false;if(condition==='emergency')emergencyLatched=true;if(condition==='dark')averageRaw=4000;
 tick(1,false);assert.equal(driving,false,condition);assert.equal(approved,false,condition);assert.equal(pan,1500,condition);
}
reset();grant('t');tick();
for(let i=0;i<60;i++){if(i%10===0)grant('t');tick(100);tick(400);}
assert.equal(operatingMode,'TRACK_TIMEOUT_HOLD');assert.equal(approved,true);assert.equal(trackingTimedOut,true);
grant('t');tick();assert.equal(driving,false,'cached heartbeat cannot bypass timeout');
grant('new-check');tick(400);assert.equal(driving,true,'new AI check can clear movement timeout');
reset();grant('n');diffH=diffV=0;tick();assert.equal(operatingMode,'NO_DIRECTION_HOLD');assert.equal(approved,true);diffH=500;tick(400);assert.equal(driving,true);
reset();grant('v');diffH=0;diffV=1000;estimatedTiltDeg=220;tick();assert.equal(tilt,1700,'Auto UP is not blocked above old ceiling');tick(300);assert(estimatedTiltDeg>220,'estimate is not clamped');tick(400);assert.equal(tilt,1700,'Auto continues UP above 180');
reset();grant('negative');diffH=0;diffV=-1000;estimatedTiltDeg=-20;tick();assert.equal(tilt,1300,'Auto DOWN is not blocked below old minimum');
for(const [v,duration] of [[1000,300],[-1000,50]]){
 reset();grant('timing');diffH=1000;diffV=v;tick();
 tick(duration-1);assert.notEqual(tilt,1500,'tilt must drive until its directional duration');
 tick(1);assert.equal(tilt,1500,'tilt must stop at its directional duration');
 if(duration<100){assert.equal(pan,1700,'pan continues after short DOWN');tick(100-duration);assert.equal(pan,1500);}
 else assert.equal(pan,1500,'pan still stops by 100ms during long UP');
}
reset();grant('sensitive');diffH=120;spreadRaw=300;tick();assert.equal(driving,true,'smaller 120-count directional imbalance must now move');
reset();grant('higher-tilt');diffH=0;diffV=1000;estimatedTiltDeg=125;tick();assert.equal(tilt,1700,'up movement is allowed above old 120 ceiling');
reset();grant('old');tick(15001);assert.equal(approved,false,'backend WORK permission must remain fresh');assert.equal(operatingMode,'AI_REST');grant('old');tick();assert.equal(driving,true,'fresh same WORK state recovers automatically');
reset();grant('boot');sample.boot=2;tick();assert.equal(driving,false,'node reboot waits for refreshed permission');

`);
run(assert);console.log('PASS: production control bodies: WORK balance/imbalance auto-resume without a new AI check, REST inhibition, heartbeat freshness, faults, direction reversal, unbounded angle estimates and timeout.');

const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const root=path.resolve(__dirname,'../../..');
function body(source,name){const start=source.indexOf(name+'('),open=source.indexOf('{',start);assert(start>=0);let i=open+1,d=1;for(;d;i++){if(source[i]==='{')d++;if(source[i]==='}')d--;}return source.slice(open+1,i-1);}
const panelSource=fs.readFileSync(path.join(root,'hardware/LightNode/PanelPower.h'),'utf8');
let measure=body(panelSource,'measure').replace('Reading value; uint16_t rawBus = 0, rawShunt = 0;', 'const value={valid:false,at:0,millivolts:0,microamps:0}; let rawBus=busValue,rawShunt=shuntValue;')
 .replace('!readRegister(0x02, rawBus) || !readRegister(0x01, rawShunt)', '!busConnected || !shuntConnected')
 .replace(/const float /g,'const ').replace(/(\d+\.\d+)f\b/g,'$1');
const correction=Number(panelSource.match(/kCurrentCorrectionMa\s*=\s*([-\d.]+)f/)[1]);
const read=new Function('busValue','shuntValue','busConnected','shuntConnected', `const int16_t=x=>(x<<16)>>16,lroundf=Math.round,millis=()=>1000,kShuntOhms=0.1,kCurrentCorrectionMa=${correction}; ${measure}`);
let p=read((1375<<3)|2,5,true,true);assert.equal(p.valid,true);assert.equal(p.millivolts,5500);assert.equal(p.rawMicroamps,500,'10uV per bit / 0.1 ohm');assert.equal(p.microamps,2830,'calibration adds 2330 microamps exactly once');
p=read((1372<<3)|2,1100,true,true);assert.equal(p.millivolts,5499,'panel VIN+ includes shunt drop');assert.equal(p.rawMicroamps,110000);assert.equal(p.microamps,112330);
p=read((1375<<3)|2,65526,true,true);assert.equal(p.rawMicroamps,-1000,'raw signed current must not wrap');assert.equal(p.microamps,1330);
// Known zero-test samples: -2.3 mA -> +0.03 mA; residual negative noise stays signed.
p=read((815<<3)|2,65513,true,true);assert.equal(p.rawMicroamps,-2300);assert.equal(p.microamps,30);
p=read((815<<3)|2,65511,true,true);assert.equal(p.microamps,-170,'do not clamp residual negative current');
p=read((815<<3)|2,65514,true,true);assert.equal(p.microamps,130);
p=read((815<<3)|2,65486,true,true);assert.equal(p.microamps,-2670,'reverse current remains negative after correction');
assert.equal(read((1375<<3)|3,5,true,true).valid,false,'overflow is unavailable');
p=read((1375<<3)|2,5,false,true);assert.equal(p.valid,false,'I2C failure is unavailable');assert.equal(p.microamps,0,'never apply correction to a failed read');
const cloudSource=fs.readFileSync(path.join(root,'hardware/LightGateway/CloudLink.h'),'utf8');
const add=body(cloudSource,'addSensors').replace(/const uint32_t /g,'const ').replace(/const auto& /g,'const ').replace(/const bool /g,'const ').replace(/trackerSensors::/g,'trackerSensors.').replace(/\bnullptr\b/g,'null');
const serialize=new Function('sample','clockNow', `const payload={sensor_status:{},sensor_age_ms:{}},millis=()=>clockNow,isfinite=Number.isFinite,trackerSensors={kEnvironmentMaxAgeMs:6000,kPowerMaxAgeMs:5000,kWaterWetRaw:1500,kWaterDryRaw:1200};${add};return payload;`);
let sample={boot:123,environment:{temperature:28.5,humidity:55.2,lux:0,waterRaw:0,wet:false,dhtAt:9000,lightAt:9800,waterAt:9900},power:{boot:123,at:9100,valid:true,voltage:5.5,current:0.55}};
let data=serialize(sample,10000);assert.equal(data.temperature_c,28.5);assert.equal(data.ambient_light_lux,0);assert.equal(data.water_raw,0);assert.equal(data.rain_detected,false);assert.equal(data.panel_current_ma,0.55);assert.equal(data.sensor_status.water,'analog_input');
data=serialize(sample,17000);for(const key of ['temperature_c','humidity_pct','ambient_light_lux','rain_detected','water_raw','panel_voltage_v','panel_current_ma'])assert.equal(data[key],null,key+' must expire');
assert.equal(data.sensor_status.ina219,'stale');
sample.power.boot=124;assert.equal(serialize(sample,10000).panel_voltage_v,null,'never mix power from a different Node boot');
sample.power.boot=123;sample.power.valid=false;assert.equal(serialize(sample,10000).sensor_status.ina219,'unavailable');
sample.environment.temperature=NaN;assert.equal(serialize(sample,10000).temperature_c,null,'failed DHT never looks like 0 C');
console.log('PASS: production INA219 register conversion, signed current, I2C failure, sensor expiry, Node boot isolation, null-vs-zero and raw water semantics.');

const errorName=new Function('error',body(panelSource,'wireErrorName'));
assert.equal(errorName(0),'ACK');assert.equal(errorName(2),'NO_ADDRESS_ACK');
assert.equal(errorName(5),'TIMEOUT');assert.equal(errorName(99),'OTHER_I2C_ERROR');
console.log('PASS: INA219 diagnostics distinguish missing ACK, timeout and successful address response.');

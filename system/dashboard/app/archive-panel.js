"use client";
import {useEffect,useState} from "react";
const stamp=new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Bangkok",day:"2-digit",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
export default function ArchivePanel({api}){
  const [rows,setRows]=useState([]),[failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();let timer;
    async function refresh(){
      try{const response=await fetch(`${api}/solarMoving/backfill?limit=10`,{signal:controller.signal,cache:"no-store"});if(!response.ok)throw Error();const data=await response.json();if(!Array.isArray(data))throw Error();if(!controller.signal.aborted){setRows(data);setFailed(false);}}
      catch{if(!controller.signal.aborted)setFailed(true);}
      finally{if(!controller.signal.aborted)timer=setTimeout(refresh,5000);}
    }
    refresh();return()=>{controller.abort();clearTimeout(timer);};
  },[api]);
  return <section className="panel" aria-label="Recovered offline readings"><h2>Recovered offline readings</h2>
    <p className="panel-note">Readings saved while disconnected and delivered after reconnection. These do not control the motors or mark the tracker online.</p>
    {failed?<p className="panel-note" role="status">Recovery history unavailable. Restart the updated backend.</p>:!rows.length?<p className="panel-note">No recovered records yet.</p>:
      <ul className="archive-list">{rows.map(row=>{
        const sensor=row.reading??{},power=sensor.panel_voltage_v==null||sensor.panel_current_ma==null?null:sensor.panel_voltage_v*sensor.panel_current_ma;
        return <li key={row.id}><time>{row.captured_at?`${stamp.format(new Date(row.captured_at))} ICT`: `Clock unavailable · uptime ${Math.round(row.captured_uptime_ms/1000)} s`}</time><span>{power==null?"Power unavailable":`${power.toFixed(3)} mW`}</span><span>LDR {["top_left","top_right","bottom_left","bottom_right"].map(key=>sensor.ldr_raw?.[key]??"—").join(" / ")}</span></li>;
      })}</ul>}
    {rows.length>0&&<p className="panel-note">Showing the latest {rows.length} recovered records. Recovery refreshes every 5 seconds; daily energy summaries use live saved telemetry.</p>}
  </section>;
}

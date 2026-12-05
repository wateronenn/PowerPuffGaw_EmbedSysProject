"use client";
import { useState, useEffect } from "react";
import { bangkokDay, localInput, parseLocalInput, MAX_RANGE_MS, MIN_RANGE_MS } from "./chart-data";
const stamp = new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Bangkok", day:"2-digit", month:"short", hour:"2-digit", minute:"2-digit", second:"2-digit", hourCycle:"h23"});
export default function ChartControls({ view, range, onView, onRange, loading, meta, failed, count, live }) {
  const [error, setError] = useState("");
  useEffect(()=>setError(""),[view]);
  function custom(event) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const start = parseLocalInput(data.get("start")), end = parseLocalInput(data.get("end"));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end-start < MIN_RANGE_MS || end-start > MAX_RANGE_MS) {
      setError("Choose a range from 10 seconds to 24 hours."); return;
    }
    setError(""); onRange({start,end});
  }
  return <section className="panel chart-controls" aria-label="Chart time controls">
    <div className="panel-heading"><h2>Chart time range</h2><span className="range-state">{view.follow ? "Following live" : "Historical view"} · ICT</span></div>
    <div className="range-buttons">{[["5 min",300000],["15 min",900000],["1 hour",3600000],["6 hours",21600000]].map(([label,duration]) =>
      <button type="button" key={label} aria-pressed={view.follow && view.duration===duration} onClick={()=>onView({follow:true,duration})}>{label}</button>)}
      <button type="button" onClick={()=>onRange(bangkokDay())}>Today</button>
      <button type="button" onClick={()=>onView({follow:true,duration:range.end-range.start})}>Follow live</button>
    </div>
    <div className="range-buttons">
      <button type="button" aria-label="Earlier time range" onClick={()=>onRange({start:range.start-(range.end-range.start)/2,end:range.end-(range.end-range.start)/2})}>← Earlier</button>
      <button type="button" onClick={()=>onRange({start:range.start+(range.end-range.start)/4,end:range.end-(range.end-range.start)/4})}>Zoom in +</button>
      <button type="button" onClick={()=>onRange({start:range.start-(range.end-range.start)/2,end:range.end+(range.end-range.start)/2})}>Zoom out −</button>
      <button type="button" aria-label="Later time range" onClick={()=>onRange({start:range.start+(range.end-range.start)/2,end:range.end+(range.end-range.start)/2})}>Later →</button>
    </div>
    <form className="custom-range" key={`${view.follow}-${view.duration}-${view.start}-${view.end}`} onSubmit={custom}>
      <label>From (ICT)<input name="start" type="datetime-local" step="1" required defaultValue={localInput(range.start)} /></label>
      <label>To (ICT)<input name="end" type="datetime-local" step="1" required defaultValue={localInput(range.end)} /></label>
      <button type="submit">Apply range</button>
    </form>
    {error && <p role="alert">{error}</p>}
    <p className="panel-note" data-testid="chart-range">{stamp.format(range.start)} — {stamp.format(range.end)} ICT</p>
    <p className="panel-note" role="status">{loading ? "Loading saved history…" : failed ? "Saved history unavailable. Restart the updated backend; live charts can continue." : `${count.toLocaleString()} visible points`}{meta?.sampled ? " · Large range: selected original points including peaks; zoom in for full detail." : ""}{meta?.truncated ? " · History capped at the newest 25,000 readings in this range." : ""}</p>
    <p className="panel-note">{live ? "Live stream connected" : "Live stream paused"} · Hover/tap for values. Drag horizontally to move through time; Ctrl + scroll to zoom. Controls apply to power, climate and light charts.</p>
    <p className="panel-note">Live points arrive from the Gateway stream; charts redraw up to 4 times/sec. Saved readings are approximately 5 seconds apart. History refreshes every 60 seconds.</p>
  </section>;
}

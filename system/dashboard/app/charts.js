"use client";

import { useEffect, useRef, useState, memo } from "react";

const number = new Intl.NumberFormat("en-GB", { maximumSignificantDigits: 3, notation: "compact" });
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function minuteOfDay(date) {
  const [hour, minute] = clock.format(new Date(date)).split(":").map(Number);
  return hour * 60 + minute;
}

function Canvas({ label, draw, ...events }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!context) return;
    const redraw = () => {
      const { width, height } = canvas.getBoundingClientRect();
      if (!width || !height) return;
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.scale(ratio, ratio);
      draw(context, width, height);
    };
    redraw();
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [draw]);

  return <canvas ref={ref} role="img" aria-label={label} {...events} />;
}

function scale(values) {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const order = 10 ** Math.floor(Math.log10((high - low || 1) / 4));
  const interval = [1, 2, 2.5, 5, 10]
    .map((factor) => factor * order)
    .find((step) => step >= (high - low || 1) / 4);
  const min = Math.floor(low / interval) * interval;
  const max = Math.ceil((high || interval * 4) / interval) * interval;
  const ticks = Array.from({ length: Math.round((max - min) / interval) + 1 }, (_, i) => min + i * interval);
  return { min, max, ticks };
}

function chartText(ctx, text, x, y, align = "left", color = "#c4bab1") {
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(text, x, y);
}

function stroke(ctx, x1, y1, x2, y2, color) {
  ctx.beginPath();
  ctx.strokeStyle = color;
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function drawSeries(ctx, samples, item, x, y, fillBaseline) {
  let segment = [];
  const render = () => {
    if (!segment.length) return;
    ctx.beginPath();
    ctx.moveTo(...segment[0]);
    for (const point of segment.slice(1)) ctx.lineTo(...point);
    ctx.lineWidth = 2.25;
    ctx.strokeStyle = item.color;
    ctx.lineJoin = "round";
    const last = segment.at(-1);
    if (segment.length === 1) {
      ctx.arc(last[0], last[1], 2.5, 0, Math.PI * 2);
      ctx.fillStyle = item.color;
      ctx.fill();
    } else {
      ctx.stroke();
      if (fillBaseline !== null) {
        ctx.lineTo(last[0], fillBaseline);
        ctx.lineTo(segment[0][0], fillBaseline);
        ctx.closePath();
        ctx.fillStyle = "#f7960424";
        ctx.fill();
      }
    }
    segment = [];
  };

  let previous = null;
  for (const row of samples) {
    if (row[item.key] == null || (row.gap_before === true || (row.gap_before !== false && previous !== null && row.timestamp - previous > 120000))) render();
    if (row[item.key] != null) segment.push([x(row.timestamp), y(row[item.key])]);
    previous = row.timestamp;
  }
  render();
}

export function Legend({ items }) {
  return <div className="legend">{items.map(({ label, color, block }) => (
    <span key={label}><i className={block ? "legend-block" : ""} style={{ background: color }} />{label}</span>
  ))}</div>;
}

export const rainLegend = { label: "Rain (wet)", color: "#344960", block: true };

const detailedClock = new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Bangkok", hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const shortDate = new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Bangkok", day:"2-digit", month:"short"});

export const LineChart = memo(function LineChart({ label, rows, series, now, unit, secondaryUnit, fill = false, range, onRange }) {
  const [hover, setHover] = useState(null);
  const drag = useRef(null);
  const plotRef = useRef(null);
  const samples = rows.map(row=>({...row,timestamp:Date.parse(row.at)})).filter(row=>row.timestamp>=range.start && row.timestamp<=range.end);
  const hasData = samples.some(row=>series.some(({key})=>Number.isFinite(row[key])));
  const left=52;
  function position(event) {
    const box=event.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX-box.left-left)/(box.width-left-(secondaryUnit?43:12))));
  }
  const nearest = hover===null || !samples.length ? null : samples.reduce((best,row)=>Math.abs(row.timestamp-hover)<Math.abs(best.timestamp-hover)?row:best);
  // Install a non-passive wheel listener so Ctrl+scroll zooms the time axis,
  // rather than the entire browser page. Normal scrolling remains available.
  useEffect(()=>{
    const element=plotRef.current;
    const wheel=event=>{
      if (!event.ctrlKey) return;
      event.preventDefault();
      const box=element.getBoundingClientRect();
      const anchor=Math.min(1,Math.max(0,(event.clientX-box.left-left)/(box.width-left-(secondaryUnit?43:12))));
      const span=Math.min(86400000,Math.max(10000,(range.end-range.start)*Math.exp(event.deltaY*0.003)));
      const at=range.start+(range.end-range.start)*anchor;
      onRange({start:at-span*anchor,end:at+span*(1-anchor)});
    };
    element.addEventListener("wheel",wheel,{passive:false});
    return ()=>element.removeEventListener("wheel",wheel);
  },[range.start,range.end,onRange,secondaryUnit]);
  return <div className="interactive-chart" ref={plotRef}>
    {!hasData && <p className="chart-no-data">No readings in this time range.</p>}
    <Canvas label={label} onPointerDown={event=>{
      if (event.button!==0) return;
      drag.current={x:event.clientX,range}; event.currentTarget.setPointerCapture(event.pointerId);
      setHover(range.start+position(event)*(range.end-range.start));
    }} onPointerMove={event=>{
      if (drag.current) {
        const box=event.currentTarget.getBoundingClientRect();
        const shift=(event.clientX-drag.current.x)*(drag.current.range.end-drag.current.range.start)/(box.width-left-(secondaryUnit?43:12));
        onRange({start:drag.current.range.start-shift,end:drag.current.range.end-shift});
      } else setHover(range.start+position(event)*(range.end-range.start));
    }} onPointerUp={event=>{drag.current=null;if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}}
    onPointerCancel={()=>{drag.current=null;}} onPointerLeave={()=>{if(!drag.current)setHover(null);}}
    draw={(ctx,width,height)=>{
      const top=30,bottom=height-38,right=width-(secondaryUnit?43:12);
      const x=at=>left+(at-range.start)*(right-left)/(range.end-range.start);
      const bounds=scale(samples.flatMap(row=>series.filter(item=>!item.secondary).map(item=>row[item.key])).filter(Number.isFinite));
      const y=value=>bottom-(value-bounds.min)*(bottom-top)/(bounds.max-bounds.min);
      const yPercent=value=>bottom-value*(bottom-top)/100;
      ctx.font="11px system-ui";
      for(let i=0;i<samples.length;i++) {
        const row=samples[i];if(row.wet!==true)continue;
        const until=Math.min(range.end,samples[i+1]?.timestamp??row.timestamp+1000,row.timestamp+120000);
        ctx.fillStyle="#344960a8";ctx.fillRect(x(row.timestamp),top,Math.max(0,x(until)-x(row.timestamp)),bottom-top);
      }
      for(const tick of bounds.ticks){stroke(ctx,left,y(tick),right,y(tick),"#48423c");chartText(ctx,number.format(tick),left-8,y(tick)+4,"right");}
      chartText(ctx,unit,left-8,14,"right");
      if(secondaryUnit) for(const percent of [0,25,50,75,100])chartText(ctx,`${percent}%`,right+6,yPercent(percent)+4);
      const desired=(range.end-range.start)/Math.max(2,Math.floor((right-left)/90));
      const steps=[1000,2000,5000,10000,15000,30000,60000,120000,300000,600000,900000,1800000,3600000,7200000,10800000,21600000];
      const step=steps.find(value=>value>=desired)??21600000;
      for(let at=Math.ceil(range.start/step)*step;at<=range.end;at+=step){
        const text=step<60000?detailedClock.format(at):clock.format(at);
        chartText(ctx,text,Math.max(left+18,Math.min(right-18,x(at))),height-17,"center");
      }
      ctx.save();ctx.beginPath();ctx.rect(left,top,right-left,bottom-top);ctx.clip();
      for(const item of series){const seriesY=item.secondary?yPercent:y;drawSeries(ctx,samples,item,x,seriesY,fill?seriesY(0):null);}
      if(nearest){ctx.setLineDash([3,3]);stroke(ctx,x(nearest.timestamp),top,x(nearest.timestamp),bottom,"#fff4e8");ctx.setLineDash([]);}
      ctx.restore();
      const nowAt=now?new Date(now).getTime():null;
      if(nowAt!==null&&nowAt>=range.start&&nowAt<=range.end){ctx.lineWidth=1;ctx.setLineDash([3,4]);stroke(ctx,x(nowAt),top-6,x(nowAt),bottom,"#ddd0c1");ctx.setLineDash([]);}
    }}/>
    {nearest && <div className="chart-tooltip" role="status"><strong>{shortDate.format(nearest.timestamp)} {detailedClock.format(nearest.timestamp)}.{String(nearest.timestamp%1000).padStart(3,"0")} ICT</strong>{series.map(item=><span key={item.key} style={{color:item.color}}>{item.label}: {nearest[item.key]==null?"Unavailable":`${new Intl.NumberFormat("en-GB",{maximumFractionDigits:3}).format(nearest[item.key])} ${item.secondary?"% RH":unit}`}</span>)}</div>}
  </div>;
});

const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short" });

export function EnergyChart({ days }) {
  if (!days.some((day) => day.wh != null)) {
    return <p className="chart-empty">Energy is available after consecutive power readings.</p>;
  }
  return <Canvas label={days.map((day) => `${day.day}: ${day.wh == null ? "No data" : `${number.format(day.wh)} Wh`}`).join(", ")} draw={(ctx, width, height) => {
    const left = 37;
    const right = width - 12;
    const bottom = height - 30;
    const top = 25;
    const bounds = scale(days.map(({ wh }) => wh).filter(Number.isFinite));
    const y = (value) => bottom - (value - bounds.min) * (bottom - top) / (bounds.max - bounds.min);
    const slot = (right - left) / days.length;
    const bar = Math.min(64, slot * 0.54);
    ctx.font = "11px system-ui";
    chartText(ctx, "Wh", left - 11, 12, "right");
    for (const tick of bounds.ticks) {
      stroke(ctx, left, y(tick), right, y(tick), "#48423c");
      chartText(ctx, number.format(tick), left - 10, y(tick) + 4, "right");
    }
    days.forEach(({ day, wh }, index) => {
      const center = left + slot * (index + 0.5);
      const today = index === days.length - 1;
      if (wh != null) {
        ctx.fillStyle = today ? "#ffab34" : "#f79604";
        ctx.fillRect(center - bar / 2, Math.min(y(wh), y(0)), bar, Math.max(1, Math.abs(y(wh) - y(0))));
      } else {
        chartText(ctx, "–", center, y(0) - 7, "center");
      }
      chartText(ctx, today ? "Today" : weekday.format(new Date(day)), center, height - 7, "center", today ? "#ffab34" : undefined);
    });
  }} />;
}

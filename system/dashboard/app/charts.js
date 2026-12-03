"use client";

import { useEffect, useRef } from "react";

const number = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2, notation: "compact" });
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

export function minuteOfDay(date) {
  const [hour, minute] = clock.format(new Date(date)).split(":").map(Number);
  return hour * 60 + minute;
}

function Canvas({ label, draw }) {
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

  return <canvas ref={ref} role="img" aria-label={label} />;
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
    if (row[item.key] == null || (previous !== null && row.minute - previous > 5)) render();
    if (row[item.key] != null) segment.push([x(row.minute), y(row[item.key])]);
    previous = row.minute;
  }
  render();
}

export function Legend({ items }) {
  return <div className="legend">{items.map(({ label, color, block }) => (
    <span key={label}><i className={block ? "legend-block" : ""} style={{ background: color }} />{label}</span>
  ))}</div>;
}

export const rainLegend = { label: "Rain (wet)", color: "#344960", block: true };

export function LineChart({ label, rows, series, now, unit, secondaryUnit, fill = false }) {
  const samples = rows.map((row) => ({ ...row, minute: minuteOfDay(row.at) }));
  const hasData = samples.some((row) => series.some(({ key }) => Number.isFinite(row[key])));
  if (!hasData) return <p className="chart-empty">No readings available for today.</p>;

  return <Canvas label={label} draw={(ctx, width, height) => {
    const top = 30;
    const bottom = height - 30;
    const left = 44;
    const right = width - (secondaryUnit ? 43 : 12);
    const start = Math.min(360, Math.floor(samples[0].minute / 60) * 60);
    const end = Math.min(1440, Math.max(1260, samples.at(-1).minute + 5));
    const x = (minute) => left + (minute - start) * (right - left) / (end - start);
    const bounds = scale(samples.map((row) => row[series[0].key]).filter(Number.isFinite));
    const y = (value) => bottom - (value - bounds.min) * (bottom - top) / (bounds.max - bounds.min);
    const yPercent = (value) => bottom - value * (bottom - top) / 100;
    const nowMinute = now ? minuteOfDay(now) : null;

    ctx.font = "11px system-ui";
    for (const row of samples) {
      if (row.wet !== true) continue;
      const until = Math.min(end, row.minute + 5, nowMinute ?? end);
      ctx.fillStyle = "#344960a8";
      ctx.fillRect(x(row.minute), top, Math.max(0, x(until) - x(row.minute)), bottom - top);
    }
    for (const tick of bounds.ticks) {
      stroke(ctx, left, y(tick), right, y(tick), "#48423c");
      chartText(ctx, number.format(tick), left - 10, y(tick) + 4, "right");
    }
    chartText(ctx, unit, left - 10, 14, "right");
    if (secondaryUnit) {
      for (const percent of [0, 25, 50, 75, 100]) {
        chartText(ctx, `${percent}%`, right + 6, yPercent(percent) + 4);
      }
    }
    const step = width < 450 ? 360 : 180;
    for (let minute = Math.ceil(start / step) * step; minute <= end; minute += step) {
      const tick = `${String(minute / 60).padStart(2, "0")}:00`;
      chartText(ctx, tick, Math.max(left, Math.min(right - 6, x(minute))), height - 6, "center");
    }
    ctx.save();
    ctx.beginPath();
    ctx.rect(left - 3, top - 3, right - left + 6, bottom - top + 6);
    ctx.clip();
    for (const item of series) {
      const seriesY = item.secondary ? yPercent : y;
      drawSeries(ctx, samples, item, x, seriesY, fill ? seriesY(0) : null);
    }
    ctx.restore();
    if (nowMinute !== null && nowMinute >= start && nowMinute <= end) {
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      stroke(ctx, x(nowMinute), top - 6, x(nowMinute), bottom, "#ddd0c1");
      ctx.setLineDash([]);
      chartText(ctx, "now", x(nowMinute), 14, "center", "#fff4e8");
    }
  }} />;
}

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

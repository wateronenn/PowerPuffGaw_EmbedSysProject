"use client";

import { useEffect, useRef, useState } from "react";
import { EnergyChart, Legend, LineChart, minuteOfDay, rainLegend } from "./charts";

const API = (process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");
const ICT = "Asia/Bangkok";
const time = new Intl.DateTimeFormat("en-GB", {
  timeZone: ICT, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const liveTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: ICT, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const date = new Intl.DateTimeFormat("en-GB", { timeZone: ICT });
const numbers = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2 });
const powerSeries = [{ key: "power_w", label: "Panel power", color: "#f79604" }];
const climateSeries = [
  { key: "temperature_c", label: "Temperature", color: "#a9ccff" },
  { key: "humidity_pct", label: "Humidity", color: "#ff8383", secondary: true },
];
const lightSeries = [{ key: "light_lux", label: "Ambient light", color: "#fff4e8" }];
const sensors = [
  ["top_left", "Top left"], ["top_right", "Top right"],
  ["bottom_left", "Bottom left"], ["bottom_right", "Bottom right"],
];

function format(value, unit, decimals) {
  if (value == null) return "—";
  return `${decimals == null ? numbers.format(value) : value.toFixed(decimals)} ${unit}`;
}

async function read(path, signal) {
  const response = await fetch(`${API}/solarMoving/${path}`, { signal, cache: "no-store" });
  if (!response.ok) throw new Error("Telemetry request failed");
  return response.json();
}

function Metric({ label, value, note, className = "" }) {
  return <div className={`metric ${className}`}><dt>{label}</dt><dd>{value}</dd>{note && <p>{note}</p>}</div>;
}

function DashboardClock({ simulatedTime }) {
  const [now, setNow] = useState(null);

  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const minute = now ? minuteOfDay(now) : null;
  const day = now && minute >= 360 && minute < 1080;

  return <div className="dashboard-clock" role="group" aria-label="Bangkok clock">
    {now ? (
      <time dateTime={now.toISOString()}>
        <span className="clock-time">{liveTime.format(now)} <small>ICT</small></span>
        <span className="clock-detail">{date.format(now)} · {day ? "Day" : "Night"}</span>
      </time>
    ) : <span className="clock-detail">Loading clock…</span>}
    {simulatedTime && <span className="clock-detail">Simulated time · {simulatedTime} ICT</span>}
  </div>;
}

function EmergencyStop({ stopped, onStop }) {
  const dialog = useRef(null);
  const [key, setKey] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const response = await fetch(`${API}/solarMoving/emergency-stop`, {
        method: "POST",
        headers: { "X-Operator-Key": key },
        signal: AbortSignal.timeout(12000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || "Could not confirm the emergency stop.");
      if (!result.stopped) throw new Error("Could not confirm the emergency stop.");
      onStop(result);
      dialog.current.close();
    } catch (failure) {
      setError(failure.name === "TimeoutError" || failure instanceof TypeError
        ? "Unable to confirm the stop. Check the connection and retry."
        : failure.message);
    } finally {
      setPending(false);
    }
  }

  return <>
    <button type="button" className="stop-button" disabled={stopped} onClick={() => dialog.current.showModal()}>
      {stopped ? "Emergency stop latched" : "Emergency stop"}
    </button>
    <dialog ref={dialog} aria-labelledby="stop-title" onCancel={(event) => {
      if (pending) event.preventDefault();
    }} onClose={() => { setKey(""); setError(""); }}>
      <form onSubmit={submit}>
        <h2 id="stop-title">Emergency stop</h2>
        <p>This latches the backend stop and stops uploads, tracking decisions, and scheduled reports. Motor stop requires firmware support.</p>
        <label htmlFor="operator-key">Operator key</label>
        <input id="operator-key" type="password" autoComplete="off" required autoFocus
          value={key} disabled={pending} onChange={(event) => setKey(event.target.value)} />
        {error && <p className="stop-error" role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="secondary-button" disabled={pending} onClick={() => dialog.current.close()}>Cancel</button>
          <button type="submit" className="stop-button" disabled={pending}>{pending ? "Stopping…" : "Latch emergency stop"}</button>
        </div>
      </form>
    </dialog>
  </>;
}

export default function Dashboard() {
  const [now, setNow] = useState(null);
  const [status, setStatus] = useState(null);
  const [history, setHistory] = useState([]);
  const [series, setSeries] = useState(null);
  const [seriesFailed, setSeriesFailed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [confirmedStop, setConfirmedStop] = useState(null);
  const [allDecisions, setAllDecisions] = useState(false);

  useEffect(() => {
    setNow(new Date());
    const clock = setInterval(() => setNow(new Date()), 15000);
    const controller = new AbortController();
    let statusTimer;
    let seriesTimer;
    const refresh = async () => {
      const [latest, recent] = await Promise.allSettled([
        read("latest", controller.signal), read("history?limit=50", controller.signal),
      ]);
      if (controller.signal.aborted) return;
      setFailed(latest.status === "rejected");
      if (latest.status === "fulfilled") {
        setStatus(latest.value);
        if (latest.value.emergency_stop?.stopped) setConfirmedStop(latest.value.emergency_stop);
      }
      if (recent.status === "fulfilled") setHistory(recent.value);
      statusTimer = setTimeout(refresh, 5000);
    };
    const refreshSeries = async () => {
      try {
        setSeries(await read("dashboard-series", controller.signal));
        setSeriesFailed(false);
      } catch {
        if (!controller.signal.aborted) setSeriesFailed(true);
      } finally {
        if (!controller.signal.aborted) seriesTimer = setTimeout(refreshSeries, 30000);
      }
    };
    refresh();
    refreshSeries();
    return () => {
      controller.abort();
      clearInterval(clock);
      clearTimeout(statusTimer);
      clearTimeout(seriesTimer);
    };
  }, []);

  const reading = status?.reading;
  const tracking = status?.tracking;
  const simulatedTime = failed ? null : status?.simulated_time;
  const chartNow = simulatedTime ? null : now;
  const stopped = Boolean(confirmedStop);
  const wet = reading?.rain_detected;
  const today = series?.energy?.at(-1);
  const samples = series?.samples ?? [];
  const energyDays = (series?.energy ?? []).filter((day) => day.wh != null);
  const averageEnergy = energyDays.length
    ? energyDays.reduce((total, day) => total + day.wh, 0) / energyDays.length : null;
  const decisions = [...history].reverse().filter(
    (row) => row.tracking && row.tracking.reason !== "Waiting for the next 15-minute Gemini check.",
  );
  const adc = reading?.ldr_raw;
  const spread = adc ? Math.max(...Object.values(adc)) - Math.min(...Object.values(adc)) : null;
  const mode = stopped ? "Stopped"
    : !status?.online || failed ? "Unknown"
    : tracking?.action === "TRACK" ? "Tracking"
    : status.mode === "SLEEP" ? "Sleeping"
    : tracking?.action === "HOLD" ? "Holding"
    : status.mode === "WORK" ? "Ready" : "Resting";
  const online = Boolean(status?.online && !failed);
  const chartError = seriesFailed && <p className="notice" role="status">Could not refresh chart data.</p>;

  return (
    <main className="dashboard">
      <header className="topbar">
        <div className="topbar-title">
          <h1>Solar Tracker</h1>
          <DashboardClock simulatedTime={simulatedTime} />
        </div>
        <EmergencyStop stopped={stopped} onStop={setConfirmedStop} />
      </header>

      {stopped && <p className="stop-banner" role="status">
        🛑 Backend stopped at {time.format(new Date(confirmedStop.stopped_at))} ICT. Physical motor stop is unconfirmed.
      </p>}
      {failed && <p className="notice" role="status">Backend connection lost. Displayed readings may be outdated.</p>}

      <section aria-labelledby="panel-title">
        <h2 id="panel-title">Panel status</h2>
        <dl className="metrics">
          <Metric label="Tracker mode" value={mode}
            note={stopped ? "Emergency stop latched" : failed ? "Backend unavailable" : tracking?.reason ?? status?.reason} />
          <Metric label="Water sensor" value={wet == null ? "—" : wet ? "Wet" : "Dry"}
            note={reading?.received_at && `At ${time.format(new Date(reading.received_at))} ICT`}
            className={wet ? "metric-wet" : ""} />
          <Metric label="Output power" value={format(reading?.panel_power_w, "W")} />
          <Metric label="Panel voltage" value={format(reading?.panel_voltage_v, "V")} />
          <Metric label="Panel current" value={format(reading?.panel_current_ma, "mA")} />
          <Metric label="Energy today" value={format(today?.wh, "Wh")} className="metric-energy"
            note={series?.peak ? `Peak ${format(series.peak.power_w, "W")} at ${time.format(new Date(series.peak.at))}` : null} />
        </dl>
      </section>

      <section className="panel power-chart">
        <div className="panel-heading">
          <h2>Output power today</h2>
          <Legend items={[...powerSeries, rainLegend]} />
        </div>
        {chartError}
        <LineChart label="Today's panel output power in watts with wet periods shaded" rows={samples} series={powerSeries} now={chartNow} unit="W" fill />
      </section>

      <section className="panel">
        <h2>Light direction (LDR)</h2>
        <p className="panel-note">Sensor positions match the panel. Brighter cells show stronger light.</p>
        <div className="ldr-grid">
          {sensors.map(([key, name]) => {
            const value = adc?.[key];
            const brightness = value == null ? 0 : 22 + 78 * (1 - value / 4095);
            return <div className="ldr-cell" key={key} style={{ "--light": `${brightness}%` }}>
              <strong>{value == null ? "—" : numbers.format(value)}</strong><span>{name}</span>
            </div>;
          })}
        </div>
        {spread != null && <p className="panel-note">Maximum difference {numbers.format(spread)} ADC</p>}
      </section>

      <div className="panel-grid">
        <section className="panel compact-chart">
          <h2>Temperature &amp; humidity</h2>
          <p className="accent summary">{format(reading?.temperature_c, "°C")} · {format(reading?.humidity_pct, "% RH")}{wet != null && ` · Rain ${wet ? "wet" : "dry"}`}</p>
          <LineChart label="Today's temperature and relative humidity with wet periods shaded" rows={samples} series={climateSeries} now={chartNow} unit="°C" secondaryUnit />
          <Legend items={[...climateSeries, rainLegend]} />
        </section>
        <section className="panel compact-chart">
          <h2>Ambient light (BH1750)</h2>
          <p className="accent summary">{format(reading?.ambient_light_lux, "lx")}</p>
          <LineChart label="Today's ambient light in lux with wet periods shaded" rows={samples} series={lightSeries} now={chartNow} unit="lx" />
        </section>
      </div>

      <section className="panel energy-chart">
        <div className="panel-heading">
          <h2>Daily energy (last 7 days)</h2>
          {averageEnergy != null && <span className="accent">Average {format(averageEnergy, "Wh / day")}</span>}
        </div>
        <EnergyChart days={series?.energy ?? []} />
        {energyDays.length > 0 && <p className="panel-note">Estimated from consecutive power readings up to two minutes apart.</p>}
      </section>

      <div className="panel-grid">
        <section className="panel">
          <div className="panel-heading">
            <h2>AI decisions</h2>
            {decisions.length > 5 && <button className="text-button" type="button" aria-expanded={allDecisions}
              onClick={() => setAllDecisions(!allDecisions)}>{allDecisions ? "Show less" : "Show all"}</button>}
          </div>
          {decisions.length ? <ul className="decisions">
            {decisions.slice(0, allDecisions ? undefined : 5).map((row) => (
              <li key={row.id}>
                <time dateTime={row.received_at}>{time.format(new Date(row.received_at))}</time>
                <span className={`decision decision-${row.tracking.action.toLowerCase()}`}>{row.tracking.action}</span>
                <span>{row.tracking.reason}</span>
              </li>
            ))}
          </ul> : <p className="panel-note">No tracking decisions recorded yet.</p>}
        </section>

        <section className="panel">
          <h2>System health</h2>
          <div className="health-row">
            <span className={`health-dot ${online ? "connected" : ""}`} />
            <div><strong>Sensor node</strong><p>{reading?.device_id ?? "Awaiting telemetry"}</p></div>
            <span className="health-state">{online ? "Online" : "Offline"}</span>
          </div>
          <div className="health-row">
            <span className={`health-dot ${status && !failed ? "connected" : ""}`} />
            <div><strong>Backend API</strong><p>{stopped ? "Emergency stop latched" : "Telemetry and tracking decisions"}</p></div>
            <span className="health-state">{failed ? "Unreachable" : status ? "Connected" : "Connecting"}</span>
          </div>
          <dl className="health-metrics">
            <Metric label="Last upload" value={reading?.received_at ? time.format(new Date(reading.received_at)) : "—"} />
            <Metric label="Age of reading" value={format(status?.age_seconds, "s", 0)} />
            <Metric label="Pan command" value={reading?.pan_command ?? "—"} />
            <Metric label="Commanded tilt" value={format(reading?.tilt_deg, "°", 0)} />
          </dl>
        </section>
      </div>
    </main>
  );
}

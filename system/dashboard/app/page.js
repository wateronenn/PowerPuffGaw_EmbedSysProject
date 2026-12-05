"use client";

import { useEffect, useRef, useState, useCallback, useMemo } from "react";
import Link from "next/link";
import { EnergyChart, Legend, LineChart, minuteOfDay, rainLegend } from "./charts";

import ChartControls from "./chart-controls";
import ArchivePanel from "./archive-panel";
import { MAX_LIVE_POINTS, rangeFor, limitRange, liveChartPoint, mergeChartSamples } from "./chart-data";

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
const powerSeries = [{ key: "power_mw", label: "Panel power", color: "#f79604" }];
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

// API/storage use watts; convert only the Dashboard presentation to milliwatts.
function toMilliwatts(watts) {
  return watts == null ? null : watts * 1000;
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

function CheckAiNow({ disabled }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const sending = useRef(false);

  async function checkNow() {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setMessage("");
    setError(false);
    try {
      const response = await fetch(`${API}/solarMoving/ai-check`, {
        method: "POST", signal: AbortSignal.timeout(12000),
      });
      const result = await response.json();
      if (!response.ok || !result.queued) throw new Error(result.detail || "Could not request an AI check.");
      setMessage(result.message);
    } catch (failure) {
      setError(true);
      setMessage(failure.name === "TimeoutError" || failure instanceof TypeError
        ? "Could not confirm the request. Check the backend connection and retry."
        : failure.message);
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return <div className="ai-check-control">
    <button type="button" className="secondary-button" disabled={disabled || pending} onClick={checkNow}>
      {pending ? "Requesting…" : "Check AI now"}
    </button>
    {message && <p className={error ? "ai-check-error" : "ai-check-message"} role={error ? "alert" : "status"}>{message}</p>}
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
  const [liveLdr, setLiveLdr] = useState(null);
  const [liveFresh, setLiveFresh] = useState(false);

  const [chartView, setChartView] = useState({follow:true,duration:900000});
  const [chartClock, setChartClock] = useState(null);
  const [chartHistory, setChartHistory] = useState([]);
  const [chartMeta, setChartMeta] = useState(null);
  const [chartLoading, setChartLoading] = useState(true);
  const [chartFailed, setChartFailed] = useState(false);
  const [livePoints, setLivePoints] = useState([]);
  const liveBuffer = useRef([]);
  const chartViewRef = useRef(chartView);
  chartViewRef.current = chartView;
  const changeRange = useCallback(range=>setChartView({follow:false,...limitRange(range.start,range.end)}),[]);
  const visibleRange = useMemo(()=>rangeFor(chartView,chartClock??0),[chartView,chartClock]);

  useEffect(()=>{
    setChartClock(Date.now());
    let changed = -1;
    const timer=setInterval(()=>{
      if(chartViewRef.current.follow)setChartClock(Date.now());
      const latest=liveBuffer.current.at(-1)?.at;
      if(latest!==changed){changed=latest;setLivePoints([...liveBuffer.current]);}
    },250);
    return ()=>clearInterval(timer);
  },[]);

  useEffect(()=>{
    const controller=new AbortController();let timer;
    async function refresh(){
      const range=rangeFor(chartView,Date.now());
      const query=new URLSearchParams({start:new Date(range.start).toISOString(),end:new Date(range.end).toISOString(),max_points:"5000"});
      setChartLoading(true);
      try {
        const result=await read(`chart-data?${query}`,controller.signal);
        if(controller.signal.aborted)return;
        setChartHistory(result.samples??[]);setChartMeta(result);setChartFailed(false);
      } catch {if(!controller.signal.aborted)setChartFailed(true);}
      finally {if(!controller.signal.aborted){setChartLoading(false);timer=setTimeout(refresh,60000);}}
    }
    // Debounce dragging/wheel gestures; live drawing does not trigger DB requests.
    const debounce=setTimeout(refresh,300);
    return ()=>{controller.abort();clearTimeout(timer);clearTimeout(debounce);};
  },[chartView]);

  useEffect(() => {
    setNow(new Date());
    const clock = setInterval(() => setNow(new Date()), 15000);
    const controller = new AbortController();
    let statusTimer;
    let seriesTimer;
    const refresh = async () => {
      const [latest, recent] = await Promise.allSettled([
        read("latest", controller.signal), read("history?limit=200", controller.signal),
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

  useEffect(() => {
    const stream = new EventSource(`${API}/solarMoving/live`);
    let staleTimer;
    stream.addEventListener("ldr", (event) => {
      try {
        const frame = JSON.parse(event.data);
        const raw = frame.ldr_raw;
        if (!raw || !sensors.every(([key]) => Number.isInteger(raw[key]) && raw[key] >= 0 && raw[key] <= 4095)) return;
        const point=liveChartPoint(frame);
        if(point){
          const buffer=liveBuffer.current;
          if(buffer.at(-1)?.at!==point.at)buffer.push(point);
          if(buffer.length>MAX_LIVE_POINTS)buffer.splice(0,buffer.length-MAX_LIVE_POINTS);
        }
        setLiveLdr(frame);
        setLiveFresh(true);
        clearTimeout(staleTimer);
        staleTimer = setTimeout(() => setLiveFresh(false), 2000);
      } catch { /* Ignore incomplete or malformed frames. */ }
    });
    stream.onerror = () => setLiveFresh(false);
    return () => { clearTimeout(staleTimer); stream.close(); };
  }, []);

  const reading = status?.reading;
  const tracking = status?.tracking;
  const simulatedTime = failed ? null : status?.simulated_time;
  const chartNow = simulatedTime ? null : chartClock;
  const stopped = Boolean(confirmedStop);
  const manualActive = Boolean(status?.manual?.enabled);
  const sensorReading = liveFresh && liveLdr?.sensor_status ? liveLdr : reading;
  const panelPower = sensorReading?.panel_voltage_v == null || sensorReading?.panel_current_ma == null
    ? null : sensorReading.panel_voltage_v * sensorReading.panel_current_ma / 1000;
  const wet = sensorReading?.rain_detected;
  const today = series?.energy?.at(-1);
  const mergedSamples = useMemo(()=>mergeChartSamples(chartHistory,livePoints),[chartHistory,livePoints]);
  const samples = useMemo(()=>mergedSamples.filter(row=>{const at=Date.parse(row.at);return at>=visibleRange.start&&at<=visibleRange.end;}),[mergedSamples,visibleRange]);
  const powerSamples = useMemo(()=>samples.map((row) => ({ ...row, power_mw: toMilliwatts(row.power_w) })),[samples]);
  const energyDays = (series?.energy ?? []).filter((day) => day.wh != null);
  const averageEnergy = energyDays.length
    ? energyDays.reduce((total, day) => total + day.wh, 0) / energyDays.length : null;
  const seenDecisions = new Set();
  const decisionRows = [...history].reverse().filter((row) => {
    if (!row.tracking || row.tracking.source === "manual" || row.tracking.reason === "Waiting for the next 15-minute Gemini check.") return false;
    const id = row.tracking.decision_id ?? row.id;
    if (seenDecisions.has(id)) return false;
    seenDecisions.add(id);
    return true;
  });
  // Show a decision only when the WORK/REST state changes (oldest -> newest), then newest first.
  const decisionAt = (row) => Date.parse(row.tracking?.checked_at ?? row.received_at);
  const decisions = (() => {
    const changes = [];
    for (const row of [...decisionRows].sort((a, b) => decisionAt(a) - decisionAt(b))) {
      const label = row.tracking.action === "TRACK" ? "WORK" : "REST";
      if (!changes.length || changes[changes.length - 1].label !== label) changes.push({ label, row });
    }
    return changes.map((change) => change.row).reverse();
  })();
  const adc = liveLdr?.ldr_raw ?? reading?.ldr_raw;
  const spread = adc ? Math.max(...Object.values(adc)) - Math.min(...Object.values(adc)) : null;
  const motion = liveFresh ? liveLdr : reading;
  const motionNotes = {
    LOCAL_STOP: "Local stop latched on G27. Remove the stop wire and reset Gateway.",
    MANUAL_MOVING: "Manual movement requested.",
    MOVING: motion?.motor_driving ? "Following the brighter side." : "Following light; pausing briefly to read sensors.",
    BALANCED_HOLD: "Light balanced.",
    NO_DIRECTION_HOLD: "No clear direction in the light readings.",
    TRACK_TIMEOUT_HOLD: "Tracking timed out before balance.",
    TILT_LIMIT_HOLD: "Tilt movement limit reached.",
    AI_HOLD: "Waiting for operating permission.",
    AI_REST: "AI/backend requires rest or permission is unavailable.",
    NETWORK_HOLD: "Waiting for Wi-Fi.", LINK_HOLD: "Waiting for fresh LDR readings.",
    DARK_HOLD: "Not enough light.", MANUAL_HOLD: "Stopped manually.",
  };
  const motionNote = motion?.motion_reason === "MANUAL_MOVING" ? motionNotes.MANUAL_MOVING
    : manualActive && motion?.motion_reason === "MANUAL_HOLD" ? "Manual control ready."
    : motion?.motion_status === "MOVING" ? motionNotes.MOVING : motionNotes[motion?.motion_reason];
  const aiMode = stopped || status?.mode === "REST" || status?.mode === "SLEEP" ? "REST"
    : failed || !status?.online ? "UNKNOWN"
    : tracking?.action === "TRACK" ? "WORK" : tracking?.action === "HOLD" ? "REST" : "UNKNOWN";
  const mode = stopped ? "Stopped"
    : !status?.online || failed ? "Unknown"
    : motion?.motion_status === "MOVING" ? "Moving"
    : motion?.motion_status === "HOLD" ? "Holding"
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
        <div className="tracker-controls">
          <Link className="tab-link" href="/manual">Manual</Link>
          <CheckAiNow disabled={stopped || !online || manualActive} />
          <EmergencyStop stopped={stopped} onStop={setConfirmedStop} />
        </div>
      </header>

      {stopped && <p className="stop-banner" role="status">
        🛑 Backend stopped at {time.format(new Date(confirmedStop.stopped_at))} ICT. Physical motor stop is unconfirmed.
      </p>}
      {failed && <p className="notice" role="status">Backend connection lost. Displayed readings may be outdated.</p>}

      <section aria-labelledby="panel-title">
        <h2 id="panel-title">Panel status</h2>
        <dl className="metrics">
          <Metric label="Tracker mode" value={mode}
            note={stopped ? "Emergency stop latched" : failed ? "Backend unavailable" : `${manualActive ? "Control: MANUAL" : `AI: ${aiMode}`} · ${motionNote ?? tracking?.reason ?? status?.reason ?? "Waiting for data."}`} />
          <Metric label="Water sensor" value={wet == null ? "—" : wet ? "Wet" : "Dry"}
            note={sensorReading?.water_raw == null ? "Waiting for water ADC reading" : `Raw ${sensorReading.water_raw} ADC · wet ≥ ${sensorReading.water_wet_threshold_raw ?? "—"} / dry ≤ ${sensorReading.water_dry_threshold_raw ?? "—"}`}
            className={wet ? "metric-wet" : ""} />
          <Metric label="Output power" value={format(toMilliwatts(panelPower), "mW", 3)} />
          <Metric label="Panel voltage" value={format(sensorReading?.panel_voltage_v, "V")} />
          <Metric label="Panel current" value={format(sensorReading?.panel_current_ma, "mA")} />
          <Metric label="Energy today" value={format(today?.wh, "Wh")} className="metric-energy"
            note={series?.peak ? `Peak ${format(toMilliwatts(series.peak.power_w), "mW")} at ${time.format(new Date(series.peak.at))}` : null} />
        </dl>
      </section>

      {chartClock!==null && <ChartControls view={chartView} range={visibleRange} onView={setChartView} onRange={changeRange} loading={chartLoading} failed={chartFailed} meta={chartMeta} count={samples.length} live={liveFresh} />}

      <section className="panel power-chart">
        <div className="panel-heading">
          <h2>Output power</h2>
          <Legend items={[...powerSeries, rainLegend]} />
        </div>
        {chartError}
        <LineChart label="Today's panel output power in milliwatts with wet periods shaded" rows={powerSamples} range={visibleRange} onRange={changeRange} series={powerSeries} now={chartNow} unit="mW" fill />
      </section>

      <section className="panel">
        <h2>Light direction (LDR)</h2>
        <p className="panel-note">Sensor positions match the panel. Lower ADC means brighter light.</p>
        <p className="panel-note" role="status" data-testid="ldr-live-status">
          {liveLdr ? `${liveFresh ? "Live" : "Live data paused"} · ${liveLdr.sample_interval_ms} ms sample target · Sequence ${liveLdr.sequence}` : "Waiting for live LDR data · showing the last saved reading when available."}
        </p>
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
        {motion?.balance_threshold != null && <p className="panel-note">Balance threshold ≤ {motion.balance_threshold} ADC · Axis deadband ±{motion.direction_deadband} ADC</p>}
      </section>

      <div className="panel-grid">
        <section className="panel compact-chart">
          <h2>Temperature &amp; humidity</h2>
          <p className="accent summary">{format(sensorReading?.temperature_c, "°C")} · {format(sensorReading?.humidity_pct, "% RH")}{wet != null && ` · Rain ${wet ? "wet" : "dry"}`}</p>
          <LineChart label="Today's temperature and relative humidity with wet periods shaded" rows={samples} range={visibleRange} onRange={changeRange} series={climateSeries} now={chartNow} unit="°C" secondaryUnit />
          <Legend items={[...climateSeries, rainLegend]} />
        </section>
        <section className="panel compact-chart">
          <h2>Ambient light (BH1750)</h2>
          <p className="accent summary">{format(sensorReading?.ambient_light_lux, "lx")}</p>
          <LineChart label="Today's ambient light in lux with wet periods shaded" rows={samples} range={visibleRange} onRange={changeRange} series={lightSeries} now={chartNow} unit="lx" />
        </section>
      </div>

      <ArchivePanel api={API} />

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
                <time dateTime={row.received_at}>{time.format(new Date(row.tracking?.checked_at ?? row.received_at))}</time>
                <span className={`decision decision-${row.tracking.action.toLowerCase()}`}>{row.tracking.action === "TRACK" ? "WORK" : "REST"}</span>
                <span>{row.tracking.reason}{row.tracking.source ? ` · ${row.tracking.source === "llm" ? "Gemini" : "Rules"}` : ""}</span>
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
          {sensorReading?.sensor_status && <div className="sensor-health" aria-label="Sensor readings status">
            {[["ina219", "INA219 · Node SDA21/SCL22"], ["bh1750", "BH1750 · Gateway DAT21/SCL18"],
              ["dht22", "DHT · Gateway G19"], ["water", "Water · Gateway G34"]].map(([key, label]) => (
              <p key={key}><strong>{label}</strong>: {sensorReading.sensor_status[key] === "ok" ? "Reading" : sensorReading.sensor_status[key] === "analog_input" ? "ADC reading · connection unverified" : sensorReading.sensor_status[key] === "stale" ? "Waiting for fresh data" : "Unavailable"}</p>
            ))}
            <p className="panel-note">Weather/power readings update independently of the 75 ms LDR stream. Water thresholds need dry/wet calibration.</p>
          </div>}
          <dl className="health-metrics">
            <Metric label="Last upload" value={reading?.received_at ? time.format(new Date(reading.received_at)) : "—"} />
            <Metric label="Age of reading" value={format(status?.age_seconds, "s", 0)} />
            <Metric label="Pan command" value={motion?.pan_command ?? reading?.pan_command ?? "—"} />
            <Metric label="Estimated tilt" value={format(motion?.tilt_est_deg, "°", 1)}
              note={motion?.tilt_limits_enabled === false ? "Time estimate only · no angle limits" : "Time estimate only · update Gateway for no angle limits"} />
          </dl>
        </section>
      </div>
    </main>
  );
}

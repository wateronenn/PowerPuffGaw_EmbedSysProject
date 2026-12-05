"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

const API = (process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");

async function post(path, body, key, keepalive = false) {
  const response = await fetch(`${API}/solarMoving/manual/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Operator-Key": key },
    body: JSON.stringify(body), keepalive,
    ...(keepalive ? {} : { signal: AbortSignal.timeout(5000) }),
  });
  const result = await response.json();
  if (!response.ok) {
    const failure = new Error(result.detail || "Manual control request failed.");
    failure.status = response.status;
    throw failure;
  }
  return result;
}

export default function ManualPage() {
  const router = useRouter();
  const lease = useRef(null);
  const operator = useRef("");
  const serial = useRef(0);
  const mounted = useRef(false);
  const renewing = useRef(null);
  const exiting = useRef(false);
  const [enteredKey, setEnteredKey] = useState("");
  const [ready, setReady] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("Enter the operator key to enable Manual mode.");
  const [frame, setFrame] = useState(null);

  function requestNumber() {
    serial.current = Math.max(Date.now(), serial.current + 1);
    return serial.current;
  }

  async function renew() {
    if (exiting.current || !operator.current || !lease.current) return;
    if (renewing.current) return renewing.current;
    const task = (async () => {
      try {
        const state = await post("mode", { lease_id: lease.current, enabled: true }, operator.current);
        if (!mounted.current || exiting.current) return;
        const connected = state.enabled && state.lease_valid && state.gateway_online;
        setReady(connected);
        setReconnecting(!connected);
        setError("");
        setMessage("Manual mode active. Tap a direction to move briefly.");
      } catch (failure) {
        if (!mounted.current || exiting.current) return;
        if (failure.status === 401) operator.current = "";
        setReady(false);
        setReconnecting(Boolean(operator.current));
        setMessage(operator.current ? "Connection interrupted. Reconnecting automatically; motors are paused." : "Enter the operator key to enable Manual mode.");
        setError(failure.message);
      }
    })();
    renewing.current = task;
    try { await task; } finally { if (renewing.current === task) renewing.current = null; }
  }

  useEffect(() => {
    mounted.current = true;
    lease.current = sessionStorage.getItem("tracker-manual-lease") || crypto.randomUUID();
    sessionStorage.setItem("tracker-manual-lease", lease.current);
    const stop = () => {
      if (lease.current && operator.current) post("command", {
        lease_id: lease.current, direction: "STOP", request_no: requestNumber(),
      }, operator.current, true).catch(() => {});
    };
    // Renew well before the 15-second lease expires; never replay motor commands.
    const heartbeat = setInterval(renew, 2000);
    const resume = () => { if (document.visibilityState === "visible") renew(); };
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", resume);
    const stream = new EventSource(`${API}/solarMoving/live`);
    stream.addEventListener("ldr", event => {
      try { const value = JSON.parse(event.data); if (mounted.current) setFrame(value); } catch {}
    });
    window.addEventListener("pagehide", stop);
    return () => {
      mounted.current = false;
      clearInterval(heartbeat);
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", resume);
      stream.close();
      window.removeEventListener("pagehide", stop);
      stop();
    };
  }, []);

  async function unlock(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    operator.current = enteredKey;
    setEnteredKey("");
    await renew();
    if (mounted.current) setBusy(false);
  }

  async function move(direction) {
    if (!lease.current || !ready || (busy && direction !== "STOP")) return;
    setBusy(true);
    setError("");
    try {
      await post("command", { lease_id: lease.current, direction, request_no: requestNumber() }, operator.current);
      if (mounted.current) setMessage(direction === "STOP" ? "Stop requested." : `${direction} requested · one short movement.`);
    } catch (failure) {
      if (mounted.current) {
        setError(failure.message);
        setReady(false);
        if (failure.status === 401) operator.current = "";
        setReconnecting(Boolean(operator.current));
        setMessage("Movement was not confirmed. Reconnecting; the movement will not be retried.");
        // Renew the connection without replaying an uncertain movement.
        if (operator.current) void renew();
      }
    } finally { if (mounted.current) setBusy(false); }
  }

  async function returnAuto() {
    if (!lease.current || !operator.current) return;
    setBusy(true);
    exiting.current = true;
    try {
      await renewing.current;
      await post("mode", { lease_id: lease.current, enabled: false }, operator.current);
      router.push("/");
    } catch (failure) { exiting.current = false; setError(failure.message); setBusy(false); }
  }

  return <main className="dashboard manual-page">
    <header className="topbar">
      <div><h1>Manual control</h1><p className="panel-note">Control the two servos directly.</p></div>
      <nav className="tracker-controls" aria-label="Tracker pages">
        <Link href="/" className="tab-link">Dashboard</Link>
        <span className="tab-link active-tab" aria-current="page">Manual</span>
      </nav>
    </header>
    <section className="panel manual-panel">
      <div className="panel-heading"><h2>Direction controls</h2><span className={`manual-state ${ready ? "ready" : ""}`}>{ready ? "Manual ready" : reconnecting ? "Reconnecting…" : "Paused"}</span></div>
      <p className="panel-note">Each tap: Up 300 ms · Down 50 ms · Left/Right 100 ms. AI and LDR tracking are paused in Manual mode.</p>
      {error && <p className="manual-error" role="alert">{error}</p>}
      <p className="panel-note" role="status">{message}</p>
      {!ready && !reconnecting && <form className="manual-key-form" onSubmit={unlock}>
        <label htmlFor="manual-key">Operator key</label>
        <input id="manual-key" type="password" autoComplete="off" required value={enteredKey} onChange={event => setEnteredKey(event.target.value)} />
        <button type="submit" className="secondary-button" disabled={busy}>{busy ? "Connecting…" : "Enable Manual"}</button>
      </form>}
      <div className="direction-pad" aria-label="Motor directions">
        <button className="direction-up" aria-label="Up" disabled={!ready || busy} onClick={() => move("UP")}><span aria-hidden="true">↑</span>Up</button>
        <button className="direction-left" aria-label="Left" disabled={!ready || busy} onClick={() => move("LEFT")}><span aria-hidden="true">←</span>Left</button>
        <button className="direction-stop" aria-label="Stop motors" disabled={!ready} onClick={() => move("STOP")}>Stop</button>
        <button className="direction-right" aria-label="Right" disabled={!ready || busy} onClick={() => move("RIGHT")}><span aria-hidden="true">→</span>Right</button>
        <button className="direction-down" aria-label="Down" disabled={!ready || busy} onClick={() => move("DOWN")}><span aria-hidden="true">↓</span>Down</button>
      </div>
      <dl className="manual-readouts">
        <div><dt>Pan command · G23</dt><dd>{frame?.pan_command ?? "—"}</dd></div>
        <div><dt>Tilt command · G22</dt><dd>{frame?.tilt_command ?? "—"}</dd></div>
        <div><dt>Estimated tilt</dt><dd>{frame?.tilt_est_deg == null ? "—" : `${frame.tilt_est_deg.toFixed(1)}°`}</dd><p className="panel-note">Time estimate only · {frame?.tilt_limits_enabled === false ? "no angle limits" : "upload the latest Gateway to remove angle limits"}</p></div>
      </dl>
      <button type="button" className="secondary-button" disabled={busy || !ready} onClick={returnAuto}>Return to Auto</button>
      <p className="panel-note">Leaving this page stops manual movements. Use Return to Auto to resume automatic tracking.</p>
    </section>
  </main>;
}

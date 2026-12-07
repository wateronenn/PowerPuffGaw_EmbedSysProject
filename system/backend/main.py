import asyncio
import logging
import json
import os
import secrets
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

import httpx
from pydantic import BaseModel, ConfigDict, StrictBool, Field, field_validator
from dotenv import load_dotenv
from fastapi import FastAPI, Header, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse

from decision import DEFAULT_MODEL, decide, hold, log_decision
from chart_data import MAX_RAW_ROWS, chart_sample, select_chart_points
from status import THAILAND, LiveLdr, Telemetry, classify, describe

load_dotenv(Path(__file__).with_name(".env"))
logger = logging.getLogger("uvicorn.error")
GEMINI_INTERVAL_SECONDS = 15 * 60
MANUAL_LEASE_SECONDS = 15
MANUAL_COMMAND_SECONDS = 1.5
MANUAL_STATE_PATH = Path(__file__).with_name(".manual-mode.json")


class BackfillInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reading: Telemetry
    captured_at: datetime | None = None
    captured_uptime_ms: int = Field(ge=0, le=0xFFFFFFFF)
    gateway_boot_id: str = Field(min_length=1, max_length=64)

    @field_validator("captured_at")
    @classmethod
    def timezone_required(cls, value):
        if value is not None and value.utcoffset() is None:
            raise ValueError("captured_at requires a timezone")
        return value


class ManualModeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lease_id: UUID
    enabled: StrictBool


class ManualCommandInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lease_id: UUID
    direction: Literal["UP", "DOWN", "LEFT", "RIGHT", "STOP"]
    request_no: int = Field(ge=1, le=9007199254740991)


def load_manual_mode(path, tracker_id):
    try:
        saved = json.loads(path.read_text(encoding="utf-8"))
        return saved.get("tracker_id") == tracker_id and saved.get("enabled") is True
    except FileNotFoundError:
        return False
    except (OSError, ValueError, AttributeError):
        logger.warning("Manual mode state could not be read; starting paused in Manual.")
        return True


def persist_manual_mode(state, enabled):
    path = getattr(state, "manual_state_path", None)
    if path is None:
        return
    try:
        path.write_text(json.dumps({"tracker_id": state.tracker_id, "enabled": enabled}), encoding="utf-8")
    except OSError:
        raise HTTPException(503, "Could not save the control mode.")


def require_operator(state, key):
    if not state.operator_key:
        raise HTTPException(503, "Operator key is not configured on the backend.")
    if not secrets.compare_digest(key.encode(), state.operator_key.encode()):
        raise HTTPException(401, "Invalid operator key.")


def manual_view(state):
    now = asyncio.get_running_loop().time()
    enabled = bool(getattr(state, "manual_enabled", False))
    return {
        "enabled": enabled,
        "lease_valid": enabled and now < getattr(state, "manual_expires", 0),
        "gateway_online": now - getattr(state, "last_manual_poll", float("-inf")) < 3,
    }


def manual_control_payload(state):
    view = manual_view(state)
    command = getattr(state, "manual_command", None)
    now = asyncio.get_running_loop().time()
    view["command"] = None
    if view["lease_valid"] and command and now < command["expires"]:
        view["command"] = {
            "id": command["id"], "direction": command["direction"],
            "valid_for_ms": int((command["expires"] - now) * 1000),
        }
    return view


def require_manual_owner(state, lease_id):
    if not state.manual_enabled or state.manual_lease != str(lease_id):
        raise HTTPException(409, "This tab does not own manual control.")
    if not manual_view(state)["lease_valid"]:
        raise HTTPException(409, "Manual control paused. Reconnect to continue.")



def utc_now():
    return datetime.now(timezone.utc)


def load_settings():
    values = {
        "day_start": int(os.getenv("DAY_START_HOUR", "6")),
        "night_start": int(os.getenv("NIGHT_START_HOUR", "18")),
        "humidity": float(os.getenv("REST_HUMIDITY_PCT", "90")),
        "min_lux": float(os.getenv("WORK_MIN_LUX", "200")),
        "max_ldr": float(os.getenv("WORK_MAX_LDR", "1800")),
        "allow_ldr_only": os.getenv("ALLOW_LDR_ONLY_TRACKING", "true").strip().lower() == "true",
        "stale_after": float(os.getenv("STALE_AFTER_SECONDS", "30")),
    }
    if not 0 <= values["day_start"] < values["night_start"] <= 24:
        raise RuntimeError("Use 0 <= DAY_START_HOUR < NIGHT_START_HOUR <= 24")
    if not 0 <= values["humidity"] <= 100:
        raise RuntimeError("REST_HUMIDITY_PCT must be between 0 and 100")
    if values["stale_after"] <= 0 or values["min_lux"] < 0 or not 0 <= values["max_ldr"] <= 4095:
        raise RuntimeError("Invalid light or staleness settings")
    return values


class SupabaseStore:
    def __init__(self, client, project_url, key):
        self.client = client
        self.url = project_url.rstrip("/") + "/rest/v1"
        self.headers = {"apikey": key}
        # New secret keys use only apikey. Legacy service_role JWTs also use Bearer.
        if key.startswith("eyJ"):
            self.headers["Authorization"] = f"Bearer {key}"

    async def call(self, method, table, **kwargs):
        headers = {**self.headers, **kwargs.pop("headers", {})}
        response = await self.client.request(
            method, f"{self.url}/{table}", headers=headers, **kwargs
        )
        
        if response.is_error:
            print("Supabase error:", response.status_code, response.text)
        response.raise_for_status()
        return response.json() if response.content else None

    async def append(self, payload):
        rows = await self.call(
            "POST", "solar_readings",
            params={"on_conflict": "id"},
            headers={"Prefer": "resolution=ignore-duplicates,return=representation"},
            json={"id": payload["event_id"], "device_id": payload["device_id"], "payload": payload},
        )
        return rows[0] if rows else None

    async def append_archive(self, tracker_id, record):
        # Same existing table, separate storage namespace: archives cannot make
        # /latest look online, change AI state, or inflate daily live energy.
        archive_id = tracker_id + ":archive"
        payload = record.model_dump(mode="json")
        payload.update(device_id=tracker_id, historical=True)
        reading = payload["reading"]
        rows = await self.call("POST", "solar_readings",
            params={"on_conflict": "id"},
            headers={"Prefer": "resolution=ignore-duplicates,return=representation"},
            json={"id": reading["event_id"], "device_id": archive_id, "payload": payload})
        existing = rows[0] if rows else await self.get_event(archive_id, reading["event_id"])
        if not existing:
            # The original live insert may have succeeded but its ACK was lost.
            # A retry is acknowledged only if that same device already owns it.
            existing = await self.get_event(tracker_id, reading["event_id"])
        if not existing:
            raise HTTPException(409, "Event ID belongs to another storage namespace.")
        return existing

    async def get_event(self, device_id, event_id):
        rows = await self.call(
            "GET", "solar_readings",
            params={
                "id": f"eq.{event_id}",
                "device_id": f"eq.{device_id}",
                "select": "received_at,payload",
                "limit": "1",
            },
        )
        return rows[0] if rows else None

    async def latest(self, device_id):
        rows = await self.history(device_id, 1)
        return rows[0] if rows else None

    async def history(self, device_id, limit):
        return await self.call(
            "GET", "solar_readings",
            params={
                "select": "id,device_id,received_at,payload",
                "device_id": f"eq.{device_id}",
                "order": "received_at.desc,id.desc",
                "limit": str(limit),
            },
        )

    async def chart_window(self, device_id, start, end):
        rows = []
        # Select only chart fields, not full payloads or AI decisions. PostgREST
        # may cap a response at 1000 rows, so page until the fixed range is read.
        while len(rows) <= MAX_RAW_ROWS:
            size = min(1000, MAX_RAW_ROWS + 1 - len(rows))
            page = await self.call("GET", "solar_readings", params={
                "select": "received_at,panel_voltage_v:payload->panel_voltage_v,panel_current_ma:payload->panel_current_ma,temperature_c:payload->temperature_c,humidity_pct:payload->humidity_pct,ambient_light_lux:payload->ambient_light_lux,rain_detected:payload->rain_detected",
                "device_id": f"eq.{device_id}",
                "and": f"(received_at.gte.{start.isoformat()},received_at.lte.{end.isoformat()})",
                "order": "received_at.desc,id.desc", "limit": str(size), "offset": str(len(rows)),
            })
            rows.extend(page)
            if len(page) < size:
                break
        truncated = len(rows) > MAX_RAW_ROWS
        return [chart_sample(row) for row in reversed(rows[:MAX_RAW_ROWS])], truncated

    async def report_state(self, device_id):
        rows = await self.call(
            "GET", "solar_reports",
            params={"device_id": f"eq.{device_id}", "select": "*", "limit": "1"},
        )
        return rows[0] if rows else None

    async def record_report(self, device_id, timestamp, message_id):
        await self.call(
            "POST", "solar_reports",
            params={"on_conflict": "device_id"},
            headers={"Prefer": "resolution=merge-duplicates,return=minimal"},
            json={
                "device_id": device_id,
                "last_sent_at": timestamp.isoformat(),
                "discord_message_id": message_id,
            },
        )

    async def dashboard_series(self, device_id, day):
        return await self.call(
            "POST", "rpc/solar_dashboard_series",
            json={"p_device_id": device_id, "p_day": day.isoformat()},
        )

    async def emergency_stop(self, device_id):
        rows = await self.call(
            "GET", "solar_emergency_stops",
            params={"device_id": f"eq.{device_id}", "select": "stopped_at", "limit": "1"},
        )
        return rows[0]["stopped_at"] if rows else None

    async def latch_stop(self, device_id):
        await self.call(
            "POST", "solar_emergency_stops",
            params={"on_conflict": "device_id"},
            headers={"Prefer": "resolution=ignore-duplicates,return=minimal"},
            json={"device_id": device_id},
        )


async def stopped_at(state):
    if not state.stopped_at:
        stamp = await state.store.emergency_stop(state.tracker_id)
        if stamp:
            state.stopped_at = stamp
            for task in state.inference_tasks:
                task.cancel()
            reporter_task = state.reporter_task
            if reporter_task and reporter_task is not asyncio.current_task():
                reporter_task.cancel()
    return state.stopped_at


def require_device(state, key):
    if not secrets.compare_digest(key.encode(), state.device_key.encode()):
        raise HTTPException(401, "Invalid X-Device-Key")


async def require_running(state):
    stamp = await stopped_at(state)
    if stamp:
        raise HTTPException(423, {"stopped": True, "stopped_at": stamp})


async def send_discord(state, content):
    response = await state.http.post(
        f"https://discord.com/api/v10/channels/{state.discord_channel}/messages",
        headers={
            "Authorization": f"Bot {state.discord_token}",
            "User-Agent": "SolarTracker/1.0",
        },
        json={"content": content, "allowed_mentions": {"parse": []}},
    )
    response.raise_for_status()
    return response


async def report_if_due(state):
    now = utc_now()
    row = await state.store.latest(state.tracker_id)
    status = describe(row, now, state.settings)

    if status["mode"] is None:
        # Unknown status (offline or stale data): alert once per outage, no periodic reports.
        if not state.offline_alerted and not await stopped_at(state):
            await send_discord(
                state,
                f"------------------\n"
                f"⚠️ Solar Tracker — {state.tracker_id}: status unknown, sensor node offline.\n"
                f"Reason: {status['reason']}\n"
                f"Time: {now.astimezone(THAILAND):%Y-%m-%d %H:%M:%S} ICT",
            )
            state.offline_alerted = True
        return
    state.offline_alerted = False

    previous = await state.store.report_state(state.tracker_id)
    if previous:
        last_sent = datetime.fromisoformat(previous["last_sent_at"].replace("Z", "+00:00"))
        if (now - last_sent).total_seconds() < state.report_interval:
            return

    mode = status["mode"]
    connection = "Online" if status["online"] else "Offline / awaiting data"
    reading = status["reading"]
    content = (
        f"------------------\n"
        f"☀️ Solar Tracker — {state.tracker_id} 📣\n"
        f"Status: {mode}\nConnection: {connection}\n"
        f"Reason: {status['reason']}\n"
        f"Time: {now.astimezone(THAILAND):%Y-%m-%d %H:%M:%S} ICT"
    )
    if reading:
        content += (
            f"\nLast sensor upload ⚡: {reading['received_at']}"
            f"\nTemperature 🌡️ : {reading.get('temperature_c')} °C"
            f" | Humidity 💧 : {reading.get('humidity_pct')}%"
            f"\nLight ☀️ : {reading.get('ambient_light_lux')} lx"
            f" | Rain detected 🌧️ : {reading.get('rain_detected')}\n"
        )

    if await stopped_at(state):
        return
    response = await send_discord(state, content)
    sent_at = utc_now()
    # Retain a successful delivery locally even if saving its timestamp temporarily fails.
    state.pending_report = (sent_at, response.json()["id"])
    await save_pending_report(state)


async def save_pending_report(state):
    if state.pending_report:
        timestamp, message_id = state.pending_report
        await state.store.record_report(state.tracker_id, timestamp, message_id)
        state.pending_report = None


async def reporter(state):
    while True:
        try:
            if await stopped_at(state):
                return
            if state.pending_report:
                await save_pending_report(state)
            else:
                await report_if_due(state)
        except (httpx.HTTPError, ValueError, KeyError):
            logger.warning("Status report failed. Retrying in 60 seconds.")
        await asyncio.sleep(60)


@asynccontextmanager
async def lifespan(app):
    url = os.getenv("SUPABASE_URL", "")
    key = os.getenv("SUPABASE_SECRET_KEY", "")
    device_key = os.getenv("DEVICE_API_KEY", "")
    if not url.startswith("https://") or not key or not device_key:
        raise RuntimeError("Configure SUPABASE_URL, SUPABASE_SECRET_KEY and DEVICE_API_KEY in backend/.env")

    state = app.state
    state.settings = load_settings()
    state.allow_simulated_time = os.getenv("ALLOW_SIMULATED_TIME", "").lower() == "true"
    state.device_key = device_key
    state.operator_key = os.getenv("EMERGENCY_STOP_KEY", "").strip()
    state.stopped_at = None
    state.inference_tasks = set()
    state.live_frame = None
    state.live_subscribers = set()
    state.next_gemini_call = float("-inf")
    state.last_ai_decision = None
    state.manual_enabled = False
    state.manual_state_path = MANUAL_STATE_PATH
    state.manual_lease = None
    state.manual_expires = 0
    state.manual_command = None
    state.manual_request_no = 0
    state.last_manual_poll = float("-inf")
    state.control_lock = asyncio.Lock()
    state.control_checked_at = float("-inf")
    state.reporter_task = None
    # Start as alerted so a restart during an outage does not send a stale alert.
    state.offline_alerted = True
    state.tracker_id = os.getenv("TRACKER_ID", "tracker-01")
    state.manual_enabled = load_manual_mode(state.manual_state_path, state.tracker_id)
    state.gemini_api_key = os.getenv("GEMENI_API_KEY", "").strip()
    state.gemini_model = os.getenv("GEMINI_MODEL", "").strip() or DEFAULT_MODEL
    state.discord_token = os.getenv("DISCORD_BOT_TOKEN", "")
    state.discord_channel = os.getenv("DISCORD_CHANNEL_ID", "")
    state.report_interval = int(os.getenv("REPORT_INTERVAL_SECONDS", "900"))
    if state.report_interval < 1:
        raise RuntimeError("REPORT_INTERVAL_SECONDS must be positive")
    if bool(state.discord_token) != bool(state.discord_channel):
        raise RuntimeError("Set both Discord token and channel, or leave both empty")
    state.pending_report = None

    async with httpx.AsyncClient(timeout=10) as client:
        state.http = client
        state.store = SupabaseStore(client, url, key)
        # Check the schema/credentials before accepting uploads.
        await state.store.latest(state.tracker_id)
        await state.store.report_state(state.tracker_id)
        if state.discord_token:
            state.reporter_task = asyncio.create_task(reporter(state))
        try:
            yield
        finally:
            if state.reporter_task:
                state.reporter_task.cancel()
                with suppress(asyncio.CancelledError):
                    await state.reporter_task


app = FastAPI(title="Solar Tracker Supabase API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[os.getenv("DASHBOARD_ORIGIN", "http://localhost:3000")],
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-Operator-Key"],
)


@app.post("/solarMoving/live")
async def live_ldr(request: Request, reading: LiveLdr, x_device_key: str = Header(default="")):
    """Latest-only RAM telemetry: no database writes, AI calls, or motor permits."""
    state = request.app.state
    require_device(state, x_device_key)
    if reading.device_id != state.tracker_id:
        raise HTTPException(400, "Unknown device_id")
    if state.stopped_at:
        raise HTTPException(423, "Emergency stop is latched.")
    previous = state.live_frame
    if previous and previous["boot_id"] == reading.boot_id:
        difference = (reading.sequence - previous["sequence"]) & 0xFFFFFFFF
        if difference == 0 or difference >= 0x80000000:
            return {"accepted": False, "sequence": previous["sequence"]}
    frame = {**reading.model_dump(), "received_at": utc_now().isoformat()}
    state.live_frame = frame
    for queue in tuple(state.live_subscribers):
        if queue.full():
            queue.get_nowait()
        queue.put_nowait(frame)
    return {"accepted": True, "sequence": reading.sequence}


@app.get("/solarMoving/live")
async def stream_ldr(request: Request):
    state = request.app.state

    async def events():
        queue = asyncio.Queue(maxsize=1)
        state.live_subscribers.add(queue)
        try:
            cached = state.live_frame
            if cached and (utc_now() - datetime.fromisoformat(cached["received_at"])).total_seconds() < 2:
                queue.put_nowait(cached)
            yield ": connected\n\n"
            while not await request.is_disconnected():
                try:
                    frame = await asyncio.wait_for(queue.get(), timeout=10)
                    yield "event: ldr\ndata: " + json.dumps(frame, separators=(",", ":")) + "\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            state.live_subscribers.discard(queue)

    return StreamingResponse(events(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no",
    })


@app.post("/solarMoving/backfill", status_code=201)
async def backfill(request: Request, record: BackfillInput, x_device_key: str = Header(default="")):
    """Archive only: no AI, motor permits, live freshness or report triggers."""
    state = request.app.state
    require_device(state, x_device_key)
    if record.reading.device_id != state.tracker_id:
        raise HTTPException(400, "Unknown device_id")
    if record.captured_at and record.captured_at > utc_now():
        raise HTTPException(400, "captured_at is in the future")
    try:
        await require_running(state)
        await state.store.append_archive(state.tracker_id, record)
    except httpx.HTTPError:
        raise HTTPException(503, "Archive storage unavailable; retry with the same event_id.")
    return {"stored": True, "event_id": str(record.reading.event_id), "historical": True}


@app.get("/solarMoving/backfill")
async def backfill_history(request: Request, limit: int = Query(default=20, ge=1, le=100)):
    state = request.app.state
    try:
        rows = await state.store.history(state.tracker_id + ":archive", limit)
    except httpx.HTTPError:
        raise HTTPException(503, "Archive history unavailable")
    return [{"id": row["id"], "received_at": row["received_at"], **row["payload"]} for row in rows]


@app.post("/solarMoving", status_code=201)
async def ingest(
    request: Request,
    reading: Telemetry,
    x_device_key: str = Header(default=""),
    x_simulated_time: str | None = Header(default=None, pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$"),
):
    state = request.app.state
    require_device(state, x_device_key)
    if reading.device_id != state.tracker_id:
        raise HTTPException(400, "Unknown device_id")

    payload = reading.model_dump(mode="json")
    if x_simulated_time is not None:
        if not state.allow_simulated_time:
            raise HTTPException(403, "Set ALLOW_SIMULATED_TIME=true on the test backend.")
        payload["simulated_time"] = x_simulated_time
    event_id = payload["event_id"]
    inserted = None
    try:
        await require_running(state)
        row = await state.store.get_event(reading.device_id, event_id)
        if row is None:
            if state.stopped_at:
                await require_running(state)
            policy = classify(payload, utc_now(), state.settings)
            clock_now = asyncio.get_running_loop().time()
            needs_gemini = policy["mode"] == "WORK" and bool(state.gemini_api_key)
            if getattr(state, "manual_enabled", False):
                payload["tracking"] = hold("Manual control is enabled.", "manual")
            elif needs_gemini and clock_now < state.next_gemini_call:
                # Waiting for the next check is not a new AI HOLD command.
                # Reuse the decision ID so Gateway can finish its current
                # session, without re-opening a completed one on every upload.
                cached = getattr(state, "last_ai_decision", None) if reading.session_tracking else None
                payload["tracking"] = cached or hold("Waiting for the next 15-minute Gemini check.")
            else:
                # Reserve before yielding so simultaneous uploads share the limit.
                if needs_gemini:
                    state.next_gemini_call = clock_now + GEMINI_INTERVAL_SECONDS
                task = asyncio.create_task(decide(
                    state.http, payload, policy,
                    api_key=state.gemini_api_key, model=state.gemini_model,
                ))
                state.inference_tasks.add(task)
                try:
                    result = await task
                    payload["tracking"] = {**result, "decision_id": event_id, "checked_at": utc_now().isoformat()}
                    if needs_gemini:
                        state.last_ai_decision = payload["tracking"]
                except asyncio.CancelledError:
                    await require_running(state)
                    raise
                finally:
                    state.inference_tasks.discard(task)
            await require_running(state)
            inserted = await state.store.append(payload)
            # A concurrent retry may have inserted the same event first.
            row = inserted or await state.store.get_event(reading.device_id, event_id)
            if row is None:
                raise HTTPException(409, "Event ID is already in use.")
        await require_running(state)
    except httpx.HTTPError:
        raise HTTPException(503, "Cloud storage unavailable. Retry with the same event_id.")

    if inserted:
        log_decision(logger, event_id, row["payload"]["tracking"])
    status = describe(row, utc_now(), state.settings)
    return {
        "stored": True,
        "event_id": event_id,
        "mode": status["mode"],
        "reason": status["reason"],
        "policy_source": status["policy_source"],
        "tracking": status["tracking"],
        "simulated_time": status["simulated_time"],
    }


@app.get("/solarMoving/latest")
async def latest(request: Request):
    state = request.app.state
    try:
        row = await state.store.latest(state.tracker_id)
        stamp = await stopped_at(state)
    except httpx.HTTPError:
        raise HTTPException(503, "Cloud storage unavailable")
    status = describe(row, utc_now(), state.settings)
    if stamp:
        status.update(mode="STOPPED", reason="Emergency stop is latched.", tracking=None)
    return {**status, "emergency_stop": {"stopped": bool(stamp), "stopped_at": stamp}, "manual": manual_view(state)}


@app.post("/solarMoving/ai-check")
async def request_ai_check(request: Request):
    """Reset the interval; inference still uses the next fresh device upload."""
    state = request.app.state
    try:
        await require_running(state)
        if not state.gemini_api_key:
            raise HTTPException(503, "Gemini API key is not configured.")
        row = await state.store.latest(state.tracker_id)
    except httpx.HTTPError:
        raise HTTPException(503, "Cloud storage unavailable.")
    if not describe(row, utc_now(), state.settings)["online"]:
        raise HTTPException(409, "Tracker is offline. Wait for fresh Gateway data.")
    if state.inference_tasks:
        raise HTTPException(409, "An AI check is already in progress.")
    # No await between checking in-flight work and resetting the reservation.
    state.next_gemini_call = float("-inf")
    logger.info("AI check requested for %s; waiting for a fresh device upload", state.tracker_id)
    return {
        "queued": True,
        "message": "AI timer reset. The next fresh Gateway upload will be checked; normal light and weather rules still apply.",
    }


@app.post("/solarMoving/emergency-stop")
async def emergency_stop(request: Request, x_operator_key: str = Header(default="")):
    state = request.app.state
    if not state.operator_key:
        raise HTTPException(503, "Emergency stop key is not configured on the backend.")
    if not secrets.compare_digest(x_operator_key.encode(), state.operator_key.encode()):
        raise HTTPException(401, "Invalid emergency stop key.")
    was_stopped = bool(state.stopped_at)
    try:
        await state.store.latch_stop(state.tracker_id)
        stamp = await stopped_at(state)
    except httpx.HTTPError:
        raise HTTPException(503, "Could not confirm the emergency stop.")
    if not stamp:
        raise HTTPException(503, "Could not confirm the emergency stop.")
    logger.warning("🛑 Emergency stop latched for %s", state.tracker_id)
    if not was_stopped and state.discord_token:
        try:
            await send_discord(
                state,
                f"------------------\n"
                f"🛑 Solar Tracker — {state.tracker_id}: EMERGENCY STOP latched from the dashboard.\n"
                f"Motors are disabled until the stop is cleared.\n"
                f"Time: {utc_now().astimezone(THAILAND):%Y-%m-%d %H:%M:%S} ICT",
            )
        except httpx.HTTPError:
            logger.warning("Emergency stop alert could not be sent to Discord.")
    return {"stopped": True, "stopped_at": stamp}


@app.get("/solarMoving/manual")
async def manual_status(request: Request):
    return manual_view(request.app.state)


@app.post("/solarMoving/manual/mode")
async def manual_mode(request: Request, body: ManualModeInput, x_operator_key: str = Header(default="")):
    state = request.app.state
    require_operator(state, x_operator_key)
    try:
        await require_running(state)
    except httpx.HTTPError:
        raise HTTPException(503, "Could not verify the emergency stop state.")
    now = asyncio.get_running_loop().time()
    owner = str(body.lease_id)
    view = manual_view(state)
    if body.enabled:
        if not view["gateway_online"]:
            raise HTTPException(409, "Gateway manual control is offline. Upload the latest Gateway firmware and check Wi-Fi.")
        if view["lease_valid"] and state.manual_lease != owner:
            raise HTTPException(409, "Another tab is using manual control.")
        if not state.manual_enabled or state.manual_lease != owner:
            state.manual_command = None
            state.manual_request_no = 0
        if not state.manual_enabled:
            persist_manual_mode(state, True)
        state.manual_enabled = True
        state.manual_lease = owner
        state.manual_expires = now + MANUAL_LEASE_SECONDS
    else:
        if state.manual_enabled and state.manual_lease != owner:
            raise HTTPException(409, "This tab does not own manual control.")
        persist_manual_mode(state, False)
        state.manual_enabled = False
        state.manual_command = None
        state.manual_expires = 0
    return manual_view(state)


@app.post("/solarMoving/manual/command")
async def manual_command(request: Request, body: ManualCommandInput, x_operator_key: str = Header(default="")):
    state = request.app.state
    require_operator(state, x_operator_key)
    if state.stopped_at:
        raise HTTPException(423, "Emergency stop is latched.")
    require_manual_owner(state, body.lease_id)
    if not manual_view(state)["gateway_online"]:
        raise HTTPException(409, "Gateway is offline.")
    if body.request_no <= state.manual_request_no:
        raise HTTPException(409, "A newer manual request was already received.")
    state.manual_request_no = body.request_no
    state.manual_command = {
        "id": str(uuid4()), "direction": body.direction,
        "expires": asyncio.get_running_loop().time() + MANUAL_COMMAND_SECONDS,
    }
    return {"queued": True, "direction": body.direction, "pulse_ms": {"UP": 300, "DOWN": 50}.get(body.direction, 100)}


@app.get("/solarMoving/control")
async def control(request: Request, response: Response, x_device_key: str = Header(default=""), manual_protocol: bool = False):
    state = request.app.state
    require_device(state, x_device_key)
    try:
        async with state.control_lock:
            now = asyncio.get_running_loop().time()
            if now - state.control_checked_at >= 0.5:
                await stopped_at(state)
                state.control_checked_at = asyncio.get_running_loop().time()
            stamp = state.stopped_at
    except httpx.HTTPError:
        raise HTTPException(503, "Could not verify tracker control state.")
    if manual_protocol:
        state.last_manual_poll = asyncio.get_running_loop().time()
    response.headers["Cache-Control"] = "no-store"
    return {"stopped": bool(stamp), "stopped_at": stamp, "manual": manual_control_payload(state)}


@app.get("/solarMoving/chart-data")
async def chart_data(request: Request, response: Response, start: datetime, end: datetime,
                     max_points: int = Query(default=3000, ge=100, le=8000)):
    if start.utcoffset() is None or end.utcoffset() is None:
        raise HTTPException(400, "Chart times must include a timezone.")
    start, end = start.astimezone(timezone.utc), end.astimezone(timezone.utc)
    if not 0 < (end - start).total_seconds() <= 86400:
        raise HTTPException(400, "Choose a chart range longer than zero and no longer than 24 hours.")
    state = request.app.state
    cache = getattr(state, "chart_cache", None)
    if cache is None:
        cache = state.chart_cache = {}
    key = (start.isoformat(), end.isoformat(), max_points)
    now = asyncio.get_running_loop().time()
    cached = cache.get(key)
    response.headers["Cache-Control"] = "no-store"
    if cached and now - cached[0] < 10:
        return cached[1]
    try:
        samples, truncated = await asyncio.wait_for(state.store.chart_window(state.tracker_id, start, end), timeout=20)
    except (httpx.HTTPError, asyncio.TimeoutError):
        raise HTTPException(503, "Detailed chart history unavailable. Live readings can continue.")
    result = {"samples": select_chart_points(samples, max_points), "raw_count": len(samples),
              "sampled": len(samples) > max_points, "truncated": truncated,
              "start": start.isoformat(), "end": end.isoformat()}
    if len(cache) >= 8:
        cache.pop(next(iter(cache)))
    cache[key] = (asyncio.get_running_loop().time(), result)
    return result


@app.get("/solarMoving/dashboard-series")
async def dashboard_series(request: Request):
    state = request.app.state
    try:
        return await state.store.dashboard_series(state.tracker_id, utc_now().astimezone(THAILAND).date())
    except httpx.HTTPError:
        raise HTTPException(503, "Dashboard series unavailable.")


@app.get("/solarMoving/history")
async def history(request: Request, limit: int = Query(default=30, ge=1, le=200)):
    state = request.app.state
    try:
        rows = await state.store.history(state.tracker_id, limit)
    except httpx.HTTPError:
        raise HTTPException(503, "Cloud storage unavailable")
    return [
        {"id": row["id"], "received_at": row["received_at"], **row["payload"]}
        for row in reversed(rows)
    ]

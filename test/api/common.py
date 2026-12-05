"""Shared settings and helpers for the backend tests and measurement scripts.

Run against a TEST backend, never the one the real tracker uses:
start a second backend with TRACKER_ID=tracker-test and ALLOW_SIMULATED_TIME=true.

Environment variables:
    API_URL      backend base URL          (default http://127.0.0.1:8000)
    DEVICE_KEY   DEVICE_API_KEY of that backend (required)
    TRACKER_ID   TRACKER_ID of that backend (default tracker-test)
"""
import os
import uuid

import httpx

API_URL = os.getenv("API_URL", "http://127.0.0.1:8000").rstrip("/")
DEVICE_KEY = os.getenv("DEVICE_KEY", "")
TRACKER_ID = os.getenv("TRACKER_ID", "tracker-test")

# A bright, dry daytime snapshot. Lower LDR ADC = brighter.
DAY_WEATHER = {
    "humidity_pct": 55.0,
    "temperature_c": 31.0,
    "ambient_light_lux": 30000.0,
    "rain_detected": False,
}


def reading(tl=900, tr=900, bl=900, br=900, sequence=1, event_id=None, **extra):
    body = {
        "event_id": str(event_id or uuid.uuid4()),
        "device_id": TRACKER_ID,
        "sequence": sequence,
        "ldr_raw": {"top_left": tl, "top_right": tr, "bottom_left": bl, "bottom_right": br},
        "pan_command": "STOPPED",
    }
    body.update(extra)
    return body


def post(client: httpx.Client, body: dict, key: str | None = None, simulated_time: str | None = None):
    headers = {"X-Device-Key": DEVICE_KEY if key is None else key}
    if simulated_time:
        headers["X-Simulated-Time"] = simulated_time
    return client.post(f"{API_URL}/solarMoving", json=body, headers=headers)


def client(timeout: float = 15) -> httpx.Client:
    # trust_env=False: never send local test traffic through a system proxy.
    return httpx.Client(timeout=timeout, trust_env=False)

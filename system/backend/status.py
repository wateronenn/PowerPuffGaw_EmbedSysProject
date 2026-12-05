from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator
from typing import Annotated, Literal
from uuid import UUID, uuid4

from decision import hold

THAILAND = ZoneInfo("Asia/Bangkok")


class LdrReadings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    top_left: int = Field(ge=0, le=4095)
    top_right: int = Field(ge=0, le=4095)
    bottom_left: int = Field(ge=0, le=4095)
    bottom_right: int = Field(ge=0, le=4095)


class SensorReadings(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    humidity_pct: float | None = Field(default=None, ge=0, le=100)
    temperature_c: float | None = None
    ambient_light_lux: float | None = Field(default=None, ge=0)
    rain_detected: StrictBool | None = None
    panel_voltage_v: float | None = Field(default=None, ge=0)
    panel_current_ma: float | None = None
    water_raw: int | None = Field(default=None, ge=0, le=4095)
    water_wet_threshold_raw: int | None = Field(default=None, ge=0, le=4095)
    water_dry_threshold_raw: int | None = Field(default=None, ge=0, le=4095)
    sensor_status: dict[Literal["dht22", "bh1750", "water", "ina219"], Literal["ok", "unavailable", "stale", "analog_input"]] | None = None
    sensor_age_ms: dict[Literal["dht22", "bh1750", "water", "ina219"], Annotated[int, Field(ge=0, le=0xFFFFFFFF)]] | None = None

    @field_validator("temperature_c", "humidity_pct", "ambient_light_lux", "rain_detected", "water_raw", mode="before")
    @classmethod
    def normalize_missing_sensor(cls, value):
        if isinstance(value, float) and value != value:
            return None
        if isinstance(value, str) and value.strip().lower() == "nan":
            return None
        return value

    @field_validator("rain_detected", mode="before")
    @classmethod
    def normalize_dry_reading(cls, value):
        if type(value) in (int, float) and value == 0:
            return False
        return value


class LiveLdr(SensorReadings):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    device_id: str = Field(min_length=1, max_length=64)
    boot_id: int = Field(ge=0, le=0xFFFFFFFF)
    sequence: int = Field(ge=0, le=0xFFFFFFFF)
    ldr_raw: LdrReadings
    sample_age_ms: int = Field(ge=0, lt=800)
    sample_interval_ms: int = Field(default=75, ge=1, le=60000)
    motion_status: Literal["MOVING", "HOLD"] | None = None
    motion_reason: str | None = Field(default=None, max_length=48)
    motor_driving: StrictBool | None = None
    pan_command: Literal["LEFT", "RIGHT", "STOPPED"] | None = None
    tilt_command: Literal["UP", "DOWN", "STOPPED"] | None = None
    tilt_est_deg: float | None = Field(default=None, allow_inf_nan=False)
    tilt_limits_enabled: StrictBool | None = None
    tilt_min_deg: float | None = Field(default=None, ge=0, le=180)
    tilt_max_deg: float | None = Field(default=None, ge=0, le=180)
    balance_threshold: int | None = Field(default=None, ge=0, le=4095)
    direction_deadband: int | None = Field(default=None, ge=0, le=4095)


class Telemetry(SensorReadings):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    event_id: UUID = Field(default_factory=uuid4)
    device_id: str = Field(min_length=1, max_length=64)
    sequence: int = Field(ge=0)
    session_tracking: StrictBool = False
    ldr_raw: LdrReadings
    tilt_deg: float | None = Field(default=None, ge=0, le=180)
    pan_command: Literal["LEFT", "RIGHT", "STOPPED"] | None = None
    tilt_command: Literal["UP", "DOWN", "STOPPED"] | None = None
    tilt_est_deg: float | None = Field(default=None, allow_inf_nan=False)
    tilt_limits_enabled: StrictBool | None = None
    tilt_min_deg: float | None = Field(default=None, ge=0, le=180)
    tilt_max_deg: float | None = Field(default=None, ge=0, le=180)
    balance_threshold: int | None = Field(default=None, ge=0, le=4095)
    direction_deadband: int | None = Field(default=None, ge=0, le=4095)
    motion_status: Literal["MOVING", "HOLD"] | None = None
    motion_reason: str | None = Field(default=None, max_length=48)
    motor_driving: StrictBool | None = None


def classify(payload: dict, now: datetime, settings: dict) -> dict:
    """Determine when the tracker is eligible to move."""
    simulated_time = payload.get("simulated_time")
    hour = int(simulated_time[:2]) if simulated_time else now.astimezone(THAILAND).hour
    if hour < settings["day_start"] or hour >= settings["night_start"]:
        return {"mode": "SLEEP", "reason": "Scheduled nighttime in Thailand."}

    if payload.get("rain_detected") is True:
        return {"mode": "REST", "reason": "Rain sensor reports wet."}

    humidity = payload.get("humidity_pct")
    if humidity is not None and humidity >= settings["humidity"]:
        return {"mode": "REST", "reason": "Humidity reached the configured precaution threshold."}

    rain = payload.get("rain_detected")
    weather_missing = rain is None or humidity is None
    if weather_missing and not settings["allow_ldr_only"]:
        return {"mode": "REST", "reason": "Waiting for rain and humidity readings."}

    lux = payload.get("ambient_light_lux")
    if lux is not None and lux > 0:
        enough_light = lux >= settings["min_lux"]
    else:
        # Friend's firmware uses lower ADC values for brighter light.
        values = payload["ldr_raw"].values()
        # REST only when all LDR channels are too dark. One usable bright
        # channel still allows WORK, with direction/balance handled locally.
        enough_light = any(value <= settings["max_ldr"] for value in values)

    if enough_light:
        if weather_missing:
            return {"mode": "WORK", "reason": "Enough light. Some weather readings are unavailable."}
        return {"mode": "WORK", "reason": "Enough light, dry rain sensor, humidity below threshold."}
    return {"mode": "REST", "reason": "Insufficient light for the configured work threshold."}


def describe(row: dict | None, now: datetime, settings: dict) -> dict:
    if row is None:
        return {
            "online": False, "mode": None, "reason": "Waiting for first sensor upload.",
            "reading": None, "policy_source": "rules", "tracking": None,
            "simulated_time": None,
        }

    timestamp = datetime.fromisoformat(row["received_at"].replace("Z", "+00:00"))
    age = max(0, (now - timestamp.astimezone(timezone.utc)).total_seconds())
    online = age < settings["stale_after"]
    payload = row["payload"]
    voltage = payload.get("panel_voltage_v")
    current = payload.get("panel_current_ma")
    power = None if voltage is None or current is None else voltage * current / 1000
    policy = classify(payload, now, settings)
    tracking = payload.get("tracking")
    if policy["mode"] != "WORK":
        tracking = hold(policy["reason"])

    return {
        "online": online,
        "mode": policy["mode"] if online else None,
        "reason": policy["reason"] if online else "Telemetry is stale. Current operating mode is unknown.",
        "policy_source": "rules",
        "tracking": tracking if online else None,
        "simulated_time": payload.get("simulated_time") if online else None,
        "age_seconds": round(age, 1),
        "reading": {
            **{key: value for key, value in payload.items() if key not in {"tracking", "simulated_time"}},
            "received_at": row["received_at"],
            "panel_power_w": power,
        },
    }

import asyncio
import json
import logging
from typing import Literal

import httpx
from pydantic import BaseModel, ConfigDict, field_validator

DEFAULT_MODEL = "gemini-3.5-flash-lite"
MODEL_TIMEOUT_SECONDS = 10
logger = logging.getLogger("uvicorn.error")

SENSOR_FIELDS = (
    "ldr_raw", "ambient_light_lux", "rain_detected", "humidity_pct",
    "temperature_c", "panel_voltage_v", "panel_current_ma", "tilt_deg",
    "water_raw", "water_wet_threshold_raw", "water_dry_threshold_raw", "sensor_status", "sensor_age_ms",
)
ENVIRONMENT_FIELDS = ("temperature_c", "humidity_pct", "ambient_light_lux", "water_raw", "rain_detected")

INSTRUCTIONS = (
    "Decide operating permission for a solar tracker: TRACK means WORK is allowed; "
    "HOLD means REST is required. You do not decide alignment or individual moves. "
    "The backend has already checked daylight, usable light, and available weather readings. "
    "Lower LDR ADC means brighter light; higher ADC means darker. "
    "Allow WORK (TRACK) when there is usable light and no unsafe weather condition. "
    "Require REST (HOLD) when light is unusable across all four sensors or supplied "
    "weather readings clearly make operation unsuitable. One dark/shaded sensor "
    "does not mean the whole panel lacks light. Fields listed in unavailable_fields "
    "use zero as a placeholder. Treat those values and nulls as unavailable. "
    "If ambient light is zero or unavailable, judge usable light from the LDRs. "
    "Balanced LDR readings are NOT a reason for REST: the gateway stops its motors "
    "when balanced and resumes on new imbalance while WORK remains allowed. "
    "Horizontal and vertical light differences are independent, not conflicting. "
    "The gateway alone computes direction, balance and motor timing from fresh LDRs. "
    "A single panel-power reading cannot establish efficiency or an improvement. "
    "Give one short reason about operating conditions, not target angles or motor commands."
    "Water raw ADC is a contact-water measurement, not a prediction of future rain. "
    "rain_detected uses the calibrated wet/dry thresholds. "
    "The analog_input status cannot confirm that the water module is physically connected."
)



class ModelDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["TRACK", "HOLD"]
    reason: str

    @field_validator("reason")
    @classmethod
    def validate_reason(cls, reason: str) -> str:
        reason = " ".join(reason.split())
        if not 0 < len(reason) <= 240 or not reason.isprintable():
            raise ValueError("Expected a short, printable decision reason")
        return reason


def hold(reason: str, source: str = "rules") -> dict:
    return {"action": "HOLD", "reason": reason, "source": source}


def log_decision(logger: logging.Logger, event_id: str, decision: dict) -> None:
    if decision["source"] == "fallback":
        logger.warning("⚠️ ⏸️ HOLD [%s] %s", event_id, decision["reason"])
    elif decision["action"] == "TRACK":
        logger.info("☀️ TRACK [%s] %s", event_id, decision["reason"])
    else:
        logger.info("⏸️ HOLD [%s] %s", event_id, decision["reason"])


async def decide(
    client: httpx.AsyncClient, payload: dict, policy: dict, *, api_key: str, model: str
) -> dict:
    if policy["mode"] != "WORK":
        return hold(policy["reason"])
    if not api_key:
        return hold("Gemini API key is not configured.", "fallback")

    sensors = {field: payload.get(field) for field in SENSOR_FIELDS}
    unavailable_fields = [field for field in ENVIRONMENT_FIELDS if sensors[field] is None]
    sensors.update(dict.fromkeys(unavailable_fields, 0))
    sensors["unavailable_fields"] = unavailable_fields
    body = {
        "systemInstruction": {"parts": [{"text": INSTRUCTIONS}]},
        "contents": [{"parts": [{"text": json.dumps(sensors)}]}],
        "generationConfig": {
            "maxOutputTokens": 1024,
            "responseMimeType": "application/json",
            "responseJsonSchema": ModelDecision.model_json_schema(),
        },
    }

    try:
        response = await asyncio.wait_for(
            client.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                headers={"x-goog-api-key": api_key},
                json=body,
            ),
            timeout=MODEL_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
    except (asyncio.TimeoutError, httpx.TimeoutException):
        return hold("The tracking model timed out.", "fallback")
    except httpx.HTTPStatusError as error:
        return hold(f"The tracking model returned HTTP {error.response.status_code}.", "fallback")
    except httpx.HTTPError:
        return hold("The tracking model could not be reached.", "fallback")

    try:
        candidates = response.json().get("candidates", [])
        if not candidates:
            return hold("The tracking model did not complete its response.", "fallback")
        candidate = candidates[0]
        output = "".join(
            part["text"]
            for part in candidate.get("content", {}).get("parts", [])
            if "text" in part and not part.get("thought")
        )
        if output:
            logger.info(
                "Gemini response [%s] (%s): %r", payload.get("event_id"), model, output
            )
        if candidate.get("finishReason") != "STOP":
            return hold("The tracking model did not complete its response.", "fallback")
        decision = ModelDecision.model_validate_json(output)
    except (AttributeError, ValueError, KeyError, TypeError, IndexError):
        return hold("The tracking model did not return a valid decision.", "fallback")

    return {**decision.model_dump(), "source": "llm"}

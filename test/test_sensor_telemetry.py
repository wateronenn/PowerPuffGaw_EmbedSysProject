import asyncio
import json
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "system/backend"))
import httpx
from pydantic import ValidationError
import main
from status import LiveLdr, Telemetry, describe
from decision import decide

RAW = dict(top_left=1000, top_right=500, bottom_left=1500, bottom_right=600)
SENSORS = dict(temperature_c=28.5, humidity_pct=55.2, ambient_light_lux=1234.5,
               rain_detected=False, panel_voltage_v=5.5, panel_current_ma=0.55,
               water_raw=420, water_wet_threshold_raw=1500, water_dry_threshold_raw=1200,
               sensor_status=dict(dht22="ok", bh1750="ok", ina219="ok", water="analog_input"),
               sensor_age_ms=dict(dht22=2000, bh1750=150, ina219=900, water=150))

class SensorTelemetryTests(unittest.IsolatedAsyncioTestCase):
    def telemetry(self, **changes):
        values = {**SENSORS, **changes}
        return Telemetry(device_id="tracker-01", sequence=3, session_tracking=True, ldr_raw=RAW, **values)

    def test_live_and_saved_readings_keep_units_and_raw_values(self):
        telemetry = self.telemetry()
        live = LiveLdr(device_id="tracker-01", boot_id=10, sequence=3, sample_age_ms=10, ldr_raw=RAW, **SENSORS)
        for key, expected in SENSORS.items():
            self.assertEqual(telemetry.model_dump()[key], expected)
            self.assertEqual(live.model_dump()[key], expected)
        row = dict(received_at=datetime.now(timezone.utc).isoformat(), payload=telemetry.model_dump())
        status = describe(row, datetime.now(timezone.utc), main.load_settings())
        self.assertAlmostEqual(status["reading"]["panel_power_w"], 0.003025)

    def test_missing_normalization_zero_and_invalid_values(self):
        t = self.telemetry(temperature_c=None, humidity_pct=None, ambient_light_lux=None,
                           panel_voltage_v=None, panel_current_ma=None, rain_detected=None)
        for key in ["temperature_c", "humidity_pct", "ambient_light_lux", "panel_voltage_v", "panel_current_ma", "rain_detected"]:
            self.assertIsNone(t.model_dump()[key])
        self.assertEqual(self.telemetry(ambient_light_lux=0, water_raw=0).ambient_light_lux, 0)
        self.assertFalse(self.telemetry().rain_detected)
        # Current SensorReadings intentionally maps missing DHT NaN to null.
        self.assertIsNone(self.telemetry(temperature_c=float("nan")).temperature_c)
        self.assertIsNone(self.telemetry(temperature_c="nan").temperature_c)
        for change in [dict(temperature_c=float("inf")), dict(panel_current_ma=float("inf")),
                       dict(water_raw=4096), dict(humidity_pct=101), dict(sensor_age_ms={"ina219": -1}),
                       dict(sensor_status={"ina219": "pretend-connected"})]:
            with self.assertRaises(ValidationError): self.telemetry(**change)

    async def test_sensors_reach_live_subscriber_unchanged(self):
        state = SimpleNamespace(device_key="device", tracker_id="tracker-01", stopped_at=None, live_frame=None, live_subscribers={asyncio.Queue(maxsize=1)})
        request = SimpleNamespace(app=SimpleNamespace(state=state))
        reading = LiveLdr(device_id="tracker-01", boot_id=10, sequence=3, sample_age_ms=10, ldr_raw=RAW, **SENSORS)
        await main.live_ldr(request, reading, x_device_key="device")
        frame = await next(iter(state.live_subscribers)).get()
        for key, expected in SENSORS.items(): self.assertEqual(frame[key], expected)

    async def test_ingest_stores_and_passes_sensor_values_to_ai(self):
        async def append(payload): return dict(received_at=datetime.now(timezone.utc).isoformat(), payload=payload)
        store = SimpleNamespace(emergency_stop=AsyncMock(return_value=None), get_event=AsyncMock(return_value=None), append=AsyncMock(side_effect=append))
        state = SimpleNamespace(device_key="device", tracker_id="tracker-01", stopped_at=None, manual_enabled=False,
                                store=store, settings=main.load_settings(), next_gemini_call=float("-inf"),
                                gemini_api_key="fake", gemini_model="fake", http=object(), inference_tasks=set(),
                                allow_simulated_time=True, last_ai_decision=None)
        request = SimpleNamespace(app=SimpleNamespace(state=state))
        model = AsyncMock(return_value=dict(action="TRACK", reason="Light is usable and sensor is dry.", source="llm"))
        with patch.object(main, "decide", model):
            await main.ingest(request, self.telemetry(), x_device_key="device", x_simulated_time="12:00")
        for payload in [model.call_args.args[1], store.append.call_args.args[0]]:
            for key, expected in SENSORS.items(): self.assertEqual(payload[key], expected)

    async def test_gemini_request_contains_real_measurements_and_nulls(self):
        sent = []
        def responder(request):
            sent.append(json.loads(request.content))
            return httpx.Response(200, json={"candidates":[{"finishReason":"STOP", "content":{"parts":[{"text":json.dumps({"action":"TRACK", "reason":"Usable light."})}]}}]})
        payload = self.telemetry(panel_current_ma=None).model_dump(mode="json")
        async with httpx.AsyncClient(transport=httpx.MockTransport(responder)) as client:
            result = await decide(client, payload, {"mode":"WORK"}, api_key="fake", model="fake")
        inputs = json.loads(sent[0]["contents"][0]["parts"][0]["text"])
        self.assertEqual(result["action"], "TRACK")
        self.assertEqual(inputs["ldr_raw"], RAW)
        self.assertEqual(inputs["water_raw"], 420)
        self.assertEqual(inputs["temperature_c"], 28.5)
        self.assertFalse(inputs["rain_detected"])
        self.assertIsNone(inputs["panel_current_ma"])
        self.assertEqual(inputs["sensor_status"]["water"], "analog_input")

if __name__ == "__main__": unittest.main()

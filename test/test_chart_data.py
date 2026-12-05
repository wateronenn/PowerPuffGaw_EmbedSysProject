import sys, unittest
from pathlib import Path
from types import SimpleNamespace
from datetime import datetime, timezone, timedelta
from unittest.mock import AsyncMock
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"system/backend"))
import main
from chart_data import chart_sample, select_chart_points
from fastapi import HTTPException, Response

class ChartTests(unittest.IsolatedAsyncioTestCase):
    def sample(self, i):
        return dict(at=(datetime(2026,12,5,tzinfo=timezone.utc)+timedelta(seconds=i*5)).isoformat(), power_w=i%11,temperature_c=20+i%3,humidity_pct=None,light_lux=i,wet=i%2==0)
    def test_original_values_peaks_and_missing_are_preserved(self):
        samples=[self.sample(i) for i in range(20000)]
        samples[9876]["power_w"]=999999
        selected=select_chart_points(samples,100)
        self.assertLessEqual(len(selected),100)
        self.assertEqual(selected[0]["at"],samples[0]["at"]);self.assertEqual(selected[-1]["at"],samples[-1]["at"])
        self.assertTrue(any(point["power_w"]==999999 for point in selected))
        originals={point["at"]:point for point in samples}
        self.assertTrue(all(point["power_w"]==originals[point["at"]]["power_w"] for point in selected))
        self.assertTrue(all(point["gap_before"] is False for point in selected))
        self.assertIsNone(selected[0]["humidity_pct"])
    def test_real_outage_survives_downsampling(self):
        samples=[self.sample(i) for i in range(1000)]
        for sample in samples[500:]:
            sample["at"]=(datetime.fromisoformat(sample["at"])+timedelta(minutes=10)).isoformat()
        selected=select_chart_points(samples,100)
        self.assertEqual(sum(point["gap_before"] for point in selected),1)
    def test_null_zero_signed_power_and_bad_numbers(self):
        row=dict(received_at="2026-12-05T00:00:00Z",panel_voltage_v=5,panel_current_ma=-2,ambient_light_lux=0,temperature_c=float("nan"),rain_detected=False)
        sample=chart_sample(row)
        self.assertEqual(sample["power_w"],-.01);self.assertEqual(sample["light_lux"],0)
        self.assertIsNone(sample["temperature_c"]);self.assertIsNone(sample["humidity_pct"]);self.assertIs(sample["wet"],False)
        self.assertIsNone(chart_sample(dict(received_at="x"))["power_w"])
    async def test_pagination_and_chronological_order(self):
        rows=[dict(received_at=(datetime(2026,12,5,tzinfo=timezone.utc)+timedelta(seconds=i*5)).isoformat(),panel_voltage_v=1,panel_current_ma=i) for i in range(1501,0,-1)]
        store=main.SupabaseStore(None,"https://example.invalid","test")
        async def call(method,table,params):
            self.assertEqual(table,"solar_readings")
            start=int(params["offset"]);return rows[start:start+int(params["limit"])]
        store.call=AsyncMock(side_effect=call)
        at=datetime.now(timezone.utc)
        result,truncated=await store.chart_window("node",at-timedelta(hours=1),at)
        self.assertEqual(len(result),1501);self.assertFalse(truncated)
        self.assertEqual(result[0]["at"],rows[-1]["received_at"]);self.assertEqual(result[-1]["at"],rows[0]["received_at"])
        self.assertEqual(store.call.await_count,2)
    async def test_route_validation_and_cache(self):
        at=datetime.now(timezone.utc);store=SimpleNamespace(chart_window=AsyncMock(return_value=([self.sample(1)],False)))
        request=SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(store=store,tracker_id="node")))
        for start,end in [(at,at),(at,at+timedelta(days=2)),(at.replace(tzinfo=None),at)]:
            with self.assertRaises(HTTPException):await main.chart_data(request,Response(),start,end,100)
        result=await main.chart_data(request,Response(),at-timedelta(hours=1),at,100)
        self.assertEqual(result["raw_count"],1);self.assertFalse(result["sampled"])
        await main.chart_data(request,Response(),at-timedelta(hours=1),at,100)
        self.assertEqual(store.chart_window.await_count,1)
    async def test_history_failure_is_explicit(self):
        import httpx
        at=datetime.now(timezone.utc)
        state=SimpleNamespace(tracker_id="node",store=SimpleNamespace(chart_window=AsyncMock(side_effect=httpx.ConnectError("unavailable"))))
        with self.assertRaises(HTTPException) as error:await main.chart_data(SimpleNamespace(app=SimpleNamespace(state=state)),Response(),at-timedelta(minutes=1),at,100)
        self.assertEqual(error.exception.status_code,503)
if __name__=="__main__":unittest.main()

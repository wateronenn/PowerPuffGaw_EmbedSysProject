import sys, unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from datetime import datetime, timezone, timedelta
from uuid import uuid4
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"system/backend"))
import main
from fastapi import HTTPException
from pydantic import ValidationError
import httpx

class BackfillTests(unittest.IsolatedAsyncioTestCase):
    def state(self):
        store=SimpleNamespace(emergency_stop=AsyncMock(return_value=None),append_archive=AsyncMock(return_value={"stored":True}))
        state=SimpleNamespace(device_key="unit-device",tracker_id="node",stopped_at=None,store=store)
        return state,SimpleNamespace(app=SimpleNamespace(state=state))
    def record(self,**changes):
        data=dict(reading=dict(device_id="node",sequence=1,event_id=str(uuid4()),ldr_raw=dict(top_left=1,top_right=2,bottom_left=3,bottom_right=4),panel_voltage_v=5,panel_current_ma=-.2),captured_at=(datetime.now(timezone.utc)-timedelta(minutes=2)).isoformat(),captured_uptime_ms=10000,gateway_boot_id="boot-test")
        return main.BackfillInput(**{**data,**changes})
    async def test_archive_only_no_ai_or_live_state_required(self):
        state,request=self.state();record=self.record()
        reply=await main.backfill(request,record,x_device_key="unit-device")
        self.assertEqual(reply,{"stored":True,"event_id":str(record.reading.event_id),"historical":True})
        self.assertNotIn("tracking",reply);self.assertNotIn("mode",reply)
        state.store.append_archive.assert_awaited_once_with("node",record)
    async def test_auth_wrong_tracker_and_emergency(self):
        state,request=self.state();record=self.record()
        with self.assertRaises(HTTPException) as error:await main.backfill(request,record,x_device_key="bad")
        self.assertEqual(error.exception.status_code,401);state.store.append_archive.assert_not_awaited()
        record.reading.device_id="wrong"
        with self.assertRaises(HTTPException) as error:await main.backfill(request,record,x_device_key="unit-device")
        self.assertEqual(error.exception.status_code,400)
        record.reading.device_id="node";state.stopped_at="latched"
        with self.assertRaises(HTTPException) as error:await main.backfill(request,record,x_device_key="unit-device")
        self.assertEqual(error.exception.status_code,423);state.store.append_archive.assert_not_awaited()
    async def test_failed_storage_is_retryable_and_has_no_ack(self):
        state,request=self.state();state.store.append_archive.side_effect=httpx.ConnectError("offline")
        with self.assertRaises(HTTPException) as error:await main.backfill(request,self.record(),x_device_key="unit-device")
        self.assertEqual(error.exception.status_code,503)
    async def test_unknown_wall_clock_preserved_and_future_rejected(self):
        state,request=self.state()
        await main.backfill(request,self.record(captured_at=None),x_device_key="unit-device")
        self.assertIsNone(state.store.append_archive.call_args.args[1].captured_at)
        with self.assertRaises(HTTPException):await main.backfill(request,self.record(captured_at=datetime.now(timezone.utc)+timedelta(days=1)),x_device_key="unit-device")
        with self.assertRaises(ValidationError):self.record(captured_at=datetime.now())
    async def test_store_dedup_and_separate_namespace(self):
        store=main.SupabaseStore(None,"https://example.invalid","test")
        record=self.record();row={"id":str(record.reading.event_id)}
        store.call=AsyncMock(return_value=[row]);store.get_event=AsyncMock(return_value=row)
        self.assertEqual(await store.append_archive("node",record),row)
        call=store.call.call_args.kwargs
        self.assertEqual(call["json"]["device_id"],"node:archive")
        self.assertEqual(call["json"]["payload"]["reading"]["panel_current_ma"],-.2)
        self.assertEqual(call["params"]["on_conflict"],"id")
        store.call.return_value=[]
        self.assertEqual(await store.append_archive("node",record),row)
        store.get_event.assert_awaited_once_with("node:archive",str(record.reading.event_id))
        store.get_event.reset_mock()
        store.get_event.side_effect=[None,row]
        self.assertEqual(await store.append_archive("node",record),row)
        self.assertEqual(store.get_event.await_args_list[-1].args,("node",str(record.reading.event_id)))
        store.get_event.side_effect=None;store.get_event.return_value=None
        with self.assertRaises(HTTPException) as error:await store.append_archive("node",record)
        self.assertEqual(error.exception.status_code,409)
    async def test_history_only_reads_archive_namespace(self):
        state,request=self.state();state.store.history=AsyncMock(return_value=[])
        self.assertEqual(await main.backfill_history(request,10),[])
        state.store.history.assert_awaited_once_with("node:archive",10)

if __name__=="__main__":unittest.main()

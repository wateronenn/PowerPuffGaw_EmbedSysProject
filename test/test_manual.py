import asyncio,sys,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from uuid import uuid4
import tempfile
from datetime import datetime,timezone
PROJECT_ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(PROJECT_ROOT/'system/backend'))
import main
from fastapi import HTTPException,Response
import httpx

class ManualTests(unittest.IsolatedAsyncioTestCase):
 def setup_state(self,online=True):
  loop=asyncio.get_running_loop()
  s=SimpleNamespace(operator_key='test-operator',device_key='test-device',tracker_id='tracker-01',stopped_at=None,manual_enabled=False,manual_lease=None,manual_expires=0,manual_command=None,manual_request_no=0,last_manual_poll=loop.time() if online else float('-inf'),control_lock=asyncio.Lock(),control_checked_at=float('-inf'),inference_tasks=set(),reporter_task=None,store=SimpleNamespace(emergency_stop=AsyncMock(return_value=None)))
  return s,SimpleNamespace(app=SimpleNamespace(state=s))
 async def enable(self,r,owner):return await main.manual_mode(r,main.ManualModeInput(lease_id=owner,enabled=True),x_operator_key='test-operator')
 async def command(self,r,owner,direction='UP',number=1,key='test-operator'):
  return await main.manual_command(r,main.ManualCommandInput(lease_id=owner,direction=direction,request_no=number),x_operator_key=key)
 def test_manual_mode_persists_without_a_live_lease(self):
  with tempfile.TemporaryDirectory() as folder:
   path=Path(folder)/'manual.json'
   state=SimpleNamespace(manual_state_path=path,tracker_id='tracker-01')
   self.assertFalse(main.load_manual_mode(path,state.tracker_id))
   main.persist_manual_mode(state,True)
   self.assertTrue(main.load_manual_mode(path,state.tracker_id))
   main.persist_manual_mode(state,False)
   self.assertFalse(main.load_manual_mode(path,state.tracker_id))
 async def test_auth_before_any_control_change(self):
  s,r=self.setup_state();owner=uuid4()
  with self.assertRaises(HTTPException) as e:await main.manual_mode(r,main.ManualModeInput(lease_id=owner,enabled=True),x_operator_key='wrong')
  self.assertEqual(e.exception.status_code,401);self.assertFalse(s.manual_enabled);s.store.emergency_stop.assert_not_awaited()
  await self.enable(r,owner)
  with self.assertRaises(HTTPException) as e:await self.command(r,owner,key='wrong')
  self.assertEqual(e.exception.status_code,401);self.assertIsNone(s.manual_command)
 async def test_manual_capability_is_required(self):
  s,r=self.setup_state(False);owner=uuid4()
  with self.assertRaises(HTTPException) as e:await self.enable(r,owner)
  self.assertEqual(e.exception.status_code,409)
  await main.control(r,Response(),x_device_key='test-device',manual_protocol=True)
  self.assertTrue((await self.enable(r,owner))['lease_valid'])
 async def test_every_direction_is_bounded_and_owned(self):
  s,r=self.setup_state();owner=uuid4();await self.enable(r,owner)
  for i,d in enumerate(['UP','DOWN','LEFT','RIGHT','STOP'],1):
   result=await self.command(r,owner,d,i)
   self.assertTrue(result['queued']);self.assertEqual(result['pulse_ms'],{'UP':150,'DOWN':50}.get(d,100))
   self.assertEqual(main.manual_control_payload(s)['command']['direction'],d)
  with self.assertRaises(HTTPException):await self.command(r,uuid4(),'UP',9)
 async def test_stop_cannot_be_overwritten_by_older_request(self):
  s,r=self.setup_state();owner=uuid4();await self.enable(r,owner);await self.command(r,owner,'UP',1);await self.command(r,owner,'STOP',3)
  with self.assertRaises(HTTPException) as e:await self.command(r,owner,'RIGHT',2)
  self.assertEqual(e.exception.status_code,409);self.assertEqual(main.manual_control_payload(s)['command']['direction'],'STOP')
 async def test_lease_expiry_pauses_without_returning_auto(self):
  s,r=self.setup_state();owner=uuid4();await self.enable(r,owner);await self.command(r,owner)
  s.manual_expires=asyncio.get_running_loop().time()-1
  view=main.manual_control_payload(s)
  self.assertTrue(view['enabled']);self.assertFalse(view['lease_valid']);self.assertIsNone(view['command'])
  with self.assertRaises(HTTPException):await self.command(r,owner,'RIGHT',2)
 async def test_expired_commands_not_replayed(self):
  s,r=self.setup_state();owner=uuid4();await self.enable(r,owner);await self.command(r,owner)
  s.manual_command['expires']=asyncio.get_running_loop().time()-1
  self.assertIsNone(main.manual_control_payload(s)['command'])
 async def test_second_tab_and_return_auto(self):
  s,r=self.setup_state();owner=uuid4();await self.enable(r,owner)
  with self.assertRaises(HTTPException):await self.enable(r,uuid4())
  result=await main.manual_mode(r,main.ManualModeInput(lease_id=owner,enabled=False),x_operator_key='test-operator')
  self.assertFalse(result['enabled']);self.assertIsNone(main.manual_control_payload(s)['command'])
 async def test_emergency_stop_blocks_manual(self):
  s,r=self.setup_state();owner=uuid4();await self.enable(r,owner);s.stopped_at='stopped'
  for action in [lambda:self.enable(r,owner),lambda:self.command(r,owner)]:
   with self.assertRaises(HTTPException) as e:await action()
   self.assertEqual(e.exception.status_code,423)
 async def test_control_response_device_auth_and_cache(self):
  s,r=self.setup_state();owner=uuid4();await self.enable(r,owner);await self.command(r,owner,'LEFT')
  result=await main.control(r,Response(),x_device_key='test-device',manual_protocol=True)
  self.assertEqual(result['manual']['command']['direction'],'LEFT')
  before=s.store.emergency_stop.await_count
  await main.control(r,Response(),x_device_key='test-device',manual_protocol=True)
  self.assertEqual(s.store.emergency_stop.await_count,before)
  with self.assertRaises(HTTPException):await main.control(r,Response(),x_device_key='wrong',manual_protocol=True)
 async def test_manual_ingest_does_not_call_ai(self):
  s,r=self.setup_state();await self.enable(r,uuid4());s.settings={**main.load_settings(),'allow_ldr_only':True};s.allow_simulated_time=True;s.gemini_api_key='fake';s.gemini_model='fake';s.http=object();s.next_gemini_call=float('-inf');s.last_ai_decision={'action':'TRACK','source':'llm'}
  s.store.get_event=AsyncMock(return_value=None)
  async def append(payload):return {'received_at':datetime.now(timezone.utc).isoformat(),'payload':payload}
  s.store.append=AsyncMock(side_effect=append)
  frame=main.Telemetry(device_id='tracker-01',sequence=1,ldr_raw={'top_left':1000,'top_right':500,'bottom_left':1000,'bottom_right':500})
  model=AsyncMock()
  with patch.object(main,'decide',model):result=await main.ingest(r,frame,x_device_key='test-device',x_simulated_time='12:00')
  model.assert_not_called();self.assertEqual(result['tracking']['source'],'manual');self.assertEqual(s.last_ai_decision['action'],'TRACK')
 async def test_http_missing_key_is_rejected(self):
  s,r=self.setup_state();saved=main.app.state._state.copy();main.app.state._state.update(vars(s))
  try:
   async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app),base_url='http://test') as client:
    owner=str(uuid4())
    a=await client.post('/solarMoving/manual/mode',json={'lease_id':owner,'enabled':True})
    self.assertEqual(a.status_code,401)
    b=await client.post('/solarMoving/manual/command',json={'lease_id':owner,'direction':'UP','request_no':1})
    self.assertEqual(b.status_code,401)
  finally:main.app.state._state.clear();main.app.state._state.update(saved)

if __name__=='__main__':unittest.main()

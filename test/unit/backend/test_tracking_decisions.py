import sys,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from datetime import datetime,timezone
PROJECT_ROOT=Path(__file__).resolve().parents[3]
sys.path.insert(0,str(PROJECT_ROOT/'system/backend'))
import main

class TrackingDecisionTests(unittest.IsolatedAsyncioTestCase):
 def setup_state(self):
  row={'received_at':datetime.now(timezone.utc).isoformat(),'payload':{'device_id':'tracker-01','sequence':0,'ldr_raw':{'top_left':1800,'top_right':500,'bottom_left':1800,'bottom_right':500}}}
  store=SimpleNamespace(emergency_stop=AsyncMock(return_value=None),get_event=AsyncMock(return_value=None),latest=AsyncMock(return_value=row))
  async def append(payload):
   stored={'received_at':datetime.now(timezone.utc).isoformat(),'payload':payload};store.latest.return_value=stored;return stored
  store.append=AsyncMock(side_effect=append)
  s=SimpleNamespace(device_key='test-device',tracker_id='tracker-01',gemini_api_key='test-key',gemini_model='test-model',http=object(),settings={**main.load_settings(),'allow_ldr_only':True},stopped_at=None,inference_tasks=set(),next_gemini_call=float('-inf'),last_ai_decision=None,allow_simulated_time=True,store=store)
  return s,SimpleNamespace(app=SimpleNamespace(state=s))
 async def upload(self,r,n,time='12:00'):
  payload=main.Telemetry(device_id='tracker-01',sequence=n,session_tracking=True,ldr_raw={'top_left':1800,'top_right':500,'bottom_left':1800,'bottom_right':500},motion_status='MOVING',motion_reason='MOVING',motor_driving=True,pan_command='RIGHT',tilt_command='STOPPED')
  return await main.ingest(r,payload,x_device_key='test-device',x_simulated_time=time)
 async def test_cached_track_is_not_a_new_hold_or_new_grant(self):
  s,r=self.setup_state();model=AsyncMock(return_value={'action':'TRACK','reason':'Light is unbalanced.','source':'llm'})
  with patch.object(main,'decide',model):
   first=await self.upload(r,1);second=await self.upload(r,2)
  self.assertEqual(model.await_count,1);self.assertEqual(second['tracking']['action'],'TRACK')
  self.assertEqual(second['tracking']['decision_id'],first['tracking']['decision_id']);self.assertEqual(second['tracking']['checked_at'],first['tracking']['checked_at'])
 async def test_manual_check_produces_new_hold_decision(self):
  s,r=self.setup_state();model=AsyncMock(side_effect=[{'action':'TRACK','reason':'Unbalanced.','source':'llm'},{'action':'HOLD','reason':'Balanced.','source':'llm'}])
  with patch.object(main,'decide',model):
   first=await self.upload(r,1);await main.request_ai_check(r);second=await self.upload(r,2);third=await self.upload(r,3)
  self.assertEqual(model.await_count,2);self.assertEqual(second['tracking']['action'],'HOLD')
  self.assertNotEqual(second['tracking']['decision_id'],first['tracking']['decision_id']);self.assertEqual(third['tracking'],second['tracking'])
 async def test_rules_still_override_cached_track(self):
  s,r=self.setup_state();s.last_ai_decision={'action':'TRACK','reason':'Previously allowed.','source':'llm','decision_id':'old'};s.next_gemini_call=1e99
  with patch.object(main,'decide',AsyncMock(return_value=main.hold('Scheduled nighttime in Thailand.'))):response=await self.upload(r,1,'01:00')
  self.assertEqual(response['tracking']['action'],'HOLD');self.assertEqual(response['mode'],'SLEEP')
 def test_rest_requires_all_ldr_channels_to_be_too_dark(self):
  settings={**main.load_settings(),'allow_ldr_only':True,'max_ldr':1800}
  for values,expected in [([1000]*4,'WORK'),([500,3000,3000,3000],'WORK'),([1800,3000,3000,3000],'WORK'),([1801]*4,'REST'),([4000]*4,'REST')]:
   payload={'ldr_raw':dict(zip(['top_left','top_right','bottom_left','bottom_right'],values)),'simulated_time':'12:00'}
   self.assertEqual(main.classify(payload,datetime.now(timezone.utc),settings)['mode'],expected)
 async def test_legacy_one_shot_firmware_keeps_its_existing_wait_behavior(self):
  s,r=self.setup_state();s.next_gemini_call=1e99;s.last_ai_decision={'action':'TRACK','reason':'Old.','source':'llm','decision_id':'old'}
  payload=main.Telemetry(device_id='tracker-01',sequence=1,ldr_raw={'top_left':1800,'top_right':500,'bottom_left':1800,'bottom_right':500})
  response=await main.ingest(r,payload,x_device_key='test-device',x_simulated_time='12:00')
  self.assertEqual(response['tracking']['action'],'HOLD')
 async def test_missing_key_does_not_reuse_old_track(self):
  s,r=self.setup_state();s.gemini_api_key='';s.last_ai_decision={'action':'TRACK','reason':'Old.','source':'llm'};s.next_gemini_call=1e99
  response=await self.upload(r,1)
  self.assertEqual(response['tracking']['action'],'HOLD');self.assertEqual(response['tracking']['source'],'fallback')

if __name__=='__main__':unittest.main()

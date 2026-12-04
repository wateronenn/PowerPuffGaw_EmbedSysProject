import sys,asyncio,json,unittest,re
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock
from datetime import datetime,timezone,timedelta
PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT_ROOT / 'system' / 'backend'))
import main
from status import LiveLdr
from fastapi import HTTPException
from pydantic import ValidationError

class LiveTests(unittest.IsolatedAsyncioTestCase):
 def setup_state(self):
  s=SimpleNamespace(device_key='device-key',tracker_id='tracker-01',stopped_at=None,live_frame=None,live_subscribers=set())
  return s,SimpleNamespace(app=SimpleNamespace(state=s),is_disconnected=AsyncMock(return_value=False))
 def frame(self,sequence=1,boot=10,raw=None,**kw):
  return LiveLdr(device_id='tracker-01',boot_id=boot,sequence=sequence,ldr_raw=raw or dict(top_left=0,top_right=4095,bottom_left=1234,bottom_right=15),sample_age_ms=kw.pop('sample_age_ms',0),**kw)
 async def post(self,r,f):return await main.live_ldr(r,f,x_device_key='device-key')
 async def test_raw_identity_and_no_db_ai(self):
  s,r=self.setup_state();f=self.frame();a=await self.post(r,f)
  self.assertTrue(a['accepted']);self.assertEqual(s.live_frame['ldr_raw'],f.ldr_raw.model_dump());self.assertEqual(s.live_frame['sample_interval_ms'],75)
  # State intentionally has no store, model or inference queue: live must never touch them.
 async def test_duplicate_old_boot_restart_and_wrap(self):
  s,r=self.setup_state();await self.post(r,self.frame(5))
  self.assertFalse((await self.post(r,self.frame(5)))['accepted']);self.assertFalse((await self.post(r,self.frame(4)))['accepted'])
  self.assertTrue((await self.post(r,self.frame(1,boot=11)))['accepted'])
  s.live_frame['sequence']=0xffffffff
  self.assertTrue((await self.post(r,self.frame(0,boot=11)))['accepted'])
 async def test_auth_wrong_device_and_stop(self):
  s,r=self.setup_state()
  with self.assertRaises(HTTPException) as e:await main.live_ldr(r,self.frame(),x_device_key='bad')
  self.assertEqual(e.exception.status_code,401)
  f=self.frame();f.device_id='wrong'
  with self.assertRaises(HTTPException) as e:await self.post(r,f)
  self.assertEqual(e.exception.status_code,400)
  s.stopped_at='stopped'
  with self.assertRaises(HTTPException) as e:await self.post(r,self.frame())
  self.assertEqual(e.exception.status_code,423);self.assertIsNone(s.live_frame)
 async def test_slow_subscriber_bounded_latest_only(self):
  s,r=self.setup_state();q=asyncio.Queue(maxsize=1);s.live_subscribers.add(q)
  for i in range(1,51):await self.post(r,self.frame(i))
  self.assertEqual(q.qsize(),1);self.assertEqual((await q.get())['sequence'],50)
 async def test_stream_and_cleanup(self):
  s,r=self.setup_state();response=await main.stream_ldr(r);g=response.body_iterator
  self.assertEqual(response.media_type,'text/event-stream');self.assertIn('connected',await anext(g));self.assertEqual(len(s.live_subscribers),1)
  await self.post(r,self.frame());event=await anext(g);self.assertIn('event: ldr',event)
  self.assertEqual(json.loads(event.split('data: ')[1])['ldr_raw']['top_right'],4095)
  await g.aclose();self.assertFalse(s.live_subscribers)
 async def test_stale_cache_not_replayed(self):
  s,r=self.setup_state();await self.post(r,self.frame());s.live_frame['received_at']=(datetime.now(timezone.utc)-timedelta(seconds=3)).isoformat()
  response=await main.stream_ldr(r);g=response.body_iterator;await anext(g)
  self.assertTrue(next(iter(s.live_subscribers)).empty());await g.aclose()
 def test_invalid_values_and_expired_sample(self):
  for data in [dict(top_left=-1,top_right=0,bottom_left=0,bottom_right=0),dict(top_left=4096,top_right=0,bottom_left=0,bottom_right=0)]:
   with self.assertRaises(ValidationError):self.frame(raw=data)
  with self.assertRaises(ValidationError):self.frame(sample_age_ms=800)
 def test_unbounded_tilt_estimate_is_display_only(self):
  for angle in [-720,220,1000]:
   frame=self.frame(tilt_est_deg=angle,tilt_limits_enabled=False)
   self.assertEqual(frame.tilt_est_deg,angle);self.assertFalse(frame.tilt_limits_enabled)
  with self.assertRaises(ValidationError):self.frame(tilt_est_deg=float('inf'))
 def test_fixed_pins_and_sample_cadence(self):
  root=PROJECT_ROOT/'hardware'
  node=(root/'LightNode/LightNode.ino').read_text();gateway=(root/'LightGateway/LightGateway.ino').read_text();cloud=(root/'LightGateway/CloudLink.h').read_text()
  self.assertRegex(node,r'kLdrPins\[\] = \{32, 35, 34, 33\}');self.assertRegex(gateway,r'kPanPin = 23, kTiltPin = 22')
  self.assertEqual(re.search(r'kSampleMs = (\d+)',node)[1],re.search(r'kLiveSampleMs = (\d+)',cloud)[1])
  self.assertRegex(cloud,r'kUploadMs = 5000');self.assertEqual(main.GEMINI_INTERVAL_SECONDS,900)

if __name__=='__main__':unittest.main()


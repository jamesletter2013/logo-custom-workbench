"""No network: stress byte admission and cancellation used by the uploader."""
import concurrent.futures
import importlib.util
from pathlib import Path
import threading
import time
import unittest

spec=importlib.util.spec_from_file_location('uploader',Path(__file__).resolve().parents[1]/'scripts/upload-r2-assets.py')
uploader=importlib.util.module_from_spec(spec)
spec.loader.exec_module(uploader)
MiB=1024*1024

class UploadBudgetTests(unittest.TestCase):
 def test_three_workers_never_exceed_original_byte_budget(self):
  budget=uploader.InflightByteBudget();lock=threading.Lock();active=0;peak=0;completed=0
  def mocked_resource(size):
   nonlocal active,peak,completed
   with budget.reserve(size):
    with lock:
     active+=size;peak=max(peak,active)
     self.assertLessEqual(active,27*MiB)
    try:time.sleep(0.004)  # Mock HEAD/retry/PUT while the same lease is held.
    finally:
     with lock:active-=size;completed+=1
  with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
   futures=[pool.submit(mocked_resource,size*MiB) for size in [14,13,8,12,9,4]*6]
   for future in futures:future.result(timeout=3)
  self.assertEqual(completed,36);self.assertEqual(active,0);self.assertEqual(budget.active_bytes,0)
  self.assertLessEqual(peak,27*MiB);self.assertGreaterEqual(peak,26*MiB)

 def test_exception_releases_lease_and_waiter_can_finish(self):
  budget=uploader.InflightByteBudget();holding=threading.Event();fail=threading.Event();waiting=threading.Event()
  def broken_resource():
   with budget.reserve(20*MiB):
    holding.set();self.assertTrue(fail.wait(1));raise OSError('mock local read failure')
  def waiting_resource():
   waiting.set()
   with budget.reserve(20*MiB):return 'finished'
  with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
   failed=pool.submit(broken_resource);self.assertTrue(holding.wait(1))
   waiter=pool.submit(waiting_resource);self.assertTrue(waiting.wait(1));fail.set()
   with self.assertRaises(OSError):failed.result(timeout=1)
   self.assertEqual(waiter.result(timeout=1),'finished')
  self.assertEqual(budget.active_bytes,0)

 def test_cancel_wakes_blocked_acquisition_without_leaking_bytes(self):
  budget=uploader.InflightByteBudget();budget.acquire(20*MiB);started=threading.Event()
  def wait_for_budget():
   started.set()
   with budget.reserve(20*MiB):raise AssertionError('cancelled waiter acquired a lease')
  with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
   future=pool.submit(wait_for_budget);self.assertTrue(started.wait(1));budget.cancel()
   try:
    with self.assertRaises(uploader.UploadCancelled):future.result(timeout=1)
   finally:budget.release(20*MiB)
  self.assertEqual(budget.active_bytes,0)
  with self.assertRaises(uploader.UploadCancelled):budget.acquire(1)

 def test_settings_and_oversized_resources_fail_before_waiting(self):
  self.assertEqual(uploader.concurrency_setting(2),2);self.assertEqual(uploader.concurrency_setting(3),3)
  for value in [1,4,0,True,'3',3.0]:
   with self.assertRaises(ValueError):uploader.concurrency_setting(value)
  budget=uploader.InflightByteBudget()
  with self.assertRaises(ValueError):budget.acquire(27*MiB+1)
  self.assertEqual(budget.active_bytes,0)

if __name__=='__main__':unittest.main()

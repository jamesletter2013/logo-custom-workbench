"""Upload this Site's immutable resources; runtime token is read only from stdin."""
from pathlib import Path
from contextlib import contextmanager,nullcontext
import concurrent.futures,hashlib,json,sys,threading,urllib.request,urllib.error,urllib.parse

INFLIGHT_BYTE_LIMIT=27*1024*1024

class UploadCancelled(RuntimeError):
 pass

class InflightByteBudget:
 def __init__(self,limit=INFLIGHT_BYTE_LIMIT):
  if type(limit) is not int or limit<=0:raise ValueError('A positive byte budget is required')
  self.limit=limit;self.condition=threading.Condition();self.active_bytes=0;self.peak_bytes=0;self.cancelled=False
 def acquire(self,size):
  if type(size) is not int or size<0 or size>self.limit:raise ValueError('Resource exceeds the in-flight byte budget')
  with self.condition:
   while not self.cancelled and self.active_bytes+size>self.limit:self.condition.wait()
   if self.cancelled:raise UploadCancelled('Upload cancelled')
   self.active_bytes+=size;self.peak_bytes=max(self.peak_bytes,self.active_bytes)
 def release(self,size):
  with self.condition:
   if size<0 or size>self.active_bytes:raise ValueError('Invalid byte budget release')
   self.active_bytes-=size;self.condition.notify_all()
 def cancel(self):
  with self.condition:self.cancelled=True;self.condition.notify_all()
 @contextmanager
 def reserve(self,size):
  self.acquire(size)
  try:yield
  finally:self.release(size)

def concurrency_setting(value):
 if type(value) is not int or value not in (2,3):raise ValueError('concurrency must be 2 or 3')
 return value

class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):raise urllib.error.HTTPError(req.full_url,code,'Redirect rejected',headers,fp)

def main():
 config=json.load(sys.stdin);origin=config['origin'].rstrip('/');parsed=urllib.parse.urlsplit(origin)
 if parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.query or parsed.fragment or parsed.path:raise ValueError('An HTTPS Site origin without path or credentials is required')
 token=config['token'];dispatch_token=config.get('dispatchToken');root=Path(config['root']).resolve();manifest=json.loads(Path(config['manifest']).read_text());state_path=Path(config['stateFile'])
 if not isinstance(token,str) or len(token)<32:raise ValueError('A runtime upload token is required')
 concurrency=concurrency_setting(config.get('concurrency',2));budget=InflightByteBudget() if concurrency==3 else None;cancelled=threading.Event()
 opener=urllib.request.build_opener(NoRedirect);rows={}
 for row in manifest['remote']:rows.setdefault(row['sha256'],row)
 def priority(row):
  p=row['logicalPath']
  return (0 if p.startswith('assets/fonts/workbench-') else 1 if p.startswith('assets/products/') else 2,p)
 rows=sorted(rows.values(),key=priority);results=[]
 if budget:
  for row in rows:
   if type(row['bytes']) is not int or row['bytes']<0 or row['bytes']>budget.limit:raise ValueError('Resource exceeds the in-flight byte budget: '+row['logicalPath'])
 def check_cancelled():
  if cancelled.is_set():raise UploadCancelled('Upload cancelled')
 def request(method,url,data=None):
  check_cancelled()
  headers={'Authorization':'Bearer '+token,'Content-Type':'application/octet-stream','User-Agent':'LogoWorkbenchAssetSync/1'}
  if dispatch_token:headers['OAI-Sites-Authorization']='Bearer '+dispatch_token
  if data is not None:headers['Content-Length']=str(len(data))
  req=urllib.request.Request(url,data=data,headers=headers,method=method)
  try:
   with opener.open(req,timeout=120) as response:return response.status,dict(response.headers),response.read(1000)
  except urllib.error.HTTPError as error:return error.code,dict(error.headers),error.read(300)
  except (urllib.error.URLError,TimeoutError,OSError):return 503,{},b'Network request failed'
 def upload_resource(row):
  sha=row['sha256'];source=(root/row['source']).resolve()
  if not source.is_relative_to(root):raise ValueError('Source path escapes web directory')
  if source.stat().st_size!=row['bytes']:raise ValueError('Local resource changed: '+row['logicalPath'])
  data=source.read_bytes()
  if len(data)!=row['bytes'] or hashlib.sha256(data).hexdigest()!=sha:raise ValueError('Local resource changed: '+row['logicalPath'])
  url=origin+'/__asset-upload/'+sha
  for attempt in range(12):
   status,headers,body=request('HEAD',url);lower={k.lower():v for k,v in headers.items()}
   if status==200 and lower.get('x-asset-sha256')==sha and lower.get('x-asset-bytes')==str(len(data)):return {'path':row['logicalPath'],'sha256':sha,'bytes':len(data),'alreadyPresent':True}
   if status==401:raise RuntimeError('Upload authorization rejected; no resource written')
   status,headers,body=request('PUT',url,data)
   if status in (200,201):
    value=json.loads(body)
    if value.get('sha256')!=sha or value.get('bytes')!=len(data):raise RuntimeError('Server acknowledgment differs from resource')
    return {'path':row['logicalPath'],'sha256':sha,'bytes':len(data),'alreadyPresent':bool(value.get('alreadyPresent'))}
   if status==401:raise RuntimeError('Upload authorization rejected; no resource written')
   if status not in (404,405,408,429,500,502,503,504):raise RuntimeError('Upload failed '+str(status)+': '+body.decode(errors='replace')[:160])
   if attempt==11:raise RuntimeError('Upload service unavailable after retries: HTTP '+str(status))
   retry=headers.get('Retry-After','');delay=min(30,int(retry)) if retry.isdigit() else min(10,2+attempt)
   if cancelled.wait(max(1,delay)):raise UploadCancelled('Upload cancelled')
  raise RuntimeError('Unexpected upload retry state')
 def upload(row):
  check_cancelled()
  # Reserve before reading bytes; hold through HEAD, retries and PUT.
  with budget.reserve(row['bytes']) if budget else nullcontext():
   check_cancelled()
   return upload_resource(row)
 def cancel_pending(tasks):
  cancelled.set()
  if budget:budget.cancel()
  for task in tasks:task.cancel()
 with concurrent.futures.ThreadPoolExecutor(max_workers=concurrency) as pool:
  tasks={}
  try:
   for row in rows:tasks[pool.submit(upload,row)]=row
   for future in concurrent.futures.as_completed(tasks):
    row=tasks[future]
    try:result=future.result()
    except Exception as error:
     cancel_pending(tasks)
     state_path.write_text(json.dumps({'complete':False,'done':len(results),'total':len(rows),'results':results,'failed':row['logicalPath'],'error':str(error)},ensure_ascii=False));raise
    results.append(result);state_path.write_text(json.dumps({'complete':len(results)==len(rows),'done':len(results),'total':len(rows),'bytes':sum(x['bytes'] for x in results),'results':results},ensure_ascii=False))
    if len(results)%10==0 or len(results)==len(rows):print(json.dumps({'uploaded':len(results),'total':len(rows),'bytes':sum(x['bytes'] for x in results)}),flush=True)
  except BaseException:
   cancel_pending(tasks);raise
 print(json.dumps({'complete':True,'files':len(results),'bytes':sum(x['bytes'] for x in results)}),flush=True)

if __name__=='__main__':
 try:main()
 except Exception as error:print(json.dumps({'complete':False,'error':str(error)},ensure_ascii=False),flush=True);sys.exit(1)

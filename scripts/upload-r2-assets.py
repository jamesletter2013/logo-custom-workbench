"""Upload this Site's immutable resources; runtime token is read only from stdin."""
from pathlib import Path
import concurrent.futures,hashlib,json,sys,time,urllib.request,urllib.error,urllib.parse

class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):raise urllib.error.HTTPError(req.full_url,code,'Redirect rejected',headers,fp)

def main():
 config=json.load(sys.stdin);origin=config['origin'].rstrip('/');parsed=urllib.parse.urlsplit(origin)
 if parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.query or parsed.fragment or parsed.path:raise ValueError('An HTTPS Site origin without path or credentials is required')
 token=config['token'];dispatch_token=config.get('dispatchToken');root=Path(config['root']).resolve();manifest=json.loads(Path(config['manifest']).read_text());state_path=Path(config['stateFile'])
 if not isinstance(token,str) or len(token)<32:raise ValueError('A runtime upload token is required')
 opener=urllib.request.build_opener(NoRedirect);rows={}
 for row in manifest['remote']:rows.setdefault(row['sha256'],row)
 def priority(row):
  p=row['logicalPath']
  return (0 if p.startswith('assets/fonts/workbench-') else 1 if p.startswith('assets/products/') else 2,p)
 rows=sorted(rows.values(),key=priority);results=[]
 def request(method,url,data=None):
  headers={'Authorization':'Bearer '+token,'Content-Type':'application/octet-stream','User-Agent':'LogoWorkbenchAssetSync/1'}
  if dispatch_token:headers['OAI-Sites-Authorization']='Bearer '+dispatch_token
  if data is not None:headers['Content-Length']=str(len(data))
  req=urllib.request.Request(url,data=data,headers=headers,method=method)
  try:
   with opener.open(req,timeout=120) as response:return response.status,dict(response.headers),response.read(1000)
  except urllib.error.HTTPError as error:return error.code,dict(error.headers),error.read(300)
  except (urllib.error.URLError,TimeoutError,OSError):return 503,{},b'Network request failed'
 def upload(row):
  sha=row['sha256'];source=(root/row['source']).resolve()
  if not source.is_relative_to(root):raise ValueError('Source path escapes web directory')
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
   time.sleep(max(1,delay))
  raise RuntimeError('Unexpected upload retry state')
 with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
  tasks={pool.submit(upload,row):row for row in rows}
  for future in concurrent.futures.as_completed(tasks):
   row=tasks[future]
   try:result=future.result()
   except Exception as error:
    for other in tasks:other.cancel()
    state_path.write_text(json.dumps({'complete':False,'done':len(results),'total':len(rows),'results':results,'failed':row['logicalPath'],'error':str(error)},ensure_ascii=False));raise
   results.append(result);state_path.write_text(json.dumps({'complete':len(results)==len(rows),'done':len(results),'total':len(rows),'bytes':sum(x['bytes'] for x in results),'results':results},ensure_ascii=False))
   if len(results)%10==0 or len(results)==len(rows):print(json.dumps({'uploaded':len(results),'total':len(rows),'bytes':sum(x['bytes'] for x in results)}),flush=True)
 print(json.dumps({'complete':True,'files':len(results),'bytes':sum(x['bytes'] for x in results)}),flush=True)

if __name__=='__main__':
 try:main()
 except Exception as error:print(json.dumps({'complete':False,'error':str(error)},ensure_ascii=False),flush=True);sys.exit(1)

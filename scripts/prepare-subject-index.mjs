import readline from 'node:readline';
import {detectSkuSubject,subjectDescriptor} from '../web/subject-search-core.js';

// A line at a time bounds working memory; only coarse descriptors reach the
// public catalogue index, never temporary previews or customer query images.
for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
  const row=JSON.parse(line),rgb=Buffer.from(row.rgb,'base64');
  if(rgb.length!==128*128*3)throw new Error('Invalid subject preview');
  const data=new Uint8ClampedArray(128*128*4);
  for(let i=0;i<128*128;i++){for(let c=0;c<3;c++)data[i*4+c]=rgb[i*3+c];data[i*4+3]=255;}
  const preview={width:128,height:128,data};
  const r=row.region;
  if(r&&(['x','y','width','height'].some(k=>!Number.isFinite(r[k]))||r.x<0||r.y<0||r.width<=0||r.height<=0||r.x+r.width>1.000001||r.y+r.height>1.000001))throw new Error('Invalid foreground region');
  const crop=r?{x:r.x*128,y:r.y*128,width:r.width*128,height:r.height*128}:row.foreground?null:detectSkuSubject(preview);
  const descriptor=subjectDescriptor(preview,crop,row.width,row.height);
  const subject=descriptor?{width:descriptor.width,height:descriptor.height,rgb:Buffer.from(descriptor.rgb).toString('base64')}:null;
  process.stdout.write(JSON.stringify({key:row.key,subject})+'\n');
}

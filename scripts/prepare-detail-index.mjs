import readline from 'node:readline';
import {detailFeatures} from '../web/detail-search-core.js';

// One bounded preview at a time; the public index contains only local binary
// features and asset identities, never uploaded customer images.
for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
  const row=JSON.parse(line),data=Uint8ClampedArray.from(Buffer.from(row.rgba,'base64'));
  const f=detailFeatures({width:row.width,height:row.height,data}),points=Buffer.alloc(f.points.length*2);
  for(let i=0;i<f.points.length;i++)points.writeUInt16LE(Math.round(f.points[i]*64),i*2);
  process.stdout.write(JSON.stringify({key:row.key,points:points.toString('base64'),descriptors:Buffer.from(f.descriptors.buffer).toString('base64')})+'\n');
}

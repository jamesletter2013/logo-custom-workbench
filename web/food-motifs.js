import polygonClipping from './vendor/polygon-clipping.js';

// Original, font-independent restaurant marks. Curves are authored in a 256-unit
// design space, then flattened directly to filled contours; no bitmap tracing.
export const FOOD_MOTIF_CATEGORIES = Object.freeze([
  ['noodles','面馆'],['dumplings','饺子馆'],['rice-noodles','米粉店'],['malatang','麻辣烫'],
  ['hotpot','火锅店'],['buns','包子铺'],['barbecue','烧烤店'],['restaurant','餐饮通用'],
].map(([id,name])=>Object.freeze({id,name})));

const round=n=>Math.round(n*1000)/1000;
function close(points){const out=points.map(([x,y])=>[round(x),round(y)]).filter((p,i,a)=>!i||p[0]!==a[i-1][0]||p[1]!==a[i-1][1]);if(out.length&&(out.at(-1)[0]!==out[0][0]||out.at(-1)[1]!==out[0][1]))out.push([...out[0]]);return out;}
const polygon=points=>[close(points)];
function cubic(a,b,c,d,out,depth=0){
  const dx=d[0]-a[0],dy=d[1]-a[1],length=Math.hypot(dx,dy);
  const distance=p=>length?Math.abs(dy*p[0]-dx*p[1]+d[0]*a[1]-d[1]*a[0])/length:Math.hypot(p[0]-a[0],p[1]-a[1]);
  if(depth>=12||Math.max(distance(b),distance(c))<=.09){out.push(d);return;}
  const mid=(p,q)=>[(p[0]+q[0])/2,(p[1]+q[1])/2];const ab=mid(a,b),bc=mid(b,c),cd=mid(c,d),abc=mid(ab,bc),bcd=mid(bc,cd),m=mid(abc,bcd);
  cubic(a,ab,abc,m,out,depth+1);cubic(m,bcd,cd,d,out,depth+1);
}
function path(...commands){
  const points=[commands[0]];for(const command of commands.slice(1)){const a=points.at(-1);if(command.length===2)points.push(command);else if(command.length===6)cubic(a,command.slice(0,2),command.slice(2,4),command.slice(4,6),points);else throw new Error('Invalid authored curve');}return points;
}
function ellipse(cx,cy,rx,ry=rx){const points=[];const count=Math.max(48,Math.ceil(Math.PI*Math.max(rx,ry)/2));for(let i=0;i<count;i++){const t=i/count*Math.PI*2;points.push([cx+Math.cos(t)*rx,cy+Math.sin(t)*ry]);}return polygon(points);}
function ellipseOutline(cx,cy,rx,ry=rx,w=6){return [ellipse(cx,cy,rx,ry)[0],ellipse(cx,cy,rx-w,ry-w)[0].reverse()];}
function ribbon(points,width=6){
  const half=width/2,left=[],right=[];
  for(let i=0;i<points.length;i++){
    const a=points[Math.max(0,i-1)],b=points[Math.min(points.length-1,i+1)],len=Math.hypot(b[0]-a[0],b[1]-a[1])||1,n=[-(b[1]-a[1])/len,(b[0]-a[0])/len];
    left.push([points[i][0]+n[0]*half,points[i][1]+n[1]*half]);right.push([points[i][0]-n[0]*half,points[i][1]-n[1]*half]);
  }
  const cap=(center,from,to)=>{let start=Math.atan2(from[1]-center[1],from[0]-center[0]),end=Math.atan2(to[1]-center[1],to[0]-center[0]);while(end>=start)end-=Math.PI*2;const p=[];for(let i=1;i<13;i++){const t=start+(end-start)*i/12;p.push([center[0]+Math.cos(t)*half,center[1]+Math.sin(t)*half]);}return p;};
  return polygon([...left,...cap(points.at(-1),left.at(-1),right.at(-1)),...right.reverse(),...cap(points[0],right.at(-1),left[0])]);
}
const line=(points,w=6)=>ribbon(path(...points),w);
const solid=(...commands)=>polygon(path(...commands));
function transform(polygons,{x=0,y=0,scale=1,angle=0}={}){const c=Math.cos(angle),s=Math.sin(angle);return polygons.map(poly=>poly.map(ring=>ring.map(([px,py])=>[x+scale*(px*c-py*s),y+scale*(px*s+py*c)])));}
function bowl(x=128,y=140,width=176,height=65){
  const l=x-width/2,r=x+width/2,b=y+height;
  return [line([[l,y],[l+12,b-12,x-28,b,x,b],[x+28,b,r-12,b-12,r,y]],7),line([[l-3,y],[r+3,y]],7),line([[x-26,b+8],[x+26,b+8]],6)];
}
function steam(x,y,h=42){return line([[x,y],[x-16,y-h*.36,x+16,y-h*.64,x,y-h]],5.5);}
function chopsticks(x=165,y=45,angle=-.18,length=94){return transform([line([[0,0],[length,0]],5),line([[0,12],[length,12]],5)],{x,y,angle});}
function noodleStrands(x=112,y=90,count=4,length=46,spacing=11){return Array.from({length:count},(_,i)=>line([[x+i*spacing,y],[x-9+i*spacing,y+length*.3,x+9+i*spacing,y+length*.7,x+i*spacing,y+length]],4.8));}
function leaf(x,y,scale=1,angle=0){return transform([solid([0,0],[2,-24,23,-34,29,-31],[30,-9,18,2,0,0]),line([[3,-3],[19,-22]],3)],{x,y,scale,angle});}
function chili(x,y,scale=1,angle=0){return transform([solid([-29,8],[-14,6,-1,-5,5,-21],[13,-29,24,-24,23,-12],[18,10,-4,24,-29,8]),line([[9,-24],[6,-32,14,-39,20,-35]],5)],{x,y,scale,angle});}
function dumpling(x=128,y=134,scale=1,angle=0){
  const outline=solid([-89,26],[-81,-22,-42,-56,0,-56],[42,-56,81,-22,89,26],[65,46,-65,46,-89,26]);
  const hole=solid([-79,22],[-71,-17,-36,-47,0,-47],[36,-47,71,-17,79,22],[55,35,-55,35,-79,22])[0].reverse();
  const parts=[[outline[0],hole]];
  for(const [sx,sy,ex,ey] of [[-57,-28,-39,6],[-29,-45,-20,1],[0,-49,0,-2],[29,-45,20,1],[57,-28,39,6]])parts.push(line([[sx,sy],[sx*.83,sy*.42,ex,ey-9,ex,ey]],5.5));
  return transform(parts,{x,y,scale,angle});
}
function bun(x=128,y=137,scale=1){
  const outer=solid([-65,39],[-74,9,-52,-27,-24,-40],[-14,-46,-5,-52,0,-56],[5,-52,14,-46,24,-40],[52,-27,74,9,65,39],[38,56,-38,56,-65,39]);
  const hole=solid([-57,34],[-65,8,-46,-21,-20,-33],[-10,-39,-4,-43,0,-46],[4,-43,10,-39,20,-33],[46,-21,65,8,57,34],[33,46,-33,46,-57,34])[0].reverse();
  const parts=[[outer[0],hole],line([[-5,-35],[-20,-16,-19,3,-14,15]],5.5),line([[5,-35],[20,-16,19,3,14,15]],5.5),line([[-26,-28],[-40,-10,-39,8,-33,19]],5.5),line([[26,-28],[40,-10,39,8,33,19]],5.5),ellipse(0,-25,5,3.5)];return transform(parts,{x,y,scale});
}
function skewer(x,y,angle=0,style=0){
  const shapes=[line([[0,-66],[0,82]],5)];
  for(let i=0;i<3;i++){const cy=-39+i*36;if(style===1)shapes.push(polygon([[-13,cy-11],[13,cy-11],[13,cy+11],[-13,cy+11]]));else shapes.push(ellipse(0,cy,14,12));}
  return transform(shapes,{x,y,angle});
}
function frontPot(){return [line([[48,121],[50,179,75,202,128,202],[181,202,206,179,208,121]],7),ellipseOutline(128,121,82,21,6),line([[45,132],[22,132,22,165,50,165]],7),line([[211,132],[234,132,234,165,206,165]],7),line([[97,211],[159,211]],6)];}
function ringBadge(parts){return [ellipseOutline(128,128,109,109,5.5),...parts];}
const definitions=[
  {id:'noodle-lift',name:'筷挑长面',category:'noodles',keywords:['拉面','牛肉面','挑面'],draw:()=>[...bowl(128,148,176,55),...chopsticks(121,52,-.2,95),...noodleStrands(112,64,4,72),line([[69,139],[88,124,104,124,124,138]],5)]},
  {id:'noodle-wave',name:'热汤面碗',category:'noodles',keywords:['面条','汤面','手擀面'],draw:()=>[...bowl(128,140,182,64),...noodleStrands(83,100,8,29,13),steam(103,81,40),steam(150,81,40),...chopsticks(141,84,-.34,83)]},
  {id:'noodle-seal',name:'面馆圆章',category:'noodles',keywords:['圆形','面馆','碗'],draw:()=>ringBadge([...bowl(128,143,142,46),...noodleStrands(97,102,5,31,15),steam(106,88,31),steam(146,88,31)])},
  {id:'dumpling-crescent',name:'半月水饺',category:'dumplings',keywords:['水饺','饺子','半月'],draw:()=>[...dumpling(128,133,1.05),steam(102,57,27),steam(153,57,27)]},
  {id:'dumpling-three',name:'三只鲜饺',category:'dumplings',keywords:['水饺','手工','饺子'],draw:()=>[...dumpling(128,73,.62),...dumpling(71,163,.58,-.18),...dumpling(184,163,.58,.18)]},
  {id:'dumpling-dish',name:'一盘好饺',category:'dumplings',keywords:['饺子馆','盘子','饺子'],draw:()=>[ellipseOutline(128,168,106,50,6),...dumpling(92,127,.5,-.23),...dumpling(166,126,.5,.23),line([[71,194],[99,204,157,204,185,194]],4.5)]},
  {id:'rice-noodle-bowl',name:'鲜汤米粉',category:'rice-noodles',keywords:['米线','米粉','汤粉'],draw:()=>[...bowl(128,145,178,59),...noodleStrands(82,99,6,37,12),...leaf(175,128,.9,.2),steam(107,82,34),steam(144,79,34)]},
  {id:'rice-noodle-lift',name:'筷挑细粉',category:'rice-noodles',keywords:['米粉','米线','螺蛳粉'],draw:()=>[...bowl(128,155,178,51),...chopsticks(104,45,-.12,109),...noodleStrands(104,59,6,82,10),ellipseOutline(74,142,14,8,4),...leaf(180,143,.65,.3)]},
  {id:'rice-noodle-seal',name:'米粉小圆标',category:'rice-noodles',keywords:['米粉店','粉馆','圆形'],draw:()=>ringBadge([...bowl(128,147,144,43),...noodleStrands(83,112,7,25,13),...leaf(171,111,.65,-.3),steam(109,95,35),steam(145,91,35)])},
  {id:'malatang-skewers',name:'鲜煮麻辣烫',category:'malatang',keywords:['串串','麻辣烫','竹签'],draw:()=>[...bowl(128,159,172,49),...skewer(86,101,-.19),...skewer(128,88,0,1),...skewer(170,101,.19)]},
  {id:'malatang-pepper',name:'热辣汤碗',category:'malatang',keywords:['麻辣烫','辣椒','汤碗'],draw:()=>[...bowl(128,151,182,57),...chili(123,110,1.14,-.22),steam(79,108,49),steam(171,99,43)]},
  {id:'malatang-fan',name:'串串小签',category:'malatang',keywords:['串串香','麻辣','关东煮'],draw:()=>[...skewer(89,129,-.34),...skewer(128,119,0,1),...skewer(167,129,.34),...chili(213,188,.45,-.4)]},
  {id:'hotpot-yinyang',name:'鸳鸯火锅',category:'hotpot',keywords:['火锅','鸳鸯锅','双锅'],draw:()=>[ellipseOutline(128,132,84,73,7),line([[128,65],[84,66,83,128,128,132],[173,137,172,197,128,198]],7),line([[42,112],[20,112,20,151,42,151]],7),line([[214,112],[236,112,236,151,214,151]],7),ellipseOutline(103,103,10,10,4),...chili(151,162,.6,.2)]},
  {id:'hotpot-steam',name:'沸腾小火锅',category:'hotpot',keywords:['火锅店','汤锅','热锅'],draw:()=>[...frontPot(),steam(87,90,44),steam(128,84,53),steam(169,90,44)]},
  {id:'hotpot-copper',name:'铜炉涮锅',category:'hotpot',keywords:['铜锅','涮肉','老北京'],draw:()=>[ellipseOutline(128,151,91,42,7),line([[39,152],[49,198,207,198,217,152]],7),solid([105,141],[111,65],[145,65],[151,141],[139,153,117,153,105,141]),ellipseOutline(128,65,20,8,4),line([[95,207],[161,207]],7),steam(128,43,22),line([[34,148],[17,141,15,163,38,165]],6),line([[222,148],[239,141,241,163,218,165]],6)]},
  {id:'bun-single',name:'鲜蒸大包',category:'buns',keywords:['包子','鲜包','蒸包'],draw:()=>[...bun(128,137,1.12),steam(103,65,32),steam(151,65,32)]},
  {id:'bun-pair',name:'双只手工包',category:'buns',keywords:['包子铺','包子','手工'],draw:()=>[...bun(76,147,.72),...bun(181,147,.72),steam(99,84,30),steam(159,84,30)]},
  {id:'bun-steamer',name:'竹笼包子',category:'buns',keywords:['蒸笼','包子','早餐'],draw:()=>[ellipseOutline(128,157,105,55,6),line([[23,158],[23,193,64,218,128,218],[192,218,233,193,233,158]],6),...bun(83,129,.52),...bun(171,129,.52),...bun(128,76,.43),line([[65,201],[65,210]],5),line([[96,209],[96,215]],5),line([[160,209],[160,215]],5),line([[191,201],[191,210]],5)]},
  {id:'barbecue-flame',name:'炭火烤串',category:'barbecue',keywords:['烧烤','烤肉','炭火'],draw:()=>[...skewer(87,114,-.23,1),...skewer(157,112,.23),solid([128,223],[97,215,99,190,114,177],[111,190,121,192,125,176],[132,153,143,151,140,139],[169,165,174,205,153,219],[145,225,137,227,128,223])]},
  {id:'barbecue-pair',name:'招牌肉串',category:'barbecue',keywords:['羊肉串','烤串','烧烤'],draw:()=>[...skewer(94,125,-.18,1),...skewer(166,125,.18),steam(113,54,25),steam(150,51,25)]},
  {id:'barbecue-fish',name:'炭烤鲜鱼',category:'barbecue',keywords:['烤鱼','鱼馆','烧烤'],draw:()=>[[solid([53,128],[92,72,164,79,201,128],[164,177,92,184,53,128])[0],solid([64,128],[98,84,157,91,190,128],[157,165,98,172,64,128])[0].reverse()],polygon([[53,128],[23,96],[23,160]]),line([[103,88],[121,70,143,69,153,85]],5),line([[102,169],[121,186,143,187,153,171]],5),ellipse(170,117,5),line([[103,112],[118,139]],5),line([[126,108],[141,135]],5),line([[81,120],[96,147]],5)]},
  {id:'restaurant-plate',name:'餐盘与餐具',category:'restaurant',keywords:['餐厅','饭店','餐盘'],draw:()=>[ellipseOutline(128,128,67,67,7),ellipseOutline(128,128,47,47,4.5),line([[30,45],[30,212]],6),line([[17,45],[17,85,43,85,43,45]],5),line([[220,100],[220,212]],6),ellipseOutline(220,71,15,31,5)]},
  {id:'restaurant-rice',name:'热气米饭',category:'restaurant',keywords:['快餐','盖饭','饭馆'],draw:()=>[...bowl(128,144,178,61),line([[44,139],[44,118,60,104,78,112],[91,91,111,91,126,104],[142,87,164,93,173,112],[192,103,211,119,212,139]],6),steam(102,81,39),steam(152,81,39)]},
  {id:'restaurant-chef',name:'主厨小帽',category:'restaurant',keywords:['私房菜','厨师','餐馆'],draw:()=>[line([[76,161],[49,142,44,111,62,94],[71,85,81,82,94,86],[99,50,153,50,162,86],[182,76,208,91,210,111],[215,135,198,153,181,161]],7),line([[77,156],[77,200],[179,200],[179,156]],7),line([[78,181],[178,181]],5),line([[111,112],[111,143]],5),line([[145,112],[145,143]],5)]},
];
export const FOOD_MOTIFS=Object.freeze(definitions.map(({id,name,category,keywords})=>Object.freeze({id,name,category,keywords:Object.freeze(keywords)})));
const catalog=new Map(definitions.map(item=>[item.id,item]));
const cache=new Map();
export function getFoodMotif(id){return FOOD_MOTIFS.find(item=>item.id===id)||null;}
function signedArea(ring){let result=0;for(let i=1;i<ring.length;i++)result+=ring[i-1][0]*ring[i][1]-ring[i][0]*ring[i-1][1];return result/2;}
function buildTrace(id){
  const definition=catalog.get(id);if(!definition)throw new Error('没有找到这个餐饮图案');
  const polygons=polygonClipping.union(...definition.draw());const rings=[],ringInfo=[];let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity,points=0;
  for(const polygon of polygons)polygon.forEach((input,index)=>{
    let ring=close(input);const isHole=index>0;if((signedArea(ring)>0)===isHole)ring=ring.reverse();
    if(Math.abs(signedArea(ring))<.01)return;
    rings.push(ring);ringInfo.push({isHole,areaPixels:Math.abs(signedArea(ring))});for(const [x,y] of ring){minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);points++;}
  });
  return {rings,ringInfo,bounds:{minX,minY,maxX,maxY,width:maxX-minX,height:maxY-minY},stats:{paths:rings.length,points,holes:ringInfo.filter(r=>r.isHole).length,foregroundComponents:polygons.length,sourceWidth:256,sourceHeight:256,vector:true,motifId:id,motifVersion:1}};
}
export function foodMotifTrace(id){if(!cache.has(id))cache.set(id,buildTrace(id));return structuredClone(cache.get(id));}
export function foodMotifSvg(id,{color='#111111'}={}){
  if(!/^#[0-9a-f]{6}$/i.test(color))throw new Error('图案颜色无效');
  const trace=foodMotifTrace(id);const d=trace.rings.map(ring=>ring.map((p,i)=>`${i?'L':'M'}${p.join(' ')}`).join(' ')+'Z').join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256"><path fill="${color}" fill-rule="evenodd" d="${d}"/></svg>`;
}

// Shared vector drawing primitives; coordinates use the 256-unit motif design space.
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

export const foodMotifGeometry=Object.freeze({round,close,polygon,path,ellipse,ellipseOutline,ribbon,line,solid,transform,bowl,steam,chopsticks,noodleStrands,leaf,chili,dumpling,bun,skewer,frontPot,ringBadge});

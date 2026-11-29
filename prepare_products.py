"""Prepare customer-logo-free product demonstration photos from source evidence.

Only cropping and a deterministic spoon-photo rotation are used. Millimetre
settings are demonstration values; none of the print areas is calibrated.
"""
from pathlib import Path
import json
import math

from PIL import Image, ImageDraw, ImageFont

ROOT=Path(__file__).resolve().parent
AUDIT=ROOT.parent/'logo_audit'
DIST=ROOT/'dist'
DEST=DIST/'assets'/'products'
SOURCE=Path('/var/folders/92/v70tv_h16yx90kjpl5_t83100000gn/T/codex-clipboard-687442df-651b-4e88-9b9b-48d06bffc3b9.png')
Image.MAX_IMAGE_PIXELS=None

SPECS=[
 dict(id='white-plate',name='高光白色圆盘',category='盘碟',source='M119',crop=[75,130,625,530],area=dict(x=.30,y=.36,width=.40,height=.20),defaultWidthMm=50,maxWidthMm=70,maxHeightMm=25,placementLabel='盘面中央'),
 dict(id='red-bowl',name='红外白内小碗',category='碗',source='M147',crop=[196,188,614,496],area=dict(x=.30,y=.12,width=.40,height=.12),defaultWidthMm=35,maxWidthMm=45,maxHeightMm=12,placementLabel='碗内后侧上沿'),
 dict(id='green-jug',name='木柄保温壶 · 浅绿',category='保温壶',source='M057',crop=[333,139,644,595],area=dict(x=.20,y=.45,width=.42,height=.14),defaultWidthMm=45,maxWidthMm=60,maxHeightMm=25,placementLabel='壶身正面中部'),
 dict(id='white-jug',name='木柄保温壶 · 象牙白',category='保温壶',source='M013',crop=[333,139,644,595],area=dict(x=.20,y=.45,width=.42,height=.14),defaultWidthMm=45,maxWidthMm=60,maxHeightMm=25,placementLabel='壶身正面中部'),
 dict(id='long-spoon',name='S14 白色加长曲柄勺',category='勺',source='M174',crop=[50,155,550,570],rotate=-45,postcrop=[45,298,603,391],area=dict(x=.547,y=.58,width=.269,height=.118,rotationDeg=-4),defaultWidthMm=40,maxWidthMm=50,maxHeightMm=5,placementLabel='勺柄中后段'),
 dict(id='brown-tray',name='咖色双耳托盘',category='托盘',source='M025',crop=[42,218,622,452],area=dict(x=.34,y=.42,width=.32,height=.18),defaultWidthMm=55,maxWidthMm=80,maxHeightMm=25,placementLabel='托盘底面中央'),
 dict(id='steel-tray',name='四格不锈钢餐盘',category='不锈钢餐盘',source='M089',crop=[48,179,615,555],area=dict(x=.545,y=.480,width=.18,height=.014,rotationDeg=21.5),defaultWidthMm=25,maxWidthMm=35,maxHeightMm=3,placementLabel='中央分格窄台面（避开材质标识）'),
]

def main():
 DEST.mkdir(parents=True,exist_ok=True)
 manifest={x['id']:x for x in json.loads((AUDIT/'evidence_manifest.json').read_text())}
 source=Image.open(SOURCE)
 products=[];provenance=[];review=[]
 for spec in SPECS:
  ref=manifest[spec['source']]
  rx0,ry0,rx1,ry1=ref['source_box']
  sx=(rx1-rx0)/ref['width'];sy=(ry1-ry0)/ref['height']
  x0,y0,x1,y1=spec['crop']
  box=(round(rx0+x0*sx),round(ry0+y0*sy),round(rx0+x1*sx),round(ry0+y1*sy))
  image=source.crop(box).convert('RGB')
  if 'rotate' in spec:
   image=image.rotate(spec['rotate'],resample=Image.Resampling.BICUBIC,expand=True,fillcolor=(47,47,47)).crop(spec['postcrop'])
  path=DEST/f"{spec['id']}.jpg"
  image.save(path,quality=94,subsampling=0,optimize=True)
  product={k:spec[k] for k in ['id','name','category','area','defaultWidthMm','maxWidthMm','maxHeightMm','placementLabel']}
  product.update(image=f'assets/products/{path.name}',imageWidth=image.width,imageHeight=image.height,calibrated=False,notes='试用模板，实际加工区待标定；毫米参数仅供排版演示。')
  products.append(product)
  provenance.append(dict(id=spec['id'],sourceMessage=spec['source'],sourceCrop=list(box),rotationDeg=spec.get('rotate',0),postCrop=spec.get('postcrop'),containsCustomerLogo=False))
  marked=image.copy();d=ImageDraw.Draw(marked)
  a=spec['area'];cx=(a['x']+a['width']/2)*image.width;cy=(a['y']+a['height']/2)*image.height
  dx=a['width']*image.width/2;dy=a['height']*image.height/2;angle=math.radians(a.get('rotationDeg',0))
  points=[]
  for px,py in [(-dx,-dy),(dx,-dy),(dx,dy),(-dx,dy),(-dx,-dy)]:
   points.append((cx+px*math.cos(angle)-py*math.sin(angle),cy+px*math.sin(angle)+py*math.cos(angle)))
  d.line(points,fill=(219,70,50),width=2)
  review.append((spec['id'],spec['name'],marked))
 (DIST/'products.json').write_text(json.dumps(products,ensure_ascii=False,indent=2))
 (ROOT/'product_provenance.json').write_text(json.dumps(provenance,ensure_ascii=False,indent=2))
 font=ImageFont.truetype('/System/Library/Fonts/Supplemental/Arial Unicode.ttf',20)
 sheet=Image.new('RGB',(1500,1200),'#f2f5f6');draw=ImageDraw.Draw(sheet)
 for i,(pid,name,image) in enumerate(review):
  x=(i%3)*500;y=(i//3)*400
  draw.text((x+15,y+10),f'{pid} · {name}',font=font,fill='#213d45')
  image.thumbnail((470,340),Image.Resampling.LANCZOS)
  sheet.paste(image,(x+15+(470-image.width)//2,y+50+(340-image.height)//2))
 sheet.save(ROOT/'product-template-review.jpg',quality=94)
 assert len(products)==len({x['id'] for x in products})==7
 assert all(not x['calibrated'] for x in products)
 assert all(0<=x['area'][key]<=1 for x in products for key in ['x','y','width','height'])
 assert all(x['area']['x']+x['area']['width']<=1 and x['area']['y']+x['area']['height']<=1 for x in products)
 print(json.dumps(products,ensure_ascii=False,indent=2))

if __name__=='__main__':main()

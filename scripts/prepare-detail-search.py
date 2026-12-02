"""Rebuild the whole catalogue's local structure index after catalogue updates."""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'web'

def build():
    index = json.loads((WEB / 'sku-search-index.json').read_text())
    process = subprocess.Popen(['node', str(ROOT / 'scripts/prepare-detail-index.mjs')], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    descriptors = {}
    try:
        for entry in index['entries']:
            key = entry['thumbnail']
            if key in descriptors:
                continue
            path = (WEB / key).resolve()
            if not path.is_relative_to(WEB) or not path.is_file():
                raise ValueError('Missing or unsafe reference thumbnail')
            if entry.get('searchId') and hashlib.sha256(path.read_bytes()).hexdigest() != entry['searchId']:
                raise ValueError('Reference thumbnail digest mismatch')
            with Image.open(path) as original:
                image = ImageOps.exif_transpose(original).convert('RGBA')
                image.thumbnail((320, 320), Image.Resampling.LANCZOS)
                background = Image.new('RGBA', image.size, 'white')
                background.alpha_composite(image)
                process.stdin.write(json.dumps(dict(key=key, width=image.width, height=image.height, rgba=base64.b64encode(background.tobytes()).decode()))+'\n')
                process.stdin.flush()
                response = json.loads(process.stdout.readline())
                if response.pop('key') != key:
                    raise RuntimeError('Local feature identity mismatch')
                descriptors[key] = response
            if len(descriptors) % 400 == 0:
                print(json.dumps(dict(prepared=len(descriptors))), flush=True)
        process.stdin.close()
        if process.wait():
            raise RuntimeError('Local feature builder failed')
    finally:
        if process.poll() is None:
            process.terminate()
    entries = [{**{k:e[k] for k in ['productId','viewId','image','thumbnail','searchId'] if k in e}, **descriptors[e['thumbnail']]} for e in index['entries']]
    target = WEB / 'detail-search-index.json'
    temporary = target.with_suffix('.pending')
    temporary.write_text(json.dumps(dict(schema='logo-studio-detail-search/1', method='orb-320-3x48-v1', entries=entries), ensure_ascii=False, separators=(',',':'))+'\n')
    temporary.replace(target)
    print(json.dumps(dict(references=len(entries), uniqueImages=len(descriptors), bytes=target.stat().st_size)), flush=True)

if __name__ == '__main__':
    build()

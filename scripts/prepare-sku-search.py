"""Build a separate, reproducible SKU poster index; never rewrites products.

OCR uses local Apple Vision, with a content-addressed incremental cache. Images
and customer queries are never sent to an outside service.
"""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / 'web'
CACHE = ROOT / '.native-build' / 'sku-search'


def local_image(value):
    path = (WEB / value).resolve()
    if not path.is_relative_to(WEB.resolve()) or not path.is_file():
        raise ValueError('Missing or unsafe catalogue image: ' + str(value))
    return path


def build():
    CACHE.mkdir(parents=True, exist_ok=True)
    products = json.loads((WEB / 'products.json').read_text())
    entries, images = [], {}
    for product in products:
        for view in product.get('views') or [dict(product, id=product.get('defaultViewId', product['id']))]:
            path = local_image(view['image'])
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            images[digest] = path
            entries.append(dict(productId=product['id'], viewId=view['id'], image=view['image'],
                                thumbnail=view.get('thumbnail', view['image']),
                                searchId=view.get('searchId', ''), key=digest))
    texts = {}
    cache = CACHE / 'ocr-v1.jsonl'
    if cache.exists():
        for line in cache.read_text().splitlines():
            try:
                row = json.loads(line)
                if 'text' in row:
                    texts[row['key']] = row['text']
            except (ValueError, KeyError):
                pass  # An interrupted final cache line is recomputed.
    missing = [dict(key=key, path=str(path)) for key, path in images.items() if key not in texts]
    if missing:
        binary = CACHE / 'sku-text-index'
        source = ROOT / 'scripts' / 'sku-text-index.swift'
        subprocess.run(['xcrun', 'swiftc', '-swift-version', '5', '-O', str(source),
                        '-framework', 'Vision', '-framework', 'ImageIO', '-o', str(binary)], check=True)
        request = CACHE / 'request.json'
        request.write_text(json.dumps(missing))
        errors = []
        with request.open('rb') as stdin, cache.open('a') as output:
            process = subprocess.Popen([str(binary)], stdin=stdin, stdout=subprocess.PIPE, text=True)
            for count, line in enumerate(process.stdout, 1):
                row = json.loads(line)
                if 'error' in row:
                    errors.append(row)
                else:
                    texts[row['key']] = row['text']
                    output.write(line)
                    output.flush()
                if count % 100 == 0 or count == len(missing):
                    print(f'OCR {count}/{len(missing)}', file=sys.stderr, flush=True)
            if process.wait() or errors:
                raise RuntimeError('Catalogue OCR failed: ' + str(errors[:3]))
        request.unlink()
    signatures = {}
    subject_process = subprocess.Popen(['node', str(ROOT / 'scripts' / 'prepare-subject-index.mjs')],
                                       stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    try:
        for count, (key, path) in enumerate(images.items(), 1):
            with Image.open(path) as original:
                rgba = ImageOps.exif_transpose(original).convert('RGBA')
                background = Image.new('RGBA', rgba.size, 'white')
                background.alpha_composite(rgba)
                photo = background.convert('RGB')
                rgb = photo.resize((16, 16), Image.Resampling.BILINEAR)
                preview = photo.resize((128, 128), Image.Resampling.BILINEAR)
                subject_process.stdin.write(json.dumps(dict(key=key, width=rgba.width, height=rgba.height,
                    rgb=base64.b64encode(preview.tobytes()).decode())) + '\n')
                subject_process.stdin.flush()
                subject = json.loads(subject_process.stdout.readline())
                if subject['key'] != key:
                    raise RuntimeError('Subject index identity mismatch')
                signatures[key] = dict(width=rgba.width, height=rgba.height,
                    rgb=base64.b64encode(rgb.tobytes()).decode(), text=texts[key], subject=subject['subject'])
            if count % 300 == 0:
                print(f'Subjects {count}/{len(images)}', file=sys.stderr, flush=True)
        subject_process.stdin.close()
        if subject_process.wait():
            raise RuntimeError('Subject index builder failed')
    finally:
        if subject_process.poll() is None:
            subject_process.terminate()
    for entry in entries:
        entry.update(signatures[entry.pop('key')])
    result = dict(schema='logo-studio-sku-search/1', entries=entries)
    payload = (json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n').encode()
    target = WEB / 'sku-search-index.json'
    temporary = target.with_suffix('.json.tmp')
    temporary.write_bytes(payload)
    temporary.replace(target)
    print(json.dumps(dict(entries=len(entries), uniqueImages=len(images), bytes=len(payload),
                          withText=sum(bool(row['text']) for row in entries)), ensure_ascii=False))


if __name__ == '__main__':
    build()

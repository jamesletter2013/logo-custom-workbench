"""Add learned product regions to the SKU index with the local Mac helper.

Run after prepare-sku-search.py. Raw thumbnail bytes used by native reference
features are used again here; heuristic subjects remain for older helpers.
Only coarse descriptors enter the public index. No customer queries are read.
"""
import base64
import hashlib
import json
from pathlib import Path
import subprocess
import sys
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
WEB = (ROOT / 'web').resolve()


def build():
    helper = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / '.native-build/定制交接助手.app/Contents/MacOS/OrderHelper'
    target = WEB / 'sku-search-index.json'
    index = json.loads(target.read_text())
    paths = {}
    for entry in index['entries']:
        path = (WEB / entry['thumbnail']).resolve()
        if not path.is_relative_to(WEB) or not path.is_file():
            raise ValueError('Missing or unsafe reference thumbnail')
        if entry.get('searchId') and hashlib.sha256(path.read_bytes()).hexdigest() != entry['searchId']:
            raise ValueError('Reference thumbnail content digest mismatch')
        paths[entry['thumbnail']] = path
    request = {'references': [dict(id=key, path=str(path)) for key, path in paths.items()]}
    result = subprocess.run([str(helper), '--product-subjects'], input=json.dumps(request),
                            text=True, capture_output=True, check=True)
    subjects = json.loads(result.stdout).get('subjects')
    if not isinstance(subjects, list) or len(subjects) != len(paths):
        raise RuntimeError('Foreground catalogue response incomplete')
    regions = {row['id']: row for row in subjects}
    if set(regions) != set(paths) or any(row.get('method') != 'vision-foreground-v1' for row in subjects):
        raise RuntimeError('Foreground catalogue identities or method changed')
    process = subprocess.Popen(['node', str(ROOT / 'scripts/prepare-subject-index.mjs')],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    descriptors = {}
    try:
        for key, path in paths.items():
            with Image.open(path) as original:
                rgba = ImageOps.exif_transpose(original).convert('RGBA')
                background = Image.new('RGBA', rgba.size, 'white')
                background.alpha_composite(rgba)
                preview = background.convert('RGB').resize((128, 128), Image.Resampling.BOX)
                process.stdin.write(json.dumps(dict(key=key, width=rgba.width, height=rgba.height,
                    region=regions[key]['subject'], foreground=True,
                    rgb=base64.b64encode(preview.tobytes()).decode())) + '\n')
                process.stdin.flush()
                response = json.loads(process.stdout.readline())
                if response['key'] != key:
                    raise RuntimeError('Foreground descriptor identity changed')
                descriptors[key] = response['subject']
        process.stdin.close()
        if process.wait():
            raise RuntimeError('Foreground descriptor builder failed')
    finally:
        if process.poll() is None:
            process.terminate()
    for entry in index['entries']:
        descriptor = descriptors[entry['thumbnail']]
        # Thumbnail aspect is retained; absolute size carries no SKU meaning.
        if descriptor:
            entry['foreground'] = descriptor
        else:
            entry.pop('foreground', None)
    index['foregroundMethod'] = 'vision-foreground-v1'
    temporary = target.with_suffix('.pending')
    temporary.write_text(json.dumps(index, ensure_ascii=False, separators=(',', ':')) + '\n')
    temporary.replace(target)
    print(json.dumps(dict(references=len(paths), subjects=sum(bool(x) for x in descriptors.values()))))


if __name__ == '__main__':
    build()

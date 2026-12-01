"""Prepare photo reference entries from a verified ZIP inventory.

No source files are extracted or edited. Only byte-identical inventory members
share an entry; names, camera numbers and similar photographs never merge.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import re
import stat
import threading
import zipfile

from PIL import Image, ImageOps, __version__ as PILLOW_VERSION

ROOT = Path(__file__).resolve().parents[1]
BATCH = '20261201-intake'
ASSET_PREFIX = 'assets/products/intake-20261201'
NOTES = '来源商品参考图，未实测、未标定；参考区域与毫米参数仅供排版演示，不能当作实际尺寸，生产前须按实物核对并标定。'


def safe_member(path):
    if not isinstance(path, str) or not path or '\\' in path or '\x00' in path:
        raise ValueError('unsafe ZIP member path')
    value = PurePosixPath(path)
    if value.is_absolute() or '..' in value.parts or re.match(r'^[A-Za-z]:', path):
        raise ValueError('unsafe ZIP member path')
    return value


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + '\n').encode('utf-8')


def write_if_changed(path, data):
    path = Path(path)
    if path.exists() and path.read_bytes() == data:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + '.tmp')
    temporary.write_bytes(data)
    temporary.replace(path)


def encode_webp(image, maximum, quality):
    output = image.copy()
    output.thumbnail((maximum, maximum), Image.Resampling.LANCZOS)
    buffer = BytesIO()
    output.save(buffer, format='WEBP', quality=quality, method=4)
    return buffer.getvalue(), output.size


def build_catalog(zip_path, inventory_path, catalog_path, assets_dir, summary_path, workers=4, progress=None):
    if isinstance(workers, bool) or not isinstance(workers, int) or not 1 <= workers <= 4:
        raise ValueError('workers must be an integer from 1 to 4')
    zip_path, inventory_path, catalog_path = map(Path, (zip_path, inventory_path, catalog_path))
    assets_dir, summary_path = Path(assets_dir), Path(summary_path)
    inventory = json.loads(inventory_path.read_text('utf-8'))
    if inventory.get('schema') != 'logo-studio-asset-inventory/1' or not isinstance(inventory.get('files'), list):
        raise ValueError('unsupported photo inventory schema')
    archive_stat = zip_path.stat()
    for key, actual in [('source_size', archive_stat.st_size), ('source_mtime_ns', archive_stat.st_mtime_ns)]:
        if key in inventory and inventory[key] != actual:
            raise ValueError('ZIP changed since inventory: ' + key)
    products = json.loads(catalog_path.read_text('utf-8'))
    if not isinstance(products, list) or not products or any(not isinstance(item, dict) for item in products):
        raise ValueError('existing product catalogue must be a nonempty object array')
    version = products[0].get('catalogVersion')
    if not isinstance(version, str) or not version:
        raise ValueError('existing first product is missing catalogVersion')
    # Keep all established templates and their user edits verbatim as objects.
    preserved = [item for item in products if not (item.get('sourceBatch') == BATCH and item.get('catalogEntryKind') == 'photo')]
    groups, unreadable = {}, []
    with zipfile.ZipFile(zip_path) as archive:
        infos = archive.infolist()
        for entry in inventory['files']:
            if entry.get('readable') is not True:
                unreadable.append({'path': entry.get('path'), 'error': entry.get('error')})
                continue
            path = entry.get('path')
            safe_member(path)
            index = entry.get('archive_index')
            digest = entry.get('sha256')
            if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < len(infos):
                raise ValueError('invalid inventory archive_index')
            info = infos[index]
            if info.filename != path or info.is_dir() or stat.S_ISLNK(info.external_attr >> 16):
                raise ValueError('inventory does not identify a safe regular ZIP member')
            if not isinstance(digest, str) or not re.fullmatch(r'[a-f0-9]{64}', digest):
                raise ValueError('invalid inventory SHA-256')
            if entry.get('size', info.file_size) != info.file_size:
                raise ValueError('inventory member size changed')
            if digest not in groups:
                groups[digest] = {'sha256': digest, 'entry': entry, 'aliases': []}
            if path not in groups[digest]['aliases']:
                groups[digest]['aliases'].append(path)
    prefixes = [digest[:16] for digest in groups]
    if len(prefixes) != len(set(prefixes)):
        raise ValueError('SHA-256 asset prefix collision')
    local, handles, handle_lock = threading.local(), [], threading.Lock()

    def prepare(group):
        try:
            if not hasattr(local, 'archive'):
                local.archive = zipfile.ZipFile(zip_path)
                with handle_lock:
                    handles.append(local.archive)
            info = local.archive.infolist()[group['entry']['archive_index']]
            raw = local.archive.read(info)
            digest = hashlib.sha256(raw).hexdigest()
            if digest != group['sha256']:
                raise ValueError('source SHA-256 does not match verified inventory')
            with Image.open(BytesIO(raw)) as original:
                original.seek(0)  # MPO/animated containers contribute only the first photo.
                turned = ImageOps.exif_transpose(original)
                rgba = turned.convert('RGBA')
                background = Image.new('RGBA', rgba.size, (255, 255, 255, 255))
                background.alpha_composite(rgba)
                photo = background.convert('RGB')
                full, full_size = encode_webp(photo, 1600, 86)
                thumb, thumb_size = encode_webp(photo, 360, 78)
            stem = digest[:16]
            full_path, thumb_path = f'{ASSET_PREFIX}/{stem}.webp', f'{ASSET_PREFIX}/{stem}-thumb.webp'
            write_if_changed(assets_dir / f'{stem}.webp', full)
            write_if_changed(assets_dir / f'{stem}-thumb.webp', thumb)
            source = group['aliases'][0]
            source_path = PurePosixPath(source)
            parts = list(source_path.parent.parts)
            if parts and parts[0] == '加标图新':
                parts = parts[1:]
            category = parts[0] if parts else '未分类底图'
            variant = '/'.join(parts) or '未分类底图'
            identifier = 'photo-20261201-' + stem
            search_id = hashlib.sha256(thumb).hexdigest()
            shared = {
                'image': full_path, 'thumbnail': thumb_path, 'searchImage': thumb_path, 'searchId': search_id,
                'imageWidth': full_size[0], 'imageHeight': full_size[1],
                'area': {'x': .25, 'y': .25, 'width': .5, 'height': .5, 'rotationDeg': 0},
                'maxWidthMm': 100, 'maxHeightMm': 100, 'defaultWidthMm': 30,
                'calibrated': False, 'placementLabel': '参考区域未实测', 'placementFace': '原图待核对',
                'notes': NOTES, 'sourceFile': source, 'sourceAliases': group['aliases'],
                'sourceSha256': digest, 'catalogEntryKind': 'photo', 'sourceBatch': BATCH,
            }
            product = {
                'id': identifier, 'sku': '', 'name': source_path.stem, 'displayName': source_path.stem,
                'variant': variant, 'category': category, 'catalogVersion': version,
                'defaultViewId': identifier + '-source',
                'views': [{'id': identifier + '-source', 'label': '来源参考图（待核对）', **shared}],
                **shared,
            }
            provenance = {
                'id': identifier, 'sourceSha256': digest, 'sourceFile': source, 'sourceAliases': group['aliases'],
                'image': full_path, 'thumbnail': thumb_path, 'searchId': search_id,
                'imageSize': list(full_size), 'thumbnailSize': list(thumb_size),
                'imageBytes': len(full), 'thumbnailBytes': len(thumb),
            }
            return product, provenance, None
        except Exception as error:
            return None, None, {'path': group['entry']['path'], 'error': str(error), 'sourceAliases': group['aliases']}

    generated, provenance, failures = [], [], []
    try:
        with ThreadPoolExecutor(max_workers=workers) as executor:
            for number, (product, evidence, error) in enumerate(executor.map(prepare, groups.values()), 1):
                if error:
                    failures.append(error)
                else:
                    generated.append(product)
                    provenance.append(evidence)
                if progress and (number % 100 == 0 or number == len(groups)):
                    progress(number, len(groups))
    finally:
        for handle in handles:
            handle.close()
    identifiers = [item['id'] for item in preserved + generated]
    if len(identifiers) != len(set(identifiers)):
        raise ValueError('generated catalogue contains conflicting existing product IDs')
    duplicate_groups = [{'sha256': group['sha256'], 'paths': group['aliases']} for group in groups.values() if len(group['aliases']) > 1]
    summary = {
        'schema': 'logo-studio-photo-intake/1', 'sourceBatch': BATCH,
        'source': {'zip': str(zip_path.resolve()), 'bytes': archive_stat.st_size, 'mtimeNs': archive_stat.st_mtime_ns,
                   'inventory': str(inventory_path.resolve()), 'inventorySchema': inventory['schema']},
        'preparation': {'script': 'scripts/prepare-photo-catalog.py', 'scriptSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                        'pillowVersion': PILLOW_VERSION, 'firstFrameOnly': True, 'exifTranspose': True, 'alphaBackground': '#ffffff',
                        'imageLongEdge': 1600, 'imageWebpQuality': 86, 'thumbnailLongEdge': 360, 'thumbnailWebpQuality': 78},
        'counts': {'inventoryImages': len(inventory['files']), 'readableImages': sum(entry.get('readable') is True for entry in inventory['files']),
                   'uniqueImages': len(groups), 'generatedEntries': len(generated), 'preservedEntries': len(preserved),
                   'totalEntries': len(preserved) + len(generated), 'readFailures': len(unreadable) + len(failures),
                   'duplicateGroups': len(duplicate_groups), 'duplicateExtraFiles': sum(len(group['paths']) - 1 for group in duplicate_groups),
                   'nonImageIgnored': len(inventory.get('other_files', [])),
                   'imageBytes': sum(item['imageBytes'] for item in provenance), 'thumbnailBytes': sum(item['thumbnailBytes'] for item in provenance)},
        'readFailures': unreadable + failures, 'duplicates': duplicate_groups,
        'nonImageIgnored': inventory.get('other_files', []), 'inventoryIgnored': inventory.get('ignored', []),
        'entries': provenance,
    }
    write_if_changed(catalog_path, json_bytes(preserved + generated))
    write_if_changed(summary_path, json_bytes(summary))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--zip', type=Path, default=ROOT / '加标图新.zip')
    parser.add_argument('--inventory', type=Path, default=ROOT / '.native-build/intake-20261201/inventory.json')
    parser.add_argument('--catalog', type=Path, default=ROOT / 'web/products.json')
    parser.add_argument('--assets-dir', type=Path, default=ROOT / 'web/assets/products/intake-20261201')
    parser.add_argument('--summary', type=Path, default=ROOT / '.native-build/intake-20261201/intake-summary.json')
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    result = build_catalog(args.zip, args.inventory, args.catalog, args.assets_dir, args.summary, args.workers,
                           progress=lambda done, total: print(f'Prepared {done}/{total} unique references', flush=True))
    print(json.dumps(result['counts'], ensure_ascii=False), flush=True)
    if result['counts']['readFailures']:
        raise SystemExit(1)


if __name__ == '__main__':
    main()

"""Small synthetic archives exercise preparation without touching source photos."""
import hashlib
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import tempfile
import unittest
import zipfile

from PIL import Image

spec = importlib.util.spec_from_file_location('prepare_photo_catalog', Path(__file__).resolve().parents[1] / 'scripts/prepare-photo-catalog.py')
prepare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare)


def picture(size=(40, 20), color='red', mode='RGB', orientation=None):
    image = Image.new(mode, size, color)
    data = BytesIO()
    if orientation:
        exif = image.getexif()
        exif[274] = orientation
        image.save(data, format='JPEG', exif=exif)
    else:
        image.save(data, format='PNG')
    return data.getvalue()


class PreparePhotoCatalogTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.archive = self.root / 'source.zip'
        self.inventory = self.root / 'inventory.json'
        self.catalog = self.root / 'products.json'
        self.assets = self.root / 'assets'
        self.summary = self.root / 'summary.json'
        self.old = {'id': 'old-9', 'catalogVersion': 'existing-catalog-version', 'name': '人工修改', 'calibrated': True,
                    'views': [{'id': 'manual-view', 'area': {'x': .123}, 'notes': '不得覆盖'}], 'custom': {'anything': [1, 2]}}
        self.catalog.write_text(json.dumps([self.old], ensure_ascii=False))

    def fixture(self, members, other_files=None):
        entries = []
        with zipfile.ZipFile(self.archive, 'w') as archive:
            for index, (name, data, readable) in enumerate(members):
                archive.writestr(name, data)
                entries.append({'archive_index': index, 'path': name, 'sha256': hashlib.sha256(data).hexdigest(),
                                'readable': readable, 'size': len(data), 'error': None if readable else 'not decodable'})
        value = {'schema': 'logo-studio-asset-inventory/1', 'source_size': self.archive.stat().st_size,
                 'source_mtime_ns': self.archive.stat().st_mtime_ns, 'files': entries, 'other_files': other_files or []}
        self.inventory.write_text(json.dumps(value, ensure_ascii=False))
        return value

    def run_prepare(self, workers=2):
        return prepare.build_catalog(self.archive, self.inventory, self.catalog, self.assets, self.summary, workers=workers)

    def test_binary_duplicates_share_assets_and_aliases_but_same_names_and_camera_sequences_do_not_merge(self):
        first, second, third = picture(color='red'), picture(color='green'), picture(color='blue')
        members = [('加标图新/盘/W0072.jpg', first, True), ('加标图新/汤盆/W0072.jpg', second, True),
                   ('加标图新/别名/同一图片.png', first, True), ('加标图新/碗/_MG_1750.png', third, True)]
        self.fixture(members, other_files=[{'path': '加标图新/design.cdr'}])
        summary = self.run_prepare()
        products = json.loads(self.catalog.read_text())
        self.assertEqual(products[0], self.old)
        self.assertEqual(len(products), 4)
        self.assertEqual(summary['counts']['uniqueImages'], 3)
        self.assertEqual(summary['counts']['duplicateExtraFiles'], 1)
        self.assertEqual(summary['counts']['nonImageIgnored'], 1)
        self.assertEqual(products[1]['sourceAliases'], [members[0][0], members[2][0]])
        self.assertNotEqual(products[1]['id'], products[2]['id'])
        self.assertEqual(products[1]['name'], 'W0072')
        self.assertEqual(products[2]['variant'], '汤盆')
        self.assertEqual(products[3]['sku'], '')
        for item in products[1:]:
            self.assertEqual(item['catalogVersion'], self.old['catalogVersion'])
            self.assertEqual(item['catalogEntryKind'], 'photo')
            self.assertEqual(item['sourceBatch'], '20261201-intake')
            self.assertFalse(item['calibrated'])
            self.assertIn('不能当作实际尺寸', item['notes'])
            view = item['views'][0]
            self.assertEqual(view['searchId'], item['searchId'])
            thumb = self.assets / Path(item['thumbnail']).name
            self.assertEqual(item['searchId'], hashlib.sha256(thumb.read_bytes()).hexdigest())
            self.assertEqual(item['searchImage'], item['thumbnail'])
            self.assertRegex(Path(item['image']).name, r'^[a-f0-9]{16}\.webp$')
        self.assertEqual(len(list(self.assets.iterdir())), 6)

    def test_exif_rotation_white_alpha_flatten_and_resize_are_derived_without_changing_archive(self):
        oriented = picture(size=(1800, 900), orientation=6)
        transparent = picture(size=(20, 30), mode='RGBA', color=(255, 0, 0, 0))
        self.fixture([('加标图新/根.png', oriented, True), ('加标图新/透明.png', transparent, True)])
        before = self.archive.read_bytes()
        self.run_prepare()
        products = json.loads(self.catalog.read_text())[1:]
        self.assertEqual((products[0]['imageWidth'], products[0]['imageHeight']), (800, 1600))
        self.assertEqual(products[0]['category'], '未分类底图')
        with Image.open(self.assets / Path(products[0]['thumbnail']).name) as thumb:
            self.assertEqual(thumb.size, (180, 360))
        with Image.open(self.assets / Path(products[1]['image']).name) as flat:
            self.assertEqual(flat.mode, 'RGB')
            self.assertTrue(all(channel >= 250 for channel in flat.getpixel((10, 10))))
        self.assertEqual(self.archive.read_bytes(), before)

    def test_repeated_run_is_byte_identical_preserves_manual_old_metadata_and_does_not_duplicate_entries(self):
        self.fixture([('加标图新/小碗/001.png', picture(), True)])
        first = self.run_prepare()
        catalog_bytes, summary_bytes = self.catalog.read_bytes(), self.summary.read_bytes()
        asset_bytes = {path.name: path.read_bytes() for path in self.assets.iterdir()}
        second = self.run_prepare(workers=4)
        self.assertEqual(first, second)
        self.assertEqual(self.catalog.read_bytes(), catalog_bytes)
        self.assertEqual(self.summary.read_bytes(), summary_bytes)
        self.assertEqual({path.name: path.read_bytes() for path in self.assets.iterdir()}, asset_bytes)
        self.assertEqual(json.loads(self.catalog.read_text())[0], self.old)

    def test_inventory_unreadable_members_are_skipped_and_processing_failures_are_reported(self):
        self.fixture([('加标图新/good.png', picture(), True), ('加标图新/known-bad.jpg', b'broken', False),
                      ('加标图新/unexpected-bad.jpg', b'also broken', True)])
        result = self.run_prepare()
        self.assertEqual(result['counts']['generatedEntries'], 1)
        self.assertEqual(result['counts']['readFailures'], 2)
        self.assertEqual(len(result['readFailures']), 2)
        self.assertEqual(len(json.loads(self.catalog.read_text())), 2)

    def test_unsafe_or_mismatched_inventory_fails_before_catalogue_changes(self):
        for name in ['../escape.png', '/absolute.png', 'C:/drive.png', 'folder\\escape.png']:
            with self.subTest(name=name):
                self.fixture([(name, picture(), True)])
                before = self.catalog.read_bytes()
                with self.assertRaises(ValueError):
                    self.run_prepare()
                self.assertEqual(self.catalog.read_bytes(), before)
        inventory = self.fixture([('加标图新/valid.png', picture(), True)])
        inventory['files'][0]['archive_index'] = 9
        self.inventory.write_text(json.dumps(inventory))
        with self.assertRaises(ValueError):
            self.run_prepare()

    def test_changed_zip_or_source_sha_is_not_silently_accepted(self):
        inventory = self.fixture([('加标图新/valid.png', picture(), True)])
        inventory['source_size'] += 1
        self.inventory.write_text(json.dumps(inventory))
        with self.assertRaisesRegex(ValueError, 'ZIP changed'):
            self.run_prepare()
        inventory = self.fixture([('加标图新/valid.png', picture(), True)])
        inventory['files'][0]['sha256'] = '0' * 64
        self.inventory.write_text(json.dumps(inventory))
        result = self.run_prepare()
        self.assertEqual(result['counts']['generatedEntries'], 0)
        self.assertEqual(result['counts']['readFailures'], 1)
        self.assertIn('SHA-256', result['readFailures'][0]['error'])

    def test_invalid_worker_count_does_not_start_preparation(self):
        for workers in [0, 5, True, '4', 2.5]:
            with self.assertRaises(ValueError):
                self.run_prepare(workers)


if __name__ == '__main__':
    unittest.main()

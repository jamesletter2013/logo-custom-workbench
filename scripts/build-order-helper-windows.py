"""Cross-compile the Windows handoff helper and build the site's ZIP download."""
from pathlib import Path
import argparse
import hashlib
import os
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "native" / "order-helper-windows"
ARCHIVE = ROOT / "web" / "downloads" / "order-helper-windows.zip"
INSTRUCTIONS = """定制交接助手 · Windows 1.0.1 测试版

解压 ZIP 后运行“定制交接助手.exe”。ARM64 Windows 可运行 arm64 目录中的版本。
保留助手窗口运行，然后打开定制出图工作台。
点“一键复制”，自行选中企业微信普通单聊或文件传输助手的空白输入框，按一次 Ctrl+V。
助手确认订单文字进入草稿后，再粘贴效果图和原名 PLT。请核对草稿三项并自行发送。
此版本仅用于订单复制。可粘贴订单原文或手动填写订单信息。
关闭助手窗口即可退出。
"""


def build(go):
    ARCHIVE.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        directory = Path(tmp)
        bundle = directory / ARCHIVE.name
        binaries = []
        for arch, archive_name in [
            ("amd64", "定制交接助手.exe"),
            ("arm64", "arm64/定制交接助手.exe"),
        ]:
            output = directory / (arch + ".exe")
            subprocess.run(
                [go, "build", "-trimpath", "-ldflags=-s -w", "-o", str(output), "."],
                cwd=SOURCE,
                env={**os.environ, "GOOS": "windows", "GOARCH": arch, "CGO_ENABLED": "0"},
                check=True,
            )
            binaries.append((output, archive_name))
        with zipfile.ZipFile(bundle, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for filename, name in binaries:
                z.write(filename, name)
            z.writestr("使用说明.txt", INSTRUCTIONS.replace("\n", "\r\n").encode("utf-8-sig"))
        data = bundle.read_bytes()
        if len(data) > 15 * 1024 * 1024:
            raise ValueError("Windows helper ZIP exceeds the website download limit")
        ARCHIVE.write_bytes(data)
        print(f"{ARCHIVE} ({len(data)} bytes, SHA256 {hashlib.sha256(data).hexdigest()})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--go", default="go", help="Go executable")
    build(parser.parse_args().go)

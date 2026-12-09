"""Build the Windows x64 portable release from a Quillmere Git checkout."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
NODE_VERSION = "v24.21.0"
NODE_FOLDER = f"node-{NODE_VERSION}-win-x64"
# Official https://nodejs.org/dist/v24.21.0/SHASUMS256.txt
NODE_ZIP_SHA256 = "158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541"
ASSET = "Quillmere-Windows-x64.zip"
REQUIRED_FILES = {
    "Quillmere.cmd", "package.json", "package-lock.json", "templates.json", "scripts/start-quillmere.ps1",
    "Check-CAS.cmd", "scripts/check-cas.ps1", "scripts/cas-packages.json", "tex-dependencies.mjs",
    "scripts/tex-packages.json", "tex-install.mjs",
    "public/rhine-archive.js", "public/rhine-cartridge.svg", "public/rhine-readouts.js",
    "public/rhine-home.css", "public/rhine-editor.css",
}


def sha256(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def copy_application(app):
    # Required entry points and their assets must exist even in an unstaged
    # checkout. Keep the rest restricted to Git's application inventory: the
    # live server can create transient files in public/.
    tracked = subprocess.check_output([
        "git", "ls-files", "-z", "--", ":(top,glob)*.mjs", "public", "examples/paper",
    ], cwd=ROOT).decode("utf-8")
    for name in sorted(REQUIRED_FILES.union(filter(None, tracked.split("\0")))):
        source = ROOT / name
        if source.is_symlink() or not source.resolve().is_relative_to(ROOT):
            raise ValueError(f"Unexpected link in application sources: {name}")
        target = app / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    shutil.copyfile(ROOT / "scripts/windows-quickstart.txt", app / "使用说明.txt")


def bundle_runtime(app, temporary, archive_path):
    if archive_path is None:
        archive_path = temporary / f"{NODE_FOLDER}.zip"
        url = f"https://nodejs.org/dist/{NODE_VERSION}/{NODE_FOLDER}.zip"
        with urlopen(url, timeout=90) as response, archive_path.open("wb") as output:
            shutil.copyfileobj(response, output)
    if sha256(archive_path) != NODE_ZIP_SHA256:
        raise ValueError("The Node.js archive does not match its official release SHA-256")
    runtime = app / "runtime"
    runtime.mkdir()
    with ZipFile(archive_path) as distribution:
        for name in ("node.exe", "LICENSE"):
            with distribution.open(f"{NODE_FOLDER}/{name}") as src, (runtime / name).open("wb") as dst:
                shutil.copyfileobj(src, dst)
    version, platform, arch = subprocess.check_output([
        str(runtime / "node.exe"), "-p", "[process.version, process.platform, process.arch].join(' ')",
    ], text=True).split()
    if (version, platform, arch) != (NODE_VERSION, "win32", "x64"):
        raise ValueError("Unexpected Node.js runtime in the package")
    manifest = json.loads((app / "package.json").read_text(encoding="utf-8"))
    marker = {"version": manifest["version"], "platform": platform, "arch": arch, "node": version}
    (app / "portable.json").write_bytes((json.dumps(marker, indent=2) + "\n").encode("utf-8"))


def write_zip(app, file):
    with ZipFile(file, "w", compression=ZIP_DEFLATED) as package:
        for path in sorted(app.rglob("*")):
            if path.is_symlink():
                raise ValueError(f"Unexpected link in the release: {path.relative_to(app)}")
            if path.is_file():
                member = ZipInfo("Quillmere/" + path.relative_to(app).as_posix())
                member.create_system = 3
                member.external_attr = 0o100644 << 16
                member.compress_type = ZIP_DEFLATED
                with path.open("rb") as src, package.open(member, "w") as dst:
                    shutil.copyfileobj(src, dst, length=1024 * 1024)
    with ZipFile(file) as package:
        damaged = package.testzip()
        if damaged:
            raise ValueError(f"ZIP verification failed for {damaged}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--node-archive", type=Path, help=f"Use a local, hash-checked {NODE_FOLDER}.zip")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("Build and validate the Windows release on Windows")
    npm = shutil.which("npm.cmd")
    if not npm:
        parser.error("Install Node.js with npm on the build machine")
    DIST.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="build-", dir=DIST) as work:
        temporary = Path(work)
        app = temporary / "Quillmere"
        copy_application(app)
        bundle_runtime(app, temporary, args.node_archive)
        subprocess.run([npm, "ci", "--omit=dev", "--omit=optional", "--ignore-scripts",
                        "--no-audit", "--no-fund"], cwd=app, check=True)
        asset = temporary / ASSET
        write_zip(app, asset)
        digest = sha256(asset)
        sums = temporary / f"{ASSET}.sha256"
        sums.write_bytes(f"{digest}  {ASSET}\n".encode("ascii"))
        asset.replace(DIST / ASSET)
        sums.replace(DIST / sums.name)
        print(f"{digest}  {DIST / ASSET}")


if __name__ == "__main__":
    main()

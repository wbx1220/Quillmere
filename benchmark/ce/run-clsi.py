"""Compile the three benchmark ZIPs using an actual local Overleaf CLSI service."""
import argparse
from hashlib import sha256
from http.client import HTTPException
import json
from pathlib import Path
import secrets
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import build_opener, ProxyHandler, Request
from zipfile import ZipFile


HERE = Path(__file__).resolve().parent
CASES = {
    "journal-pdftex": "pdflatex",
    "thesis-xetex": "xelatex",
    "references-luatex": "lualatex",
}
OUTPUTS = {
    "output.pdf": "document.pdf",
    "output.log": "compile.txt",
    "output.blg": "bibliography.blg",
    "output.bbl": "bibliography.bbl",
    "output.stdout": "latexmk.txt",
}
LOCAL = build_opener(ProxyHandler({}))


def get(method, url, data=None):
    req = Request(url, method=method)
    if data is not None:
        req.data = json.dumps(data, ensure_ascii=False).encode("utf-8")
        req.add_header("Content-Type", "application/json")
    with LOCAL.open(req, timeout=150) as response:
        return response.read()


def compile_case(origin, download, store, archive, compiler, output):
    with ZipFile(archive) as zipped:
        resources = [
            {"path": item.filename, "content": zipped.read(item).decode("utf-8")}
            for item in zipped.infolist() if not item.is_dir()
        ]
    project = "/project/" + secrets.token_hex(12)
    result = {"compiler": compiler, "zip_sha256": sha256(archive.read_bytes()).hexdigest()}
    output.mkdir()
    try:
        body = {"compile": {"rootResourcePath": "main.tex", "resources": resources,
                            "options": {"compiler": compiler, "timeout": 120, "syncType": "full"}}}
        reply = json.loads(get("POST", origin + project + "/compile", body))["compile"]
        result["status"] = reply["status"]
        if reply.get("error"):
            result["error"] = reply["error"]
        for file in reply.get("outputFiles", []):
            filename = OUTPUTS.get(file["path"])
            if filename is None:
                continue
            path = urlsplit(file["url"]).path
            if not path.startswith(project + "/build/"):
                raise ValueError("Unexpected CLSI output path " + path)
            if store is None:
                content = get("GET", download + path)
            else:
                build = file["build"]
                if not build or any(c not in "0123456789abcdef-" for c in build):
                    raise ValueError("Unexpected CLSI build ID " + build)
                content = (store / project.rsplit("/", 1)[1] / "generated-files" /
                           build / file["path"]).read_bytes()
            (output / filename).write_bytes(content)
            if filename == "document.pdf":
                result["pdf_sha256"] = sha256(content).hexdigest()
        if result["status"] == "success" and "pdf_sha256" not in result:
            raise ValueError("CLSI reported success without an output PDF")
    except (OSError, URLError, HTTPException, ValueError, KeyError) as error:
        result.update(status="request-error", error=str(error))
    finally:
        try:
            get("DELETE", origin + project)
        except (OSError, URLError, HTTPException) as error:
            result["cleanup_error"] = str(error)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=3013, help="loopback CLSI port")
    location = parser.add_mutually_exclusive_group()
    location.add_argument("--download-port", type=int, default=8080, help="loopback CLSI nginx port")
    location.add_argument("--output-store", type=Path,
                          help="local CLSI output directory, for a service running without nginx")
    parser.add_argument("--archives", type=Path, default=HERE.parent / "archives")
    parser.add_argument("--case", choices=CASES, help="run one fixture (default: all three)")
    parser.add_argument("--output", type=Path, required=True, help="new result directory")
    parser.add_argument("--environment", required=True, help="CE image and installed package set")
    args = parser.parse_args()
    origin = "http://127.0.0.1:" + str(args.port)
    args.output.mkdir(parents=True, exist_ok=False)
    manifest = {"source": "Overleaf Community Edition CLSI HTTP compile service",
                "environment": args.environment, "cases": {}}
    for name in [args.case] if args.case else CASES:
        result = compile_case(origin, "http://127.0.0.1:" + str(args.download_port),
                              args.output_store, args.archives / (name + ".zip"),
                              CASES[name], args.output / name)
        manifest["cases"][name] = result
        print(name, result["status"], result.get("error", ""), flush=True)
    (args.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return int(any(r["status"] != "success" for r in manifest["cases"].values()))


if __name__ == "__main__":
    raise SystemExit(main())

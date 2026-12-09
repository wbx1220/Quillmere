"""Smoke-test a built Windows ZIP with Edge and Python Playwright.

Run: python -B test/windows/portable.py dist/Quillmere-Windows-x64.zip
"""

from argparse import ArgumentParser
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright
from launch import HTTP, POWERSHELL, accepting, free_port, wait_for


@contextmanager
def running(app, work, port, env, *, explorer):
    script = app / "scripts/start-quillmere.ps1"
    stop = work / "stop"
    record = work / "node-path"
    stop.unlink(missing_ok=True)
    record.unlink(missing_ok=True)
    # Only the server started from this exact extraction responds to the stop file.
    probe = work / "observe.cjs"
    probe.write_text("""const fs = require('node:fs'), path = require('node:path');
if (process.argv[1] && path.resolve(process.argv[1]) === process.env.QA_SERVER) {
  fs.writeFileSync(process.env.QA_RECORD, process.execPath);
  setInterval(() => { if (fs.existsSync(process.env.QA_STOP)) process.exit(0); }, 100).unref();
}
""", encoding="utf-8")
    env = {**env, "QA_RECORD": str(record), "QA_SERVER": str(app / "server.mjs"),
           "QA_STOP": str(stop), "NODE_OPTIONS": f'--require="{probe.as_posix()}"'}
    url = f"http://127.0.0.1:{port}/"
    try:
        if explorer:
            # Capture the final browser handoff and error dialog in a disposable
            # copy. This exercises Explorer's .cmd association without opening a user tab.
            original = script.read_bytes()
            content = original.decode("utf-8-sig")
            opener = "Start-Process -FilePath $url"
            dialog = "[void][Windows.Forms.MessageBox]::Show($message, 'Quillmere', 'OK', 'Error')"
            assert content.count(opener) == content.count(dialog) == 1
            handoff, error = work / "url", work / "error"
            captured = content.replace(opener, "[IO.File]::WriteAllText($env:QA_URL, $url)")
            captured = captured.replace(dialog, "[IO.File]::WriteAllText($env:QA_ERROR, $message)")
            try:
                script.write_text(captured, encoding="utf-8-sig")
                with patch.dict(os.environ, {**env, "QA_URL": str(handoff), "QA_ERROR": str(error)}, clear=True):
                    os.startfile(str(app / "Quillmere.cmd"), operation="open", cwd=str(work), show_cmd=0)
                wait_for(lambda: handoff.exists() or error.exists(), timeout=45)
                assert not error.exists(), error.read_text(encoding="utf-8")
                assert handoff.read_text(encoding="utf-8") == url
            finally:
                script.write_bytes(original)
        else:
            result = subprocess.run([str(POWERSHELL), "-NoProfile", "-NonInteractive", "-ExecutionPolicy",
                                     "Bypass", "-File", str(script), "-NoBrowser"], cwd=work, env=env,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=50)
            assert result.returncode == 0 and url.encode() in result.stdout, result.stdout
        assert Path(record.read_text(encoding="utf-8")).samefile(app / "runtime/node.exe")
        yield url
    finally:
        stop.touch()
        wait_for(lambda: not accepting(port))


def verify(archive, work, playwright):
    port = free_port()
    system = Path(os.environ["SystemRoot"])
    env = {**os.environ, "PATH": os.pathsep.join(map(str, [system, system / "System32", POWERSHELL.parent])),
           "LOCALAPPDATA": str(work / "临时用户"), "PORT": str(port),
           "MOYE_SHARE_HOST": "127.0.0.1", "MOYE_SHARE_PORT": "0"}
    env.pop("LATEX_STUDIO_DATA", None)
    assert not any(shutil.which(name, path=env["PATH"]) for name in ("node.exe", "npm.cmd", "xelatex.exe"))
    env_data = Path(env["LOCALAPPDATA"]) / "Quillmere/data"
    with ZipFile(archive) as package:
        names = set(package.namelist())
        for file in names:
            path = Path(file)
            assert path.parts[0] == "Quillmere" and ".." not in path.parts and not path.drive, file
            assert not set(path.parts[1:2]) & {"data", ".git", ".env", "benchmark", "test"}, file
        required = ("Quillmere.cmd", "runtime/node.exe", "runtime/LICENSE", "portable.json", "使用说明.txt", "templates.json",
                    "Check-CAS.cmd", "scripts/check-cas.ps1", "scripts/cas-packages.json", "tex-dependencies.mjs",
                    "scripts/tex-packages.json", "tex-install.mjs",
                    "public/rhine-home.css", "public/rhine-editor.css", "public/rhine-cartridge.svg",
                    "public/rhine-archive.js", "public/rhine-readouts.js",
                    "public/vendor/katex/LICENSE", "node_modules/pdfjs-dist/build/pdf.mjs")
        missing = [item for item in required if "Quillmere/" + item not in names]
        assert not missing, f"Missing application files: {missing}"
        template_index = package.read("Quillmere/templates.json")
        assert len(template_index) < 1024 * 1024
        assert json.loads(template_index)["templates"]
        assert "%LOCALAPPDATA%" in package.read("Quillmere/使用说明.txt").decode("utf-8-sig")
        checkout = Path(__file__).resolve().parents[2]
        for member in names:
            if Path(member).suffix in {".cmd", ".ps1", ".mjs", ".js", ".html", ".json", ".txt"} and not any(
                    part in {"node_modules", "runtime", "vendor"} for part in Path(member).parts):
                text = package.read(member).lower().replace(b"\\", b"/")
                assert checkout.as_posix().lower().encode() not in text, member
        assert package.testzip() is None
        # Two separate extractions model unpacking a later release elsewhere.
        first, second = (work / name / "Quillmere" for name in ("下载 首次", "更新 副本"))
        for app in (first, second):
            package.extractall(app.parent)

    with running(first, work, port, env, explorer=True) as url:
        browser = playwright.chromium.launch(channel="msedge")
        try:
            page = browser.new_page()
            page.goto(url)
            expect(page.get_by_role("heading", name="我的项目")).to_be_visible()
            expect(page.locator("#project-list .project-link")).to_have_text(["研究笔记"])
            theme = page.get_by_role("combobox", name="界面主题")
            theme.select_option("rhine")
            expect(page.locator("#rhine-title")).to_have_text("研究笔记")
            expect(page.locator(".rhine-item")).to_be_visible()
            theme.select_option("paper")
            page.get_by_role("button", name="模板库", exact=True).click()
            page.locator("#template-search").fill("IEEEtran")
            expect(page.locator('[data-template-id="ieee-journal"]')).to_be_visible()
            page.locator("#template-close").click()
            page.locator("#new-project").click()
            page.locator("#name-input").fill("便携验收论文")
            page.locator("#dialog-submit").click()
            source = page.locator("#source")
            expect(source).to_be_editable(timeout=45000)
            project = parse_qs(urlsplit(page.url).query)["project"][0]
            source.press("Control+End")
            page.keyboard.insert_text("\n% 下载版保存验证")
            page.locator("#project-home").click()
            expect(page.locator("#project-list").get_by_role("link", name="便携验收论文")).to_be_visible()
        finally:
            browser.close()
        saved = env_data / "projects" / project / "source/main.tex"
        assert "% 下载版保存验证" in saved.read_text(encoding="utf-8")
        assert not (first / "data").exists()

    tex = shutil.which("xelatex.exe")
    if tex:
        env["PATH"] += os.pathsep + str(Path(tex).parent)
    with running(second, work, port, env, explorer=False) as url:
        endpoint = url + "api/projects/" + project
        with HTTP.open(endpoint, timeout=5) as response:
            details = json.load(response)
        assert details["name"] == "便携验收论文"
        assert any("% 下载版保存验证" in (file.get("content") or "") for file in details["files"])
        assert not (second / "data").exists()
        if tex:
            req = Request(endpoint + "/compile", data=b"{}", headers={"Content-Type": "application/json"})
            with HTTP.open(req, timeout=120) as response:
                compiled = json.load(response)
            assert compiled["ok"], compiled.get("log")
            with HTTP.open(endpoint + "/pdf", timeout=5) as response:
                assert response.read(5) == b"%PDF-"
            print("Compiled the recovered Chinese sample via host XeLaTeX.")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    archive = parser.parse_args().archive.resolve(strict=True)
    with archive.open("rb") as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
        checksum = digest.hexdigest()
    assert archive.with_suffix(".zip.sha256").read_text().split() == [checksum, archive.name]
    with tempfile.TemporaryDirectory(prefix="quillmere-portable-") as temp, sync_playwright() as playwright:
        verify(archive, Path(temp), playwright)
    print("Passed portable Explorer startup, offline editing and cross-extraction recovery. SHA256:", checksum)

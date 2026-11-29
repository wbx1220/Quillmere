"""Windows launcher integration check. Run from any directory using python -B launch.py."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import tempfile
import threading
import time
from unittest.mock import patch
from urllib.request import ProxyHandler, Request, build_opener


ROOT = Path(__file__).resolve().parents[2]
POWERSHELL = Path(os.environ.get("SystemRoot", "C:/Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
HTTP = build_opener(ProxyHandler({}))


def wait_for(check, timeout=20):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        if check():
            return
        time.sleep(0.1)
    raise AssertionError("Timed out waiting for the isolated launcher")


def free_port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def accepting(port):
    with socket.socket() as probe:
        probe.settimeout(0.2)
        return probe.connect_ex(("127.0.0.1", port)) == 0


def copy_app(app):
    app.mkdir()
    for item in ROOT.iterdir():
        if item.is_file() and item.suffix in {".mjs", ".json", ".cmd", ".vbs", ".ps1"}:
            shutil.copy2(item, app / item.name)
    for name in ["scripts", "public", "examples", "node_modules"]:
        shutil.copytree(ROOT / name, app / name)


@contextmanager
def foreign_service():
    class Foreign(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"defaultId":"research-notes","projects":[{"id":"research-notes"}]}')

        def log_message(self, *args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Foreign) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield server.server_port
        finally:
            server.shutdown()
            thread.join()


def verify(temp):
    app = temp / "论文工作室 Quillmere"
    data = temp / "临时稿件"
    copy_app(app)
    port = free_port()
    url = f"http://127.0.0.1:{port}"

    # Observe only Node processes running the server in this disposable copy.
    # The private stop signal terminates those processes without looking up or
    # killing any process belonging to a normal installation.
    probe = temp / "record-start.cjs"
    probe.write_text("""
const fs = require('node:fs'), path = require('node:path');
if (process.argv[1] && path.resolve(process.argv[1]) === process.env.QA_SERVER) {
  fs.appendFileSync(process.env.QA_STARTS, process.pid + '\\n');
  setInterval(() => {
    if (fs.existsSync(process.env.QA_STOP)) process.exit(0);
  }, 150).unref();
}
""", encoding="utf-8")
    starts = temp / "starts.txt"
    stop = temp / "stop"
    env = {
        **os.environ,
        "PORT": str(port),
        "LATEX_STUDIO_DATA": str(data),
        "MOYE_SHARE_HOST": "127.0.0.1",
        "MOYE_SHARE_PORT": "0",
        "NODE_OPTIONS": f'--require="{probe.as_posix()}"',
        "QA_SERVER": str(app / "server.mjs"),
        "QA_STARTS": str(starts),
        "QA_STOP": str(stop),
    }
    script = app / "scripts/start-quillmere.ps1"

    def launch(**overrides):
        return subprocess.run(
            [str(POWERSHELL), "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
             "-File", str(script), "-NoBrowser"],
            cwd=temp, env={**env, **overrides}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            timeout=100, creationflags=subprocess.CREATE_NO_WINDOW,
        )

    files_before = {f.name for f in (app / "public").iterdir()}
    try:
        # Exercise the same shell association as Explorer. Capture just the two
        # desktop side effects in this disposable copy to avoid opening tabs or
        # leaving error dialogs behind on a development machine.
        content = script.read_text(encoding="utf-8-sig")
        opener = "Start-Process -FilePath $url"
        dialog = "[void][Windows.Forms.MessageBox]::Show($message, 'Quillmere', 'OK', 'Error')"
        assert content.count(opener) == 1 and content.count(dialog) == 1
        script.write_text(content.replace(opener, "[IO.File]::WriteAllText($env:QA_URL, $url)")
                          .replace(dialog, "[IO.File]::WriteAllText($env:QA_ERROR, $message)"), encoding="utf-8-sig")
        observations = [(temp / f"url-{i}", temp / f"error-{i}") for i in range(2)]
        for marker, error in observations:
            with patch.dict(os.environ, {**env, "QA_URL": str(marker), "QA_ERROR": str(error)}):
                os.startfile(str(app / "Quillmere.cmd"), operation="open", cwd=str(temp), show_cmd=0)
        for marker, error in observations:
            wait_for(lambda: marker.exists() or error.exists())
            assert not error.exists(), error.read_text(encoding="utf-8")
            assert marker.read_text(encoding="utf-8") == url + "/"
        shutil.copy2(ROOT / "scripts/start-quillmere.ps1", script)

        # A user may have filed every paper away, including the starter project.
        filing = Request(url + "/api/projects/research-notes", method="PATCH",
                         data=b'{"state":"trashed"}', headers={"Content-Type": "application/json"})
        with HTTP.open(filing, timeout=5) as response:
            assert json.load(response)["state"] == "trashed"
        warm = launch()
        assert warm.returncode == 0 and url.encode() in warm.stdout, warm.stdout
        assert len(starts.read_text().splitlines()) == 1, "Multiple Node servers attempted to start"
        with HTTP.open(url + "/", timeout=3) as response:
            home = response.read().decode("utf-8")
            assert "<title>我的项目 · Quillmere</title>" in home and 'id="project-list"' in home
        with HTTP.open(url + "/api/projects", timeout=3) as response:
            listing = json.load(response)
            assert listing["defaultId"] == "research-notes" and listing["projects"] == []
        assert (data / "projects/research-notes/source/main.tex").is_file()

        with foreign_service() as occupied:
            conflict = launch(PORT=str(occupied))
            assert conflict.returncode != 0 and conflict.stdout, "Expected a port conflict diagnostic"
            assert accepting(occupied), "The unrelated service must survive"
        invalid = launch(PORT="not-a-port")
        assert invalid.returncode != 0 and invalid.stdout, "Expected an invalid port diagnostic"
        assert len(starts.read_text().splitlines()) == 1, "Failed launches must not start more servers"
        assert {f.name for f in (app / "public").iterdir()} == files_before
    finally:
        stop.touch()
        wait_for(lambda: not accepting(port))


if __name__ == "__main__":
    if os.name != "nt":
        raise SystemExit("This check uses the Windows desktop launcher.")
    with tempfile.TemporaryDirectory(prefix="quillmere-launch-") as workspace:
        verify(Path(workspace).resolve())
    print("Passed: isolated concurrent cold start, warm reuse, Explorer dispatch (browser capture), "
          "Unicode path, foreign port and invalid settings.")

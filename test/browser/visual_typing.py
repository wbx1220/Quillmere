"""Exercise native contenteditable typing and paragraph boundaries against saved TeX."""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]


def exercise(page, origin, path):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/editor.html")
    expect(page.locator("#source")).to_be_editable()
    expect(page.locator("#compile")).to_be_enabled(timeout=45000)
    page.locator("#visual-mode").click()
    prose = page.locator('.visual-text[data-kind="text"]')
    first = prose.filter(has_text="First sentence.")
    first.click()
    page.keyboard.press("End")
    page.keyboard.type(" 99% & more.")
    page.keyboard.press("Enter")
    page.keyboard.type("Second paragraph.")
    expect(prose.filter(has_text="Second paragraph.")).to_be_focused()
    page.keyboard.press("Home")
    page.keyboard.press("Backspace")
    expect(prose.filter(has_text=" more.Second paragraph.")).to_be_focused()
    page.keyboard.press("Enter")
    page.locator("#source-mode").click()
    assert "First sentence. 99\\% \\& more.\n\nSecond paragraph.\n" in page.locator("#source").input_value()
    page.locator("#save").click()
    expect(page.locator("#save-label")).to_have_text("已保存")
    assert b"99\\% \\& more.\r\n\r\nSecond paragraph.\r\n" in (path / "main.tex").read_bytes()

    page.locator('.tree-row[title="tail.tex"]').click()
    page.locator("#visual-mode").click()
    last = prose.filter(has_text="Last line.")
    last.click()
    page.keyboard.press("End")
    page.keyboard.press("Enter")
    page.keyboard.type("Tail.")
    expect(prose.filter(has_text="Tail.")).to_be_focused()
    last.click()
    page.keyboard.press("End")
    page.keyboard.press("Delete")
    expect(prose.filter(has_text="Last line.Tail.")).to_be_focused()
    page.locator("#source-mode").click()
    expect(page.locator("#source")).to_have_value("Last line.Tail.")

    page.locator('.tree-row[title="keys.tex"]').click()
    page.locator("#visual-mode").click()
    page.locator('.visual-object[data-kind="citation"]').click()
    field = page.locator(".visual-field")
    field.fill("other, rem")
    field.press("ArrowDown")
    field.press("Enter")
    expect(field).to_have_value("other, remoteFirst")
    page.get_by_role("button", name="应用", exact=True).click()
    page.locator('.visual-object[data-kind="citation"]').click()
    field.fill("other, upcoming")
    field.press("Enter")
    page.locator("#source-mode").click()
    expect(page.locator("#source")).to_have_value(r"Read \cite{other, upcoming}.")
    assert not errors, errors


def main():
    with tempfile.TemporaryDirectory(prefix="moye-visual-typing-") as data:
        project = Path(data, "projects", "research-notes")
        path = project / "source"
        path.mkdir(parents=True)
        (project / "output").mkdir()
        (path / "main.tex").write_bytes(b"\\documentclass{article}\r\n\\begin{document}\r\nFirst sentence.\r\n\\end{document}\r\n")
        (path / "tail.tex").write_bytes(b"Last line.")
        (path / "keys.tex").write_text(r"Read \cite{other}.")
        (path / "library.bib").write_text("@misc{remoteFirst, title={Sample}}\n@misc{other, title={Other}}\n")
        (project / "project.json").write_text(json.dumps({"name":"Typing", "main":"main.tex", "engine":"pdflatex"}))
        env = {**os.environ, "PORT":"0", "LATEX_STUDIO_DATA":data, "MOYE_SHARE_HOST":"127.0.0.1"}
        with subprocess.Popen(["node", "server.mjs"], cwd=ROOT, env=env, stdout=subprocess.PIPE, encoding="utf-8") as service:
            try:
                origin = re.search(r"http://127\.0\.0\.1:\d+", service.stdout.readline())
                assert origin
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel="msedge")
                    try:
                        exercise(browser.new_page(), origin.group(), path)
                    finally:
                        browser.close()
            finally:
                service.terminate()
    print("Passed: native typing, escaped prose, paragraph breaks and merges, CRLF, file-end edits and keyboard citation selection.")


if __name__ == "__main__":
    main()

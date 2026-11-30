"""Check source/PDF navigation against a real two-page compile in an isolated Edge profile."""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]
CHAPTER = "article/章节/结果.tex"
MAIN = "article/paper.tex"


def verify(page, origin):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin + "/editor.html")
    canvas = page.get_by_role("img", name="PDF 第 1 页", exact=True)
    expect(canvas).to_be_visible(timeout=45000)
    chapter = page.locator(f'.tree-row[title="{CHAPTER}"]')
    chapter.click()
    source = page.locator("#source")
    expect(source).to_be_editable()
    source.press("Control+Home")
    source.press("ArrowDown")
    source.press("Control+Alt+j")
    marker = page.locator('.pdf-sheet[data-page="2"] .synctex-location')
    expect(marker).to_be_in_viewport(timeout=10000)
    expect(page.locator("#page-counter")).to_have_text("2 / 2")
    before = marker.bounding_box()
    page.locator("#zoom-in").click()
    page.wait_for_function("(width) => document.querySelector('.synctex-location')?.getBoundingClientRect().width > width + 1", arg=before["width"])
    # Change the active source first, so inverse search has to open the child file.
    page.locator(f'.tree-row[title="{MAIN}"]').click()
    expect(page.locator("#active-filename")).to_have_text("paper.tex")
    box = marker.bounding_box()
    page.mouse.dblclick(box["x"] + min(15, box["width"] / 2), box["y"] + box["height"] * 0.6)
    expect(page.locator("#active-filename")).to_have_text("结果.tex", timeout=10000)
    expect(page.locator("#cursor")).to_contain_text("行 2")
    source.press("Home")
    page.keyboard.insert_text("Revised ")
    page.locator("#sync-to-pdf").click()
    expect(page.locator("#toast")).to_contain_text("重新编译", timeout=10000)
    assert not errors, errors


def main():
    with tempfile.TemporaryDirectory(prefix="moye-synctex-browser-") as data:
        project = Path(data, "projects", "research-notes")
        chapter = project / "source" / CHAPTER
        chapter.parent.mkdir(parents=True)
        (project / "output").mkdir()
        chapter.write_text("% Chapter\nUnique text on page two.\n", encoding="utf-8")
        (project / "source" / MAIN).write_text(
            "\\documentclass{article}\n\\begin{document}\nFirst page.\n\\newpage\n"
            "\\input{章节/结果}\n\\end{document}\n", encoding="utf-8")
        (project / "project.json").write_text(json.dumps({
            "name": "双向定位测试", "main": MAIN, "engine": "pdflatex"
        }), encoding="utf-8")
        env = {**os.environ, "PORT": "0", "LATEX_STUDIO_DATA": data, "MOYE_SHARE_HOST": "127.0.0.1"}
        with subprocess.Popen(["node", "server.mjs"], cwd=ROOT, env=env,
                              stdout=subprocess.PIPE, encoding="utf-8") as service:
            try:
                origin = re.search(r"http://127\.0\.0\.1:\d+", service.stdout.readline())
                assert origin, "Local service failed to start"
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel="msedge")
                    try:
                        page = browser.new_page(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
                        verify(page, origin.group())
                    finally:
                        browser.close()
            finally:
                service.terminate()
    print("Passed: page-two source jump, zoomed high-DPI PDF double-click, stale source detection.")


if __name__ == "__main__":
    main()

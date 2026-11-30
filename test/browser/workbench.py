"""Exercise the desktop and mobile layouts against a real local paper."""

import json
import io
import os
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]
CHAPTER = "sections/results.tex"


def choose(page, layout):
    page.locator("#layout-toggle").click()
    page.locator(f'[data-layout-choice="{layout}"]').click()
    expect(page.locator(".workspace")).to_have_attribute("data-layout", layout)


def pane_width(page, name):
    return page.locator(f".{name}-pane").bounding_box()["width"]


def paper_share(page):
    editor = pane_width(page, "editor")
    return editor / (editor + pane_width(page, "preview"))


def grip_point(divider):
    box = divider.bounding_box()
    return box["x"] + box["width"] / 2, box["y"] + box["height"] * 0.17


def check_splitter(page):
    workspace = page.locator(".workspace")
    divider = page.locator("#pane-divider")
    toggle = page.locator("#files-toggle")
    expect(workspace).to_have_attribute("data-layout", "split")
    expect(page.locator(".files-pane")).to_be_visible()
    toggle.click()
    expect(page.locator(".files-pane")).to_be_hidden()
    expect(toggle).to_have_attribute("aria-expanded", "false")
    page.reload()
    expect(page.locator("#source")).to_be_editable()
    expect(workspace).to_have_attribute("data-files", "closed")
    toggle.press("Enter")
    expect(page.locator(".files-pane")).to_be_visible()
    expect(toggle).to_have_attribute("aria-expanded", "true")

    initial = pane_width(page, "editor")
    divider.press("ArrowRight")
    assert pane_width(page, "editor") >= initial + 22
    divider.press("Home")
    assert abs(pane_width(page, "editor") - 320) < 2
    divider.press("End")
    assert abs(pane_width(page, "preview") - 280) < 2
    page.mouse.dblclick(*grip_point(divider))
    assert abs(paper_share(page) - 0.5) < 0.01
    x, y = grip_point(divider)
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 115, y, steps=7)
    page.mouse.up()
    share = paper_share(page)
    assert share > 0.56
    expect(workspace).not_to_have_attribute("data-resizing", "")
    page.reload()
    expect(divider).to_be_visible()
    expect(page.locator("#source")).to_be_editable()
    assert abs(paper_share(page) - share) < 0.01
    page.set_viewport_size({"width": 840, "height": 850})
    page.wait_for_function("""() => {
      const grid = document.querySelector('.workspace'), editor = grid.querySelector('.editor-pane');
      const preview = grid.querySelector('.preview-pane'), total = editor.offsetWidth + preview.offsetWidth;
      return editor.offsetWidth >= Math.min(320, total / 2) - 1 &&
        preview.offsetWidth >= Math.min(280, total / 2) - 1;
    }""")
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_function("""saved => {
      const a = document.querySelector('.editor-pane'), b = document.querySelector('.preview-pane');
      return Math.abs(a.offsetWidth / (a.offsetWidth + b.offsetWidth) - saved) < 0.01;
    }""", arg=share)


def check_navigation(page):
    workspace = page.locator(".workspace")
    menu = page.locator("#layout-toggle")
    source = page.locator("#source")
    chapter = page.locator(f'.tree-row[title="{CHAPTER}"]')
    canvas = page.get_by_role("img", name="PDF 第 1 页", exact=True)
    expect(canvas).to_be_visible(timeout=45000)
    chapter.click()
    expect(workspace).to_have_attribute("data-layout", "split")
    menu.press("ArrowDown")
    expect(page.locator('[data-layout-choice="split"]')).to_be_focused()
    page.keyboard.press("End")
    page.keyboard.press("Enter")
    expect(menu).to_be_focused()
    expect(workspace).to_have_attribute("data-layout", "preview")
    expect(source).to_be_hidden()
    page.reload()
    expect(workspace).to_have_attribute("data-layout", "preview")
    expect(canvas).to_be_visible()
    chapter.click()
    expect(workspace).to_have_attribute("data-layout", "edit")
    expect(source).to_be_editable()
    expect(canvas).to_be_hidden()
    source.press("Control+Home")
    source.press("ArrowDown")
    source.press("Control+Alt+j")
    expect(workspace).to_have_attribute("data-layout", "preview")
    marker = page.locator('.pdf-sheet[data-page="2"] .synctex-location')
    expect(marker).to_be_in_viewport(timeout=10000)
    expect(page.locator("#page-counter")).to_have_text("2 / 2")
    box = marker.bounding_box()
    page.mouse.dblclick(box["x"] + min(15, box["width"] / 2), box["y"] + box["height"] * 0.6)
    expect(workspace).to_have_attribute("data-layout", "edit")
    expect(page.locator("#cursor")).to_contain_text("行 2")

    page.set_viewport_size({"width": 390, "height": 844})
    files = page.locator('.mobile-tabs [data-view="files"]')
    files.click()
    expect(page.locator(".files-pane")).to_be_visible()
    expect(source).to_be_hidden()
    page.locator('.tree-row[title="main.tex"]').click()
    expect(source).to_be_visible()
    page.locator('.mobile-tabs [data-view="preview"]').click()
    expect(canvas).to_be_visible()
    expect(source).to_be_hidden()
    expect(page.locator('#pane-divider')).to_be_hidden()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.set_viewport_size({"width": 1440, "height": 900})
    expect(workspace).to_have_attribute("data-layout", "edit")
    expect(source).to_be_visible()
    expect(canvas).to_be_hidden()

    chapter.click()
    original = source.input_value()
    source.press("Control+Home")
    source.press("ArrowDown")
    source.press("Shift+End")
    selected = source.evaluate("e => e.value.slice(e.selectionStart, e.selectionEnd)")
    assert selected == "Unique text on page two."
    page.locator('[data-editor-command="bold"]').click()
    expect(source).to_have_value(original.replace(selected, "\\textbf{" + selected + "}"))
    source.press("Control+z")
    expect(source).to_have_value(original)

    # A failed compile in preview-only mode should open the actual error line.
    source.press("Control+End")
    page.keyboard.insert_text("\\unknownworkbenchcommand\n")
    choose(page, "preview")
    page.locator('#compile').click()
    error = page.locator('#error-list button').first
    expect(error).to_be_visible(timeout=45000)
    error.click()
    expect(workspace).to_have_attribute("data-layout", "edit")
    expect(source).to_be_visible()
    expect(page.locator("#active-filename")).to_have_attribute("title", CHAPTER)
    expect(page.locator("#cursor")).to_contain_text("行 3")


def check_file_commands(page):
    pdf = page.request.get(page.locator("#download").get_attribute("href"))
    assert pdf.ok
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as bundle:
        bundle.writestr("paper/main.tex", "\\documentclass{article}\n\\begin{document}\nImported paper.\n\\end{document}\n")
    file_menu = page.locator(".command-menu.owner-only summary")
    file_menu.click()
    page.locator('[data-trigger="import-project"]').click()
    page.locator("#zip-file").set_input_files({
        "name": "论文.zip", "mimeType": "application/zip", "buffer": archive.getvalue()
    })
    page.locator("#transfer-submit").click()
    expect(page.locator("#project-name")).to_have_text("论文")
    expect(page.locator("#active-filename")).to_have_attribute("title", "paper/main.tex")
    expect(page.locator("#active-directory")).to_have_text("paper /")

    file_menu.click()
    page.locator('[data-trigger="upload-files"]').click()
    page.locator("#upload-dir").fill("paper/figures")
    page.locator("#project-files").set_input_files({
        "name": "figure.pdf", "mimeType": "application/pdf", "buffer": pdf.body()
    })
    page.locator("#transfer-submit").click()
    expect(page.locator("#upload-list .done")).to_have_text("已上传")
    page.locator("#transfer-cancel").click()
    page.locator('.tree-row[title="paper/figures/figure.pdf"]').click()
    expect(page.locator("#asset-reference")).to_have_value(r"\includegraphics{figures/figure.pdf}")
    expect(page.locator('[data-editor-command="bold"]')).to_be_disabled()
    expect(page.locator("#review-open")).to_be_disabled()

    upload = page.get_by_role("button", name="上传文件", exact=True)
    upload.click()
    expect(page.locator("#upload-dir")).to_have_value("paper/figures")
    page.locator("#upload-dir").fill("paper/appendices")
    manuscript = "\\documentclass{article}\n\\begin{document}\nUploaded manuscript.\n\\end{document}\n"
    pick = page.locator("#project-files")
    pick.set_input_files({"name": "supplement.tex", "mimeType": "application/x-tex", "buffer": manuscript.encode()})
    expect(page.locator("#upload-list .upload-path")).to_have_text("paper/appendices/supplement.tex")
    page.locator("#transfer-submit").click()
    expect(page.locator("#upload-list .done")).to_have_text("已上传")
    page.locator("#transfer-cancel").click()
    page.locator('.tree-row[title="paper/appendices/supplement.tex"]').click()
    source = page.locator("#source")
    expect(source).to_be_editable()
    expect(source).to_have_value(manuscript)
    source.press("Control+Home")
    page.keyboard.insert_text("% Edited in Quillmere\n")
    with page.expect_response(lambda response: response.url.endswith("/compile") and response.request.method == "POST",
                              timeout=90_000) as compiled:
        source.press("Control+Enter")
    result = compiled.value.json()
    assert result["target"] == "paper/appendices/supplement.tex" and result["ok"], result
    expect(page.locator("#compile")).to_be_enabled(timeout=90_000)

    upload.click()
    expect(page.locator("#upload-dir")).to_have_value("paper/appendices")
    pick.set_input_files([
        {"name": "supplement.tex", "mimeType": "application/x-tex", "buffer": b"do not overwrite"},
        {"name": "refs.bib", "mimeType": "text/plain", "buffer": b"@book{example,title={Example}}"},
        {"name": "custom.sty", "mimeType": "application/octet-stream", "buffer": b"% Project style\n"},
    ])
    page.locator("#transfer-submit").click()
    expect(page.locator("#upload-list .done")).to_have_count(2)
    expect(page.locator("#upload-list .failed")).to_contain_text("同名")
    page.locator("#transfer-cancel").click()
    expect(source).to_have_value("% Edited in Quillmere\n" + manuscript)
    page.locator('.tree-row[title="paper/appendices/refs.bib"]').click()
    expect(source).to_have_value("@book{example,title={Example}}")
    page.locator('.tree-row[title="paper/appendices/custom.sty"]').click()
    expect(source).to_have_value("% Project style\n")


def main():
    with tempfile.TemporaryDirectory(prefix="moye-workbench-") as data:
        project = Path(data, "projects", "research-notes")
        chapter = project / "source" / CHAPTER
        chapter.parent.mkdir(parents=True)
        (project / "output").mkdir()
        chapter.write_text("% Chapter\nUnique text on page two.\n", encoding="utf-8")
        (project / "source/main.tex").write_text(
            "\\documentclass{article}\n\\begin{document}\nFirst page.\n\\newpage\n"
            "\\input{sections/results}\n\\end{document}\n", encoding="utf-8")
        (project / "project.json").write_text(json.dumps({
            "name": "工作区布局测试", "main": "main.tex", "engine": "pdflatex"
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
                        page = browser.new_page(viewport={"width": 1440, "height": 900})
                        errors = []
                        page.on("pageerror", lambda err: errors.append(str(err)))
                        page.goto(origin.group() + "/editor.html")
                        expect(page.get_by_role("img", name="PDF 第 1 页", exact=True)).to_be_visible(timeout=45000)
                        check_splitter(page)
                        check_navigation(page)
                        check_file_commands(page)
                        assert not errors, errors
                    finally:
                        browser.close()
            finally:
                service.terminate()
    print("Passed: workspace layout, SyncTeX, ZIP import, and standalone TeX, BibTeX, style and PDF uploads.")


if __name__ == "__main__":
    main()

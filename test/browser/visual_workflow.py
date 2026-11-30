"""Make the same journal edits in both editor modes, then compare the compiled pages."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urljoin

import pymupdf
from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "benchmark/fixtures/journal-pdftex"
CHAPTER = "chapters/results.tex"
CONTROL_ID = "2db67012-d555-48de-87f1-a921c874bd2b"
OLD_TEXT = "We repeat the procedure after six hours and align the resulting traces."
NEW_TEXT = "After eight hours we repeat the calibration and compare the adjusted traces."
FORMULA = r"\frac{x_1+x_2}{2}"
NEW_FORMULA = r"\frac{x_1+2x_2}{3}"
SECOND_ENTRY = """
@article{fernbridge,
  author = {Reed, Mia},
  title = {{Fernbridge} sensor correction},
  journal = {Measurement Reports},
  year = {2024}
}
"""


def manuscripts(data):
    initial = (FIXTURE / CHAPTER).read_text(encoding="utf-8").replace(
        OLD_TEXT, OLD_TEXT + "\n" + r"\begin{equation}" + "\n  g = " + FORMULA +
        r". \label{eq:gain}" + "\n" + r"\end{equation}" + "\n" + r"The calibrated gain is given in Equation~\ref{eq:gain}.")
    revised = initial.replace(OLD_TEXT, NEW_TEXT).replace(FORMULA, NEW_FORMULA).replace(
        r"\cite{glasswing}", r"\cite{glasswing,fernbridge}")
    for project_id, name in [("research-notes", "可视化实验稿"), (CONTROL_ID, "源码对照稿")]:
        project = data / "projects" / project_id
        shutil.copytree(FIXTURE, project / "source")
        (project / "output").mkdir()
        (project / "source" / CHAPTER).write_bytes(initial.replace("\n", "\r\n").encode())
        with (project / "source/references/library.bib").open("a", encoding="utf-8") as stream:
            stream.write(SECOND_ENTRY)
        (project / "project.json").write_text(json.dumps({
            "name": name, "main": "main.tex", "engine": "pdflatex"
        }), encoding="utf-8")
    return initial, revised


def compile_ui(page):
    with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/compile"), timeout=120000) as wait:
        page.locator("#compile").click()
    result = wait.value.json()
    assert result["ok"], result.get("log", "")[-2500:]
    expect(page.locator("#compile")).to_be_enabled(timeout=90000)
    expect(page.get_by_role("img", name="PDF 第 1 页", exact=True)).to_be_visible()
    pdf = page.request.get(urljoin(page.url, result["pdfUrl"]))
    assert pdf.ok
    return pdf.body(), result


def source_files(directory):
    return {p.relative_to(directory).as_posix(): p.read_bytes() for p in directory.rglob("*") if p.is_file()}


def edit_and_compile(page, url, data, initial, revised, artifacts):
    visual_source = data / "projects/research-notes/source"
    pristine = source_files(visual_source)
    page.goto(url + "/editor.html")
    expect(page.get_by_role("img", name="PDF 第 1 页", exact=True)).to_be_visible(timeout=90000)
    expect(page.locator("#compile")).to_be_enabled()
    before = page.request.get(page.locator("#download").get_attribute("href")).body()
    page.locator(f'.tree-row[title="{CHAPTER}"]').click()
    source = page.locator("#source")
    expect(source).to_have_value(initial)
    page.locator("#visual-mode").click()
    visual = page.locator("#visual-editor")
    expect(visual.locator("math").first).to_be_visible()
    page.locator("#source-mode").click()
    expect(source).to_have_value(initial)
    assert source_files(visual_source) == pristine
    page.locator("#visual-mode").click()
    text = visual.locator('.visual-text[data-kind="text"]').filter(has_text=OLD_TEXT)
    text.fill(NEW_TEXT)
    visual.locator('.visual-object[data-kind="math"]').click()
    field = visual.locator(".visual-field")
    current = field.input_value()
    assert FORMULA in current
    field.fill(current.replace(FORMULA, NEW_FORMULA))
    visual.get_by_role("button", name="应用", exact=True).click()
    expect(visual.locator("math mfrac")).to_be_visible()
    visual.locator('.visual-object[data-kind="citation"]').click()
    field.fill("glasswing,fernbridge")
    # Switching mode commits a still-open citation edit.
    page.locator("#source-mode").click()
    expect(source).to_have_value(revised)
    visual_pdf, build = compile_ui(page)
    assert build["bibliographyEntries"] == 2, build.keys()
    visual_files = source_files(visual_source)
    assert visual_files == {**pristine, CHAPTER: revised.replace("\n", "\r\n").encode()}
    if artifacts:
        page.locator("#visual-mode").click()
        expect(visual.locator("math mfrac")).to_be_visible()
        page.screenshot(path=artifacts / "visual-editor.png")
        page.locator("#source-mode").click()

    page.locator("#project-picker").click()
    page.locator("#project-list").get_by_role("button", name="源码对照稿").click()
    expect(page.locator("#project-name")).to_have_text("源码对照稿")
    expect(page.get_by_role("img", name="PDF 第 1 页", exact=True)).to_be_visible(timeout=90000)
    page.locator(f'.tree-row[title="{CHAPTER}"]').click()
    expect(source).to_have_value(initial)
    source.fill(revised)
    control_pdf, control_build = compile_ui(page)
    assert control_build["bibliographyEntries"] == 2
    assert source_files(data / "projects" / CONTROL_ID / "source") == visual_files
    return before, visual_pdf, control_pdf, visual_files, build


def page_facts(pdf):
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        return [{
            "size_pt": list(page.rect),
            "words": page.get_text("words"),
            "rgb": page.get_pixmap(dpi=200, alpha=False).samples
        } for page in doc]


def verify(artifacts):
    if artifacts:
        artifacts.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="moye-visual-editor-") as temp:
        data = Path(temp)
        initial, revised = manuscripts(data)
        env = {**os.environ, "PORT":"0", "LATEX_STUDIO_DATA":temp, "MOYE_SHARE_HOST":"127.0.0.1"}
        with subprocess.Popen(["node","server.mjs"], cwd=ROOT, env=env, stdout=subprocess.PIPE, encoding="utf-8") as service:
            try:
                url = re.search(r"http://127\.0\.0\.1:\d+", service.stdout.readline()).group()
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel="msedge")
                    try:
                        page = browser.new_page(viewport={"width":1440,"height":900})
                        errors = []
                        page.on("pageerror", lambda error: errors.append(str(error)))
                        before, edited, control, files, build = edit_and_compile(page,url,data,initial,revised,artifacts)
                        assert not errors, errors
                    finally:
                        browser.close()
            finally:
                service.terminate()

    pages = page_facts(edited)
    assert pages == page_facts(control), "Page geometry, text coordinates or rendered pixels differ"
    assert pages != page_facts(before), "The edited document should differ from the original"
    text = " ".join(word[4] for p in pages for word in p["words"])
    assert "After eight hours" in text and "Fernbridge" in text and "Glasswing" in text and "??" not in text
    report = {"fixture":"journal-pdftex + labeled calibration equation + second BibTeX entry",
              "engine":build["engine"], "engine_version":build["engineVersion"],
              "bibliography":build["bibliography"], "bibliography_entries":2,
              "source_files_sha256":{name:hashlib.sha256(raw).hexdigest() for name,raw in sorted(files.items())},
              "pages":len(pages), "dpi":200, "equal_text_and_word_positions":True,
              "different_pixels":0, "page_raster_sha256":[hashlib.sha256(p["rgb"]).hexdigest() for p in pages]}
    if artifacts:
        (artifacts / "source.pdf").write_bytes(control)
        (artifacts / "visual.pdf").write_bytes(edited)
        (artifacts / "comparison.json").write_text(json.dumps(report,ensure_ascii=False,indent=2) + "\n",encoding="utf-8")
    print(json.dumps(report,ensure_ascii=True))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--artifacts",type=Path,help="Save the two PDFs, visual editor screenshot and comparison summary")
    verify(parser.parse_args().artifacts)

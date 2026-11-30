"""Check visual source positions against native textarea hit testing after reflow."""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from collaboration import add_member, move_caret
from review_workflow import select_text


ROOT = Path(__file__).resolve().parents[2]
TARGET = "测量靶心"
PAPER = (
    "\\documentclass{article}\n\\begin{document}\n"
    "% " + "长段含有空格、标点以及 English words。 " * 6 + TARGET + "。\n"
    + ("An English paragraph with \\emph{shaped text} and spaces. " * 42)
    + "needleTail.\n\\end{document}\n"
)


def hit_remote(page, marker):
    source = page.locator("#source")
    box = marker.bounding_box()
    page.mouse.click(box["x"] + 1, box["y"] + box["height"] * 0.55)
    native = source.evaluate("s => s.selectionStart")
    assert native == PAPER.index(TARGET), (native, PAPER[native:native + 12], box)
    active = page.locator("#active-line").bounding_box()
    assert abs(active["y"] - box["y"]) < 1, (active, box)
    return box["y"] - source.bounding_box()["y"]


def toggle_wrap(page):
    page.locator("#source-wrap-toggle").locator("xpath=ancestor::details/summary").click()
    page.locator("#source-wrap-toggle").click()


def exercise(browser, origin, path):
    owner, guest = [browser.new_context(viewport={"width": 1440, "height": 900}).new_page() for _ in range(2)]
    errors = []
    for page in [owner, guest]:
        page.on("pageerror", lambda err: errors.append(str(err)))
    owner.goto(origin + "/editor.html")
    source = owner.locator("#source")
    expect(source).to_be_editable()
    expect(source).to_have_attribute("wrap", "soft")
    expect(owner.get_by_role("img", name="PDF 第 1 页", exact=True)).to_be_visible(timeout=45000)
    owner.locator("#share-open").click()
    link = add_member(owner, "同行", "editor")
    owner.locator("#share-close").click()
    guest.goto(link)
    expect(guest.locator("#source")).to_be_editable()
    move_caret(guest, PAPER.index(TARGET))
    marker = owner.locator(".remote-caret").filter(has_text="同行")
    expect(marker).to_have_attribute("data-offset", str(PAPER.index(TARGET)))
    first_y = hit_remote(owner, marker)
    assert first_y >= 4 * 22

    # The source pane becomes narrower without changing the collaboration cursor.
    owner.locator("#pane-divider").press("Home")
    owner.wait_for_function("before => parseFloat(document.querySelector('.remote-caret').style.top) > before + 10", arg=first_y)
    hit_remote(owner, marker)
    line4 = owner.locator("#line-numbers span").filter(has_text=re.compile("^4$")).bounding_box()
    box = source.bounding_box()
    owner.mouse.click(box["x"] + 2, line4["y"] + line4["height"] / 2)
    assert source.evaluate("s => s.selectionStart") == PAPER.index("An English")

    # A search near the end of a single very long logical line must scroll to
    # the matching visual row, including when a comment or review is opened.
    owner.locator("#find-toggle").click()
    owner.locator("#find-input").fill("needleTail")
    expect(owner.locator("#find-result")).to_have_text("1 / 1")
    assert source.evaluate("s => s.scrollTop > s.clientHeight && s.scrollWidth === s.clientWidth")
    owner.locator("#find-close").click()
    select_text(owner, "#source", "needleTail")
    owner.locator("#comments-toggle").click()
    owner.locator("#comment-body").fill("核对尾句")
    owner.locator("#comment-add").click()
    thread = owner.locator(".comment-thread").filter(has_text="核对尾句")
    source.evaluate("s => s.scrollTop = 0")
    thread.locator('[data-action="locate"]').click()
    assert source.evaluate("s => s.value.slice(s.selectionStart,s.selectionEnd) === 'needleTail' && s.scrollTop > s.clientHeight")
    owner.locator("#comments-close").click()
    owner.locator("#review-open").click()
    owner.locator("#review-mode").click()
    draft = owner.locator("#review-source")
    expect(draft).to_have_attribute("wrap", "soft")
    assert draft.evaluate("s => s.scrollWidth === s.clientWidth")
    select_text(owner, "#review-source", "needleTail")
    owner.keyboard.insert_text("revisedTail")
    owner.locator("#review-submit").click()
    change = owner.locator('#review-changes [data-review-id]').filter(has_text="revisedTail")
    expect(change).to_be_visible()
    change.locator('[data-action="locate"]').click()
    expect(source).to_be_focused()
    assert source.evaluate("s => s.scrollTop > s.clientHeight")
    owner.locator("#review-close").click()

    toggle_wrap(owner)
    expect(source).to_have_attribute("wrap", "off")
    owner.reload()
    expect(source).to_be_editable()
    expect(source).to_have_attribute("wrap", "off")
    assert source.evaluate("s => s.scrollWidth > 3 * s.clientWidth")
    toggle_wrap(owner)
    owner.set_viewport_size({"width": 390, "height": 844})
    owner.locator('.mobile-tabs [data-view="edit"]').click()
    source.evaluate("s => s.scrollTop = 0")
    expect(marker).to_be_visible()
    hit_remote(owner, marker)
    assert source.evaluate("s => s.scrollWidth === s.clientWidth")
    assert path.read_bytes() == PAPER.replace("\n", "\r\n").encode("utf-8")
    assert not errors, errors


def main():
    with tempfile.TemporaryDirectory(prefix="moye-wrap-") as data:
        project = Path(data, "projects", "research-notes")
        (project / "source").mkdir(parents=True)
        (project / "output").mkdir()
        path = project / "source" / "main.tex"
        path.write_bytes(PAPER.replace("\n", "\r\n").encode("utf-8"))
        (project / "project.json").write_text(json.dumps({
            "name":"自动换行", "main":"main.tex", "engine":"pdflatex"
        }), encoding="utf-8")
        env = {**os.environ, "PORT":"0", "LATEX_STUDIO_DATA":data, "MOYE_SHARE_HOST":"127.0.0.1"}
        with subprocess.Popen(["node", "server.mjs"], cwd=ROOT, env=env,
                              stdout=subprocess.PIPE, encoding="utf-8") as service:
            try:
                origin = re.search(r"http://127\.0\.0\.1:\d+", service.stdout.readline())
                assert origin, "Local service failed to start"
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel="msedge")
                    try:
                        exercise(browser, origin.group(), path)
                    finally:
                        browser.close()
            finally:
                service.terminate()
    print("Passed: native caret/gutter alignment, reflow, mobile, comment/review navigation, preferences and unchanged CRLF.")


if __name__ == "__main__":
    main()

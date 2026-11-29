"""Exercise visual editing, concurrent changes and read-only roles in four Edge sessions."""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from collaboration import ROOT, add_member, check_text


PAPER = "\\documentclass{article}\n\\begin{document}\nAtlas result.\n\nFit $x+1$ and cite \\cite{first}.\n\\end{document}\n"
MOBILE = "\\section{Mobile}\\label{sec:mobile}\nFormula here.\n\nCite here.\n\nRefer here.\n"


def visual_mode(page):
    page.locator("#visual-mode").click()
    expect(page.locator("#visual-editor")).to_be_visible()
    expect(page.locator("#visual-mode")).to_have_attribute("aria-pressed", "true")


def paragraph(page):
    return page.locator('.visual-text[data-kind="text"]').filter(has_text="Atlas")


def place_in_visual(page, anchor, skip=0, length=0):
    field = paragraph(page)
    field.focus()
    field.evaluate("""(el, [anchor, skip, length]) => {
        const offset = el.textContent.indexOf(anchor);
        if (offset < 0) throw new Error('Visual text anchor missing');
        const range = new Range();
        range.setStart(el.firstChild, offset + skip);
        range.setEnd(el.firstChild, offset + skip + length);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
    }""", [anchor, skip, length])


def object_field(page, kind):
    page.locator(f'.visual-object[data-kind="{kind}"]').click()
    field = page.locator(".visual-field")
    expect(field).to_be_visible()
    return field


def verify_mobile(browser, origin):
    page = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True).new_page()
    page.goto(origin + "/editor.html")
    page.locator('.mobile-tabs [data-view="files"]').click()
    page.locator('.tree-row[title="mobile.tex"]').click()
    visual_mode(page)
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    for kind, anchor, value in [("math", "Formula here", "y^2"), ("citation", "Cite here", "remoteFirst"),
                                ("reference", "Refer here", "sec:mobile")]:
        field = page.locator('.visual-text[data-kind="text"]').filter(has_text=anchor)
        field.focus()
        field.press("Home")
        for _ in anchor:
            field.press("ArrowRight")
        page.wait_for_function("""anchor => {
            const text = document.querySelector('#source');
            return text.selectionStart === text.value.indexOf(anchor) + anchor.length;
        }""", arg=anchor)
        if kind == "math":
            page.locator(f'.editor-tools [data-editor-command="{kind}"]').click()
        else:
            page.locator("#visual-insert-reference").select_option(kind)
        edit = page.locator(".visual-field")
        expect(edit).to_be_editable()
        if kind == "math":
            edit.fill(value)
        else:
            edit.press_sequentially(value[:3])
            candidate = page.get_by_role("option", name=value, exact=True)
            expect(candidate).to_be_visible()
            candidate.tap()
            expect(edit).to_have_value(value)
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        page.locator(".visual-apply").click()
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.reload()
    expect(page.locator("#visual-mode")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#visual-editor")).to_be_visible()
    page.locator("#source-mode").click()
    edited = MOBILE.replace("Formula here.", "Formula here$y^2$.").replace(
        "Cite here.", "Cite here\\cite{remoteFirst}.").replace("Refer here.", "Refer here\\ref{sec:mobile}.")
    expect(page.locator("#source")).to_have_value(edited)
    page.reload()
    expect(page.locator("#source-mode")).to_have_attribute("aria-pressed", "true")
    page.context.close()
    print("Passed: 390px formula/citation/reference insertion, dropdown keys, round trip, mode persistence and viewport.")


def verify(browser, origin, source_file):
    owner, author, reader, reviewer = pages = [browser.new_context().new_page() for _ in range(4)]
    errors = []
    for page in pages:
        page.set_default_timeout(10000)
        page.on("pageerror", lambda err: errors.append(str(err)))
    owner.goto(origin + "/editor.html")
    expect(owner.locator("#source")).to_be_editable()
    owner.locator("#share-open").click()
    for page, member, role in [(author, "写作者", "editor"), (reader, "读者", "viewer"), (reviewer, "审阅者", "reviewer")]:
        page.goto(add_member(owner, member, role))
        expect(page.locator("#source")).to_have_value(PAPER)
    owner.locator("#share-close").click()
    for page in pages:
        visual_mode(page)

    # Both read-only roles can inspect maths and references without writing into the manuscript.
    for page in [reader, reviewer]:
        expect(paragraph(page)).to_have_attribute("aria-readonly", "true")
        paragraph(page).click()
        page.keyboard.insert_text("错误修改")
        for kind, expected in [("math", "x+1"), ("citation", "first")]:
            field = object_field(page, kind)
            expect(field).to_have_value(expected)
            expect(field).not_to_be_editable()
            expect(page.locator(".visual-apply:enabled:visible")).to_have_count(0)
            field.press("End")
            page.keyboard.insert_text("错误修改")
            expect(field).to_have_value(expected)
            page.locator(".visual-cancel").click()
    check_text(pages, PAPER)

    # A remote insertion before a selected word should leave the selection usable for replacement.
    place_in_visual(owner, "result", length=len("result"))
    place_in_visual(author, "Atlas")
    author.keyboard.insert_text("合")
    shifted = PAPER.replace("Atlas", "合Atlas")
    check_text(pages, shifted)
    expect(paragraph(owner)).to_contain_text("合Atlas")
    assert owner.evaluate("getSelection().toString()") == "result", "Remote edit collapsed the visual selection"
    owner.keyboard.insert_text("成果")
    check_text(pages, shifted.replace("result", "成果"))
    paragraph(owner).press("Control+z")
    check_text(pages, shifted)
    paragraph(author).press("Control+z")
    check_text(pages, PAPER)

    # An interleaved collaborator insertion survives a source-mode undo of the original visual edit.
    place_in_visual(owner, "result")
    owner.keyboard.insert_text("初稿")
    first = PAPER.replace("result", "初稿result")
    check_text(pages, first)
    place_in_visual(author, "初稿", 1)
    author.keyboard.insert_text("乙")
    second = first.replace("初稿", "初乙稿")
    check_text(pages, second)
    owner.locator("#source-mode").click()
    owner.locator("#source").press("Control+z")
    check_text(pages, PAPER.replace("result", "乙result"))
    owner.locator("#source").press("Control+Shift+z")
    check_text(pages, second)
    visual_mode(owner)

    # Chromium's IME protocol drives native composition events while an independent peer edits this line.
    place_in_visual(owner, "result")
    cdp = owner.context.new_cdp_session(owner)
    cdp.send("Input.imeSetComposition", {"text": "校订", "selectionStart": 2, "selectionEnd": 2})
    place_in_visual(author, "Atlas")
    author.keyboard.insert_text("共享")
    moved = second.replace("Atlas", "共享Atlas")
    check_text([author, reader, reviewer], moved)
    cdp.send("Input.insertText", {"text": "校订"})
    cdp.detach()
    combined = moved.replace("result", "校订result")
    check_text(pages, combined)

    # Reject an object draft if the collaborator has changed the underlying formula.
    pending = object_field(owner, "math")
    pending.fill("x+3")
    object_field(author, "math").fill("x+2")
    author.locator(".visual-apply").click()
    final = combined.replace("x+1", "x+2")
    check_text(pages, final)
    owner.locator(".visual-apply").click()
    expect(pending).to_have_value("x+3")
    expect(owner.locator(".visual-validation")).to_contain_text("更新")
    owner.locator(".visual-cancel").click()
    expect(object_field(owner, "math")).to_have_value("x+2")
    owner.locator(".visual-cancel").click()

    # A downgrade while a citation form is open must not publish a stale draft.
    draft = object_field(author, "citation")
    draft.fill("second")
    owner.locator("#share-open").click()
    owner.get_by_role("combobox", name="写作者的权限", exact=True).select_option("viewer")
    expect(paragraph(author)).to_have_attribute("aria-readonly", "true")
    expect(draft).not_to_be_editable()
    expect(author.locator(".visual-apply:enabled:visible")).to_have_count(0)
    author.locator("#source-mode").click()
    expect(draft).to_have_value("second")
    author.locator(".visual-cancel").click()
    author.locator("#source-mode").click()
    expect(author.locator("#source")).not_to_be_editable()
    check_text(pages, final)
    assert source_file.read_bytes() == final.replace("\n", "\r\n").encode("utf-8")
    assert not errors, errors
    for page in pages:
        page.context.close()


def main():
    with tempfile.TemporaryDirectory(prefix="moye-visual-collab-") as data:
        project = Path(data, "projects", "research-notes")
        source = project / "source" / "main.tex"
        source.parent.mkdir(parents=True)
        (project / "output").mkdir()
        source.write_bytes(PAPER.replace("\n", "\r\n").encode("utf-8"))
        (source.parent / "mobile.tex").write_text(MOBILE, encoding="utf-8")
        (source.parent / "refs.bib").write_text("@article{remoteFirst, title={Notes}}", encoding="utf-8")
        (project / "project.json").write_text(json.dumps({
            "name": "可视化协作验收", "main": "main.tex", "engine": "auto"
        }), encoding="utf-8")
        env = {**os.environ, "PORT": "0", "LATEX_STUDIO_DATA": data,
               "MOYE_SHARE_PORT": "0", "MOYE_SHARE_HOST": "127.0.0.1"}
        with subprocess.Popen(["node", "server.mjs"], cwd=ROOT, env=env,
                              stdout=subprocess.PIPE, encoding="utf-8") as service:
            try:
                origin = re.search(r"http://127\.0\.0\.1:\d+", service.stdout.readline())
                assert origin, "Local service failed to start"
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel="msedge")
                    try:
                        verify(browser, origin.group(), source)
                        verify_mobile(browser, origin.group())
                    finally:
                        browser.close()
            finally:
                service.terminate()
    print("Passed: native visual/IME edits, concurrent insertions, cross-mode undo, stale formula and live permissions.")


if __name__ == "__main__":
    main()

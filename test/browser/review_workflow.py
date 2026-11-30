"""Exercise annotations, review decisions and SyncTeX together on a real manuscript."""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from collaboration import ROOT, add_member


def guest_api(link):
    parts = urlsplit(link)
    project, token = parts.fragment.removeprefix("join=").split(".")
    return f"{parts.scheme}://{parts.netloc}/api/shared/{project}/{token}"


def select_text(page, selector, phrase, last=False):
    field = page.locator(selector)
    field.focus()
    field.evaluate("""(el, [phrase,last]) => {
        const pos = last ? el.value.lastIndexOf(phrase) : el.value.indexOf(phrase);
        if (pos < 0) throw Error('Expected source text missing');
        el.setSelectionRange(pos, pos + phrase.length);
        el.dispatchEvent(new Event('select'));
    }""", [phrase, last])


def exercise(browser, origin, chapter):
    owner, reviewer, reader = [browser.new_context().new_page() for _ in range(3)]
    errors = []
    for page in [owner, reviewer, reader]:
        page.set_default_timeout(10000)
        page.on("pageerror", lambda error: errors.append(str(error)))
    owner.goto(origin + "/editor.html")
    expect(owner.locator("#source")).to_be_editable()
    owner.locator("#share-open").click()
    review_url = add_member(owner, "李老师", "reviewer")
    read_url = add_member(owner, "学生", "viewer")
    owner.locator("#share-close").click()
    reviewer.goto(review_url)
    reader.goto(read_url)
    for page in [owner, reviewer, reader]:
        page.locator('.tree-row[title="sections/chapter.tex"]').click()

    original = chapter.read_bytes()
    reviewer.locator("#review-mode").click()  # Select the original text for the thread.
    select_text(reviewer, "#source", "stable result", last=True)
    reviewer.locator("#comments-toggle").click()
    reviewer.locator("#comment-body").fill("请核对第二段的结果")
    reviewer.locator("#comment-add").click()
    owner.locator("#comments-toggle").click()
    thread = owner.locator(".comment-thread").filter(has_text="请核对第二段的结果")
    expect(thread).to_contain_text("李老师")
    thread.locator("textarea[data-reply]").fill("已和原始数据核对")
    thread.locator('[data-action="reply"]').click()
    expect(reviewer.locator(".comment-thread")).to_contain_text("已和原始数据核对")
    reader.locator("#comments-toggle").click()
    expect(reader.locator(".comment-thread")).to_contain_text("已和原始数据核对")
    expect(reader.locator("#comment-add")).not_to_be_visible()

    select_text(owner, "#source", "First")
    owner.keyboard.insert_text("The first")
    expect(reviewer.locator("#source")).to_have_value(re.compile("The first stable"))
    reviewer.locator("#comments-toggle").click()
    reviewer.locator("#review-mode").click()
    select_text(reviewer, "#review-source", "Second")
    reviewer.keyboard.insert_text("Revised second")
    select_text(reviewer, "#review-source", "obsolete ")
    reviewer.keyboard.press("Backspace")
    reviewer.locator("#review-submit").click()
    owner.locator("#review-open").click()
    rows = owner.locator("#review-changes [data-review-id]")
    expect(rows).to_have_count(2)
    expect(rows.first).to_contain_text("李老师")
    item_id = rows.first.get_attribute("data-review-id")
    decision = {"action":"accept", "path":"sections/chapter.tex", "id":item_id}
    assert reviewer.request.post(guest_api(review_url) + "/reviews", data=decision).status == 403
    assert reviewer.request.post(guest_api(review_url) + "/ops", data={}).status == 403
    assert reader.request.post(guest_api(read_url) + "/comments", data={"action":"reply"}).status == 403
    assert b"Revised" not in chapter.read_bytes() and b"obsolete" in chapter.read_bytes()
    rows.filter(has_text="Revised").locator('[data-action="accept"]').click()
    rows.filter(has_text="obsolete").locator('[data-action="reject"]').click()
    expect(rows).to_have_count(0)
    final = original.replace(b"First", b"The first").replace(b"Second", b"Revised second")
    expect(reader.locator("#source")).to_have_value(final.decode().replace("\r\n", "\n"))
    assert chapter.read_bytes() == final

    owner.locator("#review-close").click()
    thread.locator('[data-action="locate"]').click()
    assert owner.locator("#source").evaluate(
        "s => s.selectionStart === s.value.lastIndexOf('stable result') && s.value.slice(s.selectionStart,s.selectionEnd) === 'stable result'"
    )
    thread.locator('[data-action="resolve"]').click()
    expect(thread).to_have_count(0)
    owner.locator("#comments-resolved").check()
    thread.locator('[data-action="reopen"]').click()
    expect(reviewer.locator("#source")).to_have_value(final.decode().replace("\r\n", "\n"))
    owner.locator("#comments-toggle").click()

    owner.locator("#compile").click()
    expect(owner.get_by_role("img", name="PDF 第 1 页", exact=True)).to_be_visible(timeout=45000)
    select_text(owner, "#source", "Revised second")
    owner.locator("#sync-to-pdf").click()
    marker = owner.locator('.pdf-sheet[data-page="2"] .synctex-location')
    expect(marker).to_be_in_viewport()
    expect(owner.locator("#page-counter")).to_have_text(re.compile(r"2\s*/\s*2"))
    box = marker.bounding_box()
    owner.locator('.tree-row[title="main.tex"]').click()
    owner.mouse.dblclick(box["x"] + box["width"]/2, box["y"] + box["height"]/2)
    expect(owner.locator("#active-filename")).to_have_text("chapter.tex")
    assert not errors, errors


def main():
    with tempfile.TemporaryDirectory(prefix="moye-review-browser-") as data:
        project = Path(data, "projects", "research-notes")
        source = project / "source"
        (source / "sections").mkdir(parents=True)
        (project / "output").mkdir()
        (project / "project.json").write_text(json.dumps({
            "name":"审阅验收", "main":"main.tex", "engine":"auto",
        }), encoding="utf-8")
        (source / "main.tex").write_text(
            "\\documentclass{article}\n\\begin{document}\nCover.\\newpage\n"
            "\\input{sections/chapter}\n\\end{document}\n", encoding="utf-8")
        chapter = source / "sections" / "chapter.tex"
        chapter.write_bytes(b"First stable result.\\par\r\nSecond stable result with obsolete text.\r\n")
        env = {**os.environ, "PORT":"0", "LATEX_STUDIO_DATA":data,
               "MOYE_SHARE_PORT":"0", "MOYE_SHARE_HOST":"127.0.0.1"}
        with subprocess.Popen(["node", "server.mjs"], cwd=ROOT, env=env,
                              stdout=subprocess.PIPE, encoding="utf-8") as service:
            try:
                origin = re.search(r"http://127\.0\.0\.1:\d+", service.stdout.readline())
                assert origin, "Local service failed to start"
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel="msedge")
                    try:
                        exercise(browser, origin.group(), chapter)
                    finally:
                        browser.close()
            finally:
                service.terminate()
    print("Passed: anchored discussion, authored review, individual decisions, compilation and two-way SyncTeX.")


if __name__ == "__main__":
    main()

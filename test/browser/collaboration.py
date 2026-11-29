"""Run the collaboration workflow against an isolated local instance with Playwright and Edge."""

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]


def add_member(owner, name, role):
    owner.locator("#member-name").fill(name)
    owner.locator("#member-role").select_option(role)
    owner.locator("#member-add").click()
    expect(owner.locator("#member-list li").filter(has_text=name)).to_have_count(1)
    expect(owner.locator("#member-link")).to_have_value(re.compile(r"#join="), timeout=8000)
    return owner.locator("#member-link").input_value()


def move_caret(page, offset):
    source = page.locator("#source")
    source.focus()
    source.evaluate("(el, n) => { el.setSelectionRange(n,n); el.dispatchEvent(new Event('select')); }", offset)


def check_text(pages, expected):
    for page in pages:
        expect(page.locator("#source")).to_have_value(expected, timeout=10000)


def verify(browser, origin, path):
    owner, editor, viewer = [browser.new_context().new_page() for _ in range(3)]
    pages = [owner, editor, viewer]
    errors = []
    for page in pages:
        page.set_default_timeout(8000)
        page.on("pageerror", lambda err: errors.append(str(err)))
    owner.goto(origin + "/editor.html")
    expect(owner.locator("#source")).to_be_editable()
    owner.locator("#share-open").click()
    owner.locator("#member-owner").fill("主笔")
    owner.locator("#member-owner-form button").click()
    expect(owner.locator("#member-status")).to_have_text("已更新显示姓名。")
    editor_url = add_member(owner, "合作者甲", "editor")
    viewer_url = add_member(owner, "读者乙", "viewer")
    assert editor_url != viewer_url
    owner.locator("#share-close").click()
    editor.goto(editor_url)
    viewer.goto(viewer_url)
    expect(editor.locator("#source")).to_be_editable()
    expect(viewer.locator("#source")).to_have_attribute("readonly", "")
    owner.locator("#online-members summary").click()
    for name in ["主笔", "合作者甲", "读者乙"]:
        expect(owner.locator("#online-members li").filter(has_text=name)).to_be_visible()

    move_caret(owner, 1)
    owner.keyboard.insert_text("中文")
    check_text(pages, "初中文稿\n")
    move_caret(editor, 2)
    editor_caret = owner.locator(".remote-caret").filter(has_text="合作者甲")
    expect(editor_caret).to_have_attribute("data-offset", "2")
    editor.keyboard.insert_text("乙")
    check_text(pages, "初中乙文稿\n")
    owner.locator("#source").press("Control+z")
    check_text(pages, "初乙稿\n")
    owner.locator("#source").press("Control+Shift+z")
    check_text(pages, "初中乙文稿\n")
    editor.locator('.tree-row[title="sections/note.tex"]').click()
    expect(editor_caret).to_have_count(0)
    expect(owner.locator("#online-members li").filter(has_text="合作者甲")).to_be_visible()
    editor.locator('.tree-row[title="main.tex"]').click()
    check_text([editor], "初中乙文稿\n")

    owner.locator("#share-open").click()
    editor_role = owner.get_by_role("combobox", name="合作者甲的权限", exact=True)
    viewer_role = owner.get_by_role("combobox", name="读者乙的权限", exact=True)
    editor_role.select_option("viewer")
    expect(editor.locator("#source")).to_have_attribute("readonly", "")
    expect(viewer.locator("#source")).to_have_attribute("readonly", "")
    viewer_role.select_option("editor")
    expect(viewer.locator("#source")).to_be_editable()
    move_caret(viewer, 0)
    viewer.keyboard.insert_text("丙")
    check_text(pages, "丙初中乙文稿\n")
    expect(editor.locator("#source")).to_have_attribute("readonly", "")
    owner.get_by_role("button", name="撤销合作者甲的邀请", exact=True).click()
    expect(editor.locator("#collab-status")).to_contain_text("已撤销")
    expect(viewer.locator("#source")).to_be_editable()
    expect(owner.locator("#online-members li").filter(has_text="合作者甲")).to_have_count(0)
    owner.get_by_role("button", name="更改读者乙的姓名", exact=True).click()
    owner.get_by_role("textbox", name="成员姓名", exact=True).fill("校对乙")
    owner.locator('button[data-action="save-name"]').click()
    expect(owner.locator("#online-members li").filter(has_text="校对乙")).to_have_count(1)
    expect(viewer.locator("#online-members li").filter(has_text="校对乙（你）")).to_have_count(1)
    assert path.read_bytes() == "丙初中乙文稿\r\n".encode()
    assert not errors, errors


def main():
    with tempfile.TemporaryDirectory(prefix="moye-browser-") as data:
        project = Path(data, "projects", "research-notes")
        source = project / "source"
        (source / "sections").mkdir(parents=True)
        (project / "output").mkdir()
        (source / "main.tex").write_bytes("初稿\r\n".encode())
        (source / "sections" / "note.tex").write_bytes(b"% note\n")
        (project / "project.json").write_text(json.dumps({
            "name": "协作验收", "main": "main.tex", "engine": "auto",
        }), encoding="utf-8")
        env = {**os.environ, "PORT": "0", "LATEX_STUDIO_DATA": data,
               "MOYE_SHARE_PORT": "0", "MOYE_SHARE_HOST": "127.0.0.1"}
        with subprocess.Popen(["node", "server.mjs"], cwd=ROOT, env=env,
                              stdout=subprocess.PIPE, encoding="utf-8") as service:
            try:
                url = re.search(r"http://127\.0\.0\.1:\d+", service.stdout.readline())
                assert url, "Local service failed to start"
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel="msedge")
                    try:
                        verify(browser, url.group(), source / "main.tex")
                    finally:
                        browser.close()
            finally:
                service.terminate()
    print("Passed: named presence, cross-file cursors, live per-member access, undo/redo and revocation.")


if __name__ == "__main__":
    main()

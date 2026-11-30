"""Exercise multi-entry compilation and file management in an imported disposable manuscript."""

import base64
import io
import zipfile

import pymupdf
from playwright.sync_api import expect

from project_home import run_isolated


CHAPTER = "chapters/extra.tex"
PLAIN_CHAPTER = "chapters/table.tex"
NOTES = "附件/阅读记录.txt"
RENAMED = "附件/定稿记录.txt"
IMAGE = "附件/figure.png"
TEXT = "第一版\r\n第二行\r\n".encode()
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAAFElEQVR4nGNkaGhgIASYCKoY9ooAL/cBEDR+AwkAAAAASUVORK5CYII=")


def document(body):
    return "\\documentclass{article}\n\\begin{document}\n" + body + "\n\\end{document}\n"


def import_paper(page, origin):
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as out:
        out.writestr("main.tex", document("AlphaPaper"))
        out.writestr("supplement.tex", document(r"BetaPaper \input{chapters/extra} \input{chapters/table}"))
        out.writestr(CHAPTER, "% !TeX root = ../supplement.tex\nChapterMarker\n")
        out.writestr(PLAIN_CHAPTER, "SupplementOnly\n")
        out.writestr(NOTES, TEXT)
        out.writestr(IMAGE, PNG)
    response = page.request.post(origin + "/api/projects/import", params={"name": "独立附录"},
                                 data=archive.getvalue(), headers={"Content-Type": "application/zip"})
    assert response.ok, response.text()
    project = response.json()["id"]
    return project, origin + "/api/projects/" + project


def row(page, path):
    return page.locator(f'.tree-row.file[title="{path}"]')


def preview_text(page):
    expect(page.get_by_role("img", name="PDF 第 1 页", exact=True)).to_be_visible(timeout=30000)
    link = page.locator("#download")
    expect(link).to_have_attribute("aria-disabled", "false")
    response = page.request.get(link.get_attribute("href"))
    assert response.ok, response.status
    with pymupdf.open(stream=response.body(), filetype="pdf") as pdf:
        return "".join(sheet.get_text() for sheet in pdf)


def compile_and_read(page, trigger):
    with page.expect_response(lambda r: r.url.endswith("/compile") and r.request.method == "POST",
                              timeout=120000) as pending:
        trigger()
    result = pending.value.json()
    assert result["ok"], result.get("log", result)
    expect(page.locator("#compile")).to_be_enabled(timeout=90000)
    return preview_text(page)


def switch_during_build(page, endpoint):
    row(page, "supplement.tex").click()
    held = []
    # Deliver the real build result only after the writer switches back to the paper.
    page.route(endpoint + "/compile", lambda route: held.append(route), times=1)
    with page.expect_request(lambda r: r.method == "POST" and r.url == endpoint + "/compile"):
        page.locator("#compile").click()
    row(page, "main.tex").click()
    expect(page.locator("#active-filename")).to_have_attribute("title", "main.tex")
    route, = held
    result = route.fetch(timeout=120000)
    assert result.json()["ok"], result.text()
    route.fulfill(response=result)
    expect(page.locator("#compile")).to_be_enabled(timeout=90000)
    text = preview_text(page)
    assert "AlphaPaper" in text and "BetaPaper" not in text, text


def menu_item(page, path, name, trigger="button"):
    entry = row(page, path)
    if trigger == "context":
        entry.click(button="right")
    elif trigger == "keyboard":
        entry.focus()
        entry.press("Shift+F10")
    else:
        page.get_by_role("button", name=f"文件操作：{path}", exact=True).click()
    return page.locator("#tree-file-menu").get_by_role("menuitem", name=name, exact=True)


def check_file_actions(page, viewer, endpoint):
    for path, content, trigger in [(NOTES, TEXT, "context"), (IMAGE, PNG, "button")]:
        action = menu_item(page, path, "下载", trigger)
        with page.expect_download() as pending:
            action.click()
        downloaded = pending.value
        assert downloaded.suggested_filename == path.rsplit("/", 1)[-1]
        assert downloaded.path().read_bytes() == content

    invite = page.request.post(endpoint + "/members", data={"name": "读者", "role": "viewer"})
    assert invite.ok, invite.text()
    viewer.goto(invite.json()["members"][0]["url"])
    row(viewer, NOTES).click()
    action = menu_item(viewer, NOTES, "下载")
    expect(viewer.locator("#tree-file-menu").get_by_role("menuitem")).to_have_count(1)
    with viewer.expect_download() as pending:
        action.click()
    assert pending.value.path().read_bytes() == TEXT

    row(page, NOTES).click()
    menu_item(page, NOTES, "重命名", "keyboard").click()
    name = page.locator("#tree-file-name")
    name.fill(RENAMED if "/" in name.input_value() else RENAMED.rsplit("/", 1)[-1])
    page.locator("#tree-file-submit").click()
    expect(row(page, RENAMED)).to_be_visible()
    expect(row(page, NOTES)).to_have_count(0)
    expect(page.locator("#active-filename")).to_have_attribute("title", RENAMED)
    expect(viewer.locator("#active-filename")).to_have_attribute("title", RENAMED)

    menu_item(page, RENAMED, "删除").click()
    page.locator("#tree-file-cancel").click()
    expect(row(page, RENAMED)).to_be_visible()
    menu_item(page, RENAMED, "删除").click()
    page.locator("#tree-file-submit").click()
    expect(row(page, RENAMED)).to_have_count(0)
    expect(row(viewer, RENAMED)).to_have_count(0)
    page.reload()
    expect(row(page, IMAGE)).to_be_visible()
    with zipfile.ZipFile(io.BytesIO(page.request.get(endpoint + "/source.zip").body())) as archive:
        assert RENAMED not in archive.namelist() and NOTES not in archive.namelist()
        assert archive.read(IMAGE) == PNG


def check_remote_draft(browser, owner, endpoint):
    path = "附件/draft.txt"
    initial = "Saved\n"
    text = "Saved\nA local change"
    created = owner.request.put(endpoint + "/files", data={"path": path, "content": initial, "createOnly": True})
    assert created.ok, created.text()
    invite = owner.request.post(endpoint + "/members", data={"name": "执笔人", "role": "editor"})
    assert invite.ok, invite.text()
    guest = browser.new_page(accept_downloads=True)
    guest.goto(next(member["url"] for member in invite.json()["members"] if member["name"] == "执笔人"))
    row(guest, path).click()
    source = guest.locator("#source")
    expect(source).to_be_editable()
    # Keep the writer's submission in flight while the owner removes its target.
    held = []
    guest.route("**/ops", lambda route: held.append(route))
    with guest.expect_request(lambda request: request.method == "POST" and request.url.endswith("/ops")):
        source.fill(text)
    menu_item(owner, path, "删除").click()
    owner.locator("#tree-file-submit").click()
    expect(row(guest, path)).to_have_count(0)
    action = guest.get_by_role("button", name="下载正文草稿 · " + path)
    expect(action).to_be_visible()
    held[0].fulfill(status=404, json={"error": "文件已删除"})
    with guest.expect_download() as download:
        action.click()
    assert download.value.path().read_text(encoding="utf-8") == text
    expect(source).to_be_editable()
    expect(action).to_have_count(0)
    guest.close()


def verify(browser, origin, screenshots):
    page = browser.new_page(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    project, endpoint = import_paper(page, origin)
    page.goto(origin + "/editor.html?project=" + project)
    expect(page.locator("#source")).to_be_editable()
    main_pdf = compile_and_read(page, page.locator("#compile").click)
    assert "AlphaPaper" in main_pdf and "BetaPaper" not in main_pdf, main_pdf

    row(page, "supplement.tex").click()
    extra_pdf = compile_and_read(page, lambda: page.locator("#source").press("Control+Enter"))
    assert "BetaPaper" in extra_pdf and "AlphaPaper" not in extra_pdf, extra_pdf
    assert "ChapterMarker" in extra_pdf

    row(page, CHAPTER).click()
    page.set_viewport_size({"width": 390, "height": 800})
    chapter_pdf = compile_and_read(page, page.locator("#quick-compile").click)
    assert "BetaPaper" in chapter_pdf and "AlphaPaper" not in chapter_pdf, chapter_pdf
    assert page.request.get(endpoint).json()["main"] == "main.tex"
    page.set_viewport_size({"width": 1440, "height": 900})
    row(page, PLAIN_CHAPTER).click()
    expect(page.locator("#compile-status")).to_contain_text("supplement.tex")
    assert "SupplementOnly" in preview_text(page)
    row(page, "main.tex").click()
    main_again = preview_text(page)
    assert "AlphaPaper" in main_again and "BetaPaper" not in main_again, main_again
    switch_during_build(page, endpoint)
    viewer = browser.new_page(viewport={"width": 1440, "height": 900}, accept_downloads=True)
    viewer.on("pageerror", lambda error: errors.append(str(error)))
    check_file_actions(page, viewer, endpoint)
    viewer.close()
    check_remote_draft(browser, page, endpoint)
    page.locator("#theme-select").select_option("shadow")
    page.set_viewport_size({"width": 390, "height": 800})
    page.locator(".mobile-tabs [data-view=files]").click()
    expect(menu_item(page, IMAGE, "下载")).to_be_in_viewport()
    page.keyboard.press("Escape")
    expect(page.get_by_role("button", name="文件操作：" + IMAGE, exact=True)).to_be_focused()
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    run_isolated(verify, None)
    print("Passed: file menu actions and independent PDF content for button, keyboard and mobile compilation.")

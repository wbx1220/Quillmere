"""Exercise the Windows launch destination and the editor round trip with isolated papers."""

import argparse
import io
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import parse_qs, urlsplit
import zipfile

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[2]
NEW = "河岸植物的季节变化"
IMPORTED = "城郊湿地调查"
CHAPTER = "投稿/chapters/notes.tex"


def zip_project():
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        archive.writestr("投稿/main.tex", r"""\documentclass{article}
\begin{document}
\input{chapters/notes}
\end{document}
""")
        archive.writestr(CHAPTER, "A wetland survey.\n")
    return data.getvalue()


def link(page, name):
    return page.locator("#project-list").get_by_role("link", name=name, exact=True)


def order(page, *names):
    expect(page.locator("#project-list .project-link")).to_have_text(list(names))
    expect(page.locator("#project-list time[datetime]")).to_have_count(len(names))


def editor(page, name):
    expect(page.locator("#project-name")).to_have_text(name)
    expect(page.locator("#source")).to_be_editable(timeout=45000)
    parts = urlsplit(page.url)
    assert parts.path == "/editor.html" and parse_qs(parts.query).get("project"), page.url
    return parse_qs(parts.query)["project"][0]


def guest_invitation(browser, owner, origin):
    owner.locator("#share-open").click()
    owner.locator("#member-name").fill("受邀读者")
    owner.locator("#member-role").select_option("viewer")
    owner.locator("#member-add").click()
    field = owner.locator("#member-link")
    expect(field).to_have_value(re.compile("#join="))
    invite = urlsplit(field.input_value())
    owner.locator("#share-close").click()

    session = browser.new_context()
    try:
        guest = session.new_page()
        called = []
        guest.on("request", lambda request: called.append(urlsplit(request.url).path))
        guest.goto(invite.scheme + "://" + invite.netloc + "/#" + invite.fragment)
        expect(guest.locator("#source")).to_have_attribute("readonly", "")
        expect(guest.locator("#project-name")).to_have_text(IMPORTED)
        expect(guest.get_by_role("link", name="返回项目首页")).to_have_count(0)
        assert guest.locator("#project-home").get_attribute("href") is None
        assert not any(path.startswith("/api/projects") for path in called), called
        assert guest.request.get(invite.scheme + "://" + invite.netloc + "/api/projects").status == 403
        guest.goto(origin + "/#join=broken")
        expect(guest.locator("#toast")).to_be_visible()
        assert not any(path.startswith("/api/projects") for path in called), called
    finally:
        session.close()


def verify(browser, origin, screenshots):
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    requested = []
    errors = []
    page.on("request", lambda request: requested.append(urlsplit(request.url).path))
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(origin)
    expect(page.get_by_role("heading", name="我的项目")).to_be_visible()
    order(page, "研究笔记")
    assert not any(path.startswith("/api/projects/") for path in requested), requested

    page.locator("#new-project").click()
    page.locator("#name-input").fill(NEW)
    page.locator("#dialog-submit").click()
    new_id = editor(page, NEW)
    page.locator("#project-home").click()
    order(page, NEW, "研究笔记")

    page.locator("#import-project").click()
    zip_field = page.locator("#zip-file")
    zip_field.set_input_files({"name": "坏的.zip", "mimeType": "application/zip", "buffer": b"invalid"})
    page.locator("#transfer-submit").click()
    expect(page.locator("#transfer-error")).to_be_visible()
    zip_field.set_input_files({"name": IMPORTED + ".zip", "mimeType": "application/zip", "buffer": zip_project()})
    expect(page.locator("#import-name")).to_have_value(IMPORTED)
    page.locator("#transfer-submit").click()
    imported_id = editor(page, IMPORTED)
    page.locator(f'.tree-row[title="{CHAPTER}"]').click()
    expect(page.locator("#source")).to_have_value("A wetland survey.\n")
    page.locator("#project-home").click()
    order(page, IMPORTED, NEW, "研究笔记")

    # Reading an older paper may compile it. Neither action should move its row.
    link(page, NEW).click()
    assert editor(page, NEW) == new_id
    page.go_back()
    order(page, IMPORTED, NEW, "研究笔记")

    link(page, NEW).click()
    editor(page, NEW)
    source = page.locator("#source")
    source.press("Control+End")
    source.press("Enter")
    page.keyboard.insert_text("% 调查记录更新")
    page.locator("#project-home").click()
    order(page, NEW, IMPORTED, "研究笔记")
    search = page.locator("#project-search")
    search.fill("湿地")
    order(page, IMPORTED)
    search.fill("")
    order(page, NEW, IMPORTED, "研究笔记")
    if screenshots:
        page.screenshot(path=screenshots / "projects-desktop.png")
    page.set_viewport_size({"width": 320, "height": 780})
    for button in ["#new-project", "#import-project"]:
        expect(page.locator(button)).to_be_in_viewport()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if screenshots:
        page.screenshot(path=screenshots / "projects-mobile.png")
    link(page, IMPORTED).click()
    assert editor(page, IMPORTED) == imported_id
    expect(page.locator("#active-filename")).to_have_attribute("title", CHAPTER)
    expect(page.locator("#source")).to_have_value("A wetland survey.\n")
    guest_invitation(browser, page, origin)

    # The bookmark wins over the latest project remembered in this browser.
    page.goto(origin + "/?project=" + new_id)
    assert editor(page, NEW) == new_id
    expect(page.locator("#source")).to_have_value(re.compile("调查记录更新"))
    assert not errors, errors


def run_isolated(check, screenshots):
    if screenshots:
        screenshots.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="quillmere-home-") as data:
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
                        check(browser, url.group(), screenshots)
                    finally:
                        browser.close()
            finally:
                service.terminate()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--screenshots", type=Path)
    run_isolated(verify, parser.parse_args().screenshots)
    print("Passed: project home, creation, ZIP retry/import, recent edits, file recovery, "
          "mobile navigation, guest isolation and bookmarks.")

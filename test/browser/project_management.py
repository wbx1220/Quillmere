"""Exercise project filing and recovery against a disposable Quillmere service."""

import argparse
import base64
import io
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
import zipfile

from playwright.sync_api import expect
from project_home import editor, link, run_isolated


MAIN = "手稿/paper.tex"
CHAPTER = "手稿/chapters/results.tex"
ORIGINAL = "潮间带观测"
RENAMED = "潮间带观测 · 修订稿"
COPY = "潮间带观测 · 匿名投稿"
PAPER = {
    MAIN: b"\\documentclass{article}\n\\begin{document}\n\\input{chapters/results}\n\\end{document}\n",
    CHAPTER: "Original results.\r\n% 第一轮观察\r\n".encode(),
    "手稿/插图/sample.png": base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAwAAAAICAIAAABChommAAAAFElEQVR4nGNkaGhgIASYCKoY9ooAL/cBEDR+AwkAAAAASUVORK5CYII="),
    "手稿/待补资料/": b"",
}


def create_manuscript(request, origin):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for path, content in PAPER.items():
            archive.writestr(path, content)
    uploaded = request.post(origin + "/api/projects/import", params={"name": ORIGINAL},
                            headers={"Content-Type": "application/zip"}, data=data.getvalue())
    assert uploaded.ok, uploaded.text()
    project_id = uploaded.json()["id"]
    endpoint = origin + "/api/projects/" + project_id
    settings = request.put(endpoint + "/main", data={"engine": "lualatex", "path": MAIN})
    assert settings.ok, settings.text()
    invited = request.post(endpoint + "/members", data={"name": "共同作者", "role": "editor"})
    assert invited.ok, invited.text()
    return project_id, endpoint, invited.json()["members"][0]["url"]


def sources(request, endpoint):
    response = request.get(endpoint + "/source.zip")
    assert response.ok, response.text()
    with zipfile.ZipFile(io.BytesIO(response.body())) as archive:
        return {entry: archive.read(entry) for entry in archive.namelist()}


def row(page, project_id):
    return page.locator(f'#project-list tr[data-project-id="{project_id}"]')


def choose_action(page, project_id, action, keyboard=False):
    item = row(page, project_id)
    trigger = item.locator(".row-more")
    if keyboard:
        trigger.focus()
        trigger.press("Enter")
        choice = page.locator(f'[data-action="{action}"]:visible')
        page.keyboard.press("Tab")
        expect(choice).to_be_focused()
        page.keyboard.press("Enter")
    else:
        trigger.click()
        page.locator(f'[data-action="{action}"]:visible').click()


def filing(page, project_id, action, cancel=False):
    choose_action(page, project_id, action)
    expect(page.locator("#manage-dialog")).to_be_visible()
    page.locator("#manage-cancel" if cancel else "#manage-submit").click()
    expect(page.locator("#manage-dialog")).to_be_hidden()


def verify(browser, origin, screenshots):
    owner_session = browser.new_context(viewport={"width": 1440, "height": 900})
    page = owner_session.new_page()
    owner = owner_session.new_page()
    guest = browser.new_page()
    errors = []
    for tab in (page, owner, guest):
        tab.on("pageerror", lambda error: errors.append(str(error)))
    project_id, endpoint, invitation = create_manuscript(page.request, origin)
    bookmark = origin + "/editor.html?project=" + project_id
    owner.goto(bookmark)
    assert editor(owner, ORIGINAL) == project_id
    guest.goto(invitation)
    expect(guest.locator("#project-name")).to_have_text(ORIGINAL)
    expect(guest.locator("#source")).to_be_editable()
    invite = urlsplit(invitation)
    guest_endpoint = f"{invite.scheme}://{invite.netloc}/api/shared/" + invite.fragment[5:].replace(".", "/", 1)
    for response in [guest.request.patch(guest_endpoint, data={"name": "访客改名"}),
                     guest.request.patch(guest_endpoint, data={"state": "trashed"}),
                     guest.request.post(guest_endpoint + "/copy", data={"name": COPY})]:
        assert response.status == 403, response.status

    page.goto(origin)
    choose_action(page, project_id, "rename", keyboard=True)
    expect(page.locator("#manage-name")).to_have_value(ORIGINAL)
    page.locator("#manage-name").fill(RENAMED)
    page.route(endpoint, lambda route: route.fulfill(status=503, json={"error": "暂时无法保存"}), times=1)
    page.locator("#manage-name").press("Enter")
    expect(page.locator("#manage-error")).to_contain_text("暂时无法保存")
    expect(page.locator("#manage-name")).to_have_value(RENAMED)
    page.locator("#manage-name").press("Enter")
    expect(link(page, RENAMED)).to_be_visible()
    for tab in (owner, guest):
        expect(tab.locator("#project-name")).to_have_text(RENAMED)
        expect(tab).to_have_title(RENAMED + " · Quillmere")

    choose_action(page, project_id, "copy")
    suggested = page.locator("#manage-name").input_value()
    assert suggested and suggested != RENAMED, suggested
    page.locator("#manage-name").fill(COPY)
    page.locator("#manage-submit").click()
    expect(link(page, COPY)).to_be_visible()
    copy_id = parse_qs(urlsplit(link(page, COPY).get_attribute("href")).query)["project"][0]
    copy_endpoint = origin + "/api/projects/" + copy_id
    assert copy_id != project_id
    details = page.request.get(copy_endpoint).json()
    assert (details["main"], details["engine"]) == (MAIN, "lualatex")
    assert page.request.get(copy_endpoint + "/members").json()["members"] == []
    assert sources(page.request, copy_endpoint) == sources(page.request, endpoint) == PAPER
    build = page.request.post(copy_endpoint + "/compile", data={}, timeout=90000)
    assert build.ok, build.text()
    assert build.json()["ok"], build.json().get("log")
    assert page.request.get(copy_endpoint + "/pdf").body().startswith(b"%PDF-")
    link(page, COPY).click()
    assert editor(page, COPY) == copy_id
    page.locator(f'.tree-row[title="{CHAPTER}"]').click()
    source = page.locator("#source")
    expect(source).to_have_value(PAPER[CHAPTER].decode().replace("\r\n", "\n"))
    expect(source).to_be_editable()
    source.press("Control+End")
    page.keyboard.insert_text("% 仅存在于副本")
    expect(source).to_have_value(PAPER[CHAPTER].decode().replace("\r\n", "\n") + "% 仅存在于副本")
    page.locator("#project-home").click()
    expect(link(page, COPY)).to_be_visible()
    changed = sources(page.request, copy_endpoint)
    assert changed[CHAPTER] == PAPER[CHAPTER] + "% 仅存在于副本".encode(), changed[CHAPTER]
    assert sources(page.request, endpoint) == PAPER

    filing(page, project_id, "archive")
    expect(link(page, RENAMED)).to_have_count(0)
    page.locator('nav [data-view="archived"]').click()
    expect(row(page, project_id)).to_be_visible()
    page.reload()
    expect(row(page, project_id)).to_be_visible()
    choose_action(page, project_id, "restore")
    expect(row(page, project_id)).to_have_count(0)
    page.locator('nav [data-view="active"]').click()
    expect(link(page, RENAMED)).to_be_visible()
    page.set_viewport_size({"width": 320, "height": 800})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    filing(page, project_id, "trash", cancel=True)
    expect(link(page, RENAMED)).to_be_visible()
    filing(page, project_id, "trash")
    expect(link(page, RENAMED)).to_have_count(0)
    page.locator('nav [data-view="trashed"]').click()
    page.reload()
    expect(row(page, project_id)).to_be_visible()
    expect(row(page, project_id).locator('[data-action="restore"]')).to_be_in_viewport()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if screenshots:
        page.screenshot(path=screenshots / "trash-mobile.png")
    guest.reload()
    expect(guest.locator("#project-name")).to_have_text(RENAMED)
    expect(guest.locator("#source")).to_be_editable()
    row(page, project_id).locator('[data-action="restore"]').click()
    expect(row(page, project_id)).to_have_count(0)
    page.locator('nav [data-view="active"]').click()
    expect(link(page, RENAMED)).to_be_visible()
    expect(link(page, COPY)).to_be_visible()
    if screenshots:
        page.set_viewport_size({"width": 1440, "height": 900})
        row(page, project_id).locator(".row-more").click()
        page.screenshot(path=screenshots / "actions-desktop.png")
    owner.goto(bookmark)
    assert editor(owner, RENAMED) == project_id
    assert sources(page.request, endpoint) == PAPER
    assert not errors, errors


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--screenshots", type=Path)
    run_isolated(verify, parser.parse_args().screenshots)
    print("Passed: dashboard rename and live editor titles, independent source copy, "
          "archive, cancelled trash, recovery, guest links and mobile actions.")

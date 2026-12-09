"""Check the one-click repair UI without modifying a developer's TeX installation."""

import io
import zipfile

from playwright.sync_api import expect

from project_home import run_isolated


def verify(browser, origin, _screenshots):
    page = browser.new_page()
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w") as paper:
        paper.writestr("paper.tex", r"\documentclass{article}\begin{document}Sample\end{document}")
    response = page.request.post(origin + "/api/projects/import", params={"name": "宏包安装测试"},
                                 headers={"Content-Type": "application/zip"}, data=archive.getvalue())
    assert response.ok, response.text()
    project = response.json()["id"]
    base = origin + "/api/projects/" + project
    installs, builds = [], []

    def compile_paper(route):
        if route.request.method != "POST":
            return route.continue_()
        builds.append(route.request.post_data_json)
        if len(builds) == 3:
            return route.continue_()  # real compiler and PDF after repair
        route.fulfill(json={"ok": False, "target": "paper.tex", "dependencies": {
            "files": ["IEEEtran.cls", "IEEEtran.bst"], "unknown": [], "packages": ["ieeetran"],
            "engine": "pdflatex", "distribution": "texlive", "installId": str(len(builds)),
        }})

    def install(route):
        installs.append(route.request.post_data_json)
        if len(installs) == 1:
            return route.fulfill(status=502, json={"error": "镜像源不可用"})
        route.fulfill(json={"ok": True})

    page.route(base + "/compile", compile_paper)
    page.route(base + "/dependencies/install", install)
    page.goto(origin + "/editor.html?project=" + project)
    expect(page.locator("#source")).to_be_editable(timeout=30_000)
    compile_button = page.locator("#compile")
    repair = page.get_by_role("button", name="一键安装并重新编译")
    compile_button.click()
    expect(page.locator("#dependency-packages")).to_contain_text("ieeetran")
    repair.click()
    expect(page.locator("#dependency-status")).to_contain_text("镜像源不可用")
    expect(repair).to_be_hidden()
    assert len(builds) == 1
    compile_button.click()
    repair.click()
    expect(page.locator("#pdf-page .pdf-sheet").first).to_be_visible(timeout=90_000)
    expect(page.locator("#dependency-panel")).to_be_hidden()
    assert installs == [{"installId": "1"}, {"installId": "2"}]
    assert builds == [{"target": "paper.tex"}] * 3
    page.close()


if __name__ == "__main__":
    run_isolated(verify, None)

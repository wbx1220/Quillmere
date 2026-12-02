"""Read a three-page paper continuously in Edge and check the actual rendered sheets."""

import io
import zipfile

import pymupdf
from playwright.sync_api import expect

from project_home import run_isolated


def paper(pages):
    lines = [r"\documentclass{article}", r"\usepackage{xcolor}", r"\begin{document}"]
    for index, (text, color) in enumerate(pages):
        if index:
            lines.append(r"\newpage")
        lines += [r"\pagecolor[rgb]{" + color + "}", text]
    return "\n".join(lines + [r"\end{document}", ""])


def prepare(page, origin):
    entries = {
        "main.tex": [("FirstSheet", "1,.8,.8"), ("SecondSheet", ".8,1,.8"), ("ThirdSheet", ".8,.8,1")],
        "appendix.tex": [("AppendixSheet", "1,1,.8")],
    }
    content = io.BytesIO()
    with zipfile.ZipFile(content, "w") as archive:
        for path, pages in entries.items():
            archive.writestr(path, paper(pages))
    uploaded = page.request.post(origin + "/api/projects/import", params={"name": "连续预览测试"},
                                 headers={"Content-Type": "application/zip"}, data=content.getvalue())
    assert uploaded.ok, uploaded.text()
    project = uploaded.json()["id"]
    endpoint = f"{origin}/api/projects/{project}"
    colors = {}
    for path, pages in entries.items():
        result = page.request.post(endpoint + "/compile", data={"target": path}, timeout=120_000).json()
        assert result["ok"], result.get("log", result)
        pdf = page.request.get(origin + result["pdfUrl"])
        assert pdf.ok, pdf.status
        with pymupdf.open(stream=pdf.body(), filetype="pdf") as document:
            assert len(document) == len(pages)
            colors[path] = []
            for sheet, (label, _) in zip(document, pages):
                assert label in sheet.get_text()
                # The paper tint identifies the sheet independently of DOM labels or page numbers.
                colors[path].append(sheet.get_pixmap(clip=pymupdf.Rect(9, 9, 11, 11)).pixel(0, 0))
    return project, colors


def sheet(page, number):
    return page.locator(f'#pdf-page .pdf-sheet[data-page="{number}"]')


def check_sheet(page, number, total, color):
    expect(page.locator("#page-counter")).to_have_text(f"{number} / {total}")
    canvas = sheet(page, number).get_by_role("img", name=f"PDF 第 {number} 页", exact=True)
    expect(canvas).to_be_in_viewport()
    # A canvas can be attached before PDF.js finishes painting it.
    page.wait_for_function("""({number, color}) => {
        const canvas = document.querySelector('.pdf-sheet[data-page="' + number + '"] canvas');
        if (!canvas || canvas.width < 10 || canvas.height < 10) return false;
        const pixel = canvas.getContext('2d').getImageData(8, 8, 1, 1).data;
        return color.every((value, index) => Math.abs(value - pixel[index]) <= 3);
    }""", arg={"number": number, "color": color})
    return canvas


def wheel_to(page, number, offset=8):
    stage = page.locator("#pdf-stage")
    distance = sheet(page, number).evaluate("""(sheet, offset) => {
        const pane = document.querySelector('#pdf-stage').getBoundingClientRect();
        return Math.round(sheet.getBoundingClientRect().top - pane.top - offset);
    }""", offset)
    stage.hover()
    page.mouse.wheel(0, distance)


def verify(browser, origin, _screenshots):
    page = browser.new_page(viewport={"width": 1440, "height": 900}, device_scale_factor=1.5)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    project, colors = prepare(page, origin)
    page.goto(f"{origin}/editor.html?project={project}")
    sheets = page.locator("#pdf-page .pdf-sheet")
    expect(sheets).to_have_count(3, timeout=30_000)
    main = colors["main.tex"]
    check_sheet(page, 1, 3, main[0])
    expect(page.locator("#proof-target")).to_have_text("main.tex")
    expect(page.locator("#proof-pages")).to_have_text("共 3 页")
    expect(page.locator("#previous-page")).to_be_disabled()

    # At a page break the bottom of one sheet and the top of the next are both on screen.
    wheel_to(page, 2, offset=page.locator("#pdf-stage").bounding_box()["height"] / 2)
    expect(sheet(page, 2).locator("canvas")).to_be_in_viewport(ratio=0.1)
    expect(sheet(page, 1).locator("canvas")).to_be_in_viewport(ratio=0.1)
    wheel_to(page, 2)
    check_sheet(page, 2, 3, main[1])
    wheel_to(page, 3)
    check_sheet(page, 3, 3, main[2])
    expect(page.locator("#next-page")).to_be_disabled()

    page.locator("#previous-page").click()
    canvas = check_sheet(page, 2, 3, main[1])
    previous_width = canvas.bounding_box()["width"]
    page.locator("#zoom-in").click()
    page.wait_for_function("""oldWidth => document.querySelector('.pdf-sheet[data-page="2"] canvas')
        ?.getBoundingClientRect().width > oldWidth + 2""", arg=previous_width)
    check_sheet(page, 2, 3, main[1])
    page.locator("#next-page").click()
    check_sheet(page, 3, 3, main[2])
    page.locator("#previous-page").click()
    page.locator("#page-picker").click()
    destination = page.locator("#page-number")
    destination.fill("3")
    destination.press("Enter")
    check_sheet(page, 3, 3, main[2])

    page.locator('.tree-row.file[title="appendix.tex"]').click()
    expect(sheets).to_have_count(1)
    check_sheet(page, 1, 1, colors["appendix.tex"][0])
    expect(page.locator("#proof-target")).to_have_text("appendix.tex")
    expect(page.locator("#proof-pages")).to_have_text("共 1 页")
    expect(page.locator("#page-picker")).to_be_disabled()
    expect(page.locator("#next-page")).to_be_disabled()
    page.locator('.tree-row.file[title="main.tex"]').click()
    expect(sheets).to_have_count(3)
    wheel_to(page, 2)
    check_sheet(page, 2, 3, main[1])
    # A theme or layout can put the scrollbar on the outer workspace. Exercise
    # wheel input over the real preview instead of assigning the stage scrollTop.
    for theme in ("shadow", "rhine"):
        page.goto(f"{origin}/editor.html?project={project}&theme={theme}")
        expect(page.locator("html")).to_have_attribute("data-theme", theme)
        expect(sheets).to_have_count(3)
        check_sheet(page, 1, 3, main[0])
        wheel_to(page, 3)
        check_sheet(page, 3, 3, main[2])

    # Reopen in the editor-only mobile view before giving PDF.js a measurable pane.
    page.set_viewport_size({"width": 390, "height": 820})
    page.reload()
    page.locator('.mobile-tabs [data-view="preview"]').click()
    check_sheet(page, 1, 3, main[0])
    page.locator("#fit-page").click()
    wheel_to(page, 3)
    check_sheet(page, 3, 3, main[2])
    assert page.locator("#pdf-stage").evaluate("stage => stage.scrollTop > 0")
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    run_isolated(verify, None)
    print("Passed: continuous reading on desktop and mobile layouts, sheet contents, controls, zoom and PDF switching.")

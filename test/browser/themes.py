"""Check theme persistence, archive motion, and the editor round trip in Edge."""
import argparse
from pathlib import Path

from playwright.sync_api import expect

from project_home import run_isolated


PAPER = "有限采样下的信号重建"


def check_width(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), page.url


def capture(page, screenshots, name):
    if screenshots:
        page.screenshot(path=screenshots / name, animations="disabled")


def verify(browser, origin, screenshots):
    context = browser.new_context(color_scheme="light", locale="zh-CN",
                                  viewport={"width": 1440, "height": 900})
    try:
        long_title = "实验日志" * 30
        for title in ["扩散系数记录", long_title, "薄膜结构的热输运测量", "非平稳信号的频谱估计", PAPER]:
            response = context.request.post(origin + "/api/projects", data={"name": title})
            assert response.ok, response.status
        library = context.new_page()
        library.goto(origin)
        selector = library.get_by_role("combobox", name="界面主题")
        expect(selector).to_have_value("paper")
        selector.select_option("shadow")
        library.reload()
        expect(library.locator("html")).to_have_attribute("data-theme", "shadow")

        # Select a manuscript from the third theme, with a second tab listening
        # for changes even while the first tab navigates between library and editor.
        selector.select_option("rhine")
        library.reload()
        expect(selector).to_have_value("rhine")
        expect(library.locator(".rhine-specimen")).to_be_visible()
        expect(library.locator("#resume-project")).to_be_hidden()
        expect(library.get_by_role("table")).to_have_count(0)
        expect(library.get_by_role("heading", name="项目目录")).to_have_count(0)
        expect(library.locator("#rhine-plates .rhine-divider").first).to_be_attached()
        expect(library.locator("#rhine-plates .is-selected")).to_have_count(1)
        expect(library.locator("#rhine-title")).to_have_text(PAPER)
        capture(library, screenshots, "library.png")
        papers = library.locator("#rhine-plates .rhine-item")
        expect(papers).to_have_count(4)
        # A long title in the detail panel must not move the target under the mouse.
        papers.first.locator(".rhine-hit").hover()
        last_tab = papers.last.locator(".rhine-hit")
        original_y = last_tab.bounding_box()["y"]
        last_tab.hover()
        expect(library.locator("#rhine-title")).to_have_text(long_title)
        assert abs(last_tab.bounding_box()["y"] - original_y) < 1
        papers.nth(1).locator(".rhine-hit").hover()
        expect(library.locator("#rhine-title")).to_have_text("非平稳信号的频谱估计")
        expect(library.locator("#rhine-serial")).to_have_text("No. 002")
        papers.nth(2).focus()
        expect(library.locator("#rhine-title")).to_have_text("薄膜结构的热输运测量")
        expect(library.locator("#rhine-position")).to_have_text("3 / 6")
        papers.nth(2).press("End")
        expect(library.locator("#rhine-position")).to_have_text("6 / 6")
        expect(library.locator("#rhine-next")).to_be_disabled()
        library.locator("#rhine-prev").click()
        expect(library.locator("#rhine-position")).to_have_text("5 / 6")
        expect(library.locator("#rhine-main")).to_have_text("main.tex")
        expect(library.locator("#rhine-updated")).not_to_be_empty()
        library.locator("#rhine-manage .row-more").click()
        library.locator('#rhine-manage [data-action="rename"]').click()
        library.locator("#manage-name").fill("扩散系数手记")
        library.locator("#manage-submit").click()
        expect(library.locator("#rhine-title")).to_have_text("扩散系数手记")
        library.locator("#project-search").click()
        library.locator("#project-search").fill("未收录的论文")
        expect(library.locator("#rhine-detail")).to_be_hidden()
        expect(library.locator("#list-status")).to_have_text("没有匹配的项目。")
        expect(library.locator("#rhine-plates .is-selected")).to_have_count(0)
        library.locator("#project-search").fill("")
        expect(library.locator("#rhine-detail")).to_be_visible()
        library.locator("#template-library").click()
        expect(library.locator("#template-dialog")).to_be_visible()
        library.locator("#template-search").fill("ICML")
        expect(library.locator("#template-list li").first).to_contain_text("ICML")
        library.locator("#template-close").click()

        editor = context.new_page()
        editor.goto(origin)
        editor.locator("#project-search").fill(PAPER)
        editor.get_by_role("button", name=PAPER, exact=True).locator(".rhine-hit").click()
        expect(editor.locator("html")).to_have_attribute("data-theme", "rhine")
        source = editor.locator("#source")
        expect(source).to_be_editable()
        original = source.input_value()
        pdf = editor.get_by_role("img", name="PDF 第 1 页", exact=True)
        expect(pdf).to_be_visible(timeout=90_000)
        capture(editor, screenshots, "editor.png")
        editor.locator("#visual-mode").click()
        expect(editor.locator("#visual-editor")).to_be_visible()
        editor.locator("#source-mode").click()
        expect(source).to_have_value(original)

        editor.set_viewport_size({"width": 390, "height": 844})
        editor.locator('.mobile-tabs [data-view="files"]').click()
        expect(editor.locator(".files-pane")).to_be_visible()
        editor.locator('.tree-row[title="main.tex"]').click()
        expect(source).to_be_visible()
        editor.locator('.mobile-tabs [data-view="preview"]').click()
        expect(pdf).to_be_visible()
        check_width(editor)
        editor.set_viewport_size({"width": 1440, "height": 900})

        library.emulate_media(reduced_motion="reduce", color_scheme="dark")
        library.reload()
        expect(library.locator("html")).to_have_attribute("data-theme", "rhine")
        specimen = library.locator(".rhine-specimen")
        expect(specimen).to_be_visible()
        assert not specimen.evaluate("""element => element.getAnimations({subtree:true})
          .some(animation => animation.effect.getComputedTiming().activeDuration > 1)""")
        library.set_viewport_size({"width": 320, "height": 780})
        check_width(library)
        for button in ["#new-project", "#template-library", "#import-project"]:
            expect(library.locator(button)).to_be_in_viewport()
        capture(library, screenshots, "library-mobile.png")
        library.locator("#project-search").fill("热输运")
        expect(papers).to_have_count(1)
        expect(library.locator("#rhine-title")).to_have_text("薄膜结构的热输运测量")
        library.locator("#rhine-manage .row-more").click()
        library.locator('#rhine-manage [data-action="archive"]').click()
        library.locator("#manage-submit").click()
        expect(library.locator("#rhine-detail")).to_be_hidden()

        library.emulate_media(color_scheme="light")
        editor.get_by_role("combobox", name="界面主题").select_option("system")
        expect(library.locator("html")).to_have_attribute("data-theme", "paper")
        expect(selector).to_have_value("system")
        editor.emulate_media(color_scheme="dark", reduced_motion="reduce")
        expect(editor.locator("html")).to_have_attribute("data-theme", "shadow")
        editor.locator("#visual-mode").click()
        expect(editor.locator("#visual-editor")).to_be_visible()
        editor.locator("#source-mode").click()
        expect(source).to_have_value(original)

        editor.goto(origin + "/?state=archived&theme=paper")
        expect(editor).to_have_url(origin + "/?state=archived")
        expect(selector).to_have_value("paper")
        expect(editor.locator("html")).to_have_attribute("data-theme", "paper")
        editor.goto(origin + "/?state=archived&theme=rhine")
        expect(editor).to_have_url(origin + "/?state=archived")
        expect(selector).to_have_value("rhine")
        expect(editor.locator("#library-heading")).to_have_text("已归档")
        expect(editor.locator("#resume-project")).to_be_hidden()
        expect(editor.locator("#rhine-title")).to_have_text("薄膜结构的热输运测量")
        editor.locator("#rhine-manage .row-more").click()
        editor.locator('#rhine-manage [data-action="restore"]').click()
        expect(editor.locator("#rhine-detail")).to_be_hidden()
        expect(editor.locator("#list-status")).to_have_text("还没有已归档的项目。")
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--screenshots", type=Path)
    run_isolated(verify, parser.parse_args().screenshots)
    print("Passed: all themes, persistence, reduced motion, mobile layout, template search, and PDF/editor navigation.")

"""Check theme persistence and OS updates against the real editor and library."""
from playwright.sync_api import expect

from project_home import run_isolated


def verify(browser, origin, screenshots):
    context = browser.new_context(color_scheme="light", locale="zh-CN")
    try:
        library = context.new_page()
        library.goto(origin)
        selector = library.get_by_role("combobox", name="界面主题")
        expect(selector).to_have_value("paper")
        selector.select_option("shadow")
        library.reload()
        expect(library.locator("html")).to_have_attribute("data-theme", "shadow")

        editor = context.new_page()
        editor.goto(origin + "/editor.html?project=research-notes")
        source = editor.locator("#source")
        expect(source).to_be_editable()
        original = source.input_value()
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
    finally:
        context.close()


if __name__ == "__main__":
    run_isolated(verify, None)
    print("Passed: theme choice across reloads, tabs, OS appearance, editor modes and direct links.")

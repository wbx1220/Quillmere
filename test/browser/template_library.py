"""Exercise the template catalogue and actual server import with an isolated upstream fixture."""

import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

from project_home import ROOT


INDEX = "https://raw.githubusercontent.com/wbx1220/Quillmere/main/templates.json"
PACKAGE = "https://codeload.github.com/quillmere-tests/example/zip/refs/tags/v1"
TEMPLATE_ID = "fixture-conference-2026"
TITLE = "Fixture Conference 2026 · 匿名投稿"
MAIN = "author-kit/submission.tex"


def prepare(work):
    index = {"updatedAt": "2030-01-15", "templates": [{
        "id": TEMPLATE_ID, "title": TITLE, "aliases": ["FCF", "测试会议"],
        "publisher": "Fixture Society", "kind": "conference", "year": 2026,
        "stage": "匿名投稿", "version": "v1", "sourceUrl": "https://example.com/authors",
        "downloadUrl": PACKAGE, "format": "zip", "main": MAIN, "engine": "pdflatex",
    }]}
    main = r"""\documentclass{article}
\begin{document}
\input{sections/intro}
\end{document}
"""
    payload = {"main.tex": main.replace(r"\input{sections/intro}", "Wrong example."),
               MAIN: main, "author-kit/sections/intro.tex": "Template chosen correctly.\n",
               "author-kit/refs.bib": "@book{example,title={Example}}\n"}
    trace = work / "downloads"
    preload = work / "template-upstream.mjs"
    fflate = (ROOT / "node_modules/fflate/esm/index.mjs").as_uri()
    preload.write_text(f"""
import {{zipSync,strToU8}} from {json.dumps(fflate)};
import {{appendFileSync}} from 'node:fs';
const index = {json.dumps(index, ensure_ascii=False)};
const files = {json.dumps(payload, ensure_ascii=False)};
let packageRequests = 0;
globalThis.fetch = async url => {{
  const address = String(url);
  appendFileSync({json.dumps(str(trace))}, address + '\\n');
  if (address === {json.dumps(INDEX)}) return Response.json(index);
  if (address !== {json.dumps(PACKAGE)}) throw new Error('Unexpected upstream: ' + address);
  if (++packageRequests === 1) return new Response('Temporarily unavailable',{{status:503}});
  const bytes = zipSync(Object.fromEntries(Object.entries(files).map(([name,text]) => [name,strToU8(text)])));
  return new Response(bytes,{{headers:{{'Content-Type':'application/zip'}}}});
}};
""", encoding="utf-8")
    return preload, trace, main


def verify(page, origin, trace, main):
    page.goto(origin)
    button = page.get_by_role("button", name="模板库", exact=True)
    button.click()
    dialog = page.locator("#template-dialog")
    expect(dialog).to_be_visible()
    page.locator("#template-refresh").click()
    item = page.locator(f'[data-template-id="{TEMPLATE_ID}"]')
    expect(item).to_be_visible()
    assert PACKAGE not in trace.read_text(encoding="utf-8")

    search = page.locator("#template-search")
    search.fill("FCF 2026")
    page.locator("#template-kind").select_option("journal")
    expect(item).to_have_count(0)
    page.locator("#template-kind").select_option("conference")
    page.locator("#template-year").select_option("2026")
    expect(item).to_be_visible()
    assert "https://example.com/authors" in item.locator("a").evaluate_all("(links) => links.map(link => link.href)")

    use = item.get_by_role("button", name="使用模板", exact=True)
    use.click()
    expect(page.locator("#template-error")).to_be_visible()
    expect(dialog).to_be_visible()
    projects = page.request.get(origin + "/api/projects").json()["projects"]
    assert all(project["name"] != TITLE for project in projects)
    use.click()
    expect(page.locator("#project-name")).to_have_text(TITLE, timeout=30000)
    expect(page.locator("#active-filename")).to_have_attribute("title", MAIN)
    source = page.locator("#source")
    expect(source).to_be_editable()
    expect(source).to_have_value(main)
    expect(page.locator('.tree-row[title="author-kit/refs.bib"]')).to_be_visible()
    project_id = parse_qs(urlsplit(page.url).query)["project"][0]
    base = f"{origin}/api/projects/{project_id}"
    details = page.request.get(base).json()
    assert details["main"] == MAIN and details["engine"] == "pdflatex"
    assert details["template"]["id"] == TEMPLATE_ID and details["template"]["version"] == "v1"
    assert len(details["template"]["sha256"]) == 64
    assert trace.read_text(encoding="utf-8").splitlines().count(PACKAGE) == 2

    with page.expect_response(lambda res: res.url == base + "/compile" and res.request.method == "POST",
                              timeout=90000) as compiled:
        source.press("Control+Enter")
    result = compiled.value.json()
    assert result["ok"] and result["target"] == MAIN, result
    expect(page.get_by_role("img", name="PDF 第 1 页", exact=True)).to_be_visible(timeout=30000)


def main():
    with tempfile.TemporaryDirectory(prefix="quillmere-template-browser-") as directory:
        work = Path(directory)
        preload, trace, main_text = prepare(work)
        data = work / "data"
        env = {**os.environ, "PORT": "0", "LATEX_STUDIO_DATA": str(data)}
        with subprocess.Popen(["node", "--import", preload.as_uri(), "server.mjs"], cwd=ROOT, env=env,
                              stdout=subprocess.PIPE, encoding="utf-8") as service:
            try:
                url = re.search(r"http://127\.0\.0\.1:\d+", service.stdout.readline())
                assert url, "Local service failed to start"
                with sync_playwright() as playwright:
                    browser = playwright.chromium.launch(channel="msedge")
                    try:
                        verify(browser.new_page(), url.group(), trace, main_text)
                    finally:
                        browser.close()
                assert (data / "template-index.json").stat().st_size < 16_384
                assert not list(data.rglob("*.zip")), "Template archives must not be cached"
            finally:
                service.terminate()
    print("Passed: indexed search, on-demand import with retry, explicit entry, and real pdfLaTeX compilation.")


if __name__ == "__main__":
    main()

"""Package identical manuscripts and compare downloaded PDFs. See --help."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import sys
import unicodedata
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


HERE = Path(__file__).resolve().parent
CASES = {
    "journal-pdftex": (1, ["baseline [1]", "Figure 1", "Glasswing calibration"]),
    "thesis-xetex": (2, ["观测方法", "表 1", "第 1 节", "两组降水样本"]),
    "references-luatex": (1, ["Zorn [2]", "Alder [1]", "Section 1",
                              "Fernbridge catalogue methods", "Moonwell survey ledger"]),
    "gallery-biber": (1, ["Bibliographies with biber and biblatex", "Frank the Giant Bunny",
                         "August 27, 2014", "tempus [BS73]", "10.1086/260062",
                         "The pricing of options and corporate liabilities"]),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pack(output):
    output.mkdir(parents=True, exist_ok=True)
    records = {}
    for root in sorted((HERE / "fixtures").iterdir()):
        if not root.is_dir():
            continue
        name = root.name
        target = output / (name + ".zip")
        with ZipFile(target, "w") as archive:
            for file in sorted(root.rglob("*")):
                if file.is_file():
                    info = ZipInfo(file.relative_to(root).as_posix(), (2020, 1, 1, 0, 0, 0))
                    info.create_system = 3
                    info.external_attr = 0o100644 << 16
                    archive.writestr(info, file.read_bytes(), compress_type=ZIP_DEFLATED)
        records[name] = {"zip": str(target), "sha256": sha(target.read_bytes())}
    return records


def compact(text):
    normalized = unicodedata.normalize("NFKC", text).replace("\u00ad", "").casefold()
    return "".join(normalized.split())


def page_content(page):
    lines = []
    for block in page.get_text("dict", flags=0)["blocks"]:
        for line in block.get("lines", []):
            spans = line["spans"]
            text = "".join(span["text"] for span in spans)
            if text.strip():
                lines.append((text, line["bbox"], spans[0]["origin"][1]))
    return lines


def inspect(case, pdf, fitz):
    page_count, expected = CASES[case]
    with fitz.open(pdf) as document:
        lines = [page_content(page) for page in document]
        page_texts = ["".join(compact(line[0]) for line in page) for page in lines]
        text = "".join(page_texts)
        raw_texts = [page.get_text() for page in document]
        control_counts = [Counter(f"U+{ord(ch):04X}" for ch in raw
                                  if ord(ch) < 32 and ch not in "\t\n\v\f\r") for raw in raw_texts]
        font_types = []
        for page in document:
            by_type = {}
            for _, _, kind, name, *_ in page.get_fonts():
                by_type.setdefault(kind, set()).add(re.sub(r"^[A-Z]{6}\+", "", name))
            font_types.append({kind: sorted(names) for kind, names in sorted(by_type.items())})
        fonts = sorted({name for page in font_types for names in page.values() for name in names})
        images = [page.get_pixmap(dpi=96, colorspace=fitz.csGRAY, alpha=False)
                  for page in document]
        geometry = [[round(v, 2) for v in (page.rect.width, page.rect.height)] for page in document]
        checks = {phrase: compact(phrase) in text for phrase in expected}
        passed = len(document) == page_count and all(checks.values()) and "??" not in text
        facts = {"path": str(pdf), "pdf_sha256": sha(pdf.read_bytes()),
                 "expected_pages": page_count, "page_sizes_pt": geometry,
                 "fonts": fonts, "font_types_by_page": font_types, "markers": checks,
                 "markers_passed": sum(checks.values()), "markers_expected": len(checks),
                 "unexpected_c0_controls_by_page": control_counts,
                 "line_count_by_page": [len(page) for page in lines],
                 "unresolved_question_marks": "??" in text, "sample_checks_passed": passed,
                 "raw_page_text_sha256": [sha(raw.encode("utf-8")) for raw in raw_texts],
                 "page_text_sha256": [sha(value.encode("utf-8")) for value in page_texts],
                 "page_raster_sha256_96dpi": [sha(image.samples) for image in images]}
        return facts, lines, images


def differences(left, right):
    a, left_lines, left_images = left
    b, right_lines, right_images = right
    # Legacy same_line_breaks compares normalized per-line strings, including
    # glyph extraction differences. Compare geometry separately from the text.
    same_breaks = [[compact(line[0]) for line in page] for page in left_lines] == [
        [compact(line[0]) for line in page] for page in right_lines]
    same_raw_lines = [[line[0] for line in page] for page in left_lines] == [
        [line[0] for line in page] for page in right_lines]
    same_line_counts = a["line_count_by_page"] == b["line_count_by_page"]
    baseline_deltas = None
    if len(left_lines) == len(right_lines):
        baseline_deltas = [
            max((abs(l[2] - r[2]) for l, r in zip(lp, rp)), default=0.0)
            if len(lp) == len(rp) else None
            for lp, rp in zip(left_lines, right_lines)]
    shift = None
    if same_breaks:
        shift = max((abs(x - y) for lp, rp in zip(left_lines, right_lines)
                     for (_, lb, _), (_, rb, _) in zip(lp, rp) for x, y in zip(lb, rb)), default=0)
    pixel_changes = []
    if len(left_images) == len(right_images):
        for x, y in zip(left_images, right_images):
            if (x.width, x.height) != (y.width, y.height):
                pixel_changes.append(None)
                continue
            changed = sum(i != j for i, j in zip(x.samples, y.samples))
            pixel_changes.append(round(changed / (x.width * x.height) * 100, 5))
    return {"reference": a["path"], "candidate": b["path"],
            "same_page_geometry": a["page_sizes_pt"] == b["page_sizes_pt"],
            "same_fonts": a["fonts"] == b["fonts"],
            "same_raw_text_by_page": a["raw_page_text_sha256"] == b["raw_page_text_sha256"],
            "same_text_by_page": a["page_text_sha256"] == b["page_text_sha256"],
            "same_raw_line_text": same_raw_lines, "same_line_counts_by_page": same_line_counts,
            "same_line_baseline_y": same_line_counts and all(delta == 0 for delta in baseline_deltas),
            "max_line_baseline_y_delta_pt_by_page": baseline_deltas,
            "same_line_breaks": same_breaks,
            "max_line_bbox_delta_pt": round(shift, 3) if shift is not None else None,
            "changed_grayscale_pixels_percent_by_page": pixel_changes,
            "same_raster_96dpi": a["page_raster_sha256_96dpi"] == b["page_raster_sha256_96dpi"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    zipped = commands.add_parser("pack", help="build deterministic, source-only ZIPs")
    zipped.add_argument("--output", type=Path, default=HERE / "archives")
    compared = commands.add_parser("compare", help="inspect PDFs and compare each to the first")
    compared.add_argument("case", choices=CASES)
    compared.add_argument("pdfs", nargs="+", type=Path, help="reference first, then candidate PDFs")
    args = parser.parse_args()
    if args.command == "pack":
        result = pack(args.output)
    else:
        try:
            import pymupdf as fitz
        except ImportError:
            parser.error("PDF comparison requires PyMuPDF (the pack command uses standard Python only).")
        inspected = [inspect(args.case, pdf, fitz) for pdf in args.pdfs]
        result = {"case": args.case, "pymupdf": fitz.VersionBind,
                  "documents": [facts for facts, _, _ in inspected],
                  "comparisons": [differences(inspected[0], candidate) for candidate in inspected[1:]]}
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

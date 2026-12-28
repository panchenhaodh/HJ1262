"""Convert the three approved blank lab sheets to self-contained vector stationery."""
from pathlib import Path
from xml.etree import ElementTree
import fitz

ROOT = Path(__file__).resolve().parents[1]
for code in ("JL071", "JL072", "JL074"):
    with fitz.open(ROOT / "tmp" / "pdfs" / (code + ".pdf")) as pdf:
        if len(pdf) != 1 or pdf.is_form_pdf:
            raise ValueError("Expected a one-page static original")
        p = pdf[0]
        if code == "JL071":
            # The first participant cell contains a preprinted example name.
            # Remove text only, preserving all table rules and the source file.
            p.add_redact_annot(fitz.Rect(73, 192, 104, 205), fill=False)
            p.apply_redactions(images=0, graphics=0)
            if p.get_textbox(fitz.Rect(73, 192, 104, 205)).strip():
                raise ValueError("Unexpected prefilled content in JL071")
        svg = p.get_svg_image(text_as_path=True)
        root = ElementTree.fromstring(svg)
        for tag in root.iter():
            if tag.tag.split('}')[-1] not in ('svg','g','use','defs','path','clipPath','rect'):
                raise ValueError(tag.tag)
            for attr,value in tag.attrib.items():
                if attr.endswith("href") and not value.startswith("#"):
                    raise ValueError("External reference")
        (ROOT / "public" / (code + ".svg")).write_text(svg,encoding="utf-8")
        print(code,root.get("viewBox"))

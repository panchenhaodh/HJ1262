"""Generate and verify a self-contained A4 sheet for the six LAN simulator seats."""

import re
from pathlib import Path
from xml.etree import ElementTree

import cv2
import numpy as np


ORIGIN = "http://192.168.42.23:18080"
OUTPUT = Path(__file__).resolve().parents[1] / "dist" / "内网工位卡.html"
HEADER = """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>嗅辨工位卡 · HJ 1262 内网联调</title>
<style>
@page{size:A4 portrait;margin:11mm}
*{box-sizing:border-box}
body{margin:0;background:#ecf2ef;color:#123d34;font:10.5pt/1.5 "PingFang SC","Microsoft YaHei",sans-serif}
main{width:min(100%,210mm);margin:6mm auto;background:white;padding:11mm;box-shadow:0 1mm 6mm #16382b13}
header{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:2mm}
h1,p{margin:0}
h1{font-size:20pt;line-height:1.25;letter-spacing:.04em}
h1 small{margin-left:3mm;color:#49766b;font:500 10pt/1.3 Arial,sans-serif;letter-spacing:.03em}
header b{padding:1mm 3mm;border:.3mm solid #7ca89c;border-radius:2mm;font-size:10pt;color:#006458}
p{margin:3mm 0;color:#304e47}
nav{display:grid;grid-template-columns:max-content 1fr;gap:1mm 4mm;font-size:10pt;padding:2.8mm 0;border-block:.3mm solid #9dbdb3}
a{color:#006759;text-underline-offset:.8mm}
nav a{align-self:center}
code{font:500 9.4pt/1.35 Consolas,"Liberation Mono",monospace;overflow-wrap:anywhere}
section{margin-top:5mm;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4mm}
.card{display:grid;grid-template-rows:1fr auto;min-width:0;height:71mm;padding:2.5mm 4mm 3.5mm;border:.35mm solid #8eb2a9;
      color:inherit;text-decoration:none;border-radius:3mm;break-inside:avoid}
.content{display:flex;justify-content:space-between;align-items:center;gap:1.5mm}
.info{display:grid;justify-items:center;flex:1;gap:1.5mm;white-space:nowrap;font-size:12pt;letter-spacing:.08em}
strong{font:700 46pt/1 Arial,sans-serif;color:#006759;letter-spacing:-.04em;font-variant-numeric:tabular-nums}
.scan{font-size:9pt;color:#41665c;letter-spacing:.12em}
svg{display:block;width:56%;max-width:47mm;height:auto;aspect-ratio:1;background:white}
.card code{border-top:.25mm solid #c5d9d3;text-align:center;padding-top:2.6mm;color:#255449}
@media screen and (max-width:710px){
  main{margin:0;padding:4mm}
  nav{grid-template-columns:1fr}
  nav a{margin-bottom:1mm}
  section{grid-template-columns:1fr}
}
@media screen{
  .card:hover,.card:focus-visible{background:#f4faf8;border-color:#006759}
  a:focus-visible{outline:2px solid #097c6b;outline-offset:2px}
}
@media print{
  body{background:white}
  main{width:100%;margin:0;padding:0;box-shadow:none}
}
</style>
</head>
<body>
<main>
<header><h1>嗅辨工位卡<small>HJ 1262—2022</small></h1><b>免登录 · 仅供模拟</b></header>
<p>请接入实验室 Wi-Fi，与服务器保持在 192.168.42.x 同一网段。核对工位号后扫码，请勿录入真实数据。</p>
<nav aria-label="判定师入口">
<b>判定师工作台</b><a href="{origin}/admin/"><code>{origin}/admin/</code></a>
<b>六工位联调</b><a href="{origin}/admin/#stations"><code>{origin}/admin/#stations</code></a>
</nav>
<section aria-label="六个嗅辨工位">
"""
FOOTER = """</section>
</main>
</body>
</html>
"""


def qr_svg(address):
    options = cv2.QRCodeEncoder_Params()
    options.correction_level = cv2.QRCodeEncoder_CORRECT_LEVEL_Q
    bits = cv2.QRCodeEncoder_create(options).encode(address) == 0
    # Normalize the encoder's margins to a four-module white zone on all sides.
    y, x = np.nonzero(bits)
    bits = np.pad(bits[y.min():y.max() + 1, x.min():x.max() + 1], 4)
    size = len(bits)
    # Group adjacent dark modules per row for compact, resolution-independent SVG.
    commands = []
    for row, line in enumerate(bits):
        edges = np.flatnonzero(np.diff(np.r_[False, line, False]))
        for left, right in edges.reshape(-1, 2):
            commands.append(f"M{left} {row}h{right-left}v1H{left}z")
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" '
            'shape-rendering="crispEdges" aria-hidden="true">'
            f'<path fill="#102f29" d="{"".join(commands)}"/></svg>')


def verify(html, expected):
    # Decode the serialized paths to catch mistakes in both the encoder and the SVG.
    links = re.findall(r'href="([^"]+)"', html)
    symbols = re.findall(r'<svg .*?</svg>', html)
    if links != [ORIGIN + '/admin/', ORIGIN + '/admin/#stations', *expected] or len(symbols) != 6:
        raise ValueError("Unexpected links or number of station codes")
    detector = cv2.QRCodeDetector()
    for symbol, address in zip(symbols, expected):
        root = ElementTree.fromstring(symbol)
        size = int(root.attrib["viewBox"].split()[-1])
        modules = np.full((size, size), 255, dtype=np.uint8)
        for x, y, width in re.findall(r"M(\d+) (\d+)h(\d+)v1H\d+z", root[0].attrib["d"]):
            modules[int(y), int(x):int(x) + int(width)] = 0
        decoded, _, _ = detector.detectAndDecode(modules.repeat(10, 0).repeat(10, 1))
        if decoded != address:
            raise ValueError(f"QR verification failed for {address}")
        print(f"OK  {decoded}")


def main():
    urls = [f"{ORIGIN}/seat/{number}/" for number in range(1, 7)]
    cards = []
    for number, address in enumerate(urls, start=1):
        cards.append(f'''<a class="card" href="{address}" aria-label="进入 {number:02} 号嗅辨工位">
<div class="content"><div class="info"><b>嗅辨工位</b><strong>{number:02}</strong><span class="scan">扫码进入</span></div>
{qr_svg(address)}</div>
<code>{address}</code>
</a>
''')
    html = HEADER.replace("{origin}", ORIGIN) + "".join(cards) + FOOTER
    verify(html, urls)
    OUTPUT.write_text(html, encoding="utf-8")


if __name__ == "__main__":
    main()

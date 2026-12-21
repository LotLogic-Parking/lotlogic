"""Builds the "You have been immobilized" boot notice. Units: 100 = 1 inch. Run: python3 build.py"""
import subprocess, pathlib, json
from PIL import ImageFont
from pypdf import PdfReader, PdfWriter
from pypdf.generic import RectangleObject
H = pathlib.Path(__file__).resolve().parent
RED, INK = "#B4232D", "#0B0D10"
F = "/usr/share/fonts/truetype/liberation/LiberationSans-%s.ttf"
def line(t, y, w=None, size=None, style="Bold", fill=INK):
    if w:
        size = w / ImageFont.truetype(F % style, 1000).getlength(t) * 1000
    a = ' font-weight="700"' * ("Bold" in style) + ' font-style="italic"' * ("Italic" in style)
    return f'<text x="200" y="{y}" font-size="{size:.2f}" fill="{fill}"{a}>{t}</text>'
# Both headlines: the original wording, and "your vehicle" to match the Spanish.
ORIGINAL = line("YOU HAVE BEEN",129,size=39.5,fill="#fff") + line("IMMOBILIZED",171,size=39.5,fill="#fff")
VEHICLE = line("YOUR VEHICLE HAS",128,size=34.5,fill="#fff") + line("BEEN IMMOBILIZED",168,size=34.5,fill="#fff")
ART = f'''<rect x="-12.5" y="-12.5" width="425" height="625" fill="#fff"/>
<g transform="translate(17.8 18) scale(1.08)"><g fill="{INK}"><path d="M2 8h8v30h18v8H2z"/><path d="M36 2h26v34h-8V10H36z"/>
<path d="M14 24c4.6-6.4 10.6-9.6 18-9.6s13.4 3.2 18 9.6c-4.6 6.4-10.6 9.6-18 9.6S18.6 30.4 14 24z"/></g>
<circle cx="32" cy="24" r="7" fill="#fff"/><circle cx="32" cy="24" r="5.4" fill="{RED}"/><circle cx="30.2" cy="22.4" r="1.8" fill="#fff"/></g>
<g font-family="Liberation Sans, Helvetica, Arial, sans-serif" text-anchor="middle">
<rect x="18" y="82" width="364" height="140" rx="9" fill="{RED}"/>
@HEADLINE@
{line("SU VEHÍCULO HA SIDO INMOVILIZADO",203,w=326,style="Regular",fill="#fff")}
{line("Pay to remove the immobilization device",265,w=360)}
{line("Pague para retirar el dispositivo de inmovilización",290,w=360,style="Italic")}
{line("Call for removal or assistance",348,w=350)}
{line("Llame para retirarlo o para pedir ayuda",378,w=360,style="Italic")}
{line("(877) 648-8150",452,w=358)}
<rect x="19" y="493" width="362" height="88" rx="9" fill="none" stroke="{RED}" stroke-width="2"/>
{line("WARNING: Moving your vehicle while",520,size=18.6,fill=RED)}
{line("immobilized will damage your vehicle.",541,size=18.6,fill=RED)}
{line("AVISO: Mover su vehículo inmovilizado lo dañará.",566,w=342,style="BoldItalic",fill=RED)}
</g>'''
def svg(vb, w, h, body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" width="{w}in" height="{h}in">{body}</svg>'
jobs = []
for suffix, headline in [("", ORIGINAL), ("-your-vehicle", VEHICLE)]:
    art = ART.replace("@HEADLINE@", headline)
    single = svg("-12.5 -12.5 425 625", 4.25, 6.25, art)
    # Letter sheet: two upright, one on its side. Crop ticks sit in the margins only.
    clip = '<clipPath id="c"><rect width="400" height="600"/></clipPath>'
    use = lambda t: f'<g transform="{t}"><g clip-path="url(#c)">{art}</g></g>'
    ticks = "".join(f'<path d="{d}" stroke="#000" stroke-width=".5"/>' for d in
        ["M25 28v17","M425 28v17","M825 28v17","M25 1055v17","M625 1055v17","M3 50h17","M830 50h17","M3 650h17","M830 650h17","M3 1050h17","M630 1050h17"])
    sheet = svg("0 0 850 1100", 8.5, 11, clip + use("translate(25 50)") + use("translate(425 50)") + use("translate(25 1050) rotate(-90)")
        + '<path d="M425 50V650M25 650H825M625 650V1050" stroke="#999" stroke-width=".5" stroke-dasharray="4 4"/>' + ticks)
    for n, s, w, h in [("boot-notice-4x6-bleed" + suffix, single, 4.25, 6.25), ("boot-notice-letter-3up" + suffix, sheet, 8.5, 11)]:
        jobs.append(dict(n=str(H / n), w=w, h=h, html=f'<style>@page{{size:{w}in {h}in;margin:0}}body{{margin:0}}svg{{display:block}}</style>{s}'))
js = '''const{chromium}=require('playwright');(async()=>{const b=await chromium.launch();for(const j of JSON.parse(require('fs').readFileSync(0))){
const p=await b.newPage();await p.setContent(j.html);await p.pdf({path:j.n+'.pdf',width:j.w+'in',height:j.h+'in',printBackground:true,pageRanges:'1'})}await b.close()})()'''
subprocess.run(["node", "-e", js], input=json.dumps(jobs), text=True, check=True)
for suffix in ["", "-your-vehicle"]:
    p = H / f"boot-notice-4x6-bleed{suffix}.pdf"
    w = PdfWriter(clone_from=PdfReader(p)); w.pages[0].trimbox = RectangleObject((9, 9, 297, 441)); w.write(p)

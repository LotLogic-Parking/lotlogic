"""Builds the boot notice and the parking warning notice. 3.5 x 5 in, four to a letter sheet.
Art is drawn 400 units wide and scaled to 3.5 in. Run: python3 build.py"""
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
ORIGINAL = line("YOU HAVE BEEN",123,size=39.5,fill="#fff") + line("IMMOBILIZED",165,size=39.5,fill="#fff")
VEHICLE = line("YOUR VEHICLE HAS",122,size=34.5,fill="#fff") + line("BEEN IMMOBILIZED",162,size=34.5,fill="#fff")
ART = f'''<rect x="-15" y="-15" width="430" height="602" fill="#fff"/>
<g transform="translate(17.8 18) scale(1.08)"><g fill="{INK}"><path d="M2 8h8v30h18v8H2z"/><path d="M36 2h26v34h-8V10H36z"/>
<path d="M14 24c4.6-6.4 10.6-9.6 18-9.6s13.4 3.2 18 9.6c-4.6 6.4-10.6 9.6-18 9.6S18.6 30.4 14 24z"/></g>
<circle cx="32" cy="24" r="7" fill="#fff"/><circle cx="32" cy="24" r="5.4" fill="{RED}"/><circle cx="30.2" cy="22.4" r="1.8" fill="#fff"/></g>
<g font-family="Liberation Sans, Helvetica, Arial, sans-serif" text-anchor="middle">
<rect x="18" y="76" width="364" height="140" rx="9" fill="{RED}"/>
@HEADLINE@
{line("SU VEHÍCULO HA SIDO INMOVILIZADO",197,w=326,style="Regular",fill="#fff")}
{line("Pay to remove the immobilization device",253,w=360)}
{line("Pague para retirar el dispositivo de inmovilización",278,w=360,style="Italic")}
{line("Call for removal or assistance",330,w=350)}
{line("Llame para retirarlo o para pedir ayuda",360,w=360,style="Italic")}
{line("(877) 648-8150",429,w=358)}
<rect x="19" y="465" width="362" height="88" rx="9" fill="none" stroke="{RED}" stroke-width="2"/>
{line("WARNING: Moving your vehicle while",492,size=18.6,fill=RED)}
{line("immobilized will damage your vehicle.",513,size=18.6,fill=RED)}
{line("AVISO: Mover su vehículo inmovilizado lo dañará.",538,w=342,style="BoldItalic",fill=RED)}
</g>'''
# The warning notice: no boot on the car. Amber, so it is never mistaken for the red boot notice.
AMBER = "#F9B500"
WARNING = ART[:ART.index('<rect x="18"')] + f'''<rect x="18" y="76" width="364" height="140" rx="9" fill="{AMBER}"/>
{line("PARKING",123,size=43)}
{line("WARNING",167,size=43)}
{line("ADVERTENCIA DE ESTACIONAMIENTO",198,w=326,style="Regular")}
{line("Get a parking pass or move your vehicle",253,w=360)}
{line("Obtenga un pase o mueva su vehículo",278,size=18.6,style="Italic")}
{line("Questions? Call us",330,size=25.5)}
{line("¿Preguntas? Llámenos",360,size=21,style="Italic")}
{line("(877) 648-8150",429,w=358)}
<rect x="19" y="465" width="362" height="88" rx="9" fill="none" stroke="{INK}" stroke-width="2"/>
{line("Next time, your vehicle may be",486,size=18.6)}
{line("immobilized at your expense.",506,size=18.6)}
{line("La próxima vez, su vehículo podría",526,size=15.5,style="BoldItalic")}
{line("ser inmovilizado a su costo.",543,size=15.5,style="BoldItalic")}
</g>'''
def svg(vb, w, h, body):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" width="{w}in" height="{h}in">{body}</svg>'
jobs = []
for name, suffix, art in [("boot-notice", "", ART.replace("@HEADLINE@", ORIGINAL)),
                          ("boot-notice", "-your-vehicle", ART.replace("@HEADLINE@", VEHICLE)),
                          ("warning-notice", "", WARNING)]:
    scaled = f'<g transform="scale(.875)">{art}</g>'
    single = svg("-12.5 -12.5 375 525", 3.75, 5.25, scaled)
    # Letter sheet, 100 units = 1 in: 2 x 2, margins .75 in and .5 in. Cut lines run edge to edge.
    clip = '<clipPath id="c"><rect width="350" height="500"/></clipPath>'
    cards = "".join(f'<g transform="translate({x} {y})"><g clip-path="url(#c)">{scaled}</g></g>' for x in (75, 425) for y in (50, 550))
    cuts = "".join(f"M{x} 0V1100" for x in (75, 425, 775)) + "".join(f"M0 {y}H850" for y in (50, 550, 1050))
    sheet = svg("0 0 850 1100", 8.5, 11, clip + cards + f'<path d="{cuts}" stroke="#777" stroke-width=".6"/>')
    for n, s, w, h in [(name + "-3.5x5-bleed" + suffix, single, 3.75, 5.25), (name + "-letter-4up" + suffix, sheet, 8.5, 11)]:
        jobs.append(dict(n=str(H / n), w=w, h=h, html=f'<style>@page{{size:{w}in {h}in;margin:0}}body{{margin:0}}svg{{display:block}}</style>{s}'))
js = '''const{chromium}=require('playwright');(async()=>{const b=await chromium.launch();for(const j of JSON.parse(require('fs').readFileSync(0))){
const p=await b.newPage();await p.setContent(j.html);await p.pdf({path:j.n+'.pdf',width:j.w+'in',height:j.h+'in',printBackground:true,pageRanges:'1'})}await b.close()})()'''
subprocess.run(["node", "-e", js], input=json.dumps(jobs), text=True, check=True)
for p in H.glob("*-3.5x5-bleed*.pdf"):
    w = PdfWriter(clone_from=PdfReader(p)); w.pages[0].trimbox = RectangleObject((9, 9, 261, 369)); w.write(p)

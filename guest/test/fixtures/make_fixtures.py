# Regenerate: python3 -I guest/test/fixtures/make_fixtures.py guest/test/fixtures  (then: qpdf --encrypt user owner 256 -- text-invoice.pdf encrypted.pdf)
# Synthetic, invented test documents with known text and amounts. No real data.
import io, os, sys
from reportlab.lib.pagesizes import letter
from reportlab.pdfgen import canvas
from reportlab.lib.utils import ImageReader
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import openpyxl

out = sys.argv[1]; os.makedirs(out, exist_ok=True)
F = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FB = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"

def text_page(c, lines, title):
    c.setFont("Helvetica-Bold", 18); c.drawString(72, 720, title)
    c.setFont("Helvetica", 12)
    y = 690
    for l in lines:
        c.drawString(72, y, l); y -= 20
    c.showPage()

def scan_image(lines, title, w=1275, h=1650, noise=True):
    # 150 dpi letter page, rendered as a photo-like scan.
    im = Image.new("L", (w, h), 250)
    d = ImageDraw.Draw(im)
    d.text((150, 150), title, font=ImageFont.truetype(FB, 40), fill=20)
    f = ImageFont.truetype(F, 30)
    y = 240
    for l in lines:
        d.text((150, y), l, font=f, fill=25); y += 52
    im = im.rotate(0.6, fillcolor=250, resample=Image.BICUBIC)
    if noise: im = im.filter(ImageFilter.GaussianBlur(0.6))
    return im

def image_page(c, im):
    buf = io.BytesIO(); im.save(buf, "PNG"); buf.seek(0)
    c.drawImage(ImageReader(buf), 0, 0, width=612, height=792); c.showPage()

# 1. Selectable-text PDF, 2 pages.
c = canvas.Canvas(f"{out}/text-invoice.pdf", pagesize=letter)
text_page(c, ["Invoice number: INV-2041", "Invoice date: 2026-11-02", "Bill to: Example Bakery LLC",
              "Flour, 40 bags: $1,120.00", "Delivery fee: $114.56", "Subtotal: $1,234.56"], "Riverside Supply Co. (synthetic)")
text_page(c, ["Sales tax: $98.76", "Invoice total: $1,333.32", "Payment due: 2026-12-02"], "Page 2 - Totals")
c.save()

# 2. Fully scanned PDF, 2 image-only pages.
c = canvas.Canvas(f"{out}/scanned-statement.pdf", pagesize=letter)
image_page(c, scan_image(["Account statement (synthetic)", "Statement period: October 2026", "Opening balance: $2,500.00", "Deposits: $3,100.00"], "Lakeview Credit Union"))
image_page(c, scan_image(["Withdrawals: $1,278.91", "Balance due: $4,321.09", "Thank you for banking with us"], "Page 2 - Summary"))
c.save()

# 3. Mixed PDF: page 1 text layer, page 2 image only.
c = canvas.Canvas(f"{out}/mixed-report.pdf", pagesize=letter)
text_page(c, ["Quarterly expense report (synthetic)", "Travel: $640.25", "Meals: $212.80"], "Harbor Design Studio")
image_page(c, scan_image(["Office supplies: $389.40", "Report total: $1,242.45"], "Page 2 - Scanned receipts"))
c.save()

# 4. Receipt photo (PNG) and a JPEG copy.
r = Image.new("L", (700, 900), 245); d = ImageDraw.Draw(r)
d.text((60, 50), "CORNER MARKET", font=ImageFont.truetype(FB, 44), fill=15)
fr = ImageFont.truetype(F, 32); y = 150
for l in ["Receipt #5521 (synthetic)", "Apples        4.20", "Bread         3.85", "Coffee       12.40", "Tax           3.00", "TOTAL        23.45"]:
    d.text((60, y), l, font=fr, fill=20); y += 60
r = r.rotate(-1.0, fillcolor=245, resample=Image.BICUBIC).filter(ImageFilter.GaussianBlur(0.5))
r.save(f"{out}/receipt.png"); r.convert("RGB").save(f"{out}/receipt.jpg", quality=88)

# 5. CSV bank export.
open(f"{out}/bank-export.csv", "w").write("Date,Description,Amount,Balance\n2026-10-01,Opening balance,,9000.00\n2026-10-05,Payroll,3120.00,12120.00\n2026-10-09,Rent,-1850.00,10270.00\n2026-10-31,Closing balance,,10270.00\n")

# 6. XLSX with three sheets.
wb = openpyxl.Workbook(); s = wb.active; s.title = "Summary"
s.append(["Item", "Amount"]); s.append(["Total revenue", 128450.75]); s.append(["Total expenses", 103220.40]); s.append(["Net income", 25230.35])
i = wb.create_sheet("Income"); i.append(["Month", "Revenue"]); [i.append(r) for r in [["July", 42160.20], ["August", 42510.55], ["September", 43780.00]]]
e = wb.create_sheet("Expenses"); e.append(["Category", "Amount"]); [e.append(r) for r in [["Rent", 19500.00], ["Payroll", 55550.00], ["Supplies", 28170.40]]]
wb.save(f"{out}/pnl-workbook.xlsx")

# 7. Bad inputs.
open(f"{out}/not-a-pdf.pdf", "wb").write(b"This is plain text pretending to be a PDF.\n")
open(f"{out}/truncated.pdf", "wb").write(open(f"{out}/text-invoice.pdf", "rb").read()[:600])
# Blank, low-quality scan: nearly empty page.
c = canvas.Canvas(f"{out}/blank-scan.pdf", pagesize=letter)
image_page(c, Image.new("L", (400, 520), 252)); c.save()
print("ok")

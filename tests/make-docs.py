from pathlib import Path
from shutil import copy2
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
SHOTS = DOCS / "screenshots"
SHOTS.mkdir(parents=True, exist_ok=True)

ref = Image.open(ROOT / "reference" / "ui-reference.png").convert("RGB")
ours = Image.open(ROOT / "tests" / "screenshots" / "01-empty.png").convert("RGB")

header_h = 46
gap = 18
pad = 16
W = pad + ref.width + gap + ours.width + pad
H = header_h + max(ref.height, ours.height) + pad
bg = (246, 246, 249)
canvas = Image.new("RGB", (W, H), bg)

font_path = Path(r"C:\Windows\Fonts\msyh.ttc")
try:
    title_font = ImageFont.truetype(str(font_path), 17)
    small_font = ImageFont.truetype(str(font_path), 12)
except Exception:
    title_font = ImageFont.load_default()
    small_font = ImageFont.load_default()

draw = ImageDraw.Draw(canvas)


def paste_with_border(img, x, y, border=(224, 224, 232)):
    draw.rectangle((x - 1, y - 1, x + img.width, y + img.height), fill=border)
    canvas.paste(img, (x, y))


left_x = pad
right_x = pad + ref.width + gap
paste_with_border(ref, left_x, header_h)
paste_with_border(ours, right_x, header_h)

draw.text((left_x + 2, 11), "早期布局参考（含原插件广告位）", fill=(28, 28, 40), font=title_font)
draw.text((right_x + 2, 11), "DS解题 0.4 · 无广告空状态 · Edge 390×1250", fill=(28, 28, 40), font=title_font)
draw.text((left_x + ref.width - 122, 17), "403×1266", fill=(128, 128, 142), font=small_font)
canvas.save(DOCS / "ui-comparison.png", optimize=True)

for name in [
    "01-empty.png",
    "02-streaming.png",
    "03-answer.png",
    "05-login-required.png",
    "06-error.png",
    "07-stopped.png",
    "08-settings.png",
    "10-real-login.png",
    "11-sanitized-answer.png",
    "12-new-chat.png",
    "13-help.png",
    "15-late-code.png",
    "20-question-page-original.png",
    "21-selection-overlay.png",
    "22-selection-dragging.png",
    "23-screenshot-answer.png",
    "24-local-image-answer.png",
]:
    src = ROOT / "tests" / "screenshots" / name
    if src.exists():
        copy2(src, SHOTS / name)

print("docs generated:", DOCS)

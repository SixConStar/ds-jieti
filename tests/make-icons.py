from pathlib import Path
import math
from PIL import Image, ImageDraw, ImageFont

OUT = Path("extension/icons")
OUT.mkdir(parents=True, exist_ok=True)

S = 512
K = S / 36.0

# Gradient rounded-square background (blue -> violet)
grad = Image.new("RGB", (S, S))
gp = grad.load()
for y in range(S):
    for x in range(S):
        t = max(0.0, min(1.0, (x + y) / (2 * S)))
        gp[x, y] = (
            int(74 + (119 - 74) * t),
            int(125 + (89 - 125) * t),
            int(255 + (255 - 255) * t),
        )

mask = Image.new("L", (S, S), 0)
md = ImageDraw.Draw(mask)
md.rounded_rectangle((2 * K, 2 * K, 34 * K, 34 * K), radius=10 * K, fill=255)

icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
icon.paste(grad, (0, 0), mask)
d = ImageDraw.Draw(icon)

# White DS monogram
font_path = "C:/Windows/Fonts/segoeuib.ttf"
font = ImageFont.truetype(font_path, 208)
d.text((236, 278), "DS", font=font, fill=(255, 255, 255, 255), anchor="mm", spacing=0)

# Warm orange spark at the top-right
cx, cy = 29.1 * K, 7.65 * K
outer, inner = 2.9 * K, 1.15 * K
star = []
for i in range(8):
    angle = -math.pi / 2 + i * math.pi / 4
    radius = outer if i % 2 == 0 else inner
    star.append((cx + radius * math.cos(angle), cy + radius * math.sin(angle)))
d.polygon(star, fill=(255, 176, 103, 255))

for size in (16, 32, 48, 128):
    small = icon.resize((size, size), Image.LANCZOS)
    small.save(OUT / f"icon{size}.png")
print("icons written:", sorted(p.name for p in OUT.glob("*.png")))

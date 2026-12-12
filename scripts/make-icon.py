"""Genera build/icon.ico (256px e tutte le taglie Windows) per OrganizzaFoto."""
import os
from PIL import Image, ImageDraw

S = 512
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# Sfondo arrotondato grigio scuro (interfaccia in scala di grigi)
d.rounded_rectangle([8, 8, S - 8, S - 8], radius=96, fill=(45, 45, 45, 255))
# Foto bianca interna
d.rounded_rectangle([56, 56, S - 56, S - 56], radius=40, fill=(255, 255, 255, 255))
# Sole
d.ellipse([300, 96, 380, 176], fill=(185, 185, 185, 255))
# Montagne
d.polygon([(56, 400), (190, 220), (290, 330), (350, 260), (456, 400)], fill=(45, 45, 45, 255))
# Neve sulle cime
d.polygon([(190, 220), (215, 255), (165, 255)], fill=(255, 255, 255, 255))
d.polygon([(350, 260), (372, 286), (328, 286)], fill=(255, 255, 255, 255))

out_dir = os.path.join(os.path.dirname(__file__), "..", "build")
os.makedirs(out_dir, exist_ok=True)
img.save(os.path.join(out_dir, "icon.png"))
img.save(
    os.path.join(out_dir, "icon.ico"),
    format="ICO",
    sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)],
)
print("Icona creata in build/icon.ico e build/icon.png")

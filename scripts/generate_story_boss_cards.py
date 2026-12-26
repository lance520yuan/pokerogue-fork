"""Build stylized heroine/Boss theme cards from the game's existing species atlases.

Run: python3 scripts/generate_story_boss_cards.py
"""

import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
ATLASES = ROOT / "assets" / "images" / "pokemon"
HEROES = ROOT / "story-art" / "trainer"
OUTPUT = ROOT / "story-art" / "boss-cards"
OUTPUT.mkdir(parents=True, exist_ok=True)

ROUTES = [
    ("dawn", "GIRATINA", "487-altered", "MIRROR", "#9e72db"),
    ("serena", "HOOPA", "720-unbound", "PORTAL", "#e77ac1"),
    ("lillie", "NECROZMA", "800-ultra", "ECLIPSE", "#c6b0f4"),
    ("iris", "KYUREM", "646-black", "FUSION", "#6cb8e3"),
    ("chloe", "MEWTWO", "150-mega-y", "MEMORY", "#e09bc9"),
    ("liko", "TERAPAGOS", "1024-terastal", "CRYSTAL", "#6eddd1"),
    ("may", "DARKRAI", "491-mega", "NIGHTMARE", "#9b8eda"),
    ("rosa", "ZYGARDE", "718-complete", "ORDER", "#7abf97"),
    ("hilda", "YVELTAL", "717", "OBLIVION", "#de787c"),
    ("gloria", "ETERNATUS", "890-eternamax", "CYCLE", "#e8798d"),
]


def crop_atlas(name, directory=ATLASES):
    data = json.loads((directory / f"{name}.json").read_text())
    frame = data["textures"][0]["frames"][0] if "textures" in data else data["frames"][0]
    src = Image.open(directory / f"{name}.png").convert("RGBA")
    box = frame["frame"]
    return src.crop((box["x"], box["y"], box["x"] + box["w"], box["y"] + box["h"]))


def card(route):
    hero, species, atlas, theme, accent = route
    im = Image.new("RGBA", (480, 300), "#131d30")
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((3, 3, 477, 297), radius=25, fill="#1e2a40", outline=accent, width=3)
    d.ellipse((183, -45, 520, 295), outline=accent, width=3)
    d.ellipse((205, -30, 500, 268), outline=accent, width=2)
    for i in range(6):
        d.line((193 + i * 45, 22, 98 + i * 61, 278), fill="#32465e", width=1)
    d.polygon(((356, 14), (381, 58), (423, 68), (380, 77), (360, 118), (346, 77), (312, 68), (350, 56)), outline=accent)
    portrait = crop_atlas(f"story_{hero}", HEROES).resize((112, 112), Image.Resampling.NEAREST)
    d.rounded_rectangle((27, 156, 151, 277), radius=16, fill="#31445e", outline=accent, width=3)
    im.alpha_composite(portrait, (33, 160))
    try:
        sprite = crop_atlas(atlas)
    except (FileNotFoundError, KeyError):
        sprite = crop_atlas(atlas.split("-")[0])
    factor = min(3, 205 / sprite.width, 180 / sprite.height)
    sprite = sprite.resize((round(sprite.width * factor), round(sprite.height * factor)), Image.Resampling.NEAREST)
    im.alpha_composite(sprite, (347 - sprite.width // 2, 151 - sprite.height // 2))
    try:
        font_bold = ImageFont.truetype("DejaVuSans-Bold.ttf", 22)
        font_small = ImageFont.truetype("DejaVuSans.ttf", 17)
    except OSError:
        font_bold = ImageFont.load_default(size=22)
        font_small = ImageFont.load_default(size=17)
    d.text((26, 25), hero.upper(), fill="#ffffff", font=font_bold)
    d.text((26, 56), theme, fill=accent, font=font_bold)
    d.text((188, 246), species, fill="#eff5ff", font=font_small)
    return im


def main():
    for route in ROUTES:
        image = card(route)
        image.save(OUTPUT / f"{route[0]}-{route[1].lower()}.png")
    # Separate non-overlapping contact sheet at compact resolution.
    sheet = Image.new("RGB", (1010, 1580), "#0d1424")
    for i, route in enumerate(ROUTES):
        image = Image.open(OUTPUT / f"{route[0]}-{route[1].lower()}.png")
        sheet.paste(image.convert("RGB"), (15 + (i % 2) * 495, 10 + (i // 2) * 313))
    sheet.save(ROOT / "story-art" / "boss-roster.png")


if __name__ == "__main__":
    main()

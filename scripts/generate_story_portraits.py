"""Generate battle sprites and full-body pixel portraits from character artwork.

Run: python3 scripts/generate_story_portraits.py
"""

import json
from pathlib import Path
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "story-art" / "trainer"
OUT.mkdir(parents=True, exist_ok=True)

# Name, hair, outfit, accent, skin, hairstyle, headwear and silhouette detail.
HEROES = [
    ("dawn", "#193153", "#ef86aa", "#ee527b", "#f4c7a1", "long", "beanie", "scarf"),
    ("serena", "#8b4b31", "#de5567", "#241f36", "#edb993", "long", "fedora", "ribbon"),
    ("lillie", "#eedc9d", "#f7f3e8", "#6d96e9", "#f2d3ae", "long", "sunhat", "bow"),
    ("iris", "#3b2756", "#f9c989", "#e895b2", "#aa7859", "wild", "none", "ribbon"),
    ("chloe", "#683942", "#24335b", "#e36378", "#e9b897", "ponytail", "none", "tie"),
    ("liko", "#334666", "#3d89a6", "#e4c17d", "#f1c9a8", "bob", "none", "pendant"),
    ("may", "#513a3a", "#ce4149", "#e4e9ef", "#edc09e", "short", "bandana", "scarf"),
    ("rosa", "#6f3a39", "#3972b4", "#f5d1de", "#f0bf9a", "pigtails", "cap", "bow"),
    ("hilda", "#56393c", "#efefed", "#d96a73", "#e9b598", "ponytail", "cap", "ribbon"),
    ("gloria", "#3b3739", "#e999a0", "#6c6f79", "#edc0a0", "bob", "beret", "bow"),
]


def pixelize(image, width, colors, pixel_size):
    height = round(image.height * width / image.width)
    reduced = image.resize((width, height), Image.Resampling.LANCZOS)
    alpha = reduced.getchannel("A").point(lambda value: 255 if value >= 125 else 0)
    opaque = Image.new("RGB", reduced.size, "#20283c")
    opaque.paste(reduced, mask=alpha)
    opaque = ImageEnhance.Contrast(opaque).enhance(1.12)
    reduced = opaque.quantize(colors=colors, dither=Image.Dither.NONE).convert("RGBA")
    reduced.putalpha(alpha)
    outline = Image.new("RGBA", reduced.size, "#19202d")
    outline.putalpha(alpha.filter(ImageFilter.MaxFilter(3)))
    outline.alpha_composite(reduced)
    return outline.resize((width * pixel_size, height * pixel_size), Image.Resampling.NEAREST)


def get_source_portrait(name):
    portraits = ROOT / "story-art" / "portraits"
    source = portraits / f"{name}_masters.png"
    if not source.exists():
        source = portraits / f"{name}_anime.png"
    if not source.exists():
        return None
    original = Image.open(source).convert("RGBA")
    bounds = original.getbbox()
    return original.crop(bounds) if bounds else original


def draw_portrait(hero):
    name = hero[0]
    original = get_source_portrait(name)
    if original is not None:
        upper = original.crop((0, 0, original.width, round(original.height * 0.48)))
        reduced = pixelize(upper, 40, 24, 2)
        reduced.thumbnail((80, 80), Image.Resampling.NEAREST)
        framed = Image.new("RGBA", (80, 80))
        framed.alpha_composite(reduced, ((80 - reduced.width) // 2, 80 - reduced.height))
        return framed

    name, hair, outfit, accent, skin, style, hat, detail = hero
    image = Image.new("RGBA", (40, 40))
    d = ImageDraw.Draw(image)
    ink = "#262737"
    shade = "#ac806e" if skin != "#aa7859" else "#775039"
    # Arms and shoulder silhouette.
    d.ellipse((4, 26, 36, 48), fill=ink)
    d.polygon([(8, 30), (15, 25), (25, 25), (33, 30), (36, 39), (4, 39)], fill=outfit)
    d.line([(6, 36), (13, 29)], fill=accent, width=2)
    d.line([(34, 36), (27, 29)], fill=accent, width=2)
    d.rectangle((17, 25, 23, 29), fill=skin)
    # Hair extends behind head; silhouette varies between heroines.
    if style == "wild":
        d.ellipse((4, 2, 36, 28), fill=ink)
        d.ellipse((6, 3, 34, 26), fill=hair)
        for x, y in [(3, 12), (35, 10), (5, 20), (33, 22), (9, 2), (29, 3)]:
            d.ellipse((x, y, x + 6, y + 8), fill=hair)
    elif style == "pigtails":
        d.ellipse((3, 14, 13, 33), fill=ink)
        d.ellipse((27, 14, 37, 33), fill=ink)
        d.ellipse((5, 17, 12, 31), fill=hair)
        d.ellipse((28, 17, 35, 31), fill=hair)
    elif style == "ponytail":
        d.polygon([(27, 12), (37, 14), (34, 33), (28, 29)], fill=ink)
        d.polygon([(28, 14), (35, 16), (32, 29), (27, 26)], fill=hair)
    elif style == "long":
        d.rounded_rectangle((7, 7, 32, 36), radius=9, fill=ink)
        d.rounded_rectangle((9, 8, 30, 34), radius=7, fill=hair)
    else:
        d.rounded_rectangle((7, 7, 33, 29), radius=8, fill=ink)
        d.rounded_rectangle((9, 8, 31, 27), radius=7, fill=hair)
    # Face with shade, highlights and expression.
    d.rounded_rectangle((11, 11, 29, 28), radius=6, fill=skin, outline=ink, width=1)
    d.polygon([(12, 21), (12, 26), (16, 29), (16, 23)], fill=shade)
    d.rectangle((14, 19, 16, 21), fill=ink)
    d.rectangle((24, 19, 26, 21), fill=ink)
    d.point((16, 19), fill="#ffffff")
    d.point((26, 19), fill="#ffffff")
    d.line((19, 25, 22, 25), fill="#8e4d59", width=1)
    # Asymmetric fringe and face-framing locks.
    d.polygon([(10, 15), (12, 10), (27, 9), (28, 15), (23, 12), (18, 16), (14, 14)], fill=hair)
    if style in {"long", "wild"}:
        d.polygon([(10, 17), (13, 15), (13, 29), (8, 31)], fill=hair)
        d.polygon([(28, 15), (31, 17), (33, 31), (27, 29)], fill=hair)
    if hat == "beanie":
        d.ellipse((10, 2, 30, 16), fill=ink)
        d.ellipse((11, 3, 29, 14), fill="#f6f6f3")
        d.rectangle((8, 11, 31, 14), fill=accent)
        d.rectangle((18, 9, 21, 13), fill="#f6f6f3")
    elif hat == "fedora":
        d.ellipse((5, 9, 35, 16), fill=ink)
        d.polygon([(11, 11), (13, 3), (29, 3), (31, 12)], fill=ink)
        d.polygon([(12, 11), (14, 4), (28, 4), (30, 12)], fill="#b9434f")
        d.rectangle((13, 9, 30, 11), fill="#30283a")
    elif hat == "sunhat":
        d.ellipse((2, 10, 38, 18), fill=ink)
        d.ellipse((4, 10, 36, 17), fill="#f5e8ce")
        d.ellipse((11, 2, 30, 16), fill="#f8f1de")
        d.rectangle((11, 11, 30, 13), fill=accent)
    elif hat == "cap":
        d.ellipse((8, 3, 31, 15), fill=ink)
        d.ellipse((9, 4, 30, 14), fill="#f5f1ee")
        d.polygon([(18, 12), (35, 12), (36, 14), (16, 15)], fill=accent)
    elif hat == "bandana":
        d.polygon([(8, 12), (14, 3), (29, 5), (34, 13), (29, 15), (11, 14)], fill=accent)
        d.rectangle((12, 11, 31, 13), fill="#f2f1ee")
    elif hat == "beret":
        d.ellipse((7, 3, 34, 14), fill=ink)
        d.ellipse((8, 4, 32, 13), fill="#797681")
        d.line((12, 12, 32, 13), fill="#5e5b67", width=2)
    if detail == "pendant":
        d.line((17, 29, 20, 33, 23, 29), fill="#e8dfc4", width=1)
        d.ellipse((18, 32, 22, 36), fill=accent, outline=ink)
    elif detail == "tie":
        d.polygon([(19, 29), (21, 29), (22, 35), (20, 37), (18, 35)], fill=accent)
    elif detail == "bow":
        d.polygon([(15, 29), (19, 31), (21, 29), (25, 29), (23, 34), (17, 34)], fill=accent)
    elif detail == "scarf":
        d.rectangle((12, 28, 29, 31), fill=accent)
        d.rectangle((25, 30, 29, 37), fill=accent)
    else:
        d.polygon([(19, 29), (21, 29), (22, 33), (20, 34), (18, 33)], fill=accent)
    return image.resize((80, 80), Image.Resampling.NEAREST)


def write_atlas(name, image):
    filename = f"story_{name}"
    image.save(OUT / f"{filename}.png")
    atlas = {
        "textures": [{
            "image": f"{filename}.png", "format": "RGBA8888",
            "size": {"w": 80, "h": 80}, "scale": 1,
            "frames": [{
                "filename": "0001.png", "rotated": False, "trimmed": False,
                "sourceSize": {"w": 80, "h": 80},
                "spriteSourceSize": {"x": 0, "y": 0, "w": 80, "h": 80},
                "frame": {"x": 0, "y": 0, "w": 80, "h": 80},
            }],
        }], "meta": {"app": "PokéRogue story portrait generator", "version": "1.0"},
    }
    (OUT / f"{filename}.json").write_text(json.dumps(atlas, indent=2) + "\n")


def main():
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 22)
    sheet = Image.new("RGB", (1100, 460), "#141a2b")
    d = ImageDraw.Draw(sheet)
    for i, hero in enumerate(HEROES):
        name = hero[0]
        portrait = draw_portrait(hero)
        original = get_source_portrait(name)
        if original is not None:
            pixelize(original, 72, 20, 4).save(ROOT / "story-art" / "portraits" / f"{name}_pixel.png")
        write_atlas(name, portrait)
        x, y = 16 + (i % 5) * 220, 18 + (i // 5) * 220
        d.rounded_rectangle((x, y, x + 200, y + 196), radius=14, fill="#293047", outline="#7886aa", width=2)
        d.rounded_rectangle((x + 29, y + 12, x + 171, y + 154), radius=8, fill="#425371")
        sheet.paste(portrait.resize((136, 136), Image.Resampling.NEAREST), (x + 32, y + 15), portrait.resize((136, 136), Image.Resampling.NEAREST))
        d.text((x + 17, y + 161), name.upper(), font=font, fill="#e9eef9")
    sheet.save(ROOT / "story-art" / "protagonists.png")

    roster = Image.new("RGBA", (1280, 920), "#ffffff")
    pen = ImageDraw.Draw(roster)
    title_font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 20)
    label_font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 14)
    pen.text((40, 39), "Ten story companions  /  pixel art pass", font=title_font, fill="#000000")
    for index, hero in enumerate(HEROES):
        name = hero[0]
        x = 40 + (index % 5) * 244
        y = 102 + (index // 5) * 400
        pen.rectangle((x, y, x + 218, y + 354), outline="#dddddd", width=1)
        pen.text((x + 12, y + 12), name.title(), font=label_font, fill="#000000")
        portrait = Image.open(ROOT / "story-art" / "portraits" / f"{name}_pixel.png").convert("RGBA")
        portrait.thumbnail((204, 305), Image.Resampling.NEAREST)
        roster.alpha_composite(portrait, (x + (218 - portrait.width) // 2, y + 346 - portrait.height))
    roster.convert("RGB").save(ROOT / "story-art" / "heroine_pixel_roster.png")


if __name__ == "__main__":
    main()

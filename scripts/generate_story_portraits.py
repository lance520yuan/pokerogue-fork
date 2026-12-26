"""Generate animated battle atlases and still portraits from the supplied artwork.

Run: python3 scripts/generate_story_portraits.py
"""

import json
import math
from functools import cache
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "story-art" / "trainer"
OUT.mkdir(parents=True, exist_ok=True)

# Neck position as a percentage of the source art, crown-to-chin pixels, total height.
HEROES = {
    "dawn": (24, 21, 74),
    "serena": (23, 20, 76),
    "lillie": (26, 22, 74),
    "iris": (31, 26, 71),
    "chloe": (23, 20, 73),
    "liko": (22, 20, 72),
    "may": (26, 22, 74),
    "rosa": (22, 20, 74),
    "hilda": (26, 22, 76),
    "gloria": (23, 20, 74),
}


SIZE = 160
INK = "#241d34"


def base_sprite(name):
    source = ROOT / "story-art" / "portraits"
    suffix = "anime" if name in ("chloe", "liko") else "masters"
    art = Image.open(source / f"{name}_{suffix}.png").convert("RGBA")
    art = art.crop(art.getbbox())
    neck, head, height = HEROES[name]
    split = round(art.height * neck / 100)
    width = round(art.width / art.height * height * 2.44)
    sprite = Image.new("RGBA", (SIZE, SIZE))
    for top, bottom, y, h in [(0, split, 0, head), (split, art.height, head, height - head)]:
        part = art.crop((0, top, art.width, bottom))
        sprite.alpha_composite(part.resize((width, h * 2), Image.Resampling.LANCZOS),
                               ((SIZE - width) // 2, (79 - height + y) * 2 + 1))

    alpha = sprite.getchannel("A").point(lambda a: 255 if a >= 120 else 0)
    rgb = ImageEnhance.Color(sprite.convert("RGB")).enhance(1.19)
    rgb = rgb.filter(ImageFilter.UnsharpMask(radius=1.25, percent=105, threshold=8))
    rgb.paste(INK, mask=ImageOps.invert(alpha))
    color = rgb.quantize(colors=48, dither=Image.Dither.NONE).convert("RGBA")
    color.putalpha(alpha)
    result = Image.new("RGBA", sprite.size)
    for dx, dy in [(-1, 0), (1, 0), (0, -1), (0, 1)]:
        result.paste(INK, (dx, dy, dx + SIZE, dy + SIZE), alpha)
    result.alpha_composite(color)
    return result


# Upper lash corners, lip center, iris shadow and reflected light.
FACES = {
    "dawn":   ((69, 33), (82, 33), (77, 45), "#30365d", "#609be1"),
    "serena": ((69, 30), (79, 28), (76, 40), "#38445f", "#67a3ba"),
    "lillie": ((68, 38), (80, 38), (76, 49), "#38665e", "#83be93"),
    "iris":   ((69, 56), (78, 54), (75, 64), "#552d4c", "#ac6a62"),
    "chloe":  ((72, 37), (83, 34), (81, 47), "#33365e", "#8897db"),
    "liko":   ((78, 36), (89, 36), (85, 48), "#174574", "#4bb2e0"),
    "may":    ((70, 38), (83, 38), (79, 51), "#23486e", "#70b3d1"),
    "rosa":   ((65, 35), (77, 34), (73, 45), "#1f4269", "#65b8d4"),
    "hilda":  ((70, 37), (81, 37), (77, 46), "#23526b", "#6ab8c0"),
    "gloria": ((68, 35), (80, 34), (77, 45), "#6a3c33", "#be7956"),
}


def expression(sprite, name, eyes, smile):
    left, right, (mx, my), shadow, light = FACES[name]
    pen = ImageDraw.Draw(sprite)
    if name == "iris":
        skin, lid, blush, lip = "#cc8856", "#ac6142", "#b75b46", "#612638"
    else:
        skin, lid, blush, lip = "#ffe1ce", "#e8a385", "#ee9b86", "#9d4948"
    for side, (x, y) in enumerate([left, right]):
        # A tapered eyelash and a small reflected light stay legible at field scale.
        outer = x + 5 if side else x - 1
        pen.rectangle((x, y, x + 4, y + 6), fill=skin)
        cheek = x + 3 if side else x - 1
        pen.line((cheek, y + 7, cheek + 2, y + 7), fill=blush)
        if eyes == "closed" or (eyes == "wink" and side == 1):
            pen.line((x, y + 4, x + 2, y + 3, x + 4, y + 4), fill=INK)
            pen.line((x + 1, y + 4, x + 3, y + 4), fill=INK)
            pen.point((outer, y + 3), fill=INK)
            continue
        pen.line((x + 1, y - 1, x + 3, y - 1), fill=lid)
        pen.line((x, y, x + 4, y), fill=INK)
        pen.point((outer, y), fill=INK)
        pen.rectangle((x, y + 1, x + 4, y + 5), fill="#fffdfa")
        px = x + (2 if name == "liko" else 1)
        pen.rectangle((px, y + 1, px + 2, y + 5), fill=shadow)
        pen.line((px, y + 1, px + 2, y + 1), fill=INK)
        pen.line((px + 1, y + 2, px + 1, y + 3), fill=INK)
        pen.line((px, y + 5, px + 2, y + 5), fill=light)
        pen.point((px + 1, y + 6), fill=shadow)
        pen.line((px, y + 1, px, y + 2), fill="white")
        pen.point((px - 1, y + 1), fill=shadow)
        pen.point((px + 2, y + 4), fill="#edfaff")
    pen.rounded_rectangle((mx - 3, my - 1, mx + 3, my + 2), 1, fill=skin)
    if smile:
        pen.polygon([(mx - 3, my - 1), (mx + 2, my - 1), (mx + 1, my + 2), (mx - 1, my + 2)], fill=lip)
        pen.line((mx - 1, my + 1, mx + 1, my + 1), fill="#f3817f")
        pen.line((mx - 2, my - 1, mx + 1, my - 1), fill="#fffaf2")
    else:
        pen.line((mx - 2, my, mx + 1, my), fill=lip)
        pen.point((mx + 2, my - 1), fill=lip)


def cut(body, points):
    """Lift a separate articulated part, keeping its original coordinate system."""
    mask = Image.new("L", body.size)
    ImageDraw.Draw(mask).polygon(points, fill=255)
    layer = Image.new("RGBA", body.size)
    layer.paste(body, mask=mask)
    body.paste((0, 0, 0, 0), mask=mask)
    return layer


def joint(canvas, part, center, degrees, offset=(0, 0)):
    # Rotate on the pixel grid without introducing translucent edges.
    rotated = part.rotate(degrees, center=center, resample=Image.Resampling.NEAREST)
    canvas.alpha_composite(rotated, offset)


def ease(t, keys):
    """Cosine ease between hand-authored (frame, value) keys."""
    for (start, a), (end, b) in zip(keys, keys[1:]):
        if start <= t <= end:
            return a + (b - a) * (1 - math.cos(math.pi * (t - start) / (end - start))) / 2
    return 0


# Regions for independently hinged limbs and trailing clothing/hair. Each tuple
# specifies a pivot, a cut line, and rotations for the greeting and follow-up.
PARTS = {
    "dawn": [
        ((94, 72), [(92, 70), (95, 67), (119, 71), (119, 85), (99, 81), (94, 76)], 83, 30),
    ],
    "serena": [],
    "lillie": [
        ((59, 75), [(50, 80), (51, 54), (64, 54), (65, 66), (64, 72), (59, 79)], -16, 18),
        ((94, 75), [(104, 80), (103, 54), (89, 54), (88, 66), (90, 72), (94, 79)], 16, -18),
    ],
    "iris": [
        ((70, 71), [(71, 69), (52, 46), (49, 41), (49, 27), (20, 27), (20, 64), (68, 73)], 20, -10),
        ((83, 69), [(81, 69), (103, 43), (106, 37), (111, 35), (116, 39), (117, 43),
                    (115, 46), (120, 50), (126, 62), (110, 65), (86, 73)], -21, 14),
        ((97, 96), [(84, 99), (106, 94), (127, 115), (98, 130), (87, 114)], -15, 10),
    ],
    "chloe": [
        ((99, 72), [(96, 72), (103, 71), (123, 107), (109, 104), (106, 94), (101, 85)], 56, 14),
        ((64, 54), [(64, 48), (69, 52), (60, 62), (57, 69), (58, 81), (58, 96), (36, 94), (36, 58)], -15, 5),
    ],
    "liko": [
        ((59, 71), [(57, 64), (63, 75), (55, 80), (23, 64), (28, 42), (50, 45)], -32, -18),
        ((104, 80), [(107, 75), (132, 89), (132, 108), (111, 100), (101, 84)], 16, 53),
    ],
    "may": [
        ((80, 23), [(50, 7), (106, 7), (106, 24), (89, 22), (80, 24), (65, 22)], 7, -8),
    ],
    "rosa": [
        ((93, 78), [(88, 78), (98, 76), (122, 93), (122, 102), (95, 98), (93, 86)], 68, 26),
    ],
    "hilda": [],
    "gloria": [
        ((55, 76), [(56, 71), (57, 81), (29, 82), (29, 68), (54, 70)], 0, 0),
        ((91, 58), [(88, 57), (95, 54), (134, 96), (134, 112), (107, 103),
                    (102, 87), (96, 82), (90, 70)], 14, 42),
    ],
}


# Small, hand-pixelled silhouettes at native resolution. The anchor on each
# drawing is its wrist, so the knuckles can turn independently of the arm.
HANDS = {
    "fist": ((4, 8), (
        "..###.#..",
        ".#hhho##.",
        "#hhhffsf#",
        "#fffssoh#",
        "#fsoohhf#",
        "#sfffsff#",
        ".#sssfso#",
        "..offfs#.",
        "..#ffs#..",
    )),
    "grip": ((4, 8), (
        "....###..",
        "..##hhf#.",
        ".#hhffso#",
        ".#ffsoff#",
        "#hfoooso#",
        "#ffffss#.",
        ".#ffsso..",
        "..#ffs#..",
        "..#ffs#..",
    )),
    "wave": ((6, 12), (
        "....##......",
        ".##.#h###...",
        ".#h#fh#f#...",
        ".#fhfhsf#...",
        "##fsfhff#...",
        "#hfshfff#.##",
        ".#fhfffss#f#",
        ".#hffssfff#.",
        "..#fffsff#..",
        "..#sffffs#..",
        "...#sffs#...",
        "....#ffs#...",
        "....#ffs#...",
    )),
    "relax": ((1, 3), (
        "....###.....",
        ".###hhf##...",
        "#hhhhhfff##.",
        "#fffffffssf#",
        "#fsfffsfffo#",
        ".#ssffosso#.",
        "..##sff###..",
        "....#so#....",
        ".....##.....",
    )),
    "touch": ((1, 4), (
        "......#####.",
        "....##hhhhf#",
        "..##hhfffso#",
        ".#hfffso##..",
        "#hffffffs#..",
        "#fffffsoo#..",
        "#sssfss#....",
        ".####o#.....",
    )),
    "cup": ((12, 5), (
        "..##.....##...",
        ".#hf#...#hf#..",
        "#hfss###fff##.",
        ".#ffffhhffshh#",
        "..#shhffffffs#",
        "...#fffffssss#",
        "....#ssssso##.",
        ".....#####....",
    )),
}


@cache
def hand_tile(style, flip, dark):
    (x, y), pixels = HANDS[style]
    colors = ("#844638", "#b96a41", "#dc894e", "#ffb961") if dark else (
        "#bb6961", "#ea9f80", "#ffdbbb", "#fff3d9")
    palette = {"#": INK, **dict(zip("osfh", colors))}
    tile = Image.new("RGBA", (31, 31))
    pen = ImageDraw.Draw(tile)
    for j, row in enumerate(pixels):
        for i, pixel in enumerate(row):
            if pixel in palette:
                pen.point((15 + i - x, 15 + j - y), palette[pixel])
    return ImageOps.mirror(tile) if flip else tile


def hand(body, wrist, style, angle=0, flip=False, dark=False):
    tile = hand_tile(style, flip, dark)
    tile = tile.rotate(angle, resample=Image.Resampling.NEAREST)
    body.alpha_composite(tile, (wrist[0] - 15, wrist[1] - 15))


# Trim the source fingers on the moving layer, leaving the sleeve intact.
# Each entry gives the cut, the wrist, and the hand's local pose.
WRISTS = {
    ("dawn", 0): ((102, 71, 118, 85), (102, 77), "fist", -108, True),
    ("lillie", 0): ((50, 54, 66, 62), (63, 64), "grip", 6, False),
    ("lillie", 1): ((87, 54, 104, 62), (90, 64), "grip", -6, True),
    ("iris", 0): ((36, 27, 48, 40), (45, 43), "fist", 15, False),
    ("iris", 1): ((104, 35, 120, 45), (108, 46), "fist", -16, True),
    ("chloe", 0): ((102, 92, 124, 107), (110, 92), "relax", -60, False),
    ("liko", 0): ((27, 42, 53, 61), (48, 63), "wave", 22, False),
    ("liko", 1): ((115, 91, 132, 108), (114, 94), "relax", -26, False),
    ("rosa", 0): ((93, 89, 122, 102), (98, 89), "relax", -27, False),
    ("gloria", 0): ((29, 68, 45, 82), (46, 76), "cup", 0, False),
    ("gloria", 1): ((101, 89, 134, 112), (108, 90), "relax", -39, False),
}


def moving_hand(name, index, pivot, angle, offset):
    _, wrist, style, tilt, flip = WRISTS[name, index]
    # PIL pivots about pixel corners. Transform the centre of the wrist pixel
    # and draw just once after re-inking, preserving the fine finger shading.
    theta = math.radians(angle)
    c, s = math.cos(theta), math.sin(theta)
    dx, dy = wrist[0] + .5 - pivot[0], wrist[1] + .5 - pivot[1]
    x = math.floor(pivot[0] + dx * c + dy * s) + offset[0]
    y = math.floor(pivot[1] - dx * s + dy * c) + offset[1]
    return (x, y), style, tilt + angle, flip, name == "iris"


def arm(pen, shoulder, elbow, wrist, band, trim):
    """Taper toward the wrist and wrap the cuff perpendicular to the forearm."""
    dx, dy = wrist[0] - elbow[0], wrist[1] - elbow[1]
    length = math.hypot(dx, dy)
    ux, uy = dx / length, dy / length

    def point(back, across):
        return (round(wrist[0] - back * ux - across * uy),
                round(wrist[1] - back * uy + across * ux))

    shades = (INK, "#e99a77", "#ffdbb9")
    for inset, color in enumerate(shades):
        r = 4 - inset
        pen.line((shoulder, elbow), color, 2 * r + 1)
        for x, y in (shoulder, elbow):
            pen.ellipse((x - r, y - r, x + r, y + r), color)
    for inset, color in enumerate(shades):
        r = 4 - inset
        pen.polygon([point(length, -r), point(0, 1 - r), point(0, r - 1), point(length, r)], color)
    x, y = elbow
    pen.ellipse((x - 2, y - 2, x + 2, y + 2), shades[2])
    pen.line((point(length - 1, 1), point(4, 0)), "#fff0d1", 2)
    pen.polygon([point(5, -3), point(1, -3), point(1, 3), point(5, 3)], band, INK)
    pen.line((point(3, -2), point(3, 2)), trim)
    pen.point(point(3, 1), "#fff1d6")


def salute(body, name, greet, react):
    """Move the wrist past the outside of the face on the way to the brim."""
    cap = name == "hilda"
    if cap:
        cut(body, [(90, 59), (98, 54), (124, 60), (109, 87), (99, 86),
                   (96, 81), (93, 79), (94, 73), (100, 66), (90, 61)])
        ImageDraw.Draw(body).polygon([(91, 74), (97, 78), (98, 85), (93, 87)], "#e34a5c")
    else:
        cut(body, [(94, 60), (102, 55), (120, 56), (119, 96), (101, 93),
                   (94, 86), (92, 80), (91, 73), (96, 72), (102, 67)])
    x, y = (93, 60) if cap else (98, 59)
    # Lead the motion with the elbow. Swing the hand out from the hip,
    # clearing the upper arm before the fingers turn in towards the face.
    arc = math.sin(math.pi * max(0, greet))
    elbow = (x + 13 - round(4 * arc + 2 * react),
             y + 9 + round(8 * arc - 14 * greet**2 + react))
    direction = math.radians((147 if cap else 155) - (273 if cap else 281) * greet)
    reach = (11 if cap else 14) + (6 if cap else 3) * greet - 2 * arc
    wrist = (elbow[0] + round(reach * math.cos(direction) - react),
             elbow[1] + round(reach * math.sin(direction) + 3 * react))
    arm(ImageDraw.Draw(body), (x, y), elbow, wrist, "#503348" if cap else "#9b603a",
        "#ff4659" if cap else "#ffce69")
    # The mirrored fingers point left at zero degrees. Keep them in line
    # with the forearm through the crossover, then soften at the brim.
    angle = math.degrees(math.atan2(wrist[1] - elbow[1], elbow[0] - wrist[0]))
    return wrist, "touch" if greet > .55 else "relax", angle + 12 * greet - 5 * react - 18 * arc, True


def cheer(body, greet, react):
    """Alternate fist pumps with the thumbs facing in toward the chest."""
    cut(body, [(51, 61), (66, 59), (69, 60), (68, 70), (64, 75), (55, 81), (50, 78)])
    cut(body, [(89, 60), (96, 58), (107, 61), (107, 81), (94, 78), (89, 72)])
    hands = []
    for sign, lift in [(-1, greet), (1, react)]:
        shoulder = (79 + sign * 12, 61)
        elbow = (79 + sign * round(21 + 5 * lift), 74 - round(9 * lift))
        wrist = (79 + sign * round(16 + 14 * lift), 65 - round(14 * lift))
        arm(ImageDraw.Draw(body), shoulder, elbow, wrist, "#423e54", "#bb4151")
        hands.append((wrist, "fist", sign * (14 - 32 * lift), sign > 0))
    return hands


def prepare(name, source):
    body = source.copy()
    parts = [(cut(body, points), pivot, a, b) for pivot, points, a, b in PARTS[name]]
    pen = ImageDraw.Draw(body)
    # Restore the small areas normally occluded by the limbs.
    if name == "dawn":
        pen.ellipse((92, 68, 97, 74), fill="#ffe0c4", outline="#8c4c53")
    elif name == "iris":
        pen.polygon([(89, 51), (100, 35), (119, 34), (118, 45), (106, 54),
                     (89, 59), (97, 54), (100, 66), (109, 67), (102, 64), (87, 74)], fill="#32214e")
        pen.polygon([(87, 54), (101, 38), (112, 36), (104, 44), (93, 56)], fill="#422d5c")
    elif name == "lillie":
        for x in (62, 91):
            pen.ellipse((x - 3, 57, x + 3, 74), fill="#d0d5e6", outline="#92787d")
    elif name == "liko":
        pen.polygon([(51, 67), (60, 66), (67, 73), (60, 77), (56, 76)], fill="#a07352", outline="#604035")
        pen.polygon([(98, 76), (105, 79), (103, 85), (101, 84)], fill="#80533b")
    elif name == "gloria":
        pen.polygon([(86, 60), (92, 67), (105, 98), (101, 104), (98, 106), (93, 95)], fill="#874428", outline="#552928")
    for index, (layer, *_) in enumerate(parts):
        if (name, index) in WRISTS:
            layer.paste((0, 0, 0, 0), WRISTS[name, index][0])
    return body, parts


@cache
def ball_sprite():
    ball = Image.open(ROOT / "assets/images/pokeball/pb.png").convert("RGBA")
    return ball.crop(ball.getbbox())


def toss(body, t, lift):
    # Match the hand at release and catch. In flight gravity acts independently.
    travel = min(1, max(0, (t - 7) / 12))
    y = 69 + round((-3 if 7 <= t <= 19 else lift) - 132 * travel * (1 - travel))
    ball = ball_sprite().rotate(round(-360 * travel), expand=True)
    body.alpha_composite(ball, (40 - ball.width // 2, y - ball.height // 2))


def clean_edges(body):
    # Discard detached edge pixels left by rotating parts. Re-ink the seams.
    mask = body.getchannel("A")
    ImageDraw.floodfill(mask, (78, 61), 128)
    filled = mask.point(lambda a: 255 if a == 128 else 0)
    if not filled.getbbox():
        raise ValueError("Torso anchor is outside character")
    body.putalpha(filled)
    edges = ImageChops.subtract(filled, filled.filter(ImageFilter.MinFilter(3)))
    body.paste(INK, (0, 0, SIZE, SIZE), edges)


# Highlights follow a signature accessory or the gesturing hand.
GLINTS = {
    "dawn": (111, 48), "serena": (85, 17), "lillie": (78, 58),
    "iris": (119, 45), "chloe": (129, 65), "liko": (47, 38),
    "may": (39, 37), "rosa": (68, 25), "hilda": (84, 28), "gloria": (49, 29),
}


def glint(body, name, t):
    radius = round(ease(t, [(9, 0), (12, 6), (16, 0)]))
    if radius:
        x, y = GLINTS[name]
        pen = ImageDraw.Draw(body)
        pen.polygon([(x, y - radius), (x + 1, y - 1), (x + radius, y), (x + 1, y + 1),
                     (x, y + radius), (x - 1, y + 1), (x - radius, y), (x - 1, y - 1)], fill="#ffcb64")
        pen.line((x, y - radius + 1, x, y + radius - 1), fill="white")
        pen.line((x - radius + 1, y, x + radius - 1, y), fill="white")
        pen.point((x + radius, y - radius), fill="#fffbe9")


def pose(name, rig, t):
    base, parts = rig
    body = base.copy()
    # First an entrance gesture, then a smaller reaction during dialogue.
    greet = ease(t, [(0, 0), (3, -.06), (9, 1), (14, 1), (21, 0)])
    react = ease(t, [(28, 0), (34, 1), (39, 1), (46, 0)])
    wave = ease(t, [(9, 0), (11, -1), (14, .5), (17, -.8), (20, 0)])
    eyes = "closed" if t in (3, 4, 52, 53) else "open"
    if 33 <= t <= 38:
        eyes = "closed" if name in ("iris", "lillie", "chloe") else "wink"
    expression(body, name, eyes, greet > .55 or react > .75)
    hands = []
    if name in ("hilda", "serena"):
        hands.append(salute(body, name, greet, react))
    if name == "may":
        hands.extend(cheer(body, greet, react))
    lift = ease(t, [(0, 0), (4, 3), (7, -3), (11, 0), (16, 0), (19, -3), (21, 2), (25, 0)])
    for index, (layer, pivot, a, b) in enumerate(parts):
        angle = a * greet + b * react
        offset = (0, 0)
        if index == 0 and name in ("liko", "dawn", "chloe", "rosa"):
            angle += 15 * wave
        if name == "gloria" and index == 0:
            angle = lift * 3.6
        if name == "lillie":
            offset = (0, -round(4 * greet))
        joint(body, layer, pivot, angle, offset)
        if (name, index) in WRISTS:
            hands.append(moving_hand(name, index, pivot, angle, offset))
    clean_edges(body)
    for args in hands:
        hand(body, *args)
    if name == "gloria":
        toss(body, t, lift)
    glint(body, name, t)

    # Keep the soles planted. Place the seam below any moving wrists so
    # sleeves and fingertips never get stretched by the breathing cycle.
    dy = round(ease(t, [(0, 0), (3, 2), (9, -2), (15, -1), (21, 1), (25, 0),
                        (31, 1), (35, -2), (42, 0), (50, 1), (59, -1), (65, 0)]))
    seam = {"iris": 88, "lillie": 86, "may": 83, "liko": 105, "gloria": 109}.get(name, 103)
    if dy:
        bust = body.crop((0, 0, SIZE, seam))
        if dy < 0:
            body.paste(body.crop((0, seam - 1, SIZE, seam)).resize((SIZE, -dy)), (0, seam + dy))
        body.paste(bust, (0, dy))
    if name == "iris" and 31 < t < 41:
        body = ImageChops.offset(body, 0, -round((t - 31) * (41 - t) * .48))
    return body


def write_atlas(name, frames):
    filename = f"story_{name}"
    unique = {}
    entries = []
    columns = 8
    for i, frame in enumerate(frames, 1):
        # Reuse pixels for held poses, keeping a uniform 12 fps timeline in Phaser.
        slot = unique.setdefault(frame.tobytes(), len(unique))
        entries.append({
            "filename": f"{i:04}.png", "rotated": False, "trimmed": False,
            "sourceSize": {"w": SIZE, "h": SIZE},
            "spriteSourceSize": {"x": 0, "y": 0, "w": SIZE, "h": SIZE},
            "frame": {"x": slot % columns * SIZE, "y": slot // columns * SIZE, "w": SIZE, "h": SIZE},
        })
    sheet = Image.new("RGBA", (columns * SIZE, math.ceil(len(unique) / columns) * SIZE))
    for raw, slot in unique.items():
        sheet.paste(Image.frombytes("RGBA", (SIZE, SIZE), raw), (slot % columns * SIZE, slot // columns * SIZE))
    sheet.save(OUT / f"{filename}.png", optimize=True)
    atlas = {
        "textures": [{
            "image": f"{filename}.png", "format": "RGBA8888",
            "size": {"w": sheet.width, "h": sheet.height}, "scale": 1,
            "frames": entries,
        }],
        "meta": {"app": "PokéRogue story portrait generator", "version": "2.0"},
    }
    (OUT / f"{filename}.json").write_text(json.dumps(atlas, separators=(",", ":")) + "\n")
    print(f"{name}: {len(unique)} poses / {len(frames)} frames")


def main():
    previews = []
    for name in HEROES:
        rig = prepare(name, base_sprite(name))
        frames = [pose(name, rig, t) for t in range(66)]
        write_atlas(name, frames)
        portrait = frames[0]
        previews.append(portrait)
        body = portrait.crop(portrait.getbbox())
        body.resize((body.width * 2, body.height * 2), Image.Resampling.NEAREST).save(
            ROOT / "story-art" / "portraits" / f"{name}_pixel.png"
        )
    for size, row_height, bg, panel, text, filename in [
        (240, 280, "#192239", "#b5cadf", "#f2f6ff", "protagonists.png"),
        (320, 380, "#efefea", "#ffffff", "#243656", "heroine_pixel_roster.png"),
    ]:
        canvas = Image.new("RGB", (size * 5, row_height * 2), bg)
        draw = ImageDraw.Draw(canvas)
        for i, name in enumerate(HEROES):
            x, y = (i % 5) * size, (i // 5) * row_height
            draw.rounded_rectangle((x + 8, y + 6, x + size - 8, y + size + 10), 12, fill=panel)
            preview = previews[i].resize((size, size), Image.Resampling.NEAREST)
            canvas.paste(preview, (x, y + 2), preview)
            draw.text((x + size // 2, y + (size + 10 + row_height) // 2), name.upper(),
                      fill=text, font=ImageFont.load_default(size=size // 16), anchor="mm")
        canvas.save(ROOT / "story-art" / filename)


if __name__ == "__main__":
    main()

import { GAME_TITLE, isBeta, isDev } from "#constants/app-constants";
import type { StoryRoute } from "#data/story-routes";
import { version } from "#package.json";
import type Phaser from "phaser";

export const TITLE_INSET = 16;
export const TITLE_BUTTON_WIDTH = 100;
const INK = 0x14152c;

// Back to front. Anchor each portrait at its crown so the login prompt clears the front row.
const TITLE_CAST = [
  { hero: "iris", x: 237, y: 5, height: 118 },
  { hero: "hilda", x: 186, y: 6, height: 131 },
  { hero: "may", x: 287, y: 8, height: 132 },
  { hero: "gloria", x: 302, y: 49, height: 149 },
  { hero: "rosa", x: 259, y: 40, height: 147 },
  { hero: "chloe", x: 207, y: 42, height: 146 },
  { hero: "liko", x: 164, y: 46, height: 148 },
  { hero: "dawn", x: 181, y: 78, height: 178 },
  { hero: "lillie", x: 280, y: 74, height: 174 },
  { hero: "serena", x: 232, y: 67, height: 210 },
] satisfies { hero: StoryRoute["hero"]; x: number; y: number; height: number }[];

export function preloadTitlePortraits(scene: Phaser.Scene): void {
  for (const { hero } of TITLE_CAST) {
    const url =
      hero === "liko" || hero === "chloe"
        ? new URL(`../../story-art/portraits/${hero}_anime.png`, import.meta.url)
        : new URL(`../../story-art/portraits/${hero}_masters.png`, import.meta.url);
    scene.load.image(`title-${hero}`, url.pathname);
  }
}

/** Draw the same wordmark in the loader and in the game's 320 × 180 UI. */
export function addTitleMark(scene: Phaser.Scene, x: number, y: number): Phaser.GameObjects.Container {
  const mark = scene.add.container(x, y);
  const word = scene.add
    .text(0, 0, GAME_TITLE.slice(0, -1), {
      fontFamily: "emerald",
      fontSize: 168,
      color: "#fff2ce",
      stroke: "#fff2ce",
      strokeThickness: 6,
      padding: { bottom: 8 },
    })
    .setShadow(0, 8, "#ab4a39", 0, false, true)
    .setOrigin(0, 0.5)
    .setScale(1 / 6);
  const stamp = scene.add.container(word.displayWidth + 13, -1).setAngle(-6);
  const frame = scene.make
    .graphics({ add: false })
    .fillStyle(0x802e43)
    .fillRect(-12, -10, 24, 24)
    .fillStyle(0xef493f)
    .fillRect(-12, -12, 24, 24)
    .lineStyle(1, 0xffeac2)
    .strokeRect(-10.5, -10.5, 21, 21);
  const glyph = scene.add
    .text(0, 0, GAME_TITLE.slice(-1), { fontFamily: "emerald", fontSize: 120, color: "#fff6d9" })
    .setOrigin(0.5)
    .setScale(1 / 6);
  stamp.add([frame, glyph]);
  return mark.add([word, stamp]).setSize(word.displayWidth + 25, 26);
}

/** Keep the cast clear of the menu and leave the sky visible behind account forms. */
export function addTitleBackdrop(
  scene: Phaser.Scene,
  screen: "menu" | "login" | "form" = "menu",
): Phaser.GameObjects.Container {
  const sky = scene.add.image(320, 0, "title-sky").setOrigin(0).setScale(-1, 1);
  const horizon = scene.make
    .graphics({ add: false })
    .fillStyle(INK)
    .fillRect(0, 0, 105, 180)
    .fillGradientStyle(INK, INK, INK, INK, 1, 0, 1, 0)
    .fillRect(105, 0, 80, 180);
  const backdrop = scene.add.container(0, 0).add([sky, horizon]);
  if (screen === "form") {
    horizon.fillStyle(INK, 0.6).fillRect(0, 0, 320, 180);
  } else {
    for (const { hero, x, y, height } of TITLE_CAST) {
      const portrait = scene.add.image(x, y, `title-${hero}`).setOrigin(0.5, 0);
      backdrop.add(portrait.setScale(height / portrait.height));
    }
  }

  const shade = scene.make.graphics({ add: false }).fillGradientStyle(INK, INK, INK, INK, 0, 0, 1, 1);
  backdrop.add(shade);
  if (screen !== "menu") {
    shade.fillRect(0, 122, 320, 23).fillStyle(INK).fillRect(0, 145, 320, 35);
    return backdrop;
  }
  shade.fillRect(0, 126, 320, 54);
  const build = scene.add
    .text(307, 168, `v${version}${isBeta || isDev ? " (Beta)" : ""}`, {
      fontFamily: "emerald",
      fontSize: 60,
      color: "#fff2ce",
    })
    .setScale(1 / 6)
    .setOrigin(1, 0.5)
    .setShadow(3, 4, "#14152c");
  return backdrop.add(build);
}

/** A bright leading edge keeps the selection visible even with the cursor over a button. */
export function addTitleHighlight(scene: Phaser.Scene, width: number, height: number): Phaser.GameObjects.Graphics {
  return scene.make
    .graphics({ add: false })
    .fillStyle(0xac3343)
    .fillRect(0, 1, width, height)
    .fillStyle(0xe04742)
    .fillRect(0, 0, width, height - 1)
    .fillStyle(0xffcc70)
    .fillRect(0, 0, 2, height);
}

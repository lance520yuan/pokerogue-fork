import { GAME_TITLE, isBeta, isDev } from "#constants/app-constants";
import { version } from "#package.json";
import type Phaser from "phaser";

export const TITLE_INSET = 16;
export const TITLE_BUTTON_WIDTH = 100;
const INK = 0x14152c;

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

/** Reuse the game's two illustrations, leaving the right side clear of controls. */
export function addTitleBackdrop(scene: Phaser.Scene, login = false): Phaser.GameObjects.Container {
  const art = scene.add.image(0, 0, "end_m").setName("title-art").setOrigin(0).setScale(0.5);
  const shade = scene.make
    .graphics({ add: false })
    .fillStyle(INK)
    .fillRect(0, 0, 86, 180)
    .fillGradientStyle(INK, INK, INK, INK, 1, 0, 1, 0)
    .fillRect(86, 0, 107, 180)
    .fillGradientStyle(INK, INK, INK, INK, 0, 0, 0.95, 0.95)
    .fillRect(0, 127, 320, 53);
  if (login) {
    shade.fillStyle(INK, 0.9).fillRect(0, 132, 320, 48);
    return scene.add.container(0, 0).add([art, shade]);
  }
  const build = scene.add
    .text(307, 168, `v${version}${isBeta || isDev ? " (Beta)" : ""}`, {
      fontFamily: "emerald",
      fontSize: 60,
      color: "#fff2ce",
    })
    .setScale(1 / 6)
    .setOrigin(1, 0.5)
    .setShadow(3, 4, "#14152c");
  return scene.add.container(0, 0).add([art, shade, build]);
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

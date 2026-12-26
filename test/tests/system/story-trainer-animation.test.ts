import { TRAINER_SPRITE_ANIM } from "#app/asset-requests";
import { storyRoutes } from "#data/story-routes";
import { TrainerType } from "#enums/trainer-type";
import { TrainerVariant } from "#enums/trainer-variant";
import { Trainer } from "#field/trainer";
import { GameManager } from "#test/framework/game-manager";
import { getAppRootDir } from "#test/utils/sprite-utils";
import { getMentorTrainer } from "#trainers/fixed-battle-configs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import Phaser from "phaser";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

describe("Story trainer animations", () => {
  it.each(storyRoutes)("loads a sequence of distinct poses for $hero", ({ hero }) => {
    const path = join(getAppRootDir(), "story-art", "trainer", `story_${hero}`);
    const png = readFileSync(`${path}.png`);
    const [atlas] = JSON.parse(readFileSync(`${path}.json`, "utf8")).textures;
    expect(atlas.image).toBe(`story_${hero}.png`);
    // The PNG's IHDR stores the sheet dimensions in big-endian order.
    expect(png.toString("ascii", 12, 16)).toBe("IHDR");
    expect(atlas.size).toEqual({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) });
    expect(atlas.frames.length).toBeLessThanOrEqual(TRAINER_SPRITE_ANIM.end);
    const poses = new Set<string>();
    for (const [i, { filename, sourceSize, frame }] of atlas.frames.entries()) {
      expect(filename).toBe(`${String(i + 1).padStart(4, "0")}.png`);
      expect(sourceSize).toEqual({ w: 160, h: 160 });
      expect(frame.w).toBe(160);
      expect(frame.h).toBe(160);
      expect(frame.x).toBeGreaterThanOrEqual(0);
      expect(frame.y).toBeGreaterThanOrEqual(0);
      expect(frame.x + frame.w).toBeLessThanOrEqual(atlas.size.w);
      expect(frame.y + frame.h).toBeLessThanOrEqual(atlas.size.h);
      poses.add(`${frame.x},${frame.y}`);
    }
    expect(poses.size).toBeGreaterThan(1);
  });

  describe("Playback", () => {
    let phaserGame: Phaser.Game;
    beforeAll(() => {
      phaserGame = new Phaser.Game({ type: Phaser.HEADLESS });
    });

    beforeEach(() => {
      new GameManager(phaserGame);
    });

    function play(trainer: Trainer) {
      const layers = [...trainer.getSprites(), ...trainer.getTintSprites()];
      expect(layers).toHaveLength(2);
      for (const sprite of layers) {
        vi.spyOn(sprite, "setFrame");
        vi.spyOn(sprite, "setScale");
        vi.spyOn(sprite, "play");
      }
      trainer.initSprite();
      trainer.playAnim();
      return layers;
    }

    it("loops the companion and tint at the same speed and scale", () => {
      const route = storyRoutes[0];
      for (const sprite of play(getMentorTrainer(5, route))) {
        expect(sprite.setFrame).toHaveBeenCalledWith("0001.png");
        expect(sprite.setScale).toHaveBeenCalledWith(0.5);
        expect(sprite.play).toHaveBeenCalledWith({
          key: `story_${route.hero}`,
          startFrame: 0,
          repeat: -1,
          frameRate: 12,
        });
      }
    });

    it("keeps the ordinary gym leader's one-shot animation and scale", () => {
      for (const sprite of play(new Trainer(TrainerType.MISTY, TrainerVariant.DEFAULT))) {
        expect(sprite.setFrame).toHaveBeenCalledWith(0);
        expect(sprite.setScale).not.toHaveBeenCalledWith(0.5);
        expect(sprite.play).toHaveBeenCalledWith({ key: "misty", startFrame: 0, repeat: 0 });
      }
    });
  });
});

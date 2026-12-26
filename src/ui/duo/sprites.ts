import { speciesDataRegistry } from "#app/global-species-data-registry";
import { getCachedUrl } from "#utils/fetch-utils";
import { duelFormIndex, duelSpeciesId } from "./evolutions";

interface Frame {
  filename: string;
  frame: { x: number; y: number; w: number; h: number };
  spriteSourceSize: { x: number; y: number };
  sourceSize: { w: number; h: number };
}

/** Reuse the game's packed sprites without loading a second battle scene. */
async function loadSprite(key: string) {
  const base = `images/pokemon/${key}`;
  const image = new Image();
  image.src = getCachedUrl(`${base}.png`);
  const [atlas] = await Promise.all([fetch(getCachedUrl(`${base}.json`)).then(r => r.json()), image.decode()]);
  // Both atlas formats occur in the starter pool. Packing order isn't playback order.
  const raw = atlas.textures?.[0].frames ?? atlas.frames;
  const frames: Frame[] = Array.isArray(raw)
    ? raw
    : Object.entries(raw as Record<string, Frame>).map(([filename, frame]) => ({ ...frame, filename }));
  frames.sort((a, b) => a.filename.localeCompare(b.filename));
  return { image, frames };
}

export class DuoSprites {
  private readonly cache = new Map<string, ReturnType<typeof loadSprite>>();
  private readonly sprites = new Map<HTMLCanvasElement, (tick: number) => void>();
  private tick = 0;
  private readonly clock = window.setInterval(() => {
    if (document.hidden) {
      return;
    }
    this.tick++;
    for (const [canvas, draw] of this.sprites) {
      if (canvas.isConnected) {
        draw(this.tick);
      } else {
        this.sprites.delete(canvas);
      }
    }
  }, 110);

  public add(species: number, back = false, form?: string): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    const spriteId =
      form ?? speciesDataRegistry.getSpecies(duelSpeciesId(species)).getBaseSpriteKey(false, duelFormIndex(species));
    const key = back ? `back/${spriteId}` : spriteId;
    const sprite = this.cache.get(key) ?? loadSprite(key);
    this.cache.set(key, sprite);
    sprite
      .then(({ image, frames }) => {
        const ctx = canvas.getContext("2d");
        if (!ctx || !canvas.isConnected) {
          return;
        }
        canvas.width = frames[0].sourceSize.w;
        canvas.height = frames[0].sourceSize.h;
        const draw = (tick: number) => {
          const { frame, spriteSourceSize } = frames[tick % frames.length];
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(
            image,
            frame.x,
            frame.y,
            frame.w,
            frame.h,
            spriteSourceSize.x,
            spriteSourceSize.y,
            frame.w,
            frame.h,
          );
        };
        draw(this.tick);
        this.sprites.set(canvas, draw);
      })
      .catch(() => this.cache.delete(key));
    return canvas;
  }

  public clear(): void {
    this.sprites.clear();
    this.cache.clear();
  }

  public destroy(): void {
    window.clearInterval(this.clock);
    this.clear();
  }
}

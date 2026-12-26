import { getCachedUrl } from "#utils/fetch-utils";

interface Frame {
  frame: { x: number; y: number; w: number; h: number };
  spriteSourceSize: { x: number; y: number };
  sourceSize: { w: number; h: number };
}

/** Reuse the game's packed sprites without loading a second battle scene. */
async function loadSprite(species: number) {
  const base = `images/pokemon/${species}`;
  const image = new Image();
  image.src = getCachedUrl(`${base}.png`);
  const [atlas] = await Promise.all([fetch(getCachedUrl(`${base}.json`)).then(r => r.json()), image.decode()]);
  const frames: Frame[] = atlas.textures[0].frames;
  return { image, frames };
}

export class DuoSprites {
  private readonly cache = new Map<number, ReturnType<typeof loadSprite>>();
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

  public add(species: number): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    const sprite = this.cache.get(species) ?? loadSprite(species);
    this.cache.set(species, sprite);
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
      .catch(() => this.cache.delete(species));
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

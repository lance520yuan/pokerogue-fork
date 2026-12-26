import { globalScene } from "#app/global-scene";
import { type StoryDecision, storyRoutes } from "#data/story-routes";
import type { TrainerType } from "#enums/trainer-type";
import { TrainerVariant } from "#enums/trainer-variant";
import { Trainer } from "#field/trainer";
import { getMentorTrainer } from "#trainers/fixed-battle-configs";

export class TrainerData {
  public trainerType: TrainerType;
  public variant: TrainerVariant;
  public partyTemplateIndex: number;
  public nameKey: string;
  public partnerNameKey: string | undefined;
  public storyMentorWave: number | undefined;
  public storyDecision: StoryDecision | undefined;

  constructor(source: Trainer | any) {
    const sourceTrainer = source instanceof Trainer ? (source as Trainer) : null;
    this.trainerType = sourceTrainer ? sourceTrainer.config.trainerType : source.trainerType;
    this.variant = Object.hasOwn(source, "variant")
      ? source.variant
      : source.female
        ? TrainerVariant.FEMALE
        : TrainerVariant.DEFAULT;
    this.partyTemplateIndex = source.partyMemberTemplateIndex;
    this.nameKey = source.nameKey;
    this.partnerNameKey = source.partnerNameKey;
    this.storyMentorWave = sourceTrainer?.config.spriteKeyOverride
      ? globalScene.currentBattle.waveIndex
      : source.storyMentorWave;
    this.storyDecision = sourceTrainer?.config.spriteKeyOverride
      ? globalScene.gameMode.storyDecision
      : source.storyDecision;
  }

  toTrainer(): Trainer {
    if (this.storyMentorWave) {
      const route = storyRoutes.find(candidate => candidate.mentor === this.trainerType);
      if (route) {
        return getMentorTrainer(this.storyMentorWave, route, this.storyDecision);
      }
    }
    return new Trainer(this.trainerType, this.variant, this.partyTemplateIndex, this.nameKey, this.partnerNameKey);
  }
}

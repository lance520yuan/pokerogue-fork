import type { DuoPlayer } from "#api/duo-api";
import { PlayerGender } from "#enums/player-gender";
import { TrainerType } from "#enums/trainer-type";
import { TrainerVariant } from "#enums/trainer-variant";
import { Trainer } from "#field/trainer";
import { trainerConfigs } from "#trainers/trainer-config";

/** Use the remote player's front sprite and account name throughout the encounter. */
export class DuelTrainer extends Trainer {
  constructor(opponent?: DuoPlayer | null) {
    // Keep the same battle template on both clients. The sprite override belongs to this match only.
    const config = trainerConfigs[TrainerType.YOUNGSTER].clone();
    config.spriteKeyOverride = opponent?.gender === PlayerGender.FEMALE ? "player_f" : "player_m";
    super(TrainerType.YOUNGSTER, TrainerVariant.DEFAULT, 0, undefined, undefined, config);
    this.name = opponent?.username ?? "对手";
  }

  /** Even messages requesting a trainer title should show only the opponent's username. */
  public override getName(): string {
    return this.name;
  }

  /** Pivot moves and abilities defer the choice to the guest through SwitchSummonPhase. */
  public override getNextSummonIndex(): number {
    return -1;
  }
}

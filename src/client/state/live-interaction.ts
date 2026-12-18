import type { InteractionResponse } from "../../shared/api-contract";

export function liveInteraction(interaction: InteractionResponse | null | undefined) {
  return interaction?.supported && interaction.state === "connected" ? interaction : null;
}

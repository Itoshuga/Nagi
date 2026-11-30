import { MessageFlags, type Interaction } from 'discord.js';
import { nagiEmbed } from '../embeds';
import { log } from '../utils/logger';
import type { CommandContext, NagiCommand } from '../types/command';
import { handleInteraction } from './interaction';
import { handleAutocomplete, handleTravelComponent } from './travel-interactions';

/** commandGuildId describes the registration and is optional in Discord's
 * payload. Route using the actual guild where the interaction took place. */
export function interactionInScope(guildId: string | null, scope: string) {
  return scope === 'global' || (/^guild:\d{17,20}$/.test(scope) && guildId === scope.slice(6));
}

export async function routeInteraction(
  interaction: Interaction,
  commands: ReadonlyMap<string, NagiCommand>,
  context: Omit<CommandContext, 'actor' | 'commands'>,
  owners: readonly string[],
) {
  if (
    !interaction.isChatInputCommand() &&
    !interaction.isAutocomplete() &&
    !interaction.isMessageComponent()
  )
    return;
  const kind = interaction.isAutocomplete()
    ? 'autocomplete'
    : interaction.isMessageComponent()
      ? 'component'
      : 'command';
  const command = 'commandName' in interaction ? interaction.commandName : undefined;
  log('interaction.received', { interactionType: kind, command });
  if (!interactionInScope(interaction.guildId, context.scope)) {
    log('interaction.scope.rejected', { interactionType: kind, command, scope: context.scope });
    if (interaction.isAutocomplete()) await interaction.respond([]);
    else
      await interaction.reply({
        flags: MessageFlags.Ephemeral,
        embeds: [
          nagiEmbed(
            'Serveur indisponible',
            'Cette instance de Nagi est configurée pour un autre serveur Discord.',
          ),
        ],
        allowedMentions: { parse: [] },
      });
    return;
  }
  if (interaction.isAutocomplete())
    await handleAutocomplete(interaction, commands, context, owners);
  else if (interaction.isChatInputCommand())
    await handleInteraction(interaction, commands, context, owners);
  else await handleTravelComponent(interaction, commands, context, owners);
}

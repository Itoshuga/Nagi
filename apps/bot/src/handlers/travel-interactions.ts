import {
  MessageFlags,
  type AutocompleteInteraction,
  type MessageComponentInteraction,
} from 'discord.js';
import { findActor, BotCommandError } from '@nagi/database';
import { commandAccess } from '../middlewares/access';
import { nagiEmbed } from '../embeds';
import { botErrors } from '../services/travel';
import { errorDetails, log } from '../utils/logger';
import type { CommandContext, NagiCommand } from '../types/command';

export function travelErrorDescription(error: unknown) {
  return error instanceof BotCommandError
    ? (botErrors[error.kind] ??
        'Nagi est momentanément indisponible. Réessaie dans quelques instants.')
    : undefined;
}
export async function handleAutocomplete(
  interaction: AutocompleteInteraction,
  commands: ReadonlyMap<string, NagiCommand>,
  context: Omit<CommandContext, 'actor' | 'commands'>,
  owners: readonly string[],
) {
  const command = commands.get(interaction.commandName),
    controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = async () => {
    if (
      !command?.autocomplete ||
      !command.isEnabled ||
      command.isMaintenance ||
      !interaction.guildId
    )
      return [];
    const actor =
      command.adminOnly || command.ownerOnly
        ? await findActor(context.db, interaction.user.id, owners)
        : { discordId: interaction.user.id, role: 'user' as const };
    if (controller.signal.aborted || commandAccess(command, actor) !== 'allowed') return [];
    return command.autocomplete(interaction, { ...context, commands, actor }, controller.signal);
  };
  try {
    const result = await Promise.race([
      work(),
      new Promise<[]>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve([]);
        }, 1800);
      }),
    ]);
    await interaction.respond(result.slice(0, 25));
  } catch {
    await interaction.respond([]).catch(() => undefined);
  } finally {
    if (timer) clearTimeout(timer);
    controller.abort();
  }
}

export async function handleTravelComponent(
  interaction: MessageComponentInteraction,
  commands: ReadonlyMap<string, NagiCommand>,
  context: Omit<CommandContext, 'actor' | 'commands'>,
  owners: readonly string[],
) {
  if (!interaction.customId.startsWith('n:')) return;
  const [, kind, user] = interaction.customId.split(':');
  const command = commands.get(
    kind === 'day' || kind === 'list' ? 'trip' : kind === 'place' ? 'place' : '',
  );
  if (
    !command?.component ||
    interaction.message.author.id !== context.client.user?.id ||
    !interaction.guildId
  ) {
    await interaction.reply({
      embeds: [nagiEmbed('Navigation indisponible', botErrors.bot_button_expired)],
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    return;
  }
  if (user !== interaction.user.id) {
    await interaction.reply({
      embeds: [nagiEmbed('À chacun son aventure', botErrors.bot_button_owner)],
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    return;
  }
  await interaction.deferUpdate();
  try {
    const actor = await findActor(context.db, interaction.user.id, owners);
    if (commandAccess(command, actor) !== 'allowed')
      throw new BotCommandError('bot_button_expired');
    await command.component(interaction, { ...context, commands, actor });
  } catch (error) {
    log('component.failed', { component: kind, ...errorDetails(error) });
    await interaction
      .followUp({
        embeds: [
          nagiEmbed(
            'Un petit contretemps',
            travelErrorDescription(error) ?? 'Relance la commande dans quelques instants.',
          ),
        ],
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      })
      .catch(() => undefined);
  }
}

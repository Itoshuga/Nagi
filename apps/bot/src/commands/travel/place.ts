import {
  ApplicationIntegrationType,
  InteractionContextType,
  SlashCommandBuilder,
} from 'discord.js';
import { BotCommandError } from '@nagi/database';
import { placeReply, placeSearchReply } from '../../embeds/travel';
import { isUuid, travelService } from '../../services/travel';
import { travelAutocomplete } from '../../services/travel-autocomplete';
import { attachPlacePhoto } from '../../services/place-photo';
import type { NagiCommand } from '../../types/command';

const description = 'Trouver une fiche ou une nouvelle découverte dans le catalogue';
export default {
  name: 'place',
  description,
  category: 'catalogue',
  isEnabled: true,
  isMaintenance: false,
  ownerOnly: false,
  adminOnly: false,
  ephemeral: false,
  data: new SlashCommandBuilder()
    .setName('place')
    .setDescription(description)
    .setContexts(InteractionContextType.Guild)
    .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
    .addSubcommand((sub) =>
      sub
        .setName('search')
        .setDescription('Rechercher un lieu dans les fiches publiées')
        .addStringOption((option) =>
          option
            .setName('recherche')
            .setDescription('Nom ou fiche du catalogue')
            .setRequired(true)
            .setAutocomplete(true)
            .setMaxLength(100),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('random')
        .setDescription('Se laisser surprendre par une découverte du catalogue')
        .addStringOption((option) =>
          option
            .setName('ville')
            .setDescription('Ville du catalogue')
            .setAutocomplete(true)
            .setMaxLength(40),
        )
        .addStringOption((option) =>
          option
            .setName('categorie')
            .setDescription('Gastronomie, tourisme, shopping…')
            .setAutocomplete(true)
            .setMaxLength(40),
        ),
    ),
  autocomplete: travelAutocomplete,
  async execute(interaction, context) {
    const service = travelService(interaction, context);
    if (interaction.options.getSubcommand() === 'search') {
      const query = interaction.options.getString('recherche', true);
      const rows = isUuid(query)
        ? [await service.place(query)]
        : await service.places(query, { limit: 10 });
      const payload = placeSearchReply(
        rows,
        interaction.guildId!,
        context.appUrl!,
        interaction.user,
      );
      await interaction.editReply(
        rows.length === 1 ? await attachPlacePhoto(context.db, rows[0]!, payload) : payload,
      );
      return;
    }
    const city = interaction.options.getString('ville'),
      category = interaction.options.getString('categorie');
    if ((city && !isUuid(city)) || (category && !isUuid(category)))
      throw new BotCommandError('bot_filter_invalid');
    const rows = await service.random({
      ...(city ? { city } : {}),
      ...(category ? { category } : {}),
    });
    if (!rows.length) throw new BotCommandError('bot_no_places');
    await interaction.editReply(
      await attachPlacePhoto(
        context.db,
        rows[0]!,
        placeReply(rows[0]!, interaction.guildId!, context.appUrl!, interaction.user),
      ),
    );
  },
  async component(interaction, context) {
    if (interaction.customId !== `n:place:${interaction.user.id}`)
      throw new BotCommandError('bot_button_owner');
    if (
      !interaction.isStringSelectMenu() ||
      !interaction.values[0] ||
      !isUuid(interaction.values[0])
    )
      throw new BotCommandError('bot_button_expired');
    const place = await travelService(interaction, context).place(interaction.values[0]);
    await interaction.editReply(
      await attachPlacePhoto(
        context.db,
        place,
        placeReply(place, interaction.guildId!, context.appUrl!, interaction.user),
      ),
    );
  },
} satisfies NagiCommand;

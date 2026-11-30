import {
  ActionRowBuilder,
  ApplicationIntegrationType,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type ChatInputCommandInteraction,
  type GuildTextBasedChannel,
} from 'discord.js';
import { BotCommandError } from '@nagi/database';
import { dayReply, text, travelEmbed, tripLink, tripListReply } from '../../embeds/travel';
import {
  interactionRequestId,
  isUuid,
  parseDayButton,
  resolveDay,
  resolveTrip,
  travelService,
} from '../../services/travel';
import { travelAutocomplete } from '../../services/travel-autocomplete';
import type { NagiCommand } from '../../types/command';

const description = 'Consulter et préparer les voyages de ce serveur';
const voyage = (option: import('discord.js').SlashCommandStringOption) =>
  option
    .setName('voyage')
    .setDescription('Voyage de ce serveur')
    .setRequired(true)
    .setAutocomplete(true)
    .setMaxLength(120);
const jour = (option: import('discord.js').SlashCommandStringOption) =>
  option
    .setName('jour')
    .setDescription('Numéro de jour, date (AAAA-MM-JJ) ou À organiser')
    .setAutocomplete(true)
    .setMaxLength(40);
const lieu = (option: import('discord.js').SlashCommandStringOption) =>
  option
    .setName('lieu')
    .setDescription('Fiche publiée du catalogue')
    .setRequired(true)
    .setAutocomplete(true)
    .setMaxLength(40);
const data = new SlashCommandBuilder()
  .setName('trip')
  .setDescription(description)
  .setContexts(InteractionContextType.Guild)
  .setIntegrationTypes(ApplicationIntegrationType.GuildInstall)
  .addSubcommand((sub) => sub.setName('list').setDescription('Voir les voyages du serveur'))
  .addSubcommand((sub) =>
    sub
      .setName('show')
      .setDescription('Afficher le programme d’une journée')
      .addStringOption(voyage)
      .addStringOption(jour),
  )
  .addSubcommand((sub) =>
    sub
      .setName('today')
      .setDescription('Voir le programme d’aujourd’hui dans le fuseau du voyage')
      .addStringOption(voyage),
  )
  .addSubcommand((sub) =>
    sub
      .setName('add')
      .setDescription('Ajouter une fiche au voyage ou aux idées à organiser')
      .addStringOption(voyage)
      .addStringOption(lieu)
      .addStringOption(jour),
  )
  .addSubcommand((sub) =>
    sub
      .setName('remind')
      .setDescription('Configurer le programme quotidien automatique (organisateurs)')
      .addStringOption(voyage)
      .addStringOption((option) =>
        option
          .setName('action')
          .setDescription('Activer, désactiver ou consulter les rappels')
          .setRequired(true)
          .addChoices(
            { name: 'Activer', value: 'on' },
            { name: 'Désactiver', value: 'off' },
            { name: 'Consulter', value: 'status' },
          ),
      )
      .addStringOption((option) =>
        option
          .setName('heure')
          .setDescription('Heure locale du voyage, HH:MM (09:00 par défaut)')
          .setMaxLength(5),
      )
      .addChannelOption((option) =>
        option
          .setName('salon')
          .setDescription('Salon des programmes quotidiens (ce salon par défaut)')
          .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('vote')
      .setDescription('Choisir notre prochaine découverte avec un sondage')
      .addStringOption(voyage)
      .addStringOption((option) =>
        option
          .setName('lieu1')
          .setDescription('Premier lieu du catalogue')
          .setRequired(true)
          .setAutocomplete(true),
      )
      .addStringOption((option) =>
        option
          .setName('lieu2')
          .setDescription('Deuxième lieu du catalogue')
          .setRequired(true)
          .setAutocomplete(true),
      )
      .addStringOption((option) =>
        option.setName('lieu3').setDescription('Troisième lieu (facultatif)').setAutocomplete(true),
      )
      .addStringOption((option) =>
        option.setName('lieu4').setDescription('Quatrième lieu (facultatif)').setAutocomplete(true),
      )
      .addStringOption((option) =>
        option.setName('lieu5').setDescription('Cinquième lieu (facultatif)').setAutocomplete(true),
      )
      .addStringOption((option) =>
        option.setName('question').setDescription('Question du sondage').setMaxLength(180),
      )
      .addIntegerOption((option) =>
        option
          .setName('duree')
          .setDescription('Durée du sondage en heures (24 par défaut)')
          .setMinValue(1)
          .setMaxValue(168),
      )
      .addBooleanOption((option) =>
        option.setName('multiple').setDescription('Autoriser plusieurs choix'),
      ),
  );

async function reminderChannel(interaction: ChatInputCommandInteraction) {
  const channel = interaction.options.getChannel('salon') ?? interaction.channel;
  if (
    !channel ||
    !interaction.guildId ||
    !('guildId' in channel) ||
    channel.guildId !== interaction.guildId ||
    ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)
  )
    throw new BotCommandError('bot_channel_forbidden');
  const fetched = await interaction.client.channels.fetch(channel.id);
  if (!fetched || !('guild' in fetched) || !('permissionsFor' in fetched))
    throw new BotCommandError('bot_channel_forbidden');
  const [member, bot] = await Promise.all([
    fetched.guild.members.fetch({ user: interaction.user.id, force: true }),
    fetched.guild.members.fetchMe(),
  ]);
  if (
    !fetched
      .permissionsFor(member)
      ?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]) ||
    !fetched
      .permissionsFor(bot)
      ?.has([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ])
  )
    throw new BotCommandError('bot_channel_forbidden');
  return fetched as GuildTextBasedChannel;
}

export default {
  name: 'trip',
  description,
  category: 'voyages',
  isEnabled: true,
  isMaintenance: false,
  ownerOnly: false,
  adminOnly: false,
  ephemeral: false,
  data,
  autocomplete: travelAutocomplete,
  async execute(interaction, context) {
    const service = travelService(interaction, context),
      base = context.appUrl!;
    const sub = interaction.options.getSubcommand();
    if (sub === 'list') {
      const result = await service.trips();
      await interaction.editReply(
        tripListReply(result.rows, result.total, 0, interaction.guildId!, base, interaction.user),
      );
      return;
    }
    const plan = await resolveTrip(service, interaction.options.getString('voyage', true));
    if (sub === 'show' || sub === 'today') {
      const day = resolveDay(
        plan,
        sub === 'show' ? interaction.options.getString('jour') : null,
        sub === 'today',
      );
      await interaction.editReply(dayReply(plan, day, 0, base, interaction.user));
      return;
    }
    if (sub === 'add') {
      const entry = interaction.options.getString('lieu', true);
      if (!isUuid(entry)) throw new BotCommandError('bot_place_unavailable');
      const place = await service.place(entry);
      const selected = interaction.options.getString('jour');
      const day = selected ? resolveDay(plan, selected) : 'pending';
      await service.add(
        plan.id,
        entry,
        day === 'pending' ? null : day,
        interactionRequestId(interaction.id),
      );
      const label =
        day === 'pending' ? 'À organiser' : `Jour ${plan.days.findIndex((d) => d.id === day) + 1}`;
      await interaction.editReply({
        embeds: [
          travelEmbed(
            'Aye Sir ! C’est dans le programme.',
            interaction.user,
            plan.timezone,
          ).setDescription(
            `**${text(place.title)}** a rejoint **${text(plan.title)}** · ${label}.\nUne nouvelle découverte nous attend !`,
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder()
              .setStyle(ButtonStyle.Link)
              .setLabel('Voir le voyage')
              .setURL(tripLink(base, interaction.guildId!, plan.id, day)),
          ),
        ],
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (sub === 'remind') {
      if (!plan.can_manage) throw new BotCommandError('bot_manage_forbidden');
      const action = interaction.options.getString('action', true) as 'on' | 'off' | 'status';
      const time = interaction.options.getString('heure') ?? '09:00';
      if (action === 'on' && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))
        throw new BotCommandError('bot_time_invalid');
      const channel = action === 'on' ? await reminderChannel(interaction) : undefined;
      const reminder = await service.reminder(
        plan.id,
        action,
        channel ? { channel: channel.id, time } : {},
      );
      const last = reminder.last
        ? `\nDernier envoi : ${reminder.last.date} · ${{ sent: 'envoyé', sending: 'en cours', failed: 'échec', unknown: 'envoi non confirmé', cancelled: 'annulé' }[reminder.last.status] ?? 'indisponible'}.`
        : '';
      await interaction.editReply({
        embeds: [
          travelEmbed(
            'Aye Sir ! Je garde un œil sur le programme.',
            interaction.user,
            plan.timezone,
          ).setDescription(
            reminder.enabled
              ? `Chaque journée datée de **${text(plan.title)}**, je publierai son programme dans <#${reminder.channel}> à **${reminder.time?.slice(0, 5)}** (${text(reminder.timezone)}).${last}`
              : `Les rappels quotidiens sont désactivés pour **${text(plan.title)}**.${last}`,
          ),
        ],
        allowedMentions: { parse: [] },
      });
      return;
    }
    if (sub === 'vote') {
      if (!interaction.appPermissions?.has(PermissionFlagsBits.SendPolls))
        throw new BotCommandError('bot_poll_forbidden');
      const ids = Array.from({ length: 5 }, (_, i) =>
        interaction.options.getString(`lieu${i + 1}`),
      ).filter((id): id is string => !!id);
      if (ids.length < 2 || new Set(ids).size !== ids.length || ids.some((id) => !isUuid(id)))
        throw new BotCommandError('bot_poll_choices');
      const places = await Promise.all(ids.map((id) => service.place(id)));
      const choices = places.map((place, index) => `${index + 1}. ${place.title}`.slice(0, 55));
      await interaction.editReply({
        embeds: [
          travelEmbed(
            'Aye Sir ! À vous de choisir.',
            interaction.user,
            plan.timezone,
          ).setDescription(
            `Notre prochaine découverte pour **${text(plan.title)}** ?\n\n` +
              places
                .map(
                  (place, index) =>
                    `${index + 1}. [${text(place.title, 80)}](${new URL(`/app/${interaction.guildId}/fiches/${place.id}/${encodeURIComponent(place.slug!)}`, base).href})`,
                )
                .join('\n') +
              '\n\nLe vote sert à choisir ensemble ; le programme se prépare ensuite dans Nagi.',
          ),
        ],
        poll: {
          question: {
            text:
              interaction.options.getString('question')?.trim() ||
              'Quelle sera notre prochaine découverte ?',
          },
          answers: choices.map((label) => ({ text: label })),
          duration: interaction.options.getInteger('duree') ?? 24,
          allowMultiselect: interaction.options.getBoolean('multiple') ?? false,
        },
        allowedMentions: { parse: [] },
      });
      return;
    }
  },
  async component(interaction, context) {
    const service = travelService(interaction, context);
    if (interaction.customId.startsWith('n:list:')) {
      const match = /^n:list:(\d{17,20}):(\d{1,5})$/.exec(interaction.customId);
      if (!match) throw new BotCommandError('bot_button_expired');
      if (match[1] !== interaction.user.id) throw new BotCommandError('bot_button_owner');
      const offset = Math.min(10000, Number(match[2])),
        result = await service.trips('', offset);
      await interaction.editReply(
        tripListReply(
          result.rows,
          result.total,
          offset,
          interaction.guildId!,
          context.appUrl!,
          interaction.user,
        ),
      );
      return;
    }
    const target = parseDayButton(interaction.customId);
    if (target.user !== interaction.user.id) throw new BotCommandError('bot_button_owner');
    const plan = await service.plan(target.trip),
      day = resolveDay(plan, target.day);
    await interaction.editReply(
      dayReply(plan, day, target.page, context.appUrl!, interaction.user),
    );
  },
} satisfies NagiCommand;

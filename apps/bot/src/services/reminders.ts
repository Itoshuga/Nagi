import { createHash } from 'node:crypto';
import {
  BotTravelService,
  BotCommandError,
  claimBotReminders,
  finishBotReminder,
  type BotReminderJob,
  type NagiDatabase,
} from '@nagi/database';
import { ChannelType, PermissionFlagsBits, type Client } from 'discord.js';
import { dayReply } from '../embeds/travel';
import { errorDetails, log } from '../utils/logger';

export async function deliverReminder(
  job: BotReminderJob,
  options: {
    client: Client;
    db: NagiDatabase;
    applicationId: string;
    appUrl: string;
    signal: AbortSignal;
  },
) {
  const { client, db, applicationId, appUrl, signal } = options;
  let sending = false;
  try {
    if (signal.aborted) {
      await finishBotReminder(db, job, 'cancelled');
      return;
    }
    const guild = await client.guilds.fetch({ guild: job.guild, force: true });
    const member = await guild.members.fetch({ user: job.discord, force: true });
    const service = new BotTravelService(db, {
      application: applicationId,
      guild: job.guild,
      discord: job.discord,
      permissions: member.permissions.bitfield.toString(),
    });
    const plan = await service.reminderPlan(job);
    const day = plan?.days.find((day) => day.date === job.date);
    if (!plan || !day || signal.aborted) {
      await finishBotReminder(db, job, 'cancelled');
      return;
    }
    const channel = await client.channels.fetch(job.channel);
    if (
      !channel ||
      ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type) ||
      !('guildId' in channel) ||
      channel.guildId !== job.guild ||
      !('permissionsFor' in channel) ||
      !('send' in channel)
    )
      throw new BotCommandError('bot_channel_forbidden');
    const me = await guild.members.fetchMe();
    if (
      !channel
        .permissionsFor(me)
        ?.has([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ])
    )
      throw new BotCommandError('bot_channel_forbidden');
    const payload = dayReply(plan, day.id, 0, appUrl);
    if (signal.aborted) {
      await finishBotReminder(db, job, 'cancelled');
      return;
    }
    sending = true;
    const message = await channel.send({
      embeds: payload.embeds,
      components: payload.components,
      allowedMentions: { parse: [] },
      nonce: createHash('sha256').update(job.id).digest('hex').slice(0, 24),
      enforceNonce: true,
    });
    await finishBotReminder(db, job, 'sent', message.id);
    log('reminder.sent', { delivery: job.id });
  } catch (error) {
    // A send timeout may mean Discord already received the message. Do not replay it.
    await finishBotReminder(
      db,
      job,
      sending ? 'unknown' : 'failed',
      undefined,
      error instanceof BotCommandError
        ? error.kind
        : sending
          ? 'send_unconfirmed'
          : 'delivery_unavailable',
    ).catch(() => undefined);
    log('reminder.failed', { delivery: job.id, ...errorDetails(error) });
  }
}

export function startReminderWorker(options: {
  client: Client;
  db: NagiDatabase;
  applicationId: string;
  scope: string;
  appUrl: string;
}) {
  const controller = new AbortController();
  let running: Promise<void> | undefined,
    nextAttempt = 0,
    lastError = '';
  async function run() {
    if (controller.signal.aborted || !options.client.isReady() || Date.now() < nextAttempt) return;
    try {
      const jobs = await claimBotReminders(
        options.db,
        options.applicationId,
        options.scope.startsWith('guild:') ? options.scope.slice(6) : undefined,
      );
      lastError = '';
      for (const job of jobs) await deliverReminder(job, { ...options, signal: controller.signal });
    } catch (error) {
      const kind = error instanceof BotCommandError ? error.kind : 'unavailable';
      if (kind !== lastError) log('reminders.worker.failed', { kind });
      lastError = kind;
      nextAttempt = Date.now() + (kind === 'bot_migration_required' ? 300000 : 30000);
    }
  }
  const tick = () => {
    if (!running) {
      running = run().finally(() => {
        running = undefined;
      });
    }
  };
  const timer = setInterval(tick, 30000);
  timer.unref();
  tick();
  return {
    async stop() {
      controller.abort();
      clearInterval(timer);
      await running;
    },
  };
}

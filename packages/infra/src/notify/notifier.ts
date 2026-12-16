/**
 * Notifications (notify.yaml): routes run events to Telegram, e-mail and the n8n webhook. A failing
 * channel never blocks the others; every outcome is returned so the caller can log it.
 * Webhooks are signed: `x-sourcing-signature: sha256=HMAC(secret, "<timestamp>.<body>")`.
 */
import { createHmac } from "node:crypto";

import type { NotifyChannel, NotifyConfig } from "@sourcinghub/core";
import nodemailer from "nodemailer";
import { z } from "zod";

import { resolveAllowed } from "../http/ssrf.ts";
import type { SecretSource } from "../llm/providers.ts";

export interface NotifyEvent {
  readonly type: string;
  readonly [field: string]: unknown;
}

export interface NotifyOutcome {
  readonly channel: NotifyChannel;
  readonly ok: boolean;
  readonly error?: string;
}

export interface MailMessage {
  readonly from: string;
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
}

export interface Transports {
  readonly fetch: typeof fetch;
  readonly sendMail: (smtp: SmtpSettings, message: MailMessage) => Promise<void>;
}

const smtpSchema = z.object({
  host: z.string(),
  port: z.int().positive(),
  secure: z.boolean().default(false),
  user: z.string(),
  pass: z.string(),
  from: z.string(),
});
export type SmtpSettings = z.infer<typeof smtpSchema>;

const SEND_TIMEOUT_MS = 10_000;

const defaultTransports: Transports = {
  fetch: (input, init) => fetch(input, init),
  sendMail: async (smtp, message) => {
    // Implicit TLS or mandatory STARTTLS: a downgrade must not expose the SMTP password.
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      requireTLS: !smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
      connectionTimeout: SEND_TIMEOUT_MS,
      greetingTimeout: SEND_TIMEOUT_MS,
      socketTimeout: SEND_TIMEOUT_MS,
    });
    await transport.sendMail({ ...message, to: [...message.to] });
  },
};

const TITLES: Readonly<Record<string, string>> = {
  "human_task.opened": "Cần người thao tác",
  "run.status_changed": "Lần chạy đổi trạng thái",
  "source.degraded": "Nguồn đang lỗi, tạm dừng",
  "source.recovered": "Nguồn đã hoạt động lại",
  "profile.status_changed": "Trình duyệt 1688 cần chú ý",
  "budget.warning": "Sắp chạm trần ngân sách",
  "budget.exceeded": "Đã chạm trần ngân sách",
  "export.ready": "File xuất đã sẵn sàng",
};

/** Plain-text message: a Vietnamese title plus the event's scalar fields. */
export function formatEvent(event: NotifyEvent, baseUrl?: string): { subject: string; text: string } {
  const subject = TITLES[event.type] ?? event.type;
  const lines = Object.entries(event)
    .filter(([key, value]) => key !== "type" && value !== null && value !== undefined && typeof value !== "object")
    .map(([key, value]) => `${key}: ${String(value)}`);
  const link = baseUrl && typeof event.run_id === "number" ? [`${baseUrl}/runs/${event.run_id}`] : [];
  return { subject, text: [subject, ...lines, ...link].join("\n") };
}

export function signWebhook(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

export class Notifier {
  private readonly transports: Transports;
  private readonly baseUrl: string | undefined;
  private readonly internalHosts: ReadonlySet<string>;

  constructor(
    private readonly config: NotifyConfig,
    private readonly secrets: SecretSource,
    options: {
      readonly transports?: Partial<Transports>;
      readonly baseUrl?: string;
      /** Internal webhook hosts allowed past the SSRF check, e.g. `n8n` on the compose network (env `WEBHOOK_INTERNAL_HOSTS`). */
      readonly internalWebhookHosts?: readonly string[];
    } = {},
  ) {
    this.transports = { ...defaultTransports, ...options.transports };
    this.baseUrl = options.baseUrl;
    this.internalHosts = new Set((options.internalWebhookHosts ?? []).map((host) => host.toLowerCase()));
  }

  /** The webhook URL is operator config: anything but an allow-listed internal host must be public. */
  private async assertWebhookTarget(url: string): Promise<void> {
    const host = new URL(url).hostname.toLowerCase();
    if (!this.internalHosts.has(host)) await resolveAllowed(host);
  }

  /** Channels an event goes to, after `only_status` filtering and disabled channels. */
  channelsFor(event: NotifyEvent): NotifyChannel[] {
    const route = this.config.events[event.type];
    if (!route) return [];
    const channels = Array.isArray(route) ? route : route.channels;
    const onlyStatus = Array.isArray(route) ? undefined : route.only_status;
    if (onlyStatus && !onlyStatus.includes(String(event.status))) return [];
    return channels.filter((channel) => this.config.channels[channel]?.enabled);
  }

  async notify(event: NotifyEvent): Promise<NotifyOutcome[]> {
    const message = formatEvent(event, this.baseUrl);
    return Promise.all(
      this.channelsFor(event).map(async (channel) => {
        try {
          await this.send(channel, event, message);
          return { channel, ok: true };
        } catch (error) {
          return { channel, ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      }),
    );
  }

  private async send(channel: NotifyChannel, event: NotifyEvent, message: { subject: string; text: string }): Promise<void> {
    const { channels } = this.config;
    if (channel === "telegram" && channels.telegram) {
      const token = await this.secrets.require(channels.telegram.secret);
      const response = await this.transports.fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: channels.telegram.chat_id, text: message.text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      // Never echo the URL: it contains the bot token.
      if (!response.ok) throw new Error(`Telegram answered HTTP ${response.status}`);
      return;
    }
    if (channel === "email" && channels.email) {
      const smtp = smtpSchema.parse(JSON.parse(await this.secrets.require(channels.email.smtp_secret)));
      await this.transports.sendMail(smtp, { from: smtp.from, to: channels.email.to, subject: message.subject, text: message.text });
      return;
    }
    if (channel === "webhook" && channels.webhook) {
      await this.assertWebhookTarget(channels.webhook.url);
      const secret = await this.secrets.require(channels.webhook.hmac_secret);
      const timestamp = String(Math.floor(Date.now() / 1_000));
      const body = JSON.stringify({ event, sent_at: new Date().toISOString() });
      const response = await this.transports.fetch(channels.webhook.url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-sourcing-timestamp": timestamp, "x-sourcing-signature": signWebhook(secret, timestamp, body) },
        body,
        // The signed body goes to the configured URL only, never to wherever a redirect points.
        redirect: "error",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Webhook answered HTTP ${response.status}`);
      return;
    }
    throw new Error(`Channel ${channel} is not configured`);
  }
}

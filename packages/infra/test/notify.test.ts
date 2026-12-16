import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { notifyConfigSchema } from "@sourcinghub/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { formatEvent, Notifier, signWebhook, type MailMessage } from "../src/notify/notifier.ts";

const secrets = (values: Record<string, string>) => ({
  require: async (name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`Secret "${name}" is not configured`);
    return value;
  },
});

let server: Server;
let webhookUrl: string;
const received: { headers: Record<string, string | string[] | undefined>; body: string }[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.writeHead(req.url === "/fail" ? 500 : 204).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  webhookUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function config(webhook = webhookUrl) {
  return notifyConfigSchema.parse({
    channels: {
      telegram: { enabled: true, secret: "tg", chat_id: "-100" },
      email: { enabled: true, smtp_secret: "smtp", to: ["ops@example.com"] },
      webhook: { enabled: true, url: webhook, hmac_secret: "hook" },
    },
    events: {
      "human_task.opened": ["telegram", "webhook"],
      "run.status_changed": { channels: ["telegram", "email"], only_status: ["completed", "failed"] },
      "budget.warning": ["email"],
    },
  });
}

describe("notifier", () => {
  it("routes by event type and status filter", () => {
    const notifier = new Notifier(config(), secrets({}));

    expect(notifier.channelsFor({ type: "human_task.opened" })).toEqual(["telegram", "webhook"]);
    expect(notifier.channelsFor({ type: "run.status_changed", status: "running" })).toEqual([]);
    expect(notifier.channelsFor({ type: "run.status_changed", status: "failed" })).toEqual(["telegram", "email"]);
    expect(notifier.channelsFor({ type: "unknown.event" })).toEqual([]);
  });

  it("sends a signed webhook and a Telegram message, without leaking the bot token on failure", async () => {
    const telegramCalls: string[] = [];
    const notifier = new Notifier(config(), secrets({ tg: "123:SECRET", hook: "s3cret" }), {
      internalWebhookHosts: ["127.0.0.1"],
      transports: {
        fetch: async (input, init) => {
          if (String(input).startsWith("https://api.telegram.org/")) {
            telegramCalls.push(String(init?.body));
            return new Response("nope", { status: 401 });
          }
          return fetch(input, init);
        },
      },
    });

    const outcomes = await notifier.notify({ type: "human_task.opened", task_id: 7, kind: "login_1688", run_id: 3 });

    expect(outcomes).toEqual([
      { channel: "telegram", ok: false, error: "Telegram answered HTTP 401" },
      { channel: "webhook", ok: true },
    ]);
    expect(telegramCalls[0]).toContain("Cần người thao tác");
    const hook = received.at(-1)!;
    const timestamp = String(hook.headers["x-sourcing-timestamp"]);
    expect(hook.headers["x-sourcing-signature"]).toBe(signWebhook("s3cret", timestamp, hook.body));
    expect(JSON.parse(hook.body).event).toMatchObject({ type: "human_task.opened", task_id: 7 });
  });

  it("refuses a webhook pointing at a private address that is not an allow-listed internal host", async () => {
    const notifier = new Notifier(config(), secrets({ hook: "s3cret" }));

    const [outcome] = await notifier.notify({ type: "human_task.opened", task_id: 1 }).then((all) => all.filter((o) => o.channel === "webhook"));

    expect(outcome).toMatchObject({ channel: "webhook", ok: false, error: expect.stringContaining("not a public address") });
  });

  it("sends e-mail with SMTP settings from the secret store and reports missing secrets", async () => {
    const sent: MailMessage[] = [];
    const smtp = JSON.stringify({ host: "smtp.example.com", port: 587, user: "u", pass: "p", from: "bot@example.com" });
    const notifier = new Notifier(config(), secrets({ smtp }), { transports: { sendMail: async (_s, message) => void sent.push(message) } });
    const broken = new Notifier(config(), secrets({}));

    expect(await notifier.notify({ type: "budget.warning", scope: "month" })).toEqual([{ channel: "email", ok: true }]);
    expect(sent[0]).toMatchObject({ to: ["ops@example.com"], subject: "Sắp chạm trần ngân sách" });
    expect(await broken.notify({ type: "budget.warning" })).toEqual([
      { channel: "email", ok: false, error: 'Secret "smtp" is not configured' },
    ]);
  });

  it("formats a readable message with a run link", () => {
    const message = formatEvent({ type: "export.ready", export_id: 5, run_id: 9, download_url: null }, "https://app.example");

    expect(message.text).toBe("File xuất đã sẵn sàng\nexport_id: 5\nrun_id: 9\nhttps://app.example/runs/9");
  });
});

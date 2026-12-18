/**
 * Builds Slack / Discord webhook payloads for agent notifications. Pure (no network),
 * so the shapes are unit-tested; posting is done by the caller.
 */
export function slackPayload(title: string, body: string): { text: string } {
  return { text: `*${title}*\n${body}` }
}

export function discordPayload(title: string, body: string): { content: string } {
  return { content: `**${title}**\n${body}`.slice(0, 1900) }
}

/** Basic sanity check that a webhook URL belongs to the expected host. */
export function isSlackWebhook(url: string): boolean {
  return /^https:\/\/hooks\.slack\.com\//.test(url)
}

export function isDiscordWebhook(url: string): boolean {
  return /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(url)
}

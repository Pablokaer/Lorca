import { log } from './log'

/** Sends a push notification through ntfy (https://ntfy.sh or a self-hosted server). */
export async function sendPush(server: string, topic: string, title: string, body: string, priority = 3): Promise<void> {
  if (!topic) throw new Error('Choose a topic name first.')
  const res = await fetch(`${server.replace(/\/+$/, '')}/${encodeURIComponent(topic)}`, {
    method: 'POST',
    headers: { Title: encodeHeader(title), Priority: String(priority), Tags: 'robot' },
    body,
    signal: AbortSignal.timeout(10000)
  })
  if (!res.ok) throw new Error(`ntfy answered ${res.status}`)
}

/** HTTP headers must be ASCII; ntfy accepts RFC 2047 encoded words. */
function encodeHeader(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`
}

export function pushQuietly(server: string, topic: string, title: string, body: string, priority?: number): void {
  sendPush(server, topic, title, body, priority).catch((e) => log.warn('push failed', e))
}

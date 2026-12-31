import log from 'electron-log/main.js'

export const AI_MODEL = 'claude-haiku-4-5-20251001'
const RETRY_DELAYS_MS = [1000, 3000]
const MAX_DELAY_MS = 10_000
const TIMEOUT_MS = 20_000
/** After giving up, skip requests this long so an invoice's other lines don't each wait again. */
const PAUSE_MS = 60_000

let pausedUntil = 0

const isTemporary = (status: number): boolean => status === 408 || status === 429 || status >= 500

/**
 * Send one prompt to the Claude API and return its text, or null when it can't be had. Network
 * errors, timeouts, rate limits and overloads are retried; a bad key or request is not. Once the
 * retries run out, every request returns null for a minute.
 */
export async function askClaude(
  apiKey: string,
  prompt: string,
  maxTokens: number,
  label: string
): Promise<string | null> {
  if (Date.now() < pausedUntil) {
    log.warn(`AI ${label}: skipped, the service failed moments ago`)
    return null
  }
  for (let attempt = 0; ; attempt++) {
    let retryAfterMs = 0
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: AI_MODEL,
          max_tokens: maxTokens,
          messages: [{ role: 'user', content: prompt }]
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS)
      })
      if (response.ok) {
        const data = await response.json()
        const text = data.content?.[0]?.type === 'text' ? data.content[0].text?.trim() : null
        if (!text) log.warn(`AI ${label}: response had no text`)
        return text || null
      }
      log.error(`AI ${label}: API error (${response.status}):`, await response.text())
      if (!isTemporary(response.status)) return null
      retryAfterMs = Number(response.headers.get('retry-after')) * 1000 || 0
    } catch (err) {
      log.warn(`AI ${label}: request failed:`, err)
    }
    if (attempt >= RETRY_DELAYS_MS.length) {
      log.error(`AI ${label}: gave up after ${attempt + 1} attempts`)
      pausedUntil = Date.now() + PAUSE_MS
      return null
    }
    const delay = Math.min(Math.max(RETRY_DELAYS_MS[attempt], retryAfterMs), MAX_DELAY_MS)
    await new Promise((resolve) => setTimeout(resolve, delay))
  }
}

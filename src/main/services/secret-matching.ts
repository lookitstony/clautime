import type { CustomSecretPattern } from '../../shared/types/secret-scan'

/**
 * What counts as a secret, and how one is replaced. Runs in the secret-scan worker, so it must not
 * import the database, settings or Electron.
 */

/** Pattern definition — regexes stored WITHOUT /g flag to avoid shared mutable state (F02) */
export interface PatternDef {
  id: string
  label: string
  source: string
  flags: string
  severity: 'critical' | 'high' | 'medium'
  redactLabel: string
}

export const PATTERN_DEFS: PatternDef[] = [
  // === LLM / AI providers ===
  {
    id: 'anthropic-api-key',
    label: 'Anthropic API Key',
    source: 'sk-ant-[a-zA-Z0-9\\-_]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-anthropic-api-key'
  },
  {
    id: 'openai-api-key',
    label: 'OpenAI API Key',
    source: 'sk-proj-[a-zA-Z0-9\\-_]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-openai-api-key'
  },
  {
    id: 'google-api-key',
    label: 'Google/Gemini API Key',
    source: 'AIzaSy[a-zA-Z0-9\\-_]{30,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-google-api-key'
  },
  {
    id: 'huggingface-token',
    label: 'HuggingFace Token',
    source: 'hf_[a-zA-Z0-9]{30,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-huggingface-token'
  },

  // === Cloud providers ===
  {
    id: 'aws-access-key',
    label: 'AWS Access Key',
    source: 'AKIA[0-9A-Z]{16}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-aws-access-key'
  },

  // === Cloud providers (continued) ===
  {
    id: 'aws-secret-key',
    label: 'AWS Secret Access Key',
    source:
      '(?:aws_secret_access_key|AWS_SECRET_ACCESS_KEY)\\s*[:=]\\s*["\']?[a-zA-Z0-9/+]{40}["\']?',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-aws-secret-key'
  },
  {
    id: 'azure-devops-pat',
    label: 'Azure DevOps PAT',
    source: '[a-z0-9]{52}AZDO[a-z0-9]{24}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-azure-devops-pat'
  },
  {
    id: 'azure-client-secret',
    label: 'Azure Client Secret',
    source: '(?:client_secret|AZURE_CLIENT_SECRET)\\s*[:=]\\s*["\']?[a-zA-Z0-9~_.\\-]{34,}["\']?',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-azure-client-secret'
  },
  {
    id: 'azure-storage-key',
    label: 'Azure Storage Key',
    source: 'DefaultEndpointsProtocol=https;AccountName=[^;]+;AccountKey=[^;]+',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-azure-storage-key'
  },
  {
    id: 'gcp-service-account',
    label: 'GCP Service Account Key',
    source: '"type"\\s*:\\s*"service_account"',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-gcp-service-account'
  },

  // === Code hosting / CI ===
  {
    id: 'github-pat',
    label: 'GitHub PAT',
    source: 'ghp_[a-zA-Z0-9]{36}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-github-pat'
  },
  {
    id: 'github-oauth',
    label: 'GitHub OAuth Token',
    source: 'gho_[a-zA-Z0-9]{36}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-github-oauth'
  },
  {
    id: 'github-app-token',
    label: 'GitHub App Token',
    source: 'ghu_[a-zA-Z0-9]{36}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-github-app-token'
  },
  {
    id: 'github-fine-grained',
    label: 'GitHub Fine-Grained PAT',
    source: 'github_pat_[a-zA-Z0-9_]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-github-fine-grained'
  },
  {
    id: 'gitlab-pat',
    label: 'GitLab PAT',
    source: 'glpat-[a-zA-Z0-9\\-_]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-gitlab-pat'
  },
  {
    id: 'bitbucket-app-password',
    label: 'Bitbucket App Password',
    source: 'ATBB[a-zA-Z0-9]{32,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-bitbucket-app-password'
  },

  // === Payment / SaaS ===
  {
    id: 'stripe-secret-key',
    label: 'Stripe Secret Key',
    source: 'sk_(?:live|test)_[a-zA-Z0-9]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-stripe-secret-key'
  },
  {
    id: 'stripe-restricted-key',
    label: 'Stripe Restricted Key',
    source: 'rk_(?:live|test)_[a-zA-Z0-9]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-stripe-restricted-key'
  },
  {
    id: 'twilio-api-key',
    label: 'Twilio API Key',
    source: 'SK[a-f0-9]{32}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-twilio-api-key'
  },
  {
    id: 'sendgrid-api-key',
    label: 'SendGrid API Key',
    source: 'SG\\.[a-zA-Z0-9\\-_]{20,}\\.[a-zA-Z0-9\\-_]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-sendgrid-api-key'
  },
  {
    id: 'mailgun-api-key',
    label: 'Mailgun API Key',
    source: 'key-[a-f0-9]{32}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-mailgun-api-key'
  },
  {
    id: 'brevo-api-key',
    label: 'Brevo (Sendinblue) API Key',
    source: 'xkeysib-[a-f0-9]{64}-[a-zA-Z0-9]{16}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-brevo-api-key'
  },
  {
    id: 'resend-api-key',
    label: 'Resend API Key',
    source: 're_[a-zA-Z0-9]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-resend-api-key'
  },

  // === BaaS / Database ===
  {
    id: 'supabase-key',
    label: 'Supabase Key',
    source: 'sbp_[a-f0-9]{40}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-supabase-key'
  },
  {
    id: 'firebase-key',
    label: 'Firebase Key',
    source: 'AAAA[a-zA-Z0-9_\\-]{7}:[a-zA-Z0-9_\\-]{140,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-firebase-key'
  },
  {
    id: 'planetscale-token',
    label: 'PlanetScale Token',
    source: 'pscale_tkn_[a-zA-Z0-9\\-_]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-planetscale-token'
  },
  {
    id: 'planetscale-password',
    label: 'PlanetScale Password',
    source: 'pscale_pw_[a-zA-Z0-9\\-_]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-planetscale-password'
  },

  // === Communication / Collaboration ===
  {
    id: 'slack-token',
    label: 'Slack Token',
    source: 'xox[bpas]-[a-zA-Z0-9\\-]{10,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-slack-token'
  },
  {
    id: 'slack-webhook',
    label: 'Slack Webhook',
    source: 'https?:\\/\\/hooks\\.slack\\.com\\/[^\\s"\']+',
    flags: '',
    severity: 'high',
    redactLabel: 'REDACTED-slack-webhook'
  },
  {
    id: 'discord-bot-token',
    label: 'Discord Bot Token',
    source: '[MN][a-zA-Z0-9\\-_]{23,}\\.[a-zA-Z0-9\\-_]{6}\\.[a-zA-Z0-9\\-_]{27,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-discord-bot-token'
  },
  {
    id: 'telegram-bot-token',
    label: 'Telegram Bot Token',
    source: '[0-9]{8,10}:[a-zA-Z0-9_\\-]{35}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-telegram-bot-token'
  },

  // === Hosting / CDN / Monitoring ===
  {
    id: 'netlify-token',
    label: 'Netlify Token',
    source: 'nfp_[a-zA-Z0-9]{40,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-netlify-token'
  },
  {
    id: 'datadog-api-key',
    label: 'Datadog API Key',
    source: 'dd[a-z][a-f0-9]{38}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-datadog-api-key'
  },
  {
    id: 'sentry-dsn',
    label: 'Sentry DSN',
    source: 'https?:\\/\\/[a-f0-9]{32}@[a-z0-9.]+\\.ingest\\.sentry\\.io\\/[0-9]+',
    flags: '',
    severity: 'high',
    redactLabel: 'REDACTED-sentry-dsn'
  },
  {
    id: 'newrelic-key',
    label: 'New Relic Key',
    source: 'NRAK-[a-zA-Z0-9]{27}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-newrelic-key'
  },
  {
    id: 'linear-api-key',
    label: 'Linear API Key',
    source: 'lin_api_[a-zA-Z0-9]{40,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-linear-api-key'
  },
  {
    id: 'doppler-token',
    label: 'Doppler Token',
    source: 'dp\\.(?:ct|pt|st|sa|scim|audit)\\.[a-zA-Z0-9_\\-]{2,35}\\.[a-zA-Z0-9]{40,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-doppler-token'
  },
  {
    id: 'digitalocean-token',
    label: 'DigitalOcean Token',
    source: 'do[por]_v1_[0-9a-f]{64}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-digitalocean-token'
  },
  {
    id: 'vault-token',
    label: 'HashiCorp Vault Token',
    source: 'hv[sbr]\\.[a-zA-Z0-9]{24,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-vault-token'
  },
  {
    id: 'fly-token',
    label: 'Fly.io Token',
    source: 'fm2_[a-zA-Z0-9+/=_\\-]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-fly-token'
  },

  // === MCP / Tool Tokens ===
  {
    id: 'mcp-token',
    label: 'MCP Tool Token',
    source: 'mcp_[a-zA-Z0-9_]{10,}\\.[a-zA-Z0-9_\\-]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-mcp-token'
  },

  // === Productivity / No-Code ===
  {
    id: 'airtable-pat',
    label: 'Airtable Personal Access Token',
    source: 'pat[a-zA-Z0-9]{14}\\.[a-f0-9]{64}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-airtable-pat'
  },

  // === Communications / VoIP ===
  {
    id: 'vonage-api-key',
    label: 'Vonage/Nexmo API Key',
    source: 'vck_[a-zA-Z0-9]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-vonage-api-key'
  },

  // === E-commerce / Platform ===
  {
    id: 'shopify-token',
    label: 'Shopify Token',
    source: 'shp(?:at|ca|pa|ss|ua)_[a-fA-F0-9]{32,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-shopify-token'
  },
  {
    id: 'replicate-token',
    label: 'Replicate Token',
    source: 'r8_[a-zA-Z0-9]{37}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-replicate-token'
  },
  {
    id: 'groq-api-key',
    label: 'Groq API Key',
    source: 'gsk_[a-zA-Z0-9]{48,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-groq-api-key'
  },
  {
    id: 'railway-token',
    label: 'Railway Token',
    source: 'railway_[a-zA-Z0-9_\\-]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-railway-token'
  },
  {
    id: 'render-api-key',
    label: 'Render API Key',
    source: 'rnd_[a-zA-Z0-9]{20,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-render-api-key'
  },
  {
    id: 'pinecone-api-key',
    label: 'Pinecone API Key',
    source: 'pcsk_[a-zA-Z0-9_]{40,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-pinecone-api-key'
  },

  // === Auth / Identity ===
  {
    id: 'okta-token',
    label: 'Okta API Token',
    source: '00[a-zA-Z0-9_-]{40}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-okta-token'
  },
  {
    id: 'auth0-client-secret',
    label: 'Auth0 Client Secret',
    source:
      '(?:auth0_client_secret|AUTH0_CLIENT_SECRET)\\s*[:=]\\s*["\']?[a-zA-Z0-9_\\-]{32,}["\']?',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-auth0-client-secret'
  },
  {
    id: 'vercel-token',
    label: 'Vercel Token',
    source: 'vercel_[a-zA-Z0-9_\\-]{24,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-vercel-token'
  },
  {
    id: 'cloudflare-api-token',
    label: 'Cloudflare API Token',
    source: 'cf_[a-zA-Z0-9_\\-]{37,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-cloudflare-api-token'
  },

  // === Crypto / Keys / Generic ===
  {
    id: 'private-key',
    label: 'Private Key',
    source:
      '-----BEGIN\\s+(?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----(?:[^-]*(?:-(?!----)[^-]*)*-----END [A-Z ]*PRIVATE KEY-----|(?:(?:\\\\+[nr]|\\s)+[A-Za-z0-9+/=]{20,})+(?:(?:\\\\+[nr]|\\s)+[A-Za-z0-9+/=]+)?)?',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-private-key'
  },
  {
    id: 'jwt-token',
    label: 'JWT Token',
    source: 'eyJ[a-zA-Z0-9_\\-]{20,}\\.[a-zA-Z0-9_\\-]{20,}\\.[a-zA-Z0-9_\\-]{20,}',
    flags: '',
    severity: 'high',
    redactLabel: 'REDACTED-jwt-token'
  },
  {
    id: 'connection-string',
    label: 'Connection String',
    source: '(?:mongodb\\+srv?|postgres(?:ql)?|mysql|redis|amqp):\\/\\/[^\\s"\'`]+',
    flags: '',
    severity: 'high',
    redactLabel: 'REDACTED-connection-string'
  },
  {
    id: 'bearer-token',
    label: 'Bearer Token',
    source: 'Bearer\\s+[a-zA-Z0-9\\-_.~+/]{20,}',
    flags: '',
    severity: 'high',
    redactLabel: 'REDACTED-bearer-token'
  },
  {
    id: 'npm-token',
    label: 'NPM Token',
    source: 'npm_[a-zA-Z0-9]{36}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-npm-token'
  },
  {
    id: 'pypi-token',
    label: 'PyPI Token',
    source: 'pypi-[a-zA-Z0-9\\-_]{50,}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-pypi-token'
  },
  {
    id: 'nuget-api-key',
    label: 'NuGet API Key',
    source: 'oy2[a-z0-9]{43}',
    flags: '',
    severity: 'critical',
    redactLabel: 'REDACTED-nuget-api-key'
  },
  {
    id: 'generic-api-key',
    label: 'Generic API Key/Secret',
    source:
      '(?:api[_-]?key|api[_-]?secret|access[_-]?token|auth[_-]?token|secret[_-]?key)\\s*[:=]\\s*["\']?[a-zA-Z0-9\\-_.]{16,}["\']?',
    flags: 'i',
    severity: 'medium',
    redactLabel: 'REDACTED-api-key'
  },
  {
    id: 'env-secret-assignment',
    label: 'Env/Config Secret',
    source:
      '[A-Z_]*(?:SECRET|PRIVATE|TOKEN|APIKEY|API_KEY|CREDENTIALS|AUTH)[A-Z_]*\\s*[:=]\\s*["\']?[a-zA-Z0-9\\-_.+/]{16,}["\']?',
    flags: '',
    severity: 'medium',
    redactLabel: 'REDACTED-env-secret'
  },
  {
    id: 'password-assignment',
    label: 'Password Assignment',
    source: '(?:password|passwd|pwd)\\s*[:=]\\s*["\']?[^\\s"\']{8,}["\']?',
    flags: 'i',
    severity: 'medium',
    redactLabel: 'REDACTED-password'
  },

  // === JSON/Config format secrets (handles "Key": "value" with optional backslash-escaping in JSONL) ===
  {
    id: 'json-config-secret-key',
    label: 'JSON/Config Secret Key',
    source:
      '(?:ApiKey|ClientSecret|SecretKey|AccessToken|AuthToken|ApiSecret)(?:[\\\\]*")?\\s*:\\s*(?:[\\\\]*")?\\s*[a-zA-Z0-9\\-_.+/~@{}|]{16,}',
    flags: 'i',
    severity: 'high',
    redactLabel: 'REDACTED-config-secret'
  },
  {
    id: 'json-config-password',
    label: 'JSON/Config Password',
    source:
      '(?:password|passwd|pwd)(?:[\\\\]*")?\\s*:\\s*(?:[\\\\]*"\\s*[^"\\\\]{8,}|\\s*[^\\s"\\\\]{8,})',
    flags: 'i',
    severity: 'high',
    redactLabel: 'REDACTED-config-password'
  }
]

/** Create a global regex from a pattern def. Reset lastIndex before reusing it on new text. */
export function makeGlobalRegex(p: PatternDef): RegExp {
  return new RegExp(p.source, p.flags + 'g')
}

export function toPatternDef(p: CustomSecretPattern): PatternDef {
  return {
    id: `custom:${p.id}`,
    label: p.label,
    source: p.source,
    flags: p.flags,
    severity: p.severity,
    redactLabel: p.redactLabel
  }
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** The parts of a stored finding that say what to redact. */
export interface FindingRef {
  id: number
  lineNumber: number
  secretType: string
}

type Range = { start: number; end: number; label: string }
type JsonString = { start: number; end: number; isKey: boolean }

/** Contents of the JSON strings on a line, without their quotes. JSON strings never span lines. */
function jsonStrings(line: string): JsonString[] {
  const strings: JsonString[] = []
  let open = line.indexOf('"')
  while (open !== -1) {
    let close = open + 1
    while (close < line.length && line[close] !== '"') close += line[close] === '\\' ? 2 : 1
    if (close >= line.length) break
    let next = close + 1
    while (line[next] === ' ') next++
    strings.push({ start: open + 1, end: close, isKey: line[next] === ':' })
    open = line.indexOf('"', close + 1)
  }
  return strings
}

/** The JSON escape (such as \\n or \\u00e9) that `at` falls inside, or null between characters. */
function escapeAround(line: string, at: number): { start: number; end: number } | null {
  const escapes = (slash: number): boolean => {
    let run = 0
    while (line[slash - run] === '\\') run++
    return run % 2 === 1
  }
  if (escapes(at - 1)) return { start: at - 1, end: at + (line[at] === 'u' ? 5 : 1) }
  for (let u = at - 1; u >= at - 4; u--) {
    if (line[u] === 'u' && escapes(u - 1)) return { start: u - 1, end: u + 5 }
  }
  return null
}

/** True when a match is only an earlier redaction, such as "password":"[REDACTED-...]". */
export function isRedactionLabel(text: string, pattern: PatternDef): boolean {
  if (!text.includes('[REDACTED-')) return false
  return !new RegExp(pattern.source, pattern.flags).test(text.replace(/\[REDACTED-[\w-]+\]/g, ''))
}

/**
 * Where a pattern's secrets are on a line. In JSON only text inside strings is replaced, so quotes
 * and other fields such as the timestamp survive. `complete` is false when a match has a part that
 * cannot be replaced that way, such as a bare number.
 */
export function secretRanges(
  line: string,
  pattern: PatternDef,
  strings: JsonString[] | null
): { ranges: Range[]; complete: boolean } {
  const label = `[${JSON.stringify(pattern.redactLabel || pattern.label).slice(1, -1)}]`
  const ranges: Range[] = []
  let complete = true
  const eachMatch = (
    text: string,
    onMatch: (start: number, end: number) => number | void
  ): void => {
    const regex = makeGlobalRegex(pattern)
    let match: RegExpExecArray | null
    while ((match = regex.exec(text)) !== null) {
      if (!match[0]) regex.lastIndex++
      else if (!isRedactionLabel(match[0], pattern)) {
        regex.lastIndex = onMatch(match.index, regex.lastIndex) ?? regex.lastIndex
      }
    }
  }
  const add = (start: number, end: number): number => {
    // Never split an escape.
    const from = strings ? (escapeAround(line, start)?.start ?? start) : start
    const to = strings ? (escapeAround(line, end)?.end ?? end) : end
    ranges.push({ start: from, end: to, label })
    return to
  }

  if (!strings) {
    eachMatch(line, (start, end) => void add(start, end))
  } else if (pattern.id.startsWith('custom:')) {
    // Any pattern the user can write, so never let one reach from one field into another, and only
    // touch text the scan itself matched on the whole line.
    const inside: Array<{ start: number; end: number; isKey: boolean }> = []
    for (const text of strings) {
      eachMatch(line.slice(text.start, text.end), (start, end) => {
        inside.push({ start: text.start + start, end: text.start + end, isKey: text.isKey })
      })
    }
    eachMatch(line, (start, end) => {
      const parts = inside.filter((part) => start <= part.start && part.end <= end)
      const reachesValue = strings.some((t) => !t.isKey && t.start < end && start < t.end)
      // Replacing only a field's name would hide the secret in its value from later scans.
      if (!parts.length || (reachesValue && parts.every((part) => part.isKey))) complete = false
      else for (const part of parts) add(part.start, part.end)
    })
  } else {
    // Built-in patterns may start at the key that names the secret; the secret is the value.
    eachMatch(line, (start, end) => {
      const touched = strings.filter((text) => text.start < end && start < text.end)
      const target = touched.find((text) => !text.isKey) ?? touched.find((text) => end <= text.end)
      if (!target) {
        complete = false
        return
      }
      if (pattern.id === 'private-key') {
        // A key can be stored as a list of lines; every one of them is part of the secret.
        for (const text of touched) {
          if (!text.isKey) add(Math.max(start, text.start), Math.min(end, text.end))
        }
      }
      return Math.max(add(Math.max(start, target.start), Math.min(end, target.end)), start + 1)
    })
  }
  return { ranges, complete }
}

/** Join overlapping ranges, so no part of either secret is left behind. */
function mergeRanges(ranges: Range[]): Range[] {
  const merged: Range[] = []
  for (const range of [...ranges].sort((a, b) => a.start - b.start || b.end - a.end)) {
    const last = merged[merged.length - 1]
    if (last && range.start < last.end) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

/**
 * Replace the findings' secrets on their own lines (F03), along with any `others` they overlap:
 * those are the same secret found by another pattern. Returns every finding whose secret is gone.
 * Never turns readable JSON into unreadable JSON: tracked time is read from these files.
 */
export function redactContent(
  content: string,
  findings: FindingRef[],
  others: FindingRef[],
  findPattern: (id: string) => PatternDef | undefined
): { content: string; redacted: FindingRef[] } {
  const lines = content.split('\n')
  const wholeJson = lines.length > 1 && isJson(content)
  const group = (rows: FindingRef[]): Map<number, Map<string, FindingRef[]>> => {
    const byLine = new Map<number, Map<string, FindingRef[]>>()
    for (const row of rows) {
      const byType = byLine.get(row.lineNumber) ?? new Map<string, FindingRef[]>()
      byLine.set(row.lineNumber, byType)
      byType.set(row.secretType, [...(byType.get(row.secretType) ?? []), row])
    }
    return byLine
  }
  const othersByLine = group(others)
  const redacted: FindingRef[] = []

  for (const [lineNumber, byType] of group(findings)) {
    const line = lines[lineNumber - 1]
    if (line === undefined) continue
    const lineIsJson = isJson(line)
    const strings = wholeJson || lineIsJson ? jsonStrings(line) : null
    const rangesOf = (type: string): ReturnType<typeof secretRanges> => {
      const pattern = findPattern(type)
      return pattern ? secretRanges(line, pattern, strings) : { ranges: [], complete: false }
    }

    const wanted: Range[] = []
    const rows: FindingRef[] = []
    for (const [type, typeRows] of byType) {
      const { ranges, complete } = rangesOf(type)
      wanted.push(...ranges)
      if (ranges.length && complete) rows.push(...typeRows)
    }
    let merged = mergeRanges(wanted)
    const waiting = [...(othersByLine.get(lineNumber) ?? [])].map(([type, typeRows]) => ({
      typeRows,
      ...rangesOf(type)
    }))
    const touches = (r: Range): boolean => merged.some((m) => m.start < r.end && r.start < m.end)
    for (let grew = true; grew; ) {
      grew = false
      for (const other of waiting) {
        const overlapping = other.ranges.filter(touches)
        if (!overlapping.length) continue
        // Only the matches that overlap; the rest of the line was not asked for.
        other.ranges = other.ranges.filter((range) => !overlapping.includes(range))
        merged = mergeRanges([...merged, ...overlapping])
        if (!other.ranges.length && other.complete) rows.push(...other.typeRows)
        grew = true
      }
    }
    let result = ''
    let end = 0
    for (const range of merged) {
      result += line.slice(end, range.start) + range.label
      end = range.end
    }
    result += line.slice(end)
    if (!merged.length || (lineIsJson && !isJson(result))) continue

    lines[lineNumber - 1] = result
    redacted.push(...rows)
  }

  const result = lines.join('\n')
  if (wholeJson && !isJson(result)) throw new Error('Redacting would make the file unreadable')
  return { content: result, redacted }
}

/** Safe preview — length hint only, no actual secret content */
export function redactedPreview(secret: string): string {
  return `${secret.length} chars`
}

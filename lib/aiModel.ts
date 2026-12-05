import type Anthropic from '@anthropic-ai/sdk'

// Single place to change the Claude model for the whole site.
export const AI_MODEL = 'claude-sonnet-5-5'

// Sonnet 5.5: "between_tools" = no thinking before the reply (these routes use no
// tools), so responses keep the old latency/cost profile and the token budget
// goes to the JSON answer. The installed SDK predates this value — the cast only
// silences the type; the SDK sends the param as-is.
export const NO_THINKING = { type: 'between_tools' } as unknown as Anthropic.ThinkingConfigParam
export const NO_THINKING_BETA = { type: 'between_tools' } as unknown as Anthropic.Beta.BetaThinkingConfigParam

/** First text block of a response (newer models may prepend non-text blocks). */
export function firstText(content: Array<{ type: string }>): string | null {
  const b = content.find(c => c.type === 'text') as { type: 'text'; text: string } | undefined
  return b ? b.text : null
}

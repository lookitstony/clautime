/** Where generated text came from: the AI, raw commit messages, or a plain template. */
export type TextSource = 'ai' | 'commit' | 'basic'

export interface SourcedText {
  text: string
  source: TextSource
}

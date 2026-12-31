/**
 * M5 question detection — decision B: answer genuine interview questions, skip
 * small talk / filler / logistical chatter. Pure + unit-testable.
 *
 * Precision-first: the engine should almost never fire a cue card on a
 * non-question. When in doubt, skip. Small talk is filtered BEFORE the
 * question test so "Can you hear me?" / "How are you?" never answer.
 */

export interface QuestionVerdict {
  /** Should the answer engine respond to this utterance? */
  answer: boolean
  /** Normalized question text (empty when answer === false). */
  question: string
  /** Why: 'question' | 'small talk' | 'too short' | 'not a question' | 'empty'. */
  reason: string
}

// Small talk / logistics / filler — SKIP even when phrased as a question.
// Standalone acknowledgements require the WHOLE utterance to match, so
// "Okay, so tell me about your background" is not swallowed by "okay".
const SMALLTALK: RegExp[] = [
  /^(hey|hi|hello|yo)\b/,
  /\bhow (are|r|'s|is) (you|ya|y'all|everyone|everybody)\b/,
  /\bhow('s| is) it going\b/,
  /\b(good|great|lovely) (morning|afternoon|evening|day)\b/,
  /\b(can you |could you |are you able to )?hear (me|you|the|anything)\b/,
  /\b(is this |is that |does this |does that )?(working|work|clear|coming through)\b/,
  /\b(testing|test[ ,]*test|mic check|microphone|audio check|one two one two|levels?)\b/,
  /\b(are you )?(there|still with me|on mute|unmute|unmuting)\b/,
  /\b(can you see me|see my (screen|share)|share (my )?screen|screen ?share)\b/,
  /^(okay|ok|alright|sure|right|mm ?hm|uh ?huh|great|good|nice|cool|perfect|thanks|thank you|cheers|wow|interesting|huh|pardon|sorry)\b[.!?\s]*$/,
  /^(next|moving on|let's move on|go ahead|please go ahead|continue|carry on|proceed)\b[.!?\s]*$/,
]

// Strong interrogative openers (contractions match via their prefix:
// "what's"->what, "how's"->how, "can't"->can, "doesn't"->does).
const INTERROGATIVE_START =
  /^(what|why|how|when|where|who|whom|whose|which|do|does|did|are|is|can|could|would|will|have|has|should|shall|may|might|were|am)\b/

// Interview prompt phrases — answer even without a "?".
const PROMPT_PHRASES =
  /\b(tell me about|talk me through|walk me through|walk through|describe|explain|give me an example|share an example|what (is |was )?your (experience|background|approach|thoughts)|why do you want|how (do|would|did) you (handle|deal|approach|manage)|what (was |is )?(a |an |the )?(challenge|accomplishment|failure|time)|what excites you|what motivates you)\b/

const MIN_WORDS = 4

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function evaluateUtterance(raw: string): QuestionVerdict {
  const text = normalize(raw)
  if (!text) return { answer: false, question: '', reason: 'empty' }
  const lower = text.toLowerCase()

  // 1. Skip small talk / logistics / filler (before any question test).
  for (const re of SMALLTALK) {
    if (re.test(lower)) return { answer: false, question: '', reason: 'small talk' }
  }

  // 2. Skip filler / fragments (unless a terse "?" question).
  const words = text.split(' ').filter(Boolean)
  if (words.length < MIN_WORDS && !text.endsWith('?')) {
    return { answer: false, question: '', reason: 'too short' }
  }

  // 3. Answer clear questions.
  if (text.endsWith('?') || INTERROGATIVE_START.test(lower) || PROMPT_PHRASES.test(lower)) {
    return { answer: true, question: text, reason: 'question' }
  }

  // 4. Otherwise it's a statement / fragment — skip.
  return { answer: false, question: '', reason: 'not a question' }
}

/**
 * Classify the head of a streamed auto-answer. In auto mode the LLM decides
 * whether the utterance is a genuine question: it replies with exactly "SKIP"
 * for non-questions, so no card is shown. Because the reply streams token by
 * token the head can be a *partial* "SKIP" — we wait instead of misfiring.
 *  - 'skip'         definitely a SKIP  → show no card
 *  - 'partial-skip' could become SKIP  → wait for more tokens
 *  - 'answer'       a real answer      → show the card
 */
export function classifyAnswerHead(acc: string): 'skip' | 'partial-skip' | 'answer' {
  const head = (acc ?? '').replace(/^\s+/, '')
  if (!head) return 'partial-skip'
  if (/^skip\b/i.test(head)) return 'skip'
  if ('SKIP'.startsWith(head.toUpperCase())) return 'partial-skip'
  return 'answer'
}

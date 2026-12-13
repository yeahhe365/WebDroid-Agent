import { OpenAiClientError } from './openAiErrors'

/**
 * Why a Base URL cannot be used, or null when it is fine.
 *
 * A missing scheme is the common mistake, and it used to fail in a way that hid the
 * real problem: `api.openai.com/v1` became a *relative* URL, so the request went to
 * the app's own origin (`https://<the app host>/api.openai.com/v1/chat/completions`)
 * with the user's `Authorization: Bearer <key>` header attached, and the 404 from
 * that host was reported as "Model API failed with 404". Beyond the confusing
 * message, it handed the API key to whoever serves the page.
 */
export function describeBaseUrlProblem(baseUrl: string): string | null {
  const trimmed = baseUrl.trim()
  if (!trimmed) {
    return 'Base URL is required.'
  }

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    // Retry with a scheme so the hint can name the exact URL the user probably meant.
    // Whitespace is excluded first: browsers differ on whether they accept it inside a
    // host, so letting it through made the same input produce different messages in
    // different engines (and produced hints like "did you mean https://not a url").
    if (!/\s/.test(trimmed)) {
      try {
        const guessed = new URL(`https://${trimmed}`)
        return `Base URL must start with http:// or https:// — did you mean https://${guessed.host}${guessed.pathname.replace(/\/+$/, '')}?`
      } catch {
        // Fall through to the generic message.
      }
    }
    return 'Base URL is not a valid absolute URL.'
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `Base URL must use http or https, not ${url.protocol.replace(':', '')}.`
  }

  return null
}

export function isValidBaseUrl(baseUrl: string): boolean {
  return describeBaseUrlProblem(baseUrl) === null
}

/** Throws with the explanation above so the failure reads correctly in the run log. */
export function assertValidBaseUrl(baseUrl: string): void {
  const problem = describeBaseUrlProblem(baseUrl)
  if (problem) {
    throw new OpenAiClientError(problem)
  }
}

// @ts-check
/** What the phone tells the service, and what the service does of it: pure. */

/** @typedef {{ id: string, title: string, text: string }} Notice */
/** `ask`: the question, with its two answers; null = none now. `say`: how an answer went. @typedef {{ ask?: Notice | null, say?: Notice, checkSec?: number }} News */

/** Without news from home: the phone is away, or has no network. */
export const RETRY_SEC = 300

/**
 * What the notification centre should do with the news: `show` and `take away`. Each notice once.
 * @param {{ asked: string, said: string }} seen What was shown last.
 * @param {News} news
 */
export function changes(seen, news) {
  return {
    ask: news.ask && news.ask.id !== seen.asked ? news.ask : null,
    say: news.say && news.say.id !== seen.said ? news.say : null,
    // Answered, or too late. An answer without the field knows nothing about it.
    withdraw: news.ask === null && seen.asked !== '',
  }
}

/** When to look again, in ms. The clock of the service ticks each minute. @param {number} now @param {number | undefined} checkSec */
export const nextLook = (now, checkSec) => now + Math.max(0, (checkSec ?? RETRY_SEC) - 30) * 1000

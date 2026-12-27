// When a scheduled automation next runs, where its time zone is. Pure, so it
// can be tested with any clock.

import type { AutomationTrigger } from '../../features/automations/types'
import { zonedParts } from '../sequences/schedule'

type Schedule = Extract<AutomationTrigger, { kind: 'schedule' }>

const MINUTE = 60_000
const DAY = 86_400_000

/** The instant a local date and time in a time zone falls on (the later one across a clock change). */
export function zonedTime(day: string, hour: number, minute: number, timeZone: string): Date {
  const [y, m, d] = day.split('-').map(Number)
  const wanted = Date.UTC(y, m - 1, d, hour, minute)
  let guess = wanted
  // Twice: the offset at the first guess can differ from the offset at the answer.
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(guess), timeZone)
    const [py, pm, pd] = p.day.split('-').map(Number)
    guess += wanted - Date.UTC(py, pm - 1, pd, p.hour, p.minute)
  }
  return new Date(guess)
}

const weekdayOf = (day: string) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

const addDays = (day: string, n: number) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d) + n * DAY).toISOString().slice(0, 10)
}

/** The first time after `after` the schedule says to run. */
export function nextScheduledRun(s: Schedule, after: Date): Date {
  if (s.every === 'hour') {
    // Each minute of the next hour or so, for the one whose local minute is the schedule's (zones can be off by half an hour).
    const start = Math.floor(after.getTime() / MINUTE) * MINUTE
    for (let i = 1; i <= 61; i++) {
      const at = new Date(start + i * MINUTE)
      if (zonedParts(at, s.timeZone).minute === s.minute) return at
    }
    return new Date(start + 60 * MINUTE)
  }
  const today = zonedParts(after, s.timeZone).day
  for (let n = 0; n <= 8; n++) {
    const day = addDays(today, n)
    const weekday = weekdayOf(day)
    if (s.every === 'weekday' && (weekday === 0 || weekday === 6)) continue
    if (s.every === 'week' && weekday !== s.weekday) continue
    const at = zonedTime(day, s.hour, s.minute, s.timeZone)
    if (at.getTime() > after.getTime()) return at
  }
  // Unreachable: some day in the next eight always fits.
  return new Date(after.getTime() + DAY)
}

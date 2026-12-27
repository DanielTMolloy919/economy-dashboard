// The ABS took its whole site offline on 23 Dec 2026, answering every request
// with a 503, and expects to be back at 9am AEDT on 4 Jan 2027. Until the cutoff
// a 503 is only a warning; after it, a 503 fails the update like any other error.
const ABS_OUTAGE_CUTOFF = new Date("2027-01-05T00:00:00+11:00");

export class AbsUnavailableError extends Error {}

export function isExpectedAbsOutage(err: unknown, now = new Date()): boolean {
  return err instanceof AbsUnavailableError && now < ABS_OUTAGE_CUTOFF;
}

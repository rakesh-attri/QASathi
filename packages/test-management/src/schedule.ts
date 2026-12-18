import type { Schedule } from './types.js';

/** Parse and validate an "HH:MM" 24-hour time. */
export function parseScheduleTime(time: string): { hour: number; minute: number } {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time.trim());
  if (!m) throw new Error(`Schedule time must be HH:MM in 24-hour form, got "${time}".`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export function validateScheduleInput(input: {
  frequency: Schedule['frequency'];
  time: string;
  weekday?: number;
}): void {
  parseScheduleTime(input.time);
  if (input.frequency === 'weekly') {
    if (input.weekday === undefined || input.weekday < 0 || input.weekday > 6) {
      throw new Error('A weekly schedule needs a weekday from 0 (Sunday) to 6 (Saturday).');
    }
  }
}

/**
 * Next occurrence strictly after `from`, in local time: daily at the
 * schedule time, or weekly on the schedule weekday at that time.
 */
export function nextRunAt(
  schedule: Pick<Schedule, 'frequency' | 'time' | 'weekday'>,
  from: Date,
): Date {
  validateScheduleInput(schedule);
  const { hour, minute } = parseScheduleTime(schedule.time);
  const candidate = new Date(from);
  candidate.setHours(hour, minute, 0, 0);
  if (schedule.frequency === 'daily') {
    if (candidate <= from) candidate.setDate(candidate.getDate() + 1);
    return candidate;
  }
  const target = schedule.weekday ?? 1;
  let add = (target - candidate.getDay() + 7) % 7;
  if (add === 0 && candidate <= from) add = 7;
  candidate.setDate(candidate.getDate() + add);
  return candidate;
}

/** A schedule is due when enabled and its next run time has arrived. */
export function isScheduleDue(schedule: Schedule, at: Date): boolean {
  if (!schedule.enabled) return false;
  const next = schedule.nextRunAt
    ? new Date(schedule.nextRunAt)
    : nextRunAt(schedule, schedule.lastRunAt ? new Date(schedule.lastRunAt) : new Date(0));
  return next <= at;
}

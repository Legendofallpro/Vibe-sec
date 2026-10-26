/** Total hours of a timesheet's entries. */
export function totalHours(entries) {
  return entries.reduce((total, entry) => total + entry.hours, 0);
}

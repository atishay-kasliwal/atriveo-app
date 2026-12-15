export interface NotificationPreferences {
  enabled: boolean;
  categories: Record<string, boolean>;
  quiet: { enabled: boolean; start: number; end: number; timeZone: string };
  reminders: { enabled: boolean; everyHours: number; start: number; end: number; belowGoalOnly: boolean };
  networkJobs: { enabled: boolean; minimum: number };
  jobs: { enabled: boolean; companies: string[]; roles: string[]; match: 'any' | 'all'; minimum: number };
}
export const CATEGORY_LABELS: Record<string, string>;
export function defaultNotificationPreferences(): NotificationPreferences;
export function parseNotificationPreferences(input: unknown): NotificationPreferences;

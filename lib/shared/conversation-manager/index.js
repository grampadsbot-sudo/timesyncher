// Shared zero-dependency Conversation Manager module barrel.

export {
  createGoalConfigResolver,
  deepFreeze,
  normalizeConfigGoalEntry,
} from './goal-config.js';

export {
  GOAL_STATUSES,
  THREAD_STATUSES,
  isManagerEnabled,
  goalCountsAsDone,
  normalizeGoalEntry,
  buildOpenThread,
  normalizeOpenThreads,
  selectNextGoalGap,
  clipText,
  isExplicitStopPhrase,
  isPureStopPhrase,
  buildGenericAppManagerSnapshot,
  sanitizeCustomerManagerState,
  buildGenericCustomerManagerSnapshot,
  buildGenericManagerTimeline,
} from './core.js';

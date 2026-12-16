/** Window event fired when the signed-in user misses a call (server event call:missed). */
export const CALL_MISSED_EVENT = 'ekoflow:call-missed';

export interface CallMissedDetail {
  user_id: string;
  huddle_id: string;
  caller_id: string;
  caller_name: string;
  title?: string | null;
  missed_count: number;
}

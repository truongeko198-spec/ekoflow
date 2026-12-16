/** One definition of "this task is mine" for the desk, the today list, and the workday. */
export type MyTaskRef = {
  assignee_id?: string | null;
  assignee_ids?: string[] | null;
  follower_ids?: string[] | null;
};

const CLOSED = new Set(['done', 'completed', 'cancelled', 'canceled']);

export function isOpenTask(status?: string | null): boolean {
  return !CLOSED.has(String(status || '').toLowerCase());
}

export function isMyTask(task: MyTaskRef, userId: string): boolean {
  if (!userId) return false;
  if (task.assignee_id === userId) return true;
  if (Array.isArray(task.assignee_ids) && task.assignee_ids.includes(userId)) return true;
  if (Array.isArray(task.follower_ids) && task.follower_ids.includes(userId)) return true;
  return false;
}

export function isOnlyFollowing(task: MyTaskRef, userId: string): boolean {
  if (!userId) return false;
  const assigned =
    task.assignee_id === userId ||
    (Array.isArray(task.assignee_ids) && task.assignee_ids.includes(userId));
  return !assigned && Array.isArray(task.follower_ids) && task.follower_ids.includes(userId);
}

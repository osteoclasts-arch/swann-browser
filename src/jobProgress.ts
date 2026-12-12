import type { BackgroundAgentJob, JobProgress } from '../shared/types';

// Membership, order, approvals and terminal states come from full snapshots.
// A late progress message must never restore a deleted job.
export function mergeJobProgress(jobs: BackgroundAgentJob[], { id, currentUrl, step }: JobProgress) {
  const index = jobs.findIndex(job => job.id === id);
  if (index < 0) return jobs;
  const job = jobs[index];
  const steps = job.steps.filter(s => s.step !== step.step && (job.mode !== 'background' || s.step !== 0));
  const next = jobs.slice();
  next[index] = { ...job, currentUrl, steps: [...steps, step] };
  return next;
}

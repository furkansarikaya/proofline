// @ts-check
// The core's record of a run worktree's git folder (A263). It anchored the grants of the Codex permission profile `proofline-worker` (A199, A203, A263, A386); A415 (issue 408)
// removed that profile: a Codex worker runs without the OS sandbox, as a Claude worker, and the hooks guard both. nothing writes the record any more; the removal of a worktree still
// deletes one an older version wrote (core/worktree.mjs, core/runend.mjs).

/** Where the core keeps the record of a run worktree's git folder: `<main>/.agents/local/wt-entries/<id>.entry`, outside the worktree. @param {string} main the main tree @param {string} id the run id */
export const entryRecordPath = (main, id) => `${main}/.agents/local/wt-entries/${id}.entry`;

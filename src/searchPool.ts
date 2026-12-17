// Web Worker pool for the auto-build search.
//
// The beam search itself stays sequential (search.ts); what runs in
// parallel is the set of independent core searches around it: the
// normal / deep / aggressive / linear / noise-restart passes of
// one macro search, the single-recipe searches grouping runs first,
// and speculative subset trials within one size tier. Each of those
// is a SearchTask submitted here; workers execute tasks from a
// shared queue, so nested submissions (a subset trial submitting
// its passes
// while other trials do the same) simply queue instead of
// oversubscribing.
//
// Worker entry point: searchWorkerEntry.ts (search + calc + this
// file), bundled separately at build time and embedded in the page
// as a string (the virtual:search-worker-code module, see
// vite.config.ts); workers start from a Blob URL of that string,
// and the handler installed below answers task messages inside the
// worker. The embedded-code Blob needs no extra asset to deploy
// and works the same under macro/ and macro-dev/.
// If workers cannot start (CSP, old browser, evaluation failure
// in the worker, empty embedded code), the pool marks itself
// unavailable and every task runs locally and sequentially,
// exactly as before parallelisation.
//
// The executor (how a task maps to a core search) is registered by
// search.ts, which keeps this file free of search internals: adding
// a new task kind means extending SearchTask and the executor, not
// touching the pool.

import type { DifficultyDef, MacroParams, SkillDef } from "./calc";
import { SEARCH_WORKER_CODE } from "virtual:search-worker-code";
import type {
  SearchOptions,
  SearchProgress,
  SharedRecipeInput,
  SharedSearchOptions,
  SharedStats,
} from "./search";

export type SearchTask =
  | {
      kind: "macroCore";
      /** Short label for the progress display (which pass / recipe). */
      label: string;
      params: MacroParams;
      difficulty: DifficultyDef;
      skills: SkillDef[];
      options: SearchOptions;
    }
  | {
      kind: "sharedSetCore";
      label: string;
      recipes: SharedRecipeInput[];
      stats: SharedStats;
      skills: SkillDef[];
      options: SharedSearchOptions;
    };

export interface SearchExecutor {
  run: (
    task: SearchTask,
    onProgress: (p: SearchProgress) => void,
    cancelled: () => boolean,
  ) => Promise<unknown>;
  /** Result fabricated when a task is cancelled before it finishes
   *  (the worker is terminated, so no partial result exists). */
  cancelledResult: (task: SearchTask) => unknown;
}

let executor: SearchExecutor | null = null;

export function registerSearchExecutor(e: SearchExecutor): void {
  executor = e;
}

export interface SearchTaskAggregate {
  /** Tasks currently executing (in workers, or locally). */
  active: number;
  queued: number;
  completed: number;
  total: number;
  /** Sum of the latest explored counts of this run's tasks. */
  explored: number;
  /** Tasks currently executing, for a calm per-worker status display
   *  (label plus the latest depth / beam / explored of that task). */
  activeTasks: {
    label: string;
    depth: number;
    beamSize: number;
    explored: number;
  }[];
  /** Worker count in use; 1 means sequential local execution. */
  workers: number;
}

interface RunOptions {
  onProgress?: (taskIndex: number, p: SearchProgress) => void;
  /** Called as each task finishes (anytime provisional results). */
  onTaskResult?: (taskIndex: number, result: unknown) => void;
  onAggregate?: (a: SearchTaskAggregate) => void;
  cancelled?: () => boolean;
  /** 1 forces sequential local execution (verification / fallback);
   *  larger values cap the pool size. Undefined = pool default. */
  maxWorkers?: number;
  /** Raises the intended pool size cap above the default 6 (the
   *  independent 並列実行数引き上げ option passes
   *  BOOSTED_WORKER_CAP so a high-end machine's cores can be used,
   *  whether or not ノイズ再スタート is on). */
  workerCap?: number;
}

/** Worker cap while 並列実行数引き上げ is on: cores-1 up to 15.
 *  This is independent of ノイズ再スタート; it only changes how
 *  many independent searches run at once, never which searches run
 *  or which result is adopted. */
export const BOOSTED_WORKER_CAP = 15;

/** Intended pool size: one core left for the UI, capped at 6 so
 *  concurrent deep searches (beam width 40000 states each) stay
 *  within a sane memory envelope on phones. A 16-thread desktop
 *  gets 6 workers; an 8-thread machine gets 6 as well, 4 threads
 *  get 3. */
export function intendedWorkerCount(cap = 6): number {
  const hc =
    typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 0;
  if (!hc || hc <= 2) return 1;
  return Math.min(cap, hc - 1);
}

// --- Worker-side handler -------------------------------------------------
// Installed when this module evaluates inside a worker (no document).
// The worker bundle's entry (searchWorkerEntry.ts) imports search.ts,
// which registers the executor before any message is handled
// (messages queue until module evaluation finishes).

interface WorkerScope {
  onmessage: ((e: MessageEvent) => void) | null;
  postMessage: (msg: unknown) => void;
}

const workerScope: WorkerScope | null =
  typeof document === "undefined" &&
  typeof self !== "undefined" &&
  typeof (self as WorkerScope).postMessage === "function"
    ? (self as unknown as WorkerScope)
    : null;

if (workerScope) {
  workerScope.onmessage = (e: MessageEvent) => {
    const msg = e.data as
      | { type: "ping"; id: number }
      | { type: "task"; id: number; task: SearchTask };
    if (msg.type === "ping") {
      workerScope.postMessage({
        type: "pong",
        id: msg.id,
        ok: executor !== null,
      });
      return;
    }
    if (msg.type === "task") {
      const { id, task } = msg;
      void (async () => {
        try {
          if (!executor) throw new Error("search executor not registered");
          const result = await executor.run(
            task,
            (p) => workerScope.postMessage({ type: "progress", id, progress: p }),
            () => false,
          );
          workerScope.postMessage({ type: "result", id, result });
        } catch (err) {
          workerScope.postMessage({
            type: "error",
            id,
            message: err instanceof Error ? err.message : String(err),
          });
        }
      })();
    }
  };
}

// --- Main-thread pool ----------------------------------------------------

interface Pending {
  id: number;
  task: SearchTask;
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  onProgress?: (p: SearchProgress) => void;
  onSettle?: (explored: number) => void;
  explored: number;
  lastProgress: SearchProgress | null;
  settled: boolean;
}

interface Slot {
  worker: Worker;
  pending: Pending | null;
  /** Set while the startup ping is outstanding, so a worker that
   *  fails to evaluate fails the ping immediately instead of
   *  waiting out the ping timeout. */
  onStartupError: (() => void) | null;
}

let slots: Slot[] = [];
let queue: Pending[] = [];

/** Memory budget for concurrent searches, in units where 1 = one
 *  normal single-recipe search (beam width 10000). Deep search
 *  keeps 4x the beam; a shared search's states carry per-recipe
 *  arrays and longer signatures, so it weighs more per beam slot.
 *  Without a budget, 並列実行数引き上げ at 15 workers running
 *  deep shared subset trials (beam 20000, candidate pool an order
 *  of magnitude larger per depth) OOM-crashed the tab on a 32GB
 *  desktop: the renderer limit hits long before system memory.
 *  The budget keeps light searches at full parallelism (a deep
 *  pass at 4 plus fourteen normal passes fits exactly) while
 *  heavy shared trials queue instead of piling up. It only
 *  changes when searches run, never which run or what is adopted.
 *  navigator.deviceMemory (Chrome, capped at 8) shrinks the
 *  budget on low-memory devices. 並列実行数引き上げ raises both
 *  the worker cap (6 -> 15) and this budget (18 -> 27): it is
 *  the 超ハイスペック向け switch, and the crash that motivated
 *  the budget happened at an estimated concurrent weight of
 *  37-54, so 27 keeps a margin while letting a full-set deep
 *  shared search (18) run alongside normal passes. */
let budgetBoosted = false;

function memoryBudget(): number {
  const base = budgetBoosted ? 27 : 18;
  const dm = (navigator as { deviceMemory?: number }).deviceMemory;
  if (dm !== undefined && dm <= 2) return base / 3;
  if (dm !== undefined && dm <= 4) return base / 2;
  return base;
}

function taskWeight(task: SearchTask): number {
  const beam = (task.options.beamWidth ?? 10000) / 10000;
  const deep = task.options.deepSearch ? 4 : 1;
  if (task.kind === "sharedSetCore") {
    return beam * deep * (1 + task.recipes.length * 0.5);
  }
  return beam * deep;
}

/** True while queued searches are waiting on the memory budget
 *  rather than on a free worker (for the progress display). */
export function searchMemoryLimited(): boolean {
  if (queue.length === 0) return false;
  const busy = slots.filter((s) => s.pending);
  if (busy.length >= activeWorkerCap) return false;
  const running = busy.reduce(
    (sum, s) => sum + (s.pending ? taskWeight(s.pending.task) : 0),
    0,
  );
  return queue.every((p) => running + taskWeight(p.task) > memoryBudget());
}

let idleTimer: ReturnType<typeof setTimeout> | null = null;

/** Terminate idle workers so their heaps return to the browser
 *  between searches instead of staying resident in the tab. The
 *  pool recreates workers on the next search. */
function scheduleIdleTerminate(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (queue.length > 0 || slots.some((s) => s.pending)) return;
    for (const slot of slots) {
      try {
        slot.worker.terminate();
      } catch {
        // already gone
      }
    }
    slots = [];
  }, 20000);
}
/** Concurrency cap of the current run, set by ensureSearchPool.
 *  The pool may hold more workers than the cap (grown for a
 *  ノイズ再スタート run); dispatch keeps the extras idle so a later
 *  normal run is back to the default cap. */
let activeWorkerCap = 6;
let nextId = 1;
let poolAvailable: boolean | null = null;
let poolPromise: Promise<number> | null = null;

function settle(pending: Pending, result: unknown): void {
  if (pending.settled) return;
  pending.settled = true;
  const explored = (result as { explored?: number } | null)?.explored;
  if (typeof explored === "number") pending.explored = explored;
  pending.onSettle?.(pending.explored);
  pending.resolve(result);
}

function dispatch(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  let busy = slots.filter((s) => s.pending).length;
  let runningWeight = slots.reduce(
    (sum, s) => sum + (s.pending ? taskWeight(s.pending.task) : 0),
    0,
  );
  const budget = memoryBudget();
  for (const slot of slots) {
    if (busy >= activeWorkerCap) return;
    if (slot.pending) continue;
    // First queued task that fits the memory budget; a task heavier
    // than the whole budget still runs when nothing else is running.
    const idx = queue.findIndex(
      (p) => busy === 0 || runningWeight + taskWeight(p.task) <= budget,
    );
    if (idx < 0) return;
    const [pending] = queue.splice(idx, 1);
    if (!pending) return;
    slot.pending = pending;
    busy++;
    runningWeight += taskWeight(pending.task);
    slot.worker.postMessage({ type: "task", id: pending.id, task: pending.task });
  }
  if (queue.length === 0 && busy === 0) scheduleIdleTerminate();
}

async function runLocally(pending: Pending, cancelled?: () => boolean): Promise<void> {
  if (pending.settled) return;
  if (!executor) {
    pending.reject(new Error("search executor not registered"));
    return;
  }
  if (cancelled?.()) {
    settle(pending, executor.cancelledResult(pending.task));
    return;
  }
  try {
    const result = await executor.run(
      pending.task,
      (p) => {
        pending.explored = p.explored;
        pending.lastProgress = p;
        pending.onProgress?.(p);
      },
      cancelled ?? (() => false),
    );
    settle(pending, result);
  } catch (err) {
    if (!pending.settled) {
      pending.settled = true;
      pending.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }
}

/** Worker failure mid-run: mark the pool unavailable and finish every
 *  unfinished task locally, so a broken worker environment degrades
 *  to the sequential search instead of failing the build. */
function failoverToLocal(): void {
  poolAvailable = false;
  const unfinished: Pending[] = [...queue];
  queue = [];
  for (const slot of slots) {
    if (slot.pending) unfinished.push(slot.pending);
    slot.pending = null;
    try {
      slot.worker.terminate();
    } catch {
      // already gone
    }
  }
  slots = [];
  void (async () => {
    for (const pending of unfinished) {
      await runLocally(pending);
    }
  })();
}

let workerCodeUrl: string | null = null;

/** A worker that just ran a heavy search keeps a large heap
 *  resident for its next task, so tab memory ratchets up over a
 *  long run. Terminate and recreate it instead: startup cost is
 *  negligible next to a deep shared search. The fresh worker
 *  queues messages until its module evaluates, so dispatch can
 *  hand it work immediately. */
function recycleIfHeavy(slot: Slot, task: SearchTask): void {
  if (taskWeight(task) < 7) return;
  const idx = slots.indexOf(slot);
  if (idx < 0) return;
  try {
    slot.worker.terminate();
  } catch {
    // already gone
  }
  slots[idx] = createSlot();
}

function createSlot(): Slot {
  // One shared Blob URL for every worker; not revoked, because the
  // hosting layer tracks page-created object URLs and the pool may
  // recreate workers after a cancel.
  workerCodeUrl ??= URL.createObjectURL(
    new Blob([SEARCH_WORKER_CODE], { type: "text/javascript" }),
  );
  const worker = new Worker(workerCodeUrl);
  const slot: Slot = { worker, pending: null, onStartupError: null };
  worker.onmessage = (e: MessageEvent) => {
    const msg = e.data as
      | { type: "pong"; id: number; ok: boolean }
      | { type: "progress"; id: number; progress: SearchProgress }
      | { type: "result"; id: number; result: unknown }
      | { type: "error"; id: number; message: string };
    if (msg.type === "pong") {
      const waiter = pingWaiters.get(msg.id);
      if (waiter) {
        pingWaiters.delete(msg.id);
        waiter(msg.ok);
      }
      return;
    }
    const pending = slot.pending;
    if (!pending || pending.id !== msg.id) return;
    if (msg.type === "progress") {
      pending.explored = msg.progress.explored;
      pending.lastProgress = msg.progress;
      pending.onProgress?.(msg.progress);
    } else if (msg.type === "result") {
      slot.pending = null;
      settle(pending, msg.result);
      recycleIfHeavy(slot, pending.task);
      dispatch();
    } else if (msg.type === "error") {
      // A task-level error (not a dead worker): retry it locally once.
      slot.pending = null;
      void runLocally(pending);
      recycleIfHeavy(slot, pending.task);
      dispatch();
    }
  };
  worker.onerror = () => {
    if (slot.onStartupError) {
      const onStartupError = slot.onStartupError;
      slot.onStartupError = null;
      onStartupError();
    } else if (poolAvailable) {
      failoverToLocal();
    }
  };
  return slot;
}

const pingWaiters = new Map<number, (ok: boolean) => void>();

function pingSlot(slot: Slot): Promise<boolean> {
  return new Promise((resolve) => {
    const id = nextId++;
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      pingWaiters.delete(id);
      slot.onStartupError = null;
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 10000);
    pingWaiters.set(id, finish);
    slot.onStartupError = () => finish(false);
    try {
      slot.worker.postMessage({ type: "ping", id });
    } catch {
      finish(false);
    }
  });
}

/** Start the pool if needed and return the effective parallelism
 *  (1 = sequential local execution). Safe to call before every
 *  search; workers are reused across searches. */
export async function ensureSearchPool(
  maxWorkers?: number,
  workerCap?: number,
): Promise<number> {
  // Inside a worker there is no pool: core searches never submit
  // further tasks, and anything submitted there runs locally.
  // Empty embedded code (worker bundle generation failed at build
  // time) likewise means sequential execution.
  if (workerScope || !SEARCH_WORKER_CODE) return 1;
  const target = Math.min(
    intendedWorkerCount(workerCap ?? 6),
    maxWorkers === undefined ? Infinity : Math.max(1, Math.trunc(maxWorkers)),
  );
  if (target <= 1) return 1;
  if (poolAvailable === false) return 1;
  activeWorkerCap = target;
  budgetBoosted = workerCap !== undefined;
  dispatch();
  if (slots.length >= target) return target;
  if (!poolPromise) {
    poolPromise = (async () => {
      try {
        const fresh: Slot[] = [];
        while (slots.length + fresh.length < target) {
          fresh.push(createSlot());
        }
        const pings = await Promise.all(fresh.map((s) => pingSlot(s)));
        if (pings.some((ok) => !ok)) {
          for (const s of fresh) {
            try {
              s.worker.terminate();
            } catch {
              // ignore
            }
          }
          poolAvailable = false;
          return 1;
        }
        slots = [...slots, ...fresh];
        poolAvailable = true;
        dispatch();
        return slots.length;
      } catch {
        poolAvailable = false;
        return 1;
      } finally {
        poolPromise = null;
      }
    })();
  }
  return poolPromise.then((n) => Math.min(n, target));
}

/** Terminate all workers and resolve every unfinished task with its
 *  cancelled result. The pool recreates workers on the next search. */
export function cancelSearchPool(): void {
  const unfinished: Pending[] = [...queue];
  queue = [];
  for (const slot of slots) {
    if (slot.pending) unfinished.push(slot.pending);
    slot.pending = null;
    try {
      slot.worker.terminate();
    } catch {
      // ignore
    }
  }
  slots = [];
  if (executor) {
    for (const pending of unfinished) {
      settle(pending, executor.cancelledResult(pending.task));
    }
  }
}

/** Run tasks through the pool (or locally and sequentially when the
 *  pool is unavailable / maxWorkers is 1), preserving order. */
export async function runSearchTasks<T>(
  tasks: SearchTask[],
  options: RunOptions = {},
): Promise<T[]> {
  const workers = await ensureSearchPool(
    options.maxWorkers,
    options.workerCap,
  );
  let completed = 0;
  let lastAggregateAt = 0;
  const exploredByTask = tasks.map(() => 0);
  const emitAggregate = (force = false) => {
    if (!options.onAggregate) return;
    const now = performance.now();
    if (!force && now - lastAggregateAt < 500) return;
    lastAggregateAt = now;
    const activeTasks: SearchTaskAggregate["activeTasks"] = [];
    let active = 0;
    if (workers > 1) {
      for (const slot of slots) {
        if (slot.pending && tasks.some((t) => t === slot.pending?.task)) {
          active++;
          activeTasks.push({
            label: slot.pending.task.label,
            depth: slot.pending.lastProgress?.depth ?? 0,
            beamSize: slot.pending.lastProgress?.beamSize ?? 0,
            explored: slot.pending.explored,
          });
        }
      }
    }
    options.onAggregate({
      active: workers > 1 ? active : completed < tasks.length ? 1 : 0,
      queued: Math.max(0, tasks.length - completed - active),
      completed,
      total: tasks.length,
      explored: exploredByTask.reduce((a, b) => a + b, 0),
      activeTasks,
      workers,
    });
  };
  emitAggregate(true);

  if (workers <= 1) {
    const results: T[] = [];
    for (let i = 0; i < tasks.length; i++) {
      const task = tasks[i] as SearchTask;
      const result = await new Promise<unknown>((resolve, reject) => {
        const pending: Pending = {
          id: nextId++,
          task,
          resolve,
          reject,
          explored: 0,
          lastProgress: null,
          settled: false,
          onProgress: (p) => {
            exploredByTask[i] = p.explored;
            options.onProgress?.(i, p);
            emitAggregate();
          },
          onSettle: (explored) => {
            exploredByTask[i] = explored;
            completed++;
            emitAggregate(true);
          },
        };
        void runLocally(pending, options.cancelled);
      });
      results.push(result as T);
      options.onTaskResult?.(i, result);
    }
    emitAggregate(true);
    return results;
  }

  const promises = tasks.map(
    (task, i) =>
      new Promise<unknown>((resolve, reject) => {
        const pending: Pending = {
          id: nextId++,
          task,
          resolve,
          reject,
          explored: 0,
          lastProgress: null,
          settled: false,
          onProgress: (p) => {
            exploredByTask[i] = p.explored;
            options.onProgress?.(i, p);
            emitAggregate();
          },
          onSettle: (explored) => {
            exploredByTask[i] = explored;
            completed++;
            emitAggregate(true);
          },
        };
        queue.push(pending);
      }).then((result) => {
        options.onTaskResult?.(i, result);
        return result;
      }),
  );
  dispatch();
  // Cancellation: the UI flips a flag; poll it and terminate workers
  // so a long task does not block the cancel.
  let cancelTimer: ReturnType<typeof setInterval> | null = null;
  if (options.cancelled) {
    cancelTimer = setInterval(() => {
      if (options.cancelled?.()) cancelSearchPool();
    }, 100);
  }
  try {
    const results = await Promise.all(promises);
    emitAggregate(true);
    return results as T[];
  } finally {
    if (cancelTimer) clearInterval(cancelTimer);
  }
}

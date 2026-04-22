import type { DbActor, DbTask, DbItem, DbArtifact } from "../domain.js";
import type { Runtime } from "../runtime.js";
import { shouldAutoRetryTask } from "./recovery.js";

export interface GraphQueries {
  areDependenciesMet: (task: DbTask) => Promise<boolean>;
  hasUnfinishedChildren: (task: DbTask) => Promise<boolean>;
  findReadyTasks: (sessionId: string) => Promise<DbTask[]>;
  unblockParents: (completedTask: DbTask) => Promise<void>;
  findAssignedActor: (task: DbTask) => Promise<DbActor | undefined>;
  getDependencyTasks: (task: DbTask) => Promise<DbTask[]>;
  getDependencyArtifacts: (task: DbTask) => Promise<DbArtifact[]>;
  getArtifactsProducedByTask: (taskId: string) => Promise<DbArtifact[]>;
  getTaskItems: (taskId: string) => Promise<DbItem[]>;
  getSessionActors: (sessionId: string) => Promise<DbActor[]>;
  getSessionTasks: (sessionId: string) => Promise<DbTask[]>;
}

const PRIORITY_ORDER: Record<string, number> = { critical: 1, high: 2, medium: 3, low: 4 };
const priorityNum = (p: string) => PRIORITY_ORDER[p] ?? 3;

const byNewestArtifact = (a: DbArtifact, b: DbArtifact) =>
  b.version - a.version || b.createdAt.getTime() - a.createdAt.getTime();

const latestArtifacts = (artifacts: DbArtifact[]): DbArtifact[] => {
  const byPath = new Map<string, DbArtifact>();
  for (const a of artifacts.sort(byNewestArtifact)) {
    if (!byPath.has(a.path)) byPath.set(a.path, a);
  }
  return Array.from(byPath.values()).sort((a, b) => a.path.localeCompare(b.path));
};

export function createGraphQueries(rt: Runtime): GraphQueries {
  const areDependenciesMet = async (task: DbTask): Promise<boolean> => {
    const deps = await rt.relations.find(
      r => r.fromKind === 'task' && r.fromId === task.id && r.relationType === 'depends_on',
    );
    for (const dep of deps) {
      const depTask = await rt.tasks.getById(dep.toId);
      if (!depTask || depTask.status !== 'done') return false;
    }
    return true;
  };

  const hasUnfinishedChildren = async (task: DbTask): Promise<boolean> => {
    const children = await rt.tasks.find(t => t.parentTaskId === task.id);
    return children.some(t => t.status !== 'done' && t.status !== 'blocked');
  };

  const findReadyTasks = async (sessionId: string): Promise<DbTask[]> => {
    const candidates = await rt.tasks.find(
      t => t.sessionId === sessionId && (
        t.status === 'todo'
        || t.status === 'waiting'
        || t.status === 'blocked'
      ),
    );

    const ready: DbTask[] = [];
    for (const task of candidates) {
      if (task.status === 'todo') {
        if (!await areDependenciesMet(task)) continue;
        ready.push(task);
        continue;
      }

      if (task.status === 'waiting') {
        if (await areDependenciesMet(task) && !await hasUnfinishedChildren(task)) {
          await rt.tasks.update(task.id, { status: 'todo' });
          ready.push({ ...task, status: 'todo' });
        }
        continue;
      }

      if (task.status === 'blocked' && shouldAutoRetryTask(task)) {
        await rt.tasks.update(task.id, { status: 'todo' });
        ready.push({ ...task, status: 'todo' });
      }
    }

    return ready.sort((a, b) => priorityNum(a.priority) - priorityNum(b.priority));
  };

  const unblockParents = async (completedTask: DbTask): Promise<void> => {
    if (!completedTask.parentTaskId) return;
    const parent = await rt.tasks.getById(completedTask.parentTaskId);
    if (!parent || parent.status !== 'waiting') return;
    if (await hasUnfinishedChildren(parent)) return;
    if (!await areDependenciesMet(parent)) return;
    await rt.tasks.update(parent.id, { status: 'todo' });
  };

  const findAssignedActor = async (task: DbTask): Promise<DbActor | undefined> => {
    const rels = await rt.relations.find(
      r => r.fromKind === 'task' && r.fromId === task.id && r.relationType === 'assigned_to',
    );
    if (rels.length === 0) return undefined;
    return rt.actors.getById(rels[0]!.toId);
  };

  const getDependencyTasks = async (task: DbTask): Promise<DbTask[]> => {
    const rels = await rt.relations.find(
      r => r.fromKind === 'task' && r.fromId === task.id && r.relationType === 'depends_on',
    );
    const tasks = await Promise.all(rels.map(r => rt.tasks.getById(r.toId)));
    return tasks.filter(Boolean) as DbTask[];
  };

  const getArtifactsProducedByTask = async (taskId: string): Promise<DbArtifact[]> => {
    const rels = await rt.relations.find(
      r => r.fromKind === 'task' && r.fromId === taskId
        && r.relationType === 'produces' && r.toKind === 'artifact',
    );
    const artifacts = await Promise.all(rels.map(r => rt.artifacts.getById(r.toId)));
    return latestArtifacts(artifacts.filter(Boolean) as DbArtifact[]);
  };

  const getDependencyArtifacts = async (task: DbTask): Promise<DbArtifact[]> => {
    const depTasks = await getDependencyTasks(task);
    const all = (await Promise.all(depTasks.map(t => getArtifactsProducedByTask(t.id)))).flat();
    return latestArtifacts(all);
  };

  const getTaskItems = async (taskId: string): Promise<DbItem[]> =>
    rt.items.find(i => i.taskId === taskId);

  const getSessionActors = async (sessionId: string): Promise<DbActor[]> =>
    rt.actors.find(a => a.sessionId === sessionId);

  const getSessionTasks = async (sessionId: string): Promise<DbTask[]> =>
    rt.tasks.find(t => t.sessionId === sessionId);

  return {
    areDependenciesMet,
    hasUnfinishedChildren,
    findReadyTasks,
    unblockParents,
    findAssignedActor,
    getDependencyTasks,
    getDependencyArtifacts,
    getArtifactsProducedByTask,
    getTaskItems,
    getSessionActors,
    getSessionTasks,
  };
}

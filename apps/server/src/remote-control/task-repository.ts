import type { RemoteTask } from "./model.js";

export interface RemoteTaskRepository {
  ready(): Promise<void>;
  loadAll(): Promise<RemoteTask[]>;
  save(task: RemoteTask): Promise<void>;
  delete(taskId: string): Promise<void>;
}

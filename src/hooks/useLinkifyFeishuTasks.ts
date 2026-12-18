import { useEffect, useRef } from "react";
import type { Task } from "../types";
import { findBareFeishuLinks, linkifyFeishuMarkdown } from "../utils/feishu";
import { resolveFeishuTitle } from "../utils/feishuResolver";

/**
 * Convert bare Feishu URLs in task descriptions into Markdown links once
 * their titles are known. The stored Markdown (and GitLab Issue) is updated;
 * no view-layer label replacement is performed.
 */
export function useLinkifyFeishuTasks(
  tasks: Task[],
  updateTask: (id: string, patch: Partial<Task>) => void,
) {
  const latestRef = useRef(tasks);
  latestRef.current = tasks;
  const attemptedRef = useRef(new Set<string>());

  useEffect(() => {
    const pending = tasks.filter((task) => {
      const attempt = `${task.id}\u0000${task.description}`;
      return !attemptedRef.current.has(attempt) && findBareFeishuLinks(task.description).length > 0;
    });
    if (pending.length === 0) return;
    for (const task of pending) {
      const attempt = `${task.id}\u0000${task.description}`;
      attemptedRef.current.add(attempt);
    }

    for (const task of pending) {
      void linkifyFeishuMarkdown(task.description, resolveFeishuTitle).then((result) => {
        if (result.markdown === task.description) return;
        const current = latestRef.current.find((item) => item.id === task.id);
        if (current && current.description === task.description) {
          updateTask(task.id, { description: result.markdown });
        }
      });
    }
  }, [tasks, updateTask]);
}

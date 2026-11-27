"use client";

import { useState } from "react";
import { useMe } from "@/components/session";
import { NewTaskButton, TaskRows } from "@/components/task-list";
import { Card, Loading, PageHeader, Select, Tabs } from "@/components/ui";
import { trpc } from "@/lib/trpc";

export default function TasksPage() {
  const me = useMe();
  const users = trpc.users.list.useQuery().data ?? [];
  const [who, setWho] = useState<string>(me.id);
  const [status, setStatus] = useState<"open" | "done" | "all">("open");
  const tasks = trpc.tasks.list.useQuery({
    assigneeId: who === "all" ? undefined : who === "none" ? null : who,
    status,
  });

  return (
    <>
      <PageHeader
        title="Tasks"
        description="Follow-ups you created and tasks started by playbooks."
        actions={
          <>
            <Select className="w-44" value={who} onChange={(e) => setWho(e.target.value)} aria-label="Assignee">
              <option value={me.id}>My tasks</option>
              <option value="all">Everyone</option>
              <option value="none">Unassigned</option>
              {users
                .filter((u) => u.id !== me.id)
                .map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
            </Select>
            <NewTaskButton />
          </>
        }
      />
      <Tabs
        value={status}
        onChange={setStatus}
        tabs={[
          { id: "open", label: "Open" },
          { id: "done", label: "Done" },
          { id: "all", label: "All" },
        ]}
      />
      <Card>{tasks.data ? <TaskRows tasks={tasks.data} /> : <Loading />}</Card>
    </>
  );
}

"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { PlaybookEditor } from "@/components/playbook-editor";
import { ErrorBox, Loading, PageHeader } from "@/components/ui";
import { trpc } from "@/lib/trpc";

export default function PlaybookPage() {
  const { id } = useParams<{ id: string }>();
  const q = trpc.playbooks.get.useQuery({ id });
  if (q.error) return <ErrorBox error={q.error} />;
  if (!q.data) return <Loading />;
  return (
    <>
      <Link href="/playbooks" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Playbooks
      </Link>
      <PageHeader title={q.data.name} />
      <PlaybookEditor key={q.data.updatedAt.toString()} playbook={q.data} />
    </>
  );
}

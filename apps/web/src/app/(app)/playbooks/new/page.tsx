"use client";

import { PlaybookEditor } from "@/components/playbook-editor";
import { PageHeader } from "@/components/ui";

export default function NewPlaybookPage() {
  return (
    <>
      <PageHeader title="New playbook" />
      <PlaybookEditor />
    </>
  );
}

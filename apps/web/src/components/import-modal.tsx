"use client";

import { Upload } from "lucide-react";
import { useState } from "react";
import { trpc, type RouterOutputs } from "@/lib/trpc";
import { useToast } from "./toast";
import { Badge, Button, ErrorBox, Modal } from "./ui";

type Summary = RouterOutputs["companies"]["import"];

export function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const utils = trpc.useUtils();
  const toast = useToast();
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<Summary | null>(null);
  const imp = trpc.companies.import.useMutation();

  const reset = () => {
    setCsv(null);
    setPreview(null);
    setFileName("");
    imp.reset();
  };
  const close = () => {
    reset();
    onClose();
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setCsv(text);
    setFileName(file.name);
    imp.mutate({ csv: text, dryRun: true }, { onSuccess: setPreview });
  };

  const run = () =>
    csv &&
    imp.mutate(
      { csv },
      {
        onSuccess: async (r) => {
          await utils.companies.invalidate();
          await utils.dashboard.invalidate();
          toast(`Imported: ${r.created} created, ${r.updated} updated`);
          close();
        },
      },
    );

  return (
    <Modal
      open={open}
      onClose={close}
      wide
      title="Import companies from CSV"
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button disabled={!preview || preview.created + preview.updated === 0} loading={imp.isPending && !!preview} onClick={run}>
            Import {preview ? preview.created + preview.updated : ""} rows
          </Button>
        </>
      }
    >
      {!preview ? (
        <>
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-line px-6 py-10 text-center hover:border-leaf-500 hover:bg-leaf-50/40">
            <Upload className="mb-2 size-6 text-muted" />
            <span className="text-sm font-medium">{imp.isPending ? "Checking file…" : "Choose a CSV file"}</span>
            <span className="mt-1 text-xs text-muted">First row must be headers. A “name” column is required.</span>
            <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} />
          </label>
          <p className="mt-3 text-xs leading-relaxed text-muted">
            Recognised columns: name, domain, external_id, plan, seats, mrr or arr, renewal_date, start_date, status, owner_email, nps,
            open_tickets, currency, plus any custom field by its key. Existing companies are matched by external_id, then domain, then
            name, and updated in place.
          </p>
          <ErrorBox error={imp.error} />
        </>
      ) : (
        <div className="space-y-4">
          <div className="text-sm">
            <span className="font-medium">{fileName}</span>: <Badge tone="green">{preview.created} new</Badge>{" "}
            <Badge tone="blue">{preview.updated} updates</Badge> {preview.skipped > 0 && <Badge tone="red">{preview.skipped} skipped</Badge>}
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-muted">Column mapping</div>
            <div className="flex flex-wrap gap-1.5">
              {preview.columns.map((c) => (
                <span key={c.header} className="rounded-md border border-line px-2 py-1 text-xs">
                  {c.header} → <span className={c.field.startsWith("custom.") ? "text-muted" : "font-medium"}>{c.field}</span>
                </span>
              ))}
            </div>
            <p className="mt-1 text-xs text-muted">Columns mapped to custom.* are ignored unless that custom field exists in Settings.</p>
          </div>
          {preview.errors.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-medium text-red-700">Problems</div>
              <ul className="max-h-40 overflow-y-auto rounded-lg border border-red-100 bg-red-50/50 p-2 text-xs">
                {preview.errors.map((e, i) => (
                  <li key={i}>
                    Line {e.line}: {e.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.warnings.length > 0 && (
            <ul className="text-xs text-amber-800">
              {preview.warnings.slice(0, 10).map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          <Button variant="ghost" size="sm" onClick={reset}>
            Choose another file
          </Button>
          <ErrorBox error={preview && imp.error} />
        </div>
      )}
    </Modal>
  );
}

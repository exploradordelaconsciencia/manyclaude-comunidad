"use client";

import { useState } from "react";

/** Un dato para pegar en Meta, con botón de copiar. */
export default function CopyField({
  label,
  value,
  hint,
}: {
  label: string;
  value: string | null;
  hint?: string;
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    if (!value) return;
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="border-b border-border py-3 last:border-b-0">
      <p className="text-sm text-muted">{label}</p>
      <div className="mt-1 flex items-center gap-3">
        <code className="min-w-0 flex-1 break-all rounded bg-surface-hover px-2 py-1 text-sm">
          {value ?? "— falta configurarlo —"}
        </code>
        {value ? (
          <button
            type="button"
            onClick={copy}
            className="shrink-0 rounded border border-border px-3 py-1 text-sm hover:border-border-hover"
          >
            {copied ? "Copiado ✓" : "Copiar"}
          </button>
        ) : null}
      </div>
      {hint ? <p className="mt-1 text-xs text-muted">{hint}</p> : null}
    </div>
  );
}

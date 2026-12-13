"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { ModalDialog } from "./ModalDialog";
import { STUDY_DOMAINS } from "@/lib/domains";
import type { DomainCategory, Subject } from "@/lib/types";

interface SubjectModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: (subject: Subject) => void;
  initialSubject?: Subject | null;
}

function SubjectForm({
  onClose,
  onSaved,
  initialSubject,
}: Omit<SubjectModalProps, "open">) {
  const [title, setTitle] = useState(initialSubject?.title || "");
  const [objective, setObjective] = useState(initialSubject?.objective || "");
  const [domain, setDomain] = useState<DomainCategory>(
    initialSubject?.domain_category || "infra"
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const coreTriad = STUDY_DOMAINS.filter((d) => d.group === "Core Triad");
  const extended = STUDY_DOMAINS.filter((d) => d.group === "Extended Domains");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !objective.trim()) {
      setError("Please enter both a target subject and a concrete objective.");
      return;
    }
    setSaving(true);
    setError(null);

    try {
      const url = initialSubject
        ? `/api/subjects/${initialSubject.id}`
        : "/api/subjects";
      const method = initialSubject ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          objective: objective.trim(),
          domain_category: domain,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to save subject.");
      onSaved(data.subject);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save subject.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label
          htmlFor="subject-title"
          className="mb-1.5 block text-sm font-medium text-[#1c1917]"
        >
          Target Subject
        </label>
        <input
          id="subject-title"
          type="text"
          autoFocus
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g., Renal Physiology, Contract Law Remedies, Distributed Consensus"
          className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
        />
      </div>

      <div>
        <label
          htmlFor="subject-objective"
          className="mb-1.5 block text-sm font-medium text-[#1c1917]"
        >
          Concrete Objective
        </label>
        <textarea
          id="subject-objective"
          rows={2}
          required
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          placeholder="e.g., Master nephron filtration mechanisms and trace clinical electrolyte imbalances without confusion"
          className="w-full rounded-lg border border-[#d6cbbd] bg-white px-3 py-2 text-sm text-[#1c1917] placeholder:text-[#a8a29e] focus:border-[#9a3412] focus:outline-none"
        />
      </div>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium text-[#1c1917]">
          Study Domain (7-Domain Taxonomy)
        </legend>

        <div>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
            Core Triad
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {coreTriad.map((d) => {
              const selected = domain === d.id;
              return (
                <label
                  key={d.id}
                  className={`cursor-pointer rounded-lg border p-2.5 transition-colors ${
                    selected
                      ? "border-[#9a3412] bg-[#fff7ed]"
                      : "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]"
                  }`}
                >
                  <input
                    type="radio"
                    name="domain_category"
                    value={d.id}
                    checked={selected}
                    onChange={() => setDomain(d.id)}
                    className="sr-only"
                  />
                  <div className="text-sm font-semibold text-[#1c1917]">
                    {d.label}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug text-[#57534e]">
                    {d.subtitle}
                  </div>
                </label>
              );
            })}
          </div>
        </div>

        <div>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[#78716c]">
            Extended Domains
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {extended.map((d) => {
              const selected = domain === d.id;
              return (
                <label
                  key={d.id}
                  className={`cursor-pointer rounded-lg border p-2.5 transition-colors ${
                    selected
                      ? "border-[#9a3412] bg-[#fff7ed]"
                      : "border-[#e5dfd5] bg-white hover:bg-[#faf8f5]"
                  }`}
                >
                  <input
                    type="radio"
                    name="domain_category"
                    value={d.id}
                    checked={selected}
                    onChange={() => setDomain(d.id)}
                    className="sr-only"
                  />
                  <div className="text-sm font-semibold text-[#1c1917]">
                    {d.label}
                  </div>
                  <div className="mt-0.5 text-[11px] leading-snug text-[#57534e]">
                    {d.subtitle}
                  </div>
                </label>
              );
            })}
          </div>
        </div>
      </fieldset>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
          {error}
        </div>
      )}

      <div className="flex justify-end gap-2 border-t border-[#e5dfd5] pt-4">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg px-3.5 py-2 text-sm font-medium text-[#57534e] hover:bg-[#f3efe9]"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-lg bg-[#1c1917] px-4 py-2 text-sm font-medium text-white hover:bg-[#292524] disabled:opacity-50"
        >
          {saving && <Loader2 className="h-4 w-4 animate-spin" />}
          {initialSubject ? "Save Changes" : "Create Study Subject"}
        </button>
      </div>
    </form>
  );
}

export function SubjectModal({
  open,
  onClose,
  onSaved,
  initialSubject,
}: SubjectModalProps) {
  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={initialSubject ? "Edit Study Subject" : "New Study Subject"}
      subtitle="Set your target subject, concrete study objective, and domain lens so AI prompts reason appropriately."
      maxWidthClass="max-w-2xl"
    >
      {open && (
        <SubjectForm
          onClose={onClose}
          onSaved={onSaved}
          initialSubject={initialSubject}
        />
      )}
    </ModalDialog>
  );
}

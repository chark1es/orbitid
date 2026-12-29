import { useCallback, useEffect, useMemo, useState } from "react";
import { useForm, useSelector } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { InstanceSettings } from "@orbitid/shared";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { EMAIL_DELIVERY_QUERY_KEY } from "../../lib/email-delivery";
import { instanceQuery } from "../../lib/instance";
import { SETTINGS_QUERY_KEY } from "./data";
import {
  buildSettingsPatch,
  cloneJson,
  deepMerge,
  errorMessage,
  hasPatch,
  mergeSettingsResponse,
  type DeepPatch,
} from "./settings";

export interface SettingsEditor {
  settings: InstanceSettings | null;
  draft: InstanceSettings | null;
  baseline: InstanceSettings | null;
  dirty: boolean;
  revision: number;
  isLoading: boolean;
  error: string | null;
  saveError: string | null;
  saving: boolean;
  patch: (partial: DeepPatch) => void;
  update: (updater: (current: InstanceSettings) => InstanceSettings) => void;
  reset: () => void;
  save: () => Promise<boolean>;
  refetch: () => void;
  /** Adopts a server response as the new baseline (used after a non-PATCH mutation such as a delete). */
  apply: (next: InstanceSettings) => void;
}

/**
 * Single-owner editor for `GET/PATCH /instance`.
 * Mutations are applied to a local draft immediately (optimistic UX); the sticky SaveBar persists only
 * changed paths and never overwrites a stored secret with a blank/masked form value.
 */
export function useSettingsEditor(): SettingsEditor {
  const queryClient = useQueryClient();
  const query = useQuery(instanceQuery);
  const [baseline, setBaseline] = useState<InstanceSettings | null>(null);
  const [revision, setRevision] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);

  // A single field lets one edit change several related settings atomically.
  const form = useForm({
    defaultValues: { settings: baseline },
    onSubmitMeta: {} as DeepPatch,
    onSubmit: async ({ meta: body }): Promise<void> => {
      if (!baseline) return;
      const response = await api<unknown>("PATCH", "/instance", body);
      const fallback = deepMerge(cloneJson(baseline), body);
      apply(mergeSettingsResponse(response, fallback));
      // The email setup prompt reads the server's resolved transport.
      void queryClient.invalidateQueries({ queryKey: EMAIL_DELIVERY_QUERY_KEY });
      toast.success("Settings saved");
    },
  });
  const draft = useSelector(form.store, (state) => state.values.settings);
  const saving = useSelector(form.store, (state) => state.isSubmitting);

  const adopt = useCallback((next: InstanceSettings) => {
    setBaseline(cloneJson(next));
    form.reset({ settings: cloneJson(next) });
    setSaveError(null);
    setRevision((value) => value + 1);
  }, [form]);

  useEffect(() => {
    // A refetch can update the cache, but only a save or explicit apply replaces an open draft.
    if (!form.state.values.settings && query.data) adopt(query.data);
  }, [adopt, form, query.data]);

  const apply = useCallback((next: InstanceSettings) => {
    queryClient.setQueryData(SETTINGS_QUERY_KEY, next);
    adopt(next);
  }, [adopt, queryClient]);

  // Form's isDirty tracks edits even after a revert. Compare the JSON the editor actually persists.
  const baselineJson = useMemo(() => JSON.stringify(baseline), [baseline]);
  const dirty = useMemo(() => draft !== null && JSON.stringify(draft) !== baselineJson, [draft, baselineJson]);

  const update = useCallback((updater: (current: InstanceSettings) => InstanceSettings) => {
    setSaveError(null);
    form.setFieldValue("settings", (current) => current ? updater(current) : current);
  }, [form]);

  const patch = useCallback((partial: DeepPatch) => {
    update((current) => deepMerge(current, partial));
  }, [update]);

  const reset = useCallback(() => {
    form.reset();
    setSaveError(null);
    setRevision((value) => value + 1);
  }, [form]);

  const save = useCallback(async (): Promise<boolean> => {
    const { values, isSubmitting } = form.state;
    if (!baseline || !values.settings || isSubmitting) return false;
    // Snapshot the changed paths at click time. A blank secret alone must not put the SaveBar into Saving.
    const body = buildSettingsPatch(baseline, values.settings);
    if (!hasPatch(body)) {
      toast.info("No changes to save");
      return true;
    }
    setSaveError(null);
    try {
      await form.handleSubmit(body);
      return true;
    } catch (error) {
      setSaveError(errorMessage(error));
      return false;
    }
  }, [baseline, form]);

  return {
    settings: draft,
    draft,
    baseline,
    dirty,
    revision,
    isLoading: query.isLoading,
    error: query.error ? errorMessage(query.error) : null,
    saveError,
    saving,
    patch,
    update,
    reset,
    save,
    refetch: () => {
      void query.refetch();
    },
    apply,
  };
}

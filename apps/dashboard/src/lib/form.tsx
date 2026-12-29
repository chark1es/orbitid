import { createFormHook, createFormHookContexts, useSelector } from "@tanstack/react-form";
import { useCallback, useEffect, useState, type ComponentProps } from "react";
import { Input } from "@orbitid/ui";
import { Field } from "../pages/_config/ui/form";

const { fieldContext, formContext, useFieldContext } = createFormHookContexts();

type TextFieldProps = Omit<ComponentProps<typeof Field>, "children" | "htmlFor" | "className"> &
  Omit<ComponentProps<typeof Input>, "value" | "defaultValue" | "onChange" | "onBlur"> & { id: string };

function TextField({ label, description, required, error, ...input }: TextFieldProps) {
  const field = useFieldContext<string>();
  const value = useSelector(field.store, (state) => state.value);
  return (
    <Field label={label} htmlFor={input.id} description={description} required={required} error={error}>
      <Input {...input} value={value} onChange={(event) => field.handleChange(event.target.value)} onBlur={field.handleBlur} />
    </Field>
  );
}

const { useAppForm } = createFormHook({
  fieldContext,
  formContext,
  fieldComponents: { TextField },
  formComponents: {},
});

/** Sheets submit from their footer. Only callers that already have a native form bind its submit event. */
export function useRecordForm<T>({
  defaultValues, validate, onSubmit, onInvalid, resetKey,
}: {
  defaultValues: T;
  /** Start over from `defaultValues` when this changes, even if the form was edited. */
  resetKey?: string;
  validate: (value: T) => string[] | string | boolean | null | undefined;
  onSubmit: (value: T) => void | Promise<void>;
  onInvalid?: (message: string) => void;
}) {
  // isSubmitting includes validation. Keep the controls enabled and their labels unchanged on invalid attempts.
  const [pending, setPending] = useState(false);
  const form = useAppForm({
    defaultValues,
    validators: {
      onSubmit: ({ value }) => {
        const errors = validate(value);
        return Array.isArray(errors) ? errors[0] : errors || undefined;
      },
    },
    onSubmit: async ({ value }) => {
      setPending(true);
      try {
        await onSubmit(value);
      } finally {
        setPending(false);
      }
    },
    onSubmitInvalid: ({ formApi }) => {
      const message = formApi.state.errorMap.onSubmit;
      if (typeof message === "string") onInvalid?.(message);
    },
  });
  const values = useSelector(form.store, (state) => state.values);
  const attempted = useSelector(form.store, (state) => state.submissionAttempts > 0);

  // Opening an edit sheet supplies a snapshot. Keep the create defaults for the next open.
  const reset = useCallback((next?: T) => form.reset(next, { keepDefaultValues: true }), [form]);
  // Updated defaults reach an untouched form on their own. An edit that was undone still counts as touched.
  useEffect(() => {
    if (resetKey !== undefined) reset();
  }, [resetKey, reset]);

  return {
    values,
    attempted,
    pending,
    AppField: form.AppField,
    setFieldValue: form.setFieldValue,
    reset,
    submit: () => {
      if (!pending && !form.state.isSubmitting) return form.handleSubmit();
    },
  };
}

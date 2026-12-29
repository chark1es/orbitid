import { createFormHook, createFormHookContexts, useSelector } from "@tanstack/react-form";
import { useCallback, useEffect, type ComponentProps } from "react";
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
  defaultValues, validate, onSubmit, onInvalid, recordId,
}: {
  defaultValues: T;
  recordId?: string;
  validate: (value: T) => string[] | string | boolean | null | undefined;
  onSubmit: (value: T) => void | Promise<void>;
  onInvalid?: (message: string) => void;
}) {
  const form = useAppForm({
    defaultValues,
    validators: {
      onSubmit: ({ value }) => {
        const errors = validate(value);
        return Array.isArray(errors) ? errors[0] : errors || undefined;
      },
    },
    onSubmit: ({ value }) => onSubmit(value),
    onSubmitInvalid: ({ formApi }) => {
      const message = formApi.state.errorMap.onSubmit;
      if (typeof message === "string") onInvalid?.(message);
    },
  });
  const values = useSelector(form.store, (state) => state.values);
  const attempted = useSelector(form.store, (state) => state.submissionAttempts > 0);
  const pending = useSelector(form.store, (state) => state.isSubmitting);

  // Opening an edit sheet supplies a snapshot. Keep the create defaults for the next open.
  const reset = useCallback((next?: T) => form.reset(next, { keepDefaultValues: true }), [form]);
  // Updated defaults flow into untouched forms automatically. Only discard a draft when switching records.
  useEffect(() => {
    if (recordId !== undefined) reset();
  }, [recordId, reset]);

  return {
    values,
    attempted,
    pending,
    AppField: form.AppField,
    setFieldValue: form.setFieldValue,
    reset,
    submit: () => {
      if (!form.state.isSubmitting) return form.handleSubmit();
    },
  };
}
